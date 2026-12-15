// Host cancellation and queued-card withdrawal helpers for Gemini Live delegations.

import { randomUUID } from 'node:crypto'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import type { GeminiLiveDelegationHost } from './gemini-live-context'

export function cancelDelegatedRunningTurn(
  host: GeminiLiveDelegationHost,
  sessionId: string,
  callerKey: string,
  turnId: string
): void {
  const record = host.deps.store.getConversation(sessionId)
  if (!record) {
    return
  }
  void host
    .cancel(
      { callerKey },
      {
        envelope: {
          sessionId,
          clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
          payloadFingerprint: structuredAgentSessionPayloadFingerprint({
            method: 'agentSession.cancel',
            sessionId,
            fields: { turnId }
          }),
          expectedRuntimeFence: record.currentFence
        },
        turnId
      }
    )
    .catch(() => undefined)
}

export function withdrawDelegatedQueuedMessage(
  host: GeminiLiveDelegationHost,
  sessionId: string,
  callerKey: string,
  messageId: string
): void {
  const record = host.deps.store.getConversation(sessionId)
  if (!record) {
    return
  }
  void host
    .queuedMessageDelete(
      { callerKey },
      {
        envelope: {
          sessionId,
          clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
          payloadFingerprint: structuredAgentSessionPayloadFingerprint({
            method: 'agentSession.queuedMessageDelete',
            sessionId,
            fields: { messageId }
          }),
          expectedRuntimeFence: record.currentFence
        },
        messageId
      }
    )
    .catch(() => undefined)
}
