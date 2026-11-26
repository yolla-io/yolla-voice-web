//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

export { VoiceClient, type VoiceClientConfiguration, type ConnectOptions } from './voice-client';
export { Call } from './call';
export { VoiceError, type VoiceErrorCode } from './error';
export { resetDeviceIdentity, type KeyValueStorage } from './device-identity';
export type {
  AudioDevice, CallDelegate, CallEndReason, CallerID, CallQualityWarning, CallState, CallStats,
} from './types';
export { SDK_VERSION } from './version';
