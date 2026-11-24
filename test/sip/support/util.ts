import { SIPRequest, type SIPMessage } from '../../../src/sip/message/message';
import type { FakeTransport } from './fake-transport';

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export function asRequest(m: SIPMessage | undefined): SIPRequest {
  if (!(m instanceof SIPRequest)) throw new Error('expected a request');
  return m;
}

/** True when more than `count` messages show up within `ms` of real time (the iOS `try? waitForSent(count+1, timeout)` idiom). */
export async function sentMoreThan(transport: FakeTransport, count: number, ms = 100): Promise<boolean> {
  await sleep(ms);
  return transport.sent.length > count;
}

export const methodsSent = (transport: FakeTransport): string[] => transport.sentRequests.map((r) => r.method);
