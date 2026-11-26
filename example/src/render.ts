import { els, lockedDuringCall } from './dom';
import { resetStats } from './stats';
import { isConnected, isLive, state, type CallStatus } from './state';

const STATUS_LABEL: Record<CallStatus, string> = {
  idle: 'Idle', connecting: 'Connecting', ringing: 'Ringing', connected: 'Connected', reconnecting: 'Reconnecting', ended: 'Ended',
};

export function formatTime(ms: number): string {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function setControl(button: HTMLButtonElement, labelEl: HTMLElement, enabled: boolean, pressed: boolean, label: string, icon: string): void {
  button.disabled = !enabled;
  button.setAttribute('aria-pressed', String(pressed));
  button.setAttribute('aria-label', label);
  button.querySelector('use')?.setAttribute('href', icon);
  labelEl.textContent = label;
}

/** Draws the whole UI from `state`. Cheap; call it after any change. */
export function render(): void {
  const live = isLive();
  const connected = isConnected();
  const call = state.call;

  els.pill.dataset.state = state.status;
  els.pillText.textContent = STATUS_LABEL[state.status];
  els.statusDetail.textContent = state.statusDetail;

  els.call.dataset.mode = live ? 'hangup' : 'call';
  els.call.setAttribute('aria-label', live ? 'Hang up' : 'Call');
  els.callCaption.textContent = live ? 'Hang up' : 'Call';
  // While the token is fetched and the call is created there is nothing to hang up yet.
  els.call.disabled = state.busy && !state.call;
  els.callWrap.dataset.pulse = state.status === 'ringing' || state.status === 'connecting' ? 'on' : 'off';

  // Inputs that are read when a call starts are locked during a call.
  for (const input of lockedDuringCall) input.disabled = live || state.busy;

  els.numberBox.hidden = state.tokenMode !== 'number';
  els.urlBox.hidden = state.tokenMode !== 'number';
  els.credentialBox.hidden = state.tokenMode !== 'number';
  els.tokenBox.hidden = state.tokenMode !== 'paste';

  const muted = Boolean(call?.isMuted) && live;
  const held = Boolean(call?.isOnHold) && live;
  setControl(els.mute, els.muteLabel, connected, muted, muted ? 'Unmute' : 'Mute', muted ? '#i-mic-off' : '#i-mic');
  setControl(els.hold, els.holdLabel, connected, held, held ? 'Resume' : 'Hold', held ? '#i-play' : '#i-pause');
  els.keypadToggle.disabled = !connected;
  els.keypadToggle.setAttribute('aria-pressed', String(state.keypadOpen && connected));
  els.keypadWrap.hidden = !(state.keypadOpen && connected);
  for (const key of els.pad.querySelectorAll('button')) key.disabled = !connected;

  els.timer.textContent = formatTime(state.elapsedMs);
}

export function setStatus(status: CallStatus, detail = ''): void {
  state.status = status;
  state.statusDetail = detail;
  if (status === 'idle' || status === 'connecting') {
    state.elapsedMs = 0;
    resetStats();
  }
  if (!isLive()) state.keypadOpen = false;
  render();
}

/** Call duration: runs from callDidConnect; stays at the final value after the end. */
export function startTimer(): void {
  setInterval(() => {
    if (!isConnected()) return;
    state.elapsedMs = Date.now() - state.connectedAt;
    els.timer.textContent = formatTime(state.elapsedMs);
  }, 500);
}
