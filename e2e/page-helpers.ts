// Runs INSIDE the page (bundled into e2e/.build/media.js as `helpers`): wiring around the SDK's media layer.
import { MediaError, WebRTCMediaFactory, makeMediaConfiguration, type MediaConfiguration, type MediaEvent, type MediaSession, type WebRTCMediaSession } from '../src/media';

/** What the tests read inside a media session: its peer connection, its audio transceiver and the microphone it captured. */
export interface SessionInternals {
  pc: RTCPeerConnection;
  transceiver: RTCRtpTransceiver;
  deps: { microphone: MediaStream };
}

/** The one place that looks inside a `WebRTCMediaSession` (its fields are private). */
export const internalsOf = (session: MediaSession): SessionInternals => session as unknown as SessionInternals;

export interface Tracked {
  session: WebRTCMediaSession;
  /** Every media event in order. */
  events: MediaEvent[];
  /** Diagnostics the session logged (`deps.log`). */
  logs: string[];
  /** `iceConnectionState/connectionState` at the moment each `iceConnected` event was delivered. */
  statesAtIceConnected: string[];
  pc: RTCPeerConnection;
  mic: MediaStream;
  waitFor(event: MediaEvent, timeoutMs?: number): Promise<void>;
  factory: WebRTCMediaFactory;
}

/** The `kind` of a media error; `undefined` for anything else. */
export const errorKind = (error: unknown): unknown => (error instanceof MediaError ? error.kind : undefined);

/** All peer connections created through `open`, to find leaks. */
export const allPeerConnections: RTCPeerConnection[] = [];

export async function open(overrides: Partial<MediaConfiguration> = {}): Promise<Tracked> {
  const logs: string[] = [];
  const factory = new WebRTCMediaFactory({
    createPeerConnection: (configuration) => {
      const pc = new RTCPeerConnection(configuration);
      allPeerConnections.push(pc);
      return pc;
    },
    log: (message, error) => logs.push(error === undefined ? message : `${message}: ${error instanceof Error ? `${error.name}: ${error.message}` : JSON.stringify(error)}`),
  });
  await factory.preflight();
  const session = (await factory.makeSession(makeMediaConfiguration(overrides))) as WebRTCMediaSession;
  const internals = internalsOf(session);
  const session_pc = (): RTCPeerConnection => internals.pc;
  const events: MediaEvent[] = [];
  const statesAtIceConnected: string[] = [];
  const waiters: Array<{ event: MediaEvent; resolve: () => void }> = [];
  void (async () => {
    for await (const event of session.events) {
      events.push(event);
      if (event === 'iceConnected') statesAtIceConnected.push(`${session_pc().iceConnectionState}/${session_pc().connectionState}`);
      for (const w of waiters.filter((x) => x.event === event)) {
        waiters.splice(waiters.indexOf(w), 1);
        w.resolve();
      }
    }
  })();
  return {
    session,
    events,
    logs,
    statesAtIceConnected,
    factory,
    pc: internals.pc,
    mic: internals.deps.microphone,
    waitFor: (event, timeoutMs = 10_000) =>
      events.includes(event)
        ? Promise.resolve()
        : new Promise<void>((resolve, reject) => {
            waiters.push({ event, resolve });
            setTimeout(() => reject(new Error(`timed out waiting for ${event}; got [${events.join(',')}]`)), timeoutMs);
          }),
  };
}

/** A offers (optionally), B answers, A applies: the plain call setup. Returns both SDPs. */
export async function negotiate(a: Tracked, b: Tracked): Promise<{ offer: string; answer: string }> {
  const offer = await a.session.createOffer({ hold: false, iceRestart: false });
  const answer = await b.session.createAnswer(offer);
  await a.session.setRemoteAnswer(answer, false);
  return { offer, answer };
}

export async function waitUntil(condition: () => boolean | Promise<boolean>, timeoutMs = 10_000, what = 'condition'): Promise<void> {
  const start = performance.now();
  while (!(await condition())) {
    if (performance.now() - start > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

export const sdpDirection = (sdp: string): string | undefined => /^a=(sendrecv|sendonly|recvonly|inactive)\s*$/m.exec(sdp)?.[1];
export const sdpUfrag = (sdp: string): string | undefined => /^a=ice-ufrag:(\S+)/m.exec(sdp)?.[1];
