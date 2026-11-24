import { els, store } from './dom';

const THEME_KEY = 'yolla-demo-theme'; // also read by the inline script in index.html, before first paint

const prefersDark = (): boolean => matchMedia('(prefers-color-scheme: dark)').matches;
type Theme = 'light' | 'dark';

/** The explicit choice (set by the toggle, remembered) or else the system preference. */
function currentTheme(): Theme {
  const chosen = document.documentElement.dataset.theme;
  if (chosen === 'light' || chosen === 'dark') return chosen;
  return prefersDark() ? 'dark' : 'light';
}

function renderTheme(): void {
  const dark = currentTheme() === 'dark';
  els.theme.setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
  els.theme.querySelector('use')?.setAttribute('href', dark ? '#i-sun' : '#i-moon');
}

export function initTheme(): void {
  renderTheme();
  els.theme.onclick = () => {
    const next = currentTheme() === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    store.set(THEME_KEY, next);
    renderTheme();
  };
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', renderTheme);
}
