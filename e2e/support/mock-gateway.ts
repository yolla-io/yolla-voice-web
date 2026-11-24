// A mock SIP gateway: wss://localhost:PORT/sip speaking real SIP (parsed and serialized with the SDK's own codec,
// bundled by e2e/build.mjs), with the media side played by a REAL RTCPeerConnection in a second page.
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { SIPRequest, SIPResponse } from '../../src/sip/message/message';
import type * as SipEntry from '../sip-entry';
import { selfSignedCertificate } from './tls';
import { type WSConnection, WebSocketServer } from './ws-server';

/** The SDK's own SIP codec, bundled for Node by e2e/build.mjs (see `loadCodec`). */
type Codec = typeof SipEntry;

/** A message the gateway received (`in`) or sent (`out`); `kind` tells which of the two message classes `msg` is. */
export type LoggedMessage = { dir: 'in' | 'out'; at: number } & ({ kind: 'request'; msg: SIPRequest } | { kind: 'response'; msg: SIPResponse });

export interface GatewayConfig {
  /** Send 180 Ringing. Default true. */
  ringing: boolean;
  /** Send 183 with the real answer SDP (early media) after 180. */
  earlyMedia: boolean;
  /** Answer by itself after `answerDelay` ms. With `false` the test calls `answer()`. */
  autoAnswer: boolean;
  answerDelay: number;
  /** Refuse the INVITE with this status (after the 100 and, when `ringing`, the 180). */
  reject?: { status: number; reason?: string | undefined; errorCode?: string | undefined; ring?: boolean | undefined } | undefined;
}

interface Dialog {
  callID: string;
  invite: SIPRequest;
  conn: WSConnection;
  toTag: string;
  state: 'early' | 'confirmed' | 'ended';
  cancelled: boolean;
  answerSdp?: string;
  releaseAnswer?: () => void;
  cseq: number;
}

let codecPromise: Promise<Codec> | undefined;
// A file URL built at run time cannot be resolved statically: the assertion states what e2e/build.mjs puts there.
const loadCodec = (): Promise<Codec> => (codecPromise ??= import(pathToFileURL(join(process.cwd(), 'e2e/.build/sip-codec.mjs')).href) as Promise<Codec>);

/** The SDP of a message; throws when it has none (the mock gateway only deals with messages that must carry one). */
export const sdpOf = (message: SIPRequest | SIPResponse): string => {
  if (message.body === undefined) throw new Error('the message has no SDP body');
  return message.body;
};

const tag = (): string => randomBytes(5).toString('hex');
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export class MockGateway {
  readonly log: LoggedMessage[] = [];
  config: GatewayConfig = { ringing: true, earlyMedia: false, autoAnswer: true, answerDelay: 400 };
  dialog: Dialog | undefined;
  /** Every dialog this gateway has seen, in order. */
  readonly dialogs: Dialog[] = [];
  private conns: WSConnection[] = [];
  private waiters: Array<{ test: () => boolean; resolve: () => void }> = [];

  private constructor(
    private readonly ws: WebSocketServer,
    readonly port: number,
    private readonly peer: Page,
    private readonly codec: Codec,
  ) {
    ws.onConnection = (conn) => this.attach(conn);
  }

  static async start(peer: Page): Promise<MockGateway> {
    const codec = await loadCodec();
    const ws = new WebSocketServer(selfSignedCertificate());
    const port = await ws.listen();
    return new MockGateway(ws, port, peer, codec);
  }

  get wssURL(): string {
    return `wss://localhost:${this.port}/sip`;
  }
  get offeredProtocols(): string[][] {
    return this.ws.offeredProtocols;
  }
  get connectionCount(): number {
    return this.ws.connections.length;
  }

  async stop(): Promise<void> {
    await this.ws.stop();
  }

  // MARK: Inspection

  /** The requests the SDK sent, in order. */
  requests(method: string): SIPRequest[] {
    return this.log.flatMap((l) => (l.dir === 'in' && l.kind === 'request' && l.msg.method === method ? [l.msg] : []));
  }
  /** The `index`-th request of `method` the SDK sent; throws when there is none. */
  request(method: string, index = 0): SIPRequest {
    const request = this.requests(method)[index];
    if (!request) throw new Error(`gateway: no ${method} #${index}. Trace: ${this.trace().join(', ')}`);
    return request;
  }
  /** The re-INVITEs (INVITEs inside the dialog) the SDK sent. */
  reinvites(): SIPRequest[] {
    return this.requests('INVITE').filter((r) => r.to?.tag !== undefined);
  }
  /** The responses the gateway sent, in order. */
  responses(): SIPResponse[] {
    return this.log.flatMap((l) => (l.dir === 'out' && l.kind === 'response' ? [l.msg] : []));
  }
  /** Compact trace: `<- REGISTER`, `-> 200`, ... */
  trace(): string[] {
    return this.log.map((l) => {
      const what = l.kind === 'request' ? `${l.msg.method}${l.msg.method === 'INVITE' && l.msg.to?.tag ? ' (re)' : ''}` : String(l.msg.statusCode);
      return `${l.dir === 'in' ? '<-' : '->'} ${what}`;
    });
  }

  async waitFor(what: string, test: () => boolean, timeoutMs = 15_000): Promise<void> {
    if (test()) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`gateway: timed out waiting for ${what}. Trace: ${this.trace().join(', ')}`)), timeoutMs);
      this.waiters.push({ test, resolve: () => { clearTimeout(timer); resolve(); } });
    });
  }
  waitForRequest(method: string, count = 1, timeoutMs?: number): Promise<void> {
    return this.waitFor(`${count} x ${method}`, () => this.requests(method).length >= count, timeoutMs);
  }
  private poke(): void {
    for (const w of [...this.waiters]) {
      if (w.test()) {
        this.waiters.splice(this.waiters.indexOf(w), 1);
        w.resolve();
      }
    }
  }

  // MARK: Actions

  /** Sends the 200 OK of a pending INVITE (`autoAnswer: false`). */
  answer(): void {
    this.dialog?.releaseAnswer?.();
  }

  /** The gateway ends the call: BYE to the client, resolved when the client has answered it. */
  async hangupRemote(headers: Record<string, string> = {}): Promise<void> {
    const d = this.dialog;
    if (!d || d.state !== 'confirmed') throw new Error('no confirmed dialog to hang up');
    const contact = d.invite.contacts[0]?.uri.toString() ?? d.invite.from?.uri.toString() ?? '';
    const branch = `z9hG4bK${tag()}`;
    const extra = Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join('');
    d.cseq += 1;
    const raw =
      `BYE ${contact} SIP/2.0\r\nVia: SIP/2.0/WSS localhost:${this.port};branch=${branch}\r\nMax-Forwards: 70\r\n` +
      `From: ${d.invite.headers.get('To')};tag=${d.toTag}\r\nTo: ${d.invite.headers.get('From')}\r\nCall-ID: ${d.callID}\r\n` +
      `CSeq: ${d.cseq} BYE\r\n${extra}Content-Length: 0\r\n\r\n`;
    d.state = 'ended';
    this.send(this.liveConn(d), raw);
    await this.waitFor('200 for the gateway BYE', () =>
      this.log.some((l) => l.dir === 'in' && l.kind === 'response' && l.msg.statusCode === 200 && l.msg.cseq?.method === 'BYE' && l.msg.callID === d.callID),
    );
    await this.resetPeer();
  }

  /** Drops the WebSocket without a close frame (a network loss on the signalling path). */
  dropSignalling(): void {
    this.conns[this.conns.length - 1]?.terminate();
  }

  // MARK: Internals

  private liveConn(d: Dialog): WSConnection {
    return this.conns[this.conns.length - 1] ?? d.conn;
  }

  private attach(conn: WSConnection): void {
    this.conns.push(conn);
    conn.onMessage = (text) => {
      if (text.trim() === '') {
        conn.send('\r\n'); // keepalive pong
        return;
      }
      let msg: SIPRequest | SIPResponse;
      try {
        msg = this.codec.parseSIP(text);
      } catch (error) {
        throw new Error(`gateway could not parse a frame from the SDK: ${String(error)}\n${text}`);
      }
      this.record('in', msg);
      this.poke();
      if (this.codec.isRequest(msg)) void this.handle(conn, msg).catch((e) => console.error('mock gateway error', e));
    };
    conn.onClose = () => {
      this.conns = this.conns.filter((c) => c !== conn);
    };
  }

  private record(dir: 'in' | 'out', msg: SIPRequest | SIPResponse): void {
    const at = Date.now();
    this.log.push(this.codec.isRequest(msg) ? { dir, at, kind: 'request', msg } : { dir, at, kind: 'response', msg });
  }

  private send(conn: WSConnection, raw: string, parsed?: SIPRequest | SIPResponse): void {
    this.record('out', parsed ?? this.codec.parseSIP(raw));
    conn.send(raw);
    this.poke();
  }

  private reply(
    conn: WSConnection,
    req: SIPRequest,
    status: number,
    opts: { toTag?: string | undefined; headers?: Record<string, string>; sdp?: string; reason?: string | undefined } = {},
  ): void {
    const res = this.codec.SIPResponse.to(req, status, { toTag: opts.toTag, reason: opts.reason });
    for (const [k, v] of Object.entries(opts.headers ?? {})) res.headers.add(k, v);
    if (opts.sdp !== undefined) res.setBody(opts.sdp, 'application/sdp');
    this.send(conn, this.codec.serializeSIP(res), res);
  }

  private async peerAnswer(offer: string): Promise<string> {
    return this.peer.evaluate((sdp) => window.__peer.answer(sdp), offer);
  }
  private async resetPeer(): Promise<void> {
    await this.peer.evaluate(() => window.__peer.reset()).catch(() => {});
  }

  private async handle(conn: WSConnection, req: SIPRequest): Promise<void> {
    const contact = `<sip:gw@localhost:${this.port};transport=wss>`;
    switch (req.method) {
      case 'REGISTER': {
        const c = req.headers.get('Contact') ?? '';
        const expires = req.headers.get('Expires') ?? '600';
        this.reply(conn, req, 200, { toTag: tag(), headers: { Contact: /expires=/i.test(c) ? c : `${c};expires=${expires}`, Expires: expires } });
        return;
      }
      case 'INVITE':
        if (req.to?.tag) await this.reinvite(conn, req, contact);
        else await this.invite(conn, req, contact);
        return;
      case 'ACK':
        return;
      case 'BYE': {
        const d = this.dialogOf(req);
        this.reply(conn, req, 200);
        if (d) d.state = 'ended';
        await this.resetPeer();
        return;
      }
      case 'CANCEL': {
        const d = this.dialogOf(req);
        this.reply(conn, req, 200);
        if (d && d.state === 'early') {
          d.cancelled = true;
          d.state = 'ended';
          d.releaseAnswer?.();
          this.reply(this.liveConn(d), d.invite, 487, { toTag: d.toTag });
          await this.resetPeer();
        }
        return;
      }
      default:
        this.reply(conn, req, 200); // OPTIONS, INFO, ...
    }
  }

  private dialogOf(req: SIPRequest): Dialog | undefined {
    return this.dialogs.find((d) => d.callID === req.callID);
  }

  private async invite(conn: WSConnection, req: SIPRequest, contact: string): Promise<void> {
    const callID = req.callID;
    if (callID === undefined) throw new Error('INVITE without a Call-ID');
    const d: Dialog = { callID, invite: req, conn, toTag: tag(), state: 'early', cancelled: false, cseq: 100 };
    this.dialog = d;
    this.dialogs.push(d);
    this.reply(conn, req, 100);
    const cfg = this.config;
    if (cfg.reject && cfg.reject.ring !== false && cfg.ringing) {
      this.reply(conn, req, 180, { toTag: d.toTag });
      await sleep(100);
    }
    if (cfg.reject) {
      if (d.cancelled) return;
      d.state = 'ended';
      const headers: Record<string, string> = {};
      if (cfg.reject.errorCode) headers['X-Error-Code'] = cfg.reject.errorCode;
      this.reply(this.liveConn(d), req, cfg.reject.status, { toTag: d.toTag, headers, reason: cfg.reject.reason });
      return;
    }
    if (cfg.ringing) this.reply(conn, req, 180, { toTag: d.toTag });
    if (cfg.earlyMedia) {
      d.answerSdp = await this.peerAnswer(sdpOf(req));
      if (d.cancelled) return;
      this.reply(conn, req, 183, { toTag: d.toTag, sdp: d.answerSdp, headers: { Contact: contact } });
    }
    if (cfg.autoAnswer) await sleep(cfg.answerDelay);
    else await new Promise<void>((resolve) => (d.releaseAnswer = resolve));
    if (d.cancelled) return;
    d.answerSdp ??= await this.peerAnswer(sdpOf(req));
    if (d.cancelled) return;
    d.state = 'confirmed';
    this.reply(this.liveConn(d), req, 200, { toTag: d.toTag, sdp: d.answerSdp, headers: { Contact: contact } });
    this.poke();
  }

  private async reinvite(conn: WSConnection, req: SIPRequest, contact: string): Promise<void> {
    const sdp = await this.peerAnswer(sdpOf(req));
    this.reply(conn, req, 200, { sdp, headers: { Contact: contact } });
  }
}
