// A minimal RFC 6455 server on top of node:https (text frames only, enough for SIP over WebSocket, RFC 7118).
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:https';
import type { Socket } from 'node:net';

export interface WSConnection {
  readonly protocol: string | undefined;
  send(text: string): void;
  /** Closes with a close frame (code 1000 unless given), then the socket. */
  close(code?: number): void;
  /** Drops the TCP connection without a close frame. */
  terminate(): void;
  onMessage: (text: string) => void;
  onClose: () => void;
}

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function frame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  const head = len < 126 ? Buffer.from([0x80 | opcode, len]) : len < 65536 ? Buffer.from([0x80 | opcode, 126, len >> 8, len & 255]) : (() => {
    const b = Buffer.alloc(10);
    b[0] = 0x80 | opcode;
    b[1] = 127;
    b.writeBigUInt64BE(BigInt(len), 2);
    return b;
  })();
  return Buffer.concat([head, payload]);
}

export class WebSocketServer {
  private readonly server: Server;
  readonly connections: WSConnection[] = [];
  /** The subprotocols the clients offered, one entry per accepted connection. */
  readonly offeredProtocols: string[][] = [];
  onConnection: (connection: WSConnection) => void = () => {};

  constructor(tls: { key: string; cert: string }) {
    this.server = createServer(tls, (_req, res) => res.writeHead(426).end());
    this.server.on('upgrade', (req, socket: Socket) => this.accept(req.headers, socket));
  }

  listen(): Promise<number> {
    return new Promise((resolve) => this.server.listen(0, '127.0.0.1', () => resolve((this.server.address() as { port: number }).port)));
  }

  async stop(): Promise<void> {
    for (const c of this.connections) c.terminate();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private accept(headers: Record<string, string | string[] | undefined>, socket: Socket): void {
    const key = headers['sec-websocket-key'];
    if (typeof key !== 'string') return void socket.destroy();
    const offered = String(headers['sec-websocket-protocol'] ?? '').split(',').map((p) => p.trim()).filter(Boolean);
    this.offeredProtocols.push(offered);
    const protocol = offered.includes('sip') ? 'sip' : undefined;
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${createHash('sha1').update(key + GUID).digest('base64')}\r\n` +
        (protocol ? `Sec-WebSocket-Protocol: ${protocol}\r\n` : '') + '\r\n',
    );
    let buffer = Buffer.alloc(0);
    let fragments: Buffer[] = [];
    let closed = false;
    const connection: WSConnection = {
      protocol,
      send: (text) => {
        if (!closed) socket.write(frame(1, Buffer.from(text, 'utf8')));
      },
      close: (code = 1000) => {
        if (closed) return;
        socket.write(frame(8, Buffer.from([code >> 8, code & 255])));
        socket.end();
      },
      terminate: () => socket.destroy(),
      onMessage: () => {},
      onClose: () => {},
    };
    this.connections.push(connection);
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, Buffer.from(chunk)]);
      for (;;) {
        if (buffer.length < 2) return;
        const fin = (buffer[0]! & 0x80) !== 0;
        const opcode = buffer[0]! & 0x0f;
        const masked = (buffer[1]! & 0x80) !== 0;
        let len = buffer[1]! & 0x7f;
        let offset = 2;
        if (len === 126) {
          if (buffer.length < 4) return;
          len = buffer.readUInt16BE(2);
          offset = 4;
        } else if (len === 127) {
          if (buffer.length < 10) return;
          len = Number(buffer.readBigUInt64BE(2));
          offset = 10;
        }
        const maskLen = masked ? 4 : 0;
        if (buffer.length < offset + maskLen + len) return;
        const mask = masked ? buffer.subarray(offset, offset + 4) : undefined;
        const payload = Buffer.from(buffer.subarray(offset + maskLen, offset + maskLen + len));
        if (mask) for (let i = 0; i < payload.length; i++) payload[i]! ^= mask[i % 4]!;
        buffer = buffer.subarray(offset + maskLen + len);
        if (opcode === 8) {
          if (!closed) socket.write(frame(8, payload.subarray(0, 2)));
          socket.end();
        } else if (opcode === 9) {
          socket.write(frame(10, payload));
        } else if (opcode === 1 || opcode === 0 || opcode === 2) {
          fragments.push(payload);
          if (fin) {
            const text = Buffer.concat(fragments).toString('utf8');
            fragments = [];
            connection.onMessage(text);
          }
        }
      }
    });
    const finish = (): void => {
      if (closed) return;
      closed = true;
      connection.onClose();
    };
    socket.on('close', finish);
    socket.on('error', finish);
    this.onConnection(connection);
  }
}
