import { VoiceError } from '@yolla-io/yolla-voice-web';
import { els } from './dom';
import { log } from './log';
import { errorMessage, errorCode, humanError } from './messages';
import { state } from './state';

type NoticeKind = 'error' | 'warn' | 'info';

interface NoticeOptions {
  code?: string;
  /** An optional extra button. */
  action?: { label: string; run: () => void };
}

export const hideNotice = (): void => { els.notice.hidden = true; };

/** The one visible message in the call card. */
export function showNotice(kind: NoticeKind, title: string, text: string, { code, action }: NoticeOptions = {}): void {
  const box = els.notice;
  box.className = `notice ${kind}`;
  box.replaceChildren();
  const strong = document.createElement('strong');
  strong.textContent = title;
  const body = document.createElement('span');
  body.className = 'small';
  body.textContent = text;
  box.append(strong, body);

  const row = document.createElement('div');
  row.className = 'actions';
  if (code) {
    const chip = document.createElement('span');
    chip.className = 'code-chip';
    chip.textContent = code;
    row.append(chip);
  }
  if (action) row.append(button(action.label, 'btn', action.run));
  row.append(button('Dismiss', 'btn notice-close', hideNotice));
  box.append(row);
  box.hidden = false;
}

function button(label: string, className: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = className;
  b.textContent = label;
  b.onclick = onClick;
  return b;
}

/** Remembers an error code for the debug info. */
export function noteError(where: string, e: unknown): void {
  const requestId = VoiceError.isVoiceError(e) ? e.requestId : undefined;
  state.lastErrors.push(`${where}: ${errorCode(e)}${requestId ? ` (request ID: ${requestId})` : ''}`);
  if (state.lastErrors.length > 10) state.lastErrors.shift();
}

/** Shows an error in the call card and in the log. */
export function reportError(where: string, e: unknown, { silent = false } = {}): void {
  noteError(where, e);
  const friendly = humanError(e);
  log('error', `${where}: ${friendly.title} [${friendly.code}] ${errorMessage(e)}`.trim());
  if (!silent) showNotice('error', friendly.title, friendly.text, { code: friendly.code });
}
