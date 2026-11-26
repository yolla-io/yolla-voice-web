//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

import type { EventStream } from '../../common/event-stream';

export type SIPTransportEvent =
  | { type: 'connected' }
  | { type: 'received'; data: string }
  | { type: 'disconnected'; error?: unknown }
  | { type: 'reconnecting'; attempt: number };

/** One SIP message per frame. `events` is a single-consumer stream. */
export interface SIPTransport {
  readonly events: EventStream<SIPTransportEvent>;
  connect(): Promise<void>;
  send(data: string): Promise<void>;
  disconnect(): Promise<void>;
}
