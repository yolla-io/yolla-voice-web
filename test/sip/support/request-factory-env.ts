import { makeConfiguration } from '../../../src/sip/core/configuration';
import { RequestFactory } from '../../../src/sip/core/request-factory';
import { FixedRandom } from './fixed-random';

/** The factory used by the iOS RequestSender/Registration tests (`RequestFactoryTests.makeFactory`). */
export function makeFactory(): RequestFactory {
  const config = makeConfiguration({
    wssURL: 'wss://sip.example.com/sip',
    domain: 'sip.example.com',
    user: 'alice',
    displayName: 'Alice',
    bearerToken: 'jwt',
    userAgent: 'YollaVoice-iOS/0.1.0',
  });
  return new RequestFactory(config, 'abc123.invalid', '00000000-0000-0000-0000-000000000001', new FixedRandom());
}
