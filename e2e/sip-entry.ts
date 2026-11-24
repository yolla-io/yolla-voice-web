// Node-side SIP codec for the mock gateway (built into e2e/.build/sip-codec.mjs): the SDK's own parser and serializer.
export { parseSIP, serializeSIP } from '../src/sip/parser';
export { SIPRequest, SIPResponse, isRequest } from '../src/sip/message/message';
export { SIPHeaders } from '../src/sip/message/headers';
