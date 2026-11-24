import { type SIPMethod, SIPRequest, SIPResponse } from '../../../src/sip/message/message';
import { SIPURI } from '../../../src/sip/message/uri';

export const instance = '3k9x1.invalid';
export const domain = 'sip.example.com';

export const via = (branch: string): string => `SIP/2.0/WSS ${instance};branch=${branch}`;

export function invite(
  o: { branch?: string; callID?: string; cseq?: number; fromTag?: string; to?: string; sdp?: string } = {},
): SIPRequest {
  const to = o.to ?? '+4915112345678';
  const r = new SIPRequest('INVITE', new SIPURI({ user: to, host: domain }));
  r.headers.add('Via', via(o.branch ?? 'z9hG4bKinv1'));
  r.headers.add('Max-Forwards', '70');
  r.headers.add('To', `<sip:${to}@${domain}>`);
  r.headers.add('From', `<sip:alice@${domain}>;tag=${o.fromTag ?? 'ftag'}`);
  r.headers.add('Call-ID', o.callID ?? `call1@${instance}`);
  r.headers.add('CSeq', `${o.cseq ?? 1} INVITE`);
  r.headers.add('Contact', `<sip:alice@${instance};transport=ws>`);
  r.setBody(o.sdp ?? 'v=0\r\n', 'application/sdp');
  return r;
}

export function register(o: { branch?: string; callID?: string; cseq?: number; expires?: number } = {}): SIPRequest {
  const expires = o.expires ?? 600;
  const r = new SIPRequest('REGISTER', new SIPURI({ host: domain }));
  r.headers.add('Via', via(o.branch ?? 'z9hG4bKreg1'));
  r.headers.add('Max-Forwards', '70');
  r.headers.add('To', `<sip:alice@${domain}>`);
  r.headers.add('From', `<sip:alice@${domain}>;tag=rtag`);
  r.headers.add('Call-ID', o.callID ?? `reg1@${instance}`);
  r.headers.add('CSeq', `${o.cseq ?? 1} REGISTER`);
  r.headers.add('Contact', `<sip:alice@${instance};transport=ws>;expires=${expires}`);
  r.headers.add('Expires', String(expires));
  return r;
}

/** Response from the server to `request`, with optional remote tag, Contact, Record-Route and SDP. */
export function response(
  status: number,
  request: SIPRequest,
  o: {
    toTag?: string | null;
    contact?: string | null;
    recordRoute?: string;
    sdp?: string;
    extra?: Array<[string, string]>;
  } = {},
): SIPResponse {
  const toTag = o.toTag === undefined ? 'srvtag' : o.toTag;
  const contact = o.contact === undefined ? '<sip:gw@10.0.0.1:5060>' : o.contact;
  const r = SIPResponse.to(request, status, { toTag: toTag ?? undefined });
  if (o.recordRoute !== undefined) r.headers.add('Record-Route', o.recordRoute);
  if (contact !== null && status < 400) r.headers.add('Contact', contact);
  for (const [n, v] of o.extra ?? []) r.headers.add(n, v);
  if (o.sdp !== undefined) r.setBody(o.sdp, 'application/sdp');
  return r;
}

/** In-dialog request from the server side (BYE, re-INVITE, INFO, OPTIONS) built from the UA's INVITE and the dialog tags. */
export function inDialogRequest(
  method: SIPMethod,
  inviteRequest: SIPRequest,
  o: { remoteTag?: string; cseq?: number; branch?: string; sdp?: string; extra?: Array<[string, string]> } = {},
): SIPRequest {
  const contact = inviteRequest.contacts[0]!.uri;
  const r = new SIPRequest(method, contact.clone());
  r.headers.add('Via', `SIP/2.0/UDP 10.0.0.1:5060;branch=${o.branch ?? 'z9hG4bKsrv1'}`);
  r.headers.add('Max-Forwards', '70');
  r.headers.add('To', inviteRequest.headers.get('From')!);
  const from = inviteRequest.to!;
  from.tag = o.remoteTag ?? 'srvtag';
  r.headers.add('From', from.toString());
  r.headers.add('Call-ID', inviteRequest.callID!);
  r.headers.add('CSeq', `${o.cseq ?? 1} ${method}`);
  r.headers.add('Contact', '<sip:gw@10.0.0.1:5060>');
  for (const [n, v] of o.extra ?? []) r.headers.add(n, v);
  if (o.sdp !== undefined) r.setBody(o.sdp, 'application/sdp');
  return r;
}
