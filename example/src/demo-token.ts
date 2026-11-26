import { DemoTokenError } from './messages';

interface DemoBackendAnswer {
  callToken?: unknown;
  message?: unknown;
  error?: { code?: unknown; message?: unknown };
}

/**
 * Asks the token URL for a call token for `to`, authorised by `credential` (the demo backend's bearer, typed in by the user;
 * it is never stored or logged). Throws a `DemoTokenError`.
 */
export async function fetchDemoToken(to: string, url: string, credential: string): Promise<string> {
  if (credential === '') {
    throw new DemoTokenError('demo_credential_required', 'no credential', 'Enter the token server credential',
      'Paste the bearer credential of the token server into the Credential field. It is kept only in this page until you reload it.');
  }
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${credential}` },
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
      `The credential was not accepted (HTTP ${status}). Check it, paste a call token instead (Settings), or use a token URL that accepts it.`);
  }
  throw new DemoTokenError(`demo_http_${status}`, message, 'The token request failed', `HTTP ${status}${message ? `: ${message}` : ''}`);
}
