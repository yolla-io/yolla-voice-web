import { els } from './dom';

export type LogLevel = 'info' | 'warn' | 'error';

const MAX_LOG = 500;
let stuckToBottom = true; // auto-scroll follows new lines until the user scrolls up

/** Appends a line to the activity log. Never pass a token here. */
export function log(level: LogLevel, text: string): void {
  const row = document.createElement('div');
  row.className = 'log-row';
  const time = document.createElement('span');
  time.className = 'log-time';
  time.textContent = new Date().toLocaleTimeString([], { hour12: false });
  const chip = document.createElement('span');
  chip.className = `chip ${level}`;
  chip.textContent = level;
  const message = document.createElement('span');
  message.className = 'log-msg';
  message.textContent = text;
  row.append(time, chip, message);
  els.log.append(row);
  while (els.log.children.length > MAX_LOG) els.log.firstElementChild?.remove();
  els.logEmpty.hidden = true;
  if (stuckToBottom) els.log.scrollTop = els.log.scrollHeight;
  else els.jump.hidden = false;
}

/** Copies text; on failure the text goes to the log so it is not lost. */
export async function copyText(text: string, button: HTMLElement, label: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    els.copyNote.textContent = `${label} copied (no tokens included).`;
  } catch {
    log('warn', `Clipboard is blocked here. ${label}:\n${text}`);
    els.copyNote.textContent = 'Clipboard blocked: the text is in the log.';
  }
  button.focus();
}

export function initLog(): void {
  els.log.addEventListener('scroll', () => {
    stuckToBottom = els.log.scrollTop + els.log.clientHeight >= els.log.scrollHeight - 24;
    if (stuckToBottom) els.jump.hidden = true;
  });
  els.jump.onclick = () => { els.log.scrollTop = els.log.scrollHeight; };
  els.clearLog.onclick = () => {
    els.log.replaceChildren();
    els.logEmpty.hidden = false;
    els.jump.hidden = true;
    stuckToBottom = true;
  };
  els.copyLog.onclick = () => {
    const text = [...els.log.children].map((row) => [...row.children].map((cell) => cell.textContent).join(' ')).join('\n');
    return copyText(text || '(log is empty)', els.copyLog, 'Log');
  };
}
