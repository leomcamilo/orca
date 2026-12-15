// Host cancellation and queued-card withdrawal helpers for Gemini Live delegations.

import { randomUUID } from 'node:crypto'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import type { GeminiLiveDelegationHost } from './gemini-live-context'

function cancelDelegatedRunningTurn(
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

/** Resolves true only when the card was deleted; a handed-off card has become a turn. */
async function withdrawDelegatedQueuedMessage(
  host: GeminiLiveDelegationHost,
  sessionId: string,
  callerKey: string,
  messageId: string
): Promise<boolean> {
  const record = host.deps.store.getConversation(sessionId)
  if (!record) {
    return true
  }
  const result = await host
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
    .catch(() => null)
  return result?.ok === true && result.value.deleted
}

/** Stops what a cancelled delegation admitted: its running turn, or its still-queued card. A
 *  direct send or a card already handed off keeps the watcher alive to cancel the turn once it
 *  starts; the watcher is released once nothing of the delegation can still start. */
export function stopCancelledDelegation(
  host: GeminiLiveDelegationHost,
  sessionId: string,
  callerKey: string,
  entry: {
    runningTurnId: string | null
    admitted: { messageId: string; queued: boolean } | null
    controller: AbortController
  }
): void {
  if (entry.runningTurnId) {
    cancelDelegatedRunningTurn(host, sessionId, callerKey, entry.runningTurnId)
    entry.controller.abort()
    return
  }
  if (!entry.admitted?.queued) {
    return
  }
  void withdrawDelegatedQueuedMessage(host, sessionId, callerKey, entry.admitted.messageId).then(
    (deleted) => {
      if (deleted) {
        entry.controller.abort()
      }
    }
  )
}
