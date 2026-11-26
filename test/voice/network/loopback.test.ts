import { describe, expect, it } from 'vitest';
import { isSecureWebSocketURL } from '../../../src/voice/network/requests';

describe('no clear-text exception', () => {
  it('the gateway URL must be wss: ws is refused everywhere, localhost included', () => {
    expect(isSecureWebSocketURL('wss://gw.example.com/sip')).toBe(true);
    expect(isSecureWebSocketURL('ws://localhost:5173/sip')).toBe(false);
    expect(isSecureWebSocketURL('ws://127.0.0.1:5173/sip')).toBe(false);
    expect(isSecureWebSocketURL('ws://gw.example.com/sip')).toBe(false);
    expect(isSecureWebSocketURL('wss://user:pw@gw.example.com/sip')).toBe(false);
    expect(isSecureWebSocketURL('http://localhost/sip')).toBe(false);
  });
});
