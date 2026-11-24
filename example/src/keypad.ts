// DTMF keypad: the buttons, and the keyboard while connected (0-9 * #) when no text field has the focus.
import { els } from './dom';
import { reportError } from './notice';
import { render } from './render';
import { isConnected, state } from './state';

const KEYS = '123456789*0#';

function sendDigit(key: string): void {
  const call = state.call;
  if (!call || !isConnected()) return;
  const button = els.pad.querySelector(`[data-key="${CSS.escape(key)}"]`);
  button?.classList.add('pressed');
  setTimeout(() => button?.classList.remove('pressed'), 140);
  call.sendDigits(key).then(() => {
    if (state.call === call) els.dtmfOut.textContent = ((els.dtmfOut.textContent ?? '') + key).slice(-24);
  }, (e: unknown) => {
    if (state.call === call) reportError('DTMF', e);
  });
}

export function initKeypad(): void {
  for (const key of KEYS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'key';
    button.textContent = key;
    button.dataset.key = key;
    button.disabled = true;
    button.setAttribute('aria-label', key === '*' ? 'star' : key === '#' ? 'hash' : key);
    button.onclick = () => sendDigit(key);
    els.pad.append(button);
  }

  els.keypadToggle.onclick = () => {
    state.keypadOpen = !state.keypadOpen;
    render();
    if (state.keypadOpen) els.pad.querySelector('button')?.focus();
  };

  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || e.key.length !== 1 || !KEYS.includes(e.key)) return;
    const target = e.target;
    if (target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
    if (!isConnected()) return;
    e.preventDefault();
    if (!state.keypadOpen) {
      state.keypadOpen = true;
      render();
    }
    sendDigit(e.key);
  });
}
