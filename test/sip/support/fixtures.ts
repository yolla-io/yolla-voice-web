/** Raw messages shared by the parser tests (taken from the iOS test suite). */
export const inviteFixture =
  'INVITE sip:+4915112345678@sip.example.com SIP/2.0\r\n' +
  'Via: SIP/2.0/WSS 3k9x1.invalid;branch=z9hG4bK7a8f1c\r\n' +
  'Max-Forwards: 70\r\n' +
  'To: <sip:+4915112345678@sip.example.com>\r\n' +
  'From: "Anonymous" <sip:anonymous@anonymous.invalid>;tag=9fxced76sl\r\n' +
  'Call-ID: a84b4c76e66710@3k9x1.invalid\r\n' +
  'CSeq: 1 INVITE\r\n' +
  'Contact: <sip:user-12345@3k9x1.invalid;transport=ws>\r\n' +
  'Authorization: Bearer eyJhbGciOiJIUzI1NiIs.abc.def\r\n' +
  'Content-Type: application/sdp\r\n' +
  'Content-Length: 29\r\n' +
  '\r\n' +
  'v=0\r\n' +
  'o=- 1 2 IN IP4 0.0.0.0\r\n';

export const compactResponseFixture =
  'SIP/2.0 180 Ringing\r\n' +
  'v: SIP/2.0/WSS 3k9x1.invalid;branch=z9hG4bK7a8f1c;received=1.2.3.4,\r\n' +
  ' SIP/2.0/UDP 10.0.0.1;branch=z9hG4bKzz\r\n' +
  'f: "Anonymous" <sip:anonymous@anonymous.invalid>;tag=9fxced76sl\r\n' +
  't: <sip:+4915112345678@sip.example.com>;tag=srv1\r\n' +
  'i: a84b4c76e66710@3k9x1.invalid\r\n' +
  'CSeq: 1 INVITE\r\n' +
  'm: <sip:gw@10.0.0.1:5060;transport=udp>\r\n' +
  'Record-Route: <sip:proxy.example.com;lr>\r\n' +
  'l: 0\r\n' +
  '\r\n';
