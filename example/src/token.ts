// Where the call token comes from. In a real app your own backend issues it (one token per call), authorised by the user's
// session. This demo either asks the demo backend (`POST <token URL>` with `{ "to": "<digits>" }`, authorised by the public demo
// credential) or takes a pasted token.
import { DEMO_CREDENTIAL } from './demo-credential';
import { els } from './dom';
import { log } from './log';
import { DemoTokenError, TOKEN_HINT } from './messages';
import { reportError, showNotice } from './notice';
import { setStatus } from './render';
import { DEFAULT_TOKEN_URL, DEMO_BACKEND_TOKEN_URL, state } from './state';

/**
 * The SDK's parser is strict on purpose. A pasted value often carries decoration, so the page cleans it first: trim, strip
 * quotes, take `callToken` from a pasted JSON response, strip a leading "Bearer ".
 */
export function sanitiseToken(raw: string): string {
  const unquote = (t: string): string => t.replace(/^["'`]+|["'`]+$/g, '').trim();
  let text = unquote(raw.trim());
  if (text.startsWith('{')) {
    try {
      const body: unknown = JSON.parse(text);
      if (typeof body === 'object' && body !== null && 'callToken' in body && typeof body.callToken === 'string') text = body.callToken.trim();
    } catch { /* not JSON: keep the text */ }
  }
  return unquote(text.replace(/^Bearer\s+/i, ''));
}

interface DemoBackendAnswer {
  callToken?: unknown;
  message?: unknown;
  error?: { code?: unknown; message?: unknown };
}

/** The token URL must be https (http only for localhost) so that the credential never travels in clear text. */
export function isAllowedTokenURL(text: string): boolean {
  try {
    const url = new URL(text);
    return url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
  } catch {
    return false;
  }
}

/** Asks the token URL for a call token for `to`. Throws a `DemoTokenError`. */
async function fetchDemoToken(to: string, url: string): Promise<string> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${DEMO_CREDENTIAL}` },
      body: JSON.stringify({ to }),
      credentials: 'omit',
    });
  } catch (e) {
    throw new DemoTokenError('token_network_error', String(e), 'The token URL could not be reached',
      'Check the URL and your connection. If the browser console says "blocked by CORS policy", the token server does not allow this page\'s origin yet.');
  }
  const body = (await response.json().catch(() => ({}))) as DemoBackendAnswer;
  if (response.ok && typeof body.callToken === 'string') return body.callToken;

  const message = String(body.error?.message ?? body.message ?? '');
  const status = response.status;
  if (status === 401 || status === 403) {
    throw new DemoTokenError(`demo_http_${status}`, message, 'The token server rejected the credential',
      `The demo credential was not accepted (HTTP ${status}). Paste a call token instead (Settings), or use a token URL that accepts it.`);
  }
  throw new DemoTokenError(`demo_http_${status}`, message, 'The token request failed', `HTTP ${status}${message ? `: ${message}` : ''}`);
}

/** The call token for the chosen source, or undefined after showing a message. */
export async function obtainToken(): Promise<string | undefined> {
  if (state.tokenMode === 'number') {
    const to = els.number.value.replace(/[\s\-().]/g, '').replace(/^\+/, '');
    els.number.setAttribute('aria-invalid', 'false');
    if (!/^\d{4,15}$/.test(to)) {
      els.number.setAttribute('aria-invalid', 'true');
      showNotice('error', 'Enter a valid number', 'Use 4 to 15 digits, without +, for example 4915112345678.', { code: 'invalid_number' });
      log('warn', 'Number rejected: expected 4-15 digits');
      els.number.focus();
      return undefined;
    }
    const configuredURL = els.tokenUrl.value.trim();
    const useDemoProxy = import.meta.env.DEV && configuredURL === DEMO_BACKEND_TOKEN_URL;
    const url = useDemoProxy ? DEFAULT_TOKEN_URL : configuredURL || DEFAULT_TOKEN_URL;
    if (!isAllowedTokenURL(url)) {
      const detail = import.meta.env.DEV
        ? 'Clear the custom token URL in Settings to use the demo server.'
        : 'Enter your backend’s HTTPS token URL in Settings or switch to Token and paste a call token.';
      showNotice('error', 'The token URL is missing or invalid', detail, { code: 'invalid_token_url' });
      log('warn', 'Token URL missing or invalid');
      return undefined;
    }
    try {
      setStatus('connecting', 'Requesting a token...');
      const token = await fetchDemoToken(to, url);
      log('info', 'Got a call token from the token URL');
      return token;
    } catch (e) {
      setStatus('idle');
      reportError('Token request', e);
      return undefined;
    }
  }

  const raw = els.token.value;
  const token = sanitiseToken(raw);
  if (!token) {
    showNotice('error', 'Paste a call token first', 'One token is valid for one call. Your backend issues it.', { code: 'call_token_required' });
    els.token.focus();
    return undefined;
  }
  if (token !== raw.trim()) log('info', 'Cleaned the pasted token (trimmed, unquoted, removed "Bearer " or a JSON wrapper)');
  if (token.split('.').length !== 3) {
    showNotice('error', 'This is not a call token', TOKEN_HINT, { code: 'invalid_token' });
    log('warn', 'The pasted value is not a JWT');
    return undefined;
  }
  return token;
}
