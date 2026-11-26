// Typed handles to the elements of index.html, looked up once at start-up.

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`#${id} is missing from index.html`);
  return element as T;
}

export const els = {
  // top bar
  version: byId('version'),
  theme: byId<HTMLButtonElement>('theme'),
  // call card
  pill: byId('pill'),
  pillText: byId('pillText'),
  statusDetail: byId('statusDetail'),
  quality: byId('quality'),
  timer: byId('timer'),
  notice: byId('notice'),
  numberBox: byId('numberBox'),
  number: byId<HTMLInputElement>('number'),
  tokenBox: byId('tokenBox'),
  token: byId<HTMLTextAreaElement>('token'),
  tokenHint: byId('tokenHint'),
  callWrap: byId('callWrap'),
  call: byId<HTMLButtonElement>('call'),
  callCaption: byId('callCaption'),
  mute: byId<HTMLButtonElement>('mute'),
  muteLabel: byId('muteLabel'),
  hold: byId<HTMLButtonElement>('hold'),
  holdLabel: byId('holdLabel'),
  keypadToggle: byId<HTMLButtonElement>('keypadToggle'),
  beep: byId<HTMLButtonElement>('beep'),
  keypadWrap: byId('keypadWrap'),
  dtmfOut: byId('dtmfOut'),
  pad: byId('pad'),
  mRx: byId('mRx'),
  mTx: byId('mTx'),
  mLevel: byId('mLevel'),
  mLevelBar: byId('mLevelBar'),
  mRtt: byId('mRtt'),
  mJitter: byId('mJitter'),
  mCodec: byId('mCodec'),
  // audio card
  refreshDevices: byId<HTMLButtonElement>('refreshDevices'),
  mic: byId<HTMLSelectElement>('mic'),
  speaker: byId<HTMLSelectElement>('speaker'),
  speakerNote: byId('speakerNote'),
  permissionHint: byId('permissionHint'),
  allowMic: byId<HTMLButtonElement>('allowMic'),
  // settings
  srcNumber: byId<HTMLInputElement>('srcNumber'),
  srcPaste: byId<HTMLInputElement>('srcPaste'),
  srcNote: byId('srcNote'),
  urlBox: byId('urlBox'),
  tokenUrl: byId<HTMLInputElement>('tokenUrl'),
  credentialBox: byId('credentialBox'),
  tokenCredential: byId<HTMLInputElement>('tokenCredential'),
  // activity log
  log: byId('log'),
  logEmpty: byId('logEmpty'),
  jump: byId<HTMLButtonElement>('jump'),
  clearLog: byId<HTMLButtonElement>('clearLog'),
  copyLog: byId<HTMLButtonElement>('copyLog'),
  copyDebug: byId<HTMLButtonElement>('copyDebug'),
  copyNote: byId('copyNote'),
} as const;

/** The inputs that are read when a call starts: locked while a call is live. */
export const lockedDuringCall: readonly (HTMLInputElement | HTMLTextAreaElement)[] = [
  els.number, els.token, els.tokenUrl, els.tokenCredential, els.srcNumber, els.srcPaste,
];

/** localStorage may throw (blocked, private mode): every access goes through these. */
export const store = {
  get(key: string): string | null {
    try { return localStorage.getItem(key); } catch { return null; }
  },
  set(key: string, value: string): void {
    try { localStorage.setItem(key, value); } catch { /* ignore */ }
  },
};
