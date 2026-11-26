//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

// Internal SIP layer: not exported from the package entry point.
export { SIPUserAgent, type SIPUserAgentEvent, type SIPUserAgentOptions, type SIPTransportState } from './core/user-agent';
export { SIPCallSession, type SIPCallEvent, type SIPCallState, type SIPEndReason, type SIPCallSessionDelegate } from './core/call-session';
export { type SIPConfiguration, makeConfiguration } from './core/configuration';
export { type SIPRegistrationState } from './core/registration';
export { SIPError } from './error';
export { type Clock, SystemClock } from '../common/clock';
export { type Logger, type LogLevel, NoopLogger } from './logger';
export { WebSocketTransport } from './transport/websocket-transport';
export type { SIPTransport, SIPTransportEvent } from './transport/transport';
export { SIPReason, SIPRequest, SIPResponse } from './message/message';
export { NameAddr, SIPURI } from './message/uri';
