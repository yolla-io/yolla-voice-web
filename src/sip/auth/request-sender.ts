//
// Copyright (c) 2026 Yolla Calls International OÜ. All rights reserved.
// Author: Yuriy Korolik
//
// This file is part of the Yolla Voice SDK, proprietary software of Yolla Calls International OÜ.
// It may be used, copied, modified or distributed only under a commercial license
// agreement with Yolla Calls International OÜ. See the LICENSE file in the repository root.
//

import { SIPError } from '../error';
import { Method, type SIPRequest, type SIPResponse } from '../message/message';
import type { SIPProvisionalHandler, TransactionLayer } from '../transaction/transaction-layer';

interface SIPSendResult {
  request: SIPRequest;
  response: SIPResponse;
}

/**
 * Sends requests through the transaction layer with `Authorization: Bearer <token>`. The token is constant for the life
 * of the user agent: a `401`/`407` is final, there is nothing to refresh and no second attempt. CANCEL and ACK carry no
 * credentials (they belong to a transaction that was authorized already).
 */
export class RequestSender {
  constructor(
    private readonly transactions: TransactionLayer,
    private readonly bearerToken: string,
  ) {}

  /** `onSend` is called with the request actually handed to the transaction layer. */
  async send(
    request: SIPRequest,
    provisional?: SIPProvisionalHandler,
    onSend?: (request: SIPRequest) => Promise<void> | void,
  ): Promise<SIPSendResult> {
    const current = request.clone();
    const bare = current.method === Method.CANCEL || current.method === Method.ACK;
    if (!bare) current.headers.set('Authorization', `Bearer ${this.bearerToken}`);
    await onSend?.(current);
    const response = await this.transactions.send(current, provisional);
    if (!bare && (response.statusCode === 401 || response.statusCode === 407)) throw SIPError.unauthorized();
    return { request: current, response };
  }
}
