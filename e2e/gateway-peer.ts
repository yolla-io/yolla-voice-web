// Runs INSIDE the "gateway peer" page: a plain RTCPeerConnection that plays the far end of the call (the PSTN gateway's
// media side). It answers the SDK's offers (initial, hold, ICE restart) like a browser-based SBC would.
export class GatewayPeer {
  private pc: RTCPeerConnection | undefined;
  private mic: MediaStream | undefined;
  private ufrag: string | undefined;

  /** The SDP answer for `offer`, with the candidates gathered when the ICE credentials are new. */
  async answer(offer: string): Promise<string> {
    if (!this.pc) {
      this.mic = await navigator.mediaDevices.getUserMedia({ audio: true });
      this.pc = new RTCPeerConnection({ bundlePolicy: 'max-bundle' });
    }
    const pc = this.pc;
    const gathered = new Promise<void>((resolve) => {
      const done = (): void => resolve();
      pc.onicecandidate = (event) => {
        if (event.candidate === null) done();
      };
      setTimeout(done, 4000);
    });
    await pc.setRemoteDescription({ type: 'offer', sdp: offer });
    const transceiver = pc.getTransceivers()[0]!;
    if (!transceiver.sender.track) {
      await transceiver.sender.replaceTrack(this.mic!.getAudioTracks()[0]!);
      transceiver.direction = 'sendrecv';
    }
    await pc.setLocalDescription(await pc.createAnswer());
    const ufrag = /^a=ice-ufrag:(\S+)/m.exec(pc.localDescription!.sdp)?.[1];
    if (ufrag !== this.ufrag) {
      this.ufrag = ufrag;
      await gathered; // a new ICE round
    }
    return pc.localDescription!.sdp;
  }

  state(): { signaling: string; connection: string; ice: string } | undefined {
    return this.pc && { signaling: this.pc.signalingState, connection: this.pc.connectionState, ice: this.pc.iceConnectionState };
  }

  async stats(): Promise<{ packetsReceived: number; packetsSent: number; codec: string | undefined } | undefined> {
    if (!this.pc) return undefined;
    const out = { packetsReceived: 0, packetsSent: 0, codec: undefined as string | undefined };
    const codecs = new Map<string, string>();
    const report = await this.pc.getStats();
    report.forEach((s: Record<string, unknown>) => {
      if (s['type'] === 'codec') codecs.set(s['id'] as string, s['mimeType'] as string);
    });
    report.forEach((s: Record<string, unknown>) => {
      if (s['type'] === 'inbound-rtp' && s['kind'] === 'audio') {
        out.packetsReceived = s['packetsReceived'] as number;
        out.codec = codecs.get(s['codecId'] as string);
      }
      if (s['type'] === 'outbound-rtp' && s['kind'] === 'audio') out.packetsSent = s['packetsSent'] as number;
    });
    return out;
  }

  /** Forgets the connection (the dialog ended); the next offer starts a fresh one. */
  reset(): void {
    this.pc?.close();
    for (const t of this.mic?.getTracks() ?? []) t.stop();
    this.pc = undefined;
    this.mic = undefined;
    this.ufrag = undefined;
  }
}
