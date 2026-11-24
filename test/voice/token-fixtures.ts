/** Call tokens for tests: `header.payload.sig`, base64url without padding. */
function base64URL(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64').replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

/** A token carrying exactly these claims (keys sorted, as the iOS helper does). */
export function tokenWith(claims: Record<string, unknown>): string {
  const sorted = Object.fromEntries(Object.entries(claims).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return [base64URL('{"alg":"ES256","typ":"JWT"}'), base64URL(JSON.stringify(sorted)), 'c2ln'].join('.');
}

/** `null` for `to`/`cli` omits the claim. */
export function callToken(
  o: { jti?: string; to?: string | null; cli?: string | null; sub?: string } = {},
): string {
  const claims: Record<string, unknown> = { jti: o.jti ?? 'call_01J9ZK3V6H2M8Q4R5S6T7U8V9W', sub: o.sub ?? 'acc_8f3k2x1' };
  const to = o.to === undefined ? '4915112345678' : o.to;
  const cli = o.cli === undefined ? 'anonymous' : o.cli;
  if (to !== null) claims['to'] = to;
  if (cli !== null) claims['cli'] = cli;
  return tokenWith(claims);
}
