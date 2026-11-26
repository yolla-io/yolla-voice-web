//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

import type { NameAddr } from './message/uri';
import type { SIPHeaders } from './message/headers';

type SIPErrorKind =
  | 'transport'
  | 'timeout'
  | 'parse'
  | 'unauthorized'
  | 'rejected'
  | 'redirected'
  | 'invalidState'
  | 'cancelled';

interface SIPErrorDetails {
  underlying?: unknown;
  status?: number;
  reason?: string;
  headers?: SIPHeaders;
  contacts?: NameAddr[];
}

/** Every failure of the SIP layer. `kind` is the discriminator, mirroring the iOS `SIPError` cases. */
export class SIPError extends Error {
  readonly kind: SIPErrorKind;
  readonly details: SIPErrorDetails;

  constructor(kind: SIPErrorKind, message: string, details: SIPErrorDetails = {}) {
    super(message);
    this.name = 'SIPError';
    this.kind = kind;
    this.details = details;
  }

  static transport(underlying?: unknown): SIPError {
    return new SIPError('transport', 'transport failure', { underlying });
  }
  static timeout(): SIPError {
    return new SIPError('timeout', 'timeout');
  }
  static parse(message: string): SIPError {
    return new SIPError('parse', message);
  }
  static unauthorized(): SIPError {
    return new SIPError('unauthorized', 'unauthorized');
  }
  static rejected(status: number, reason: string, headers: SIPHeaders): SIPError {
    return new SIPError('rejected', `${status} ${reason}`, { status, reason, headers });
  }
  static redirected(contacts: NameAddr[]): SIPError {
    return new SIPError('redirected', 'redirected', { contacts });
  }
  static invalidState(message: string): SIPError {
    return new SIPError('invalidState', message);
  }
  static cancelled(): SIPError {
    return new SIPError('cancelled', 'cancelled');
  }

  /** Final SIP status of a rejection, `undefined` for other kinds. */
  get status(): number | undefined {
    return this.kind === 'rejected' ? this.details.status : undefined;
  }
}
