// Asynchronous NON_BLOCKING delegation from Gemini Live to the current chat's own agent.
// Reuses Orca's structured send, turn correlation, approval UI, and cancellation APIs.

import { randomUUID } from 'node:crypto'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { createStructuredAgentSessionOperationId } from '../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { agentSessionSendBodyFingerprint } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { AgentSessionGeminiLiveDelegationStatus } from '../../../../shared/agent-session/gemini-live-voice'
import { sendAgentTurn } from '../../../runtime/orchestration/turn-delivery/send-agent-turn'
import {
  observeStructuredSend,
  structuredSendEvidenceChanged
} from '../../agent-session-wire/delivery/structured-agent-session-send-observation'
import { stopCancelledDelegation } from './gemini-live-delegation-cancel'
import {
  inspectDelegatedTurn,
  type GeminiLiveDelegationOutcome
} from './gemini-live-delegation-verdict'

export type { GeminiLiveDelegationOutcome }

const DELEGATION_TIMEOUT_MS = 10 * 60_000
const POLL_DEBOUNCE_MS = 120

import type { GeminiLiveDelegationHost } from './gemini-live-context'
export type { GeminiLiveDelegationHost }

type ActiveDelegation = {
  toolCallId: string
  controller: AbortController
  cancelled: boolean
  admitted: { messageId: string; queued: boolean } | null
  runningTurnId: string | null
  lastBlocked: 'permission' | 'question' | null
}

export class GeminiLiveDelegationManager {
  private readonly seenToolCallIds = new Set<string>()
  private readonly active = new Map<string, ActiveDelegation>()
  private disposed = false

  constructor(
    private readonly host: GeminiLiveDelegationHost,
    private readonly sessionId: string,
    private readonly onStatus: (
      toolCallId: string,
      status: AgentSessionGeminiLiveDelegationStatus,
      summary?: string
    ) => void
  ) {}

  private callerKey(): string {
    return `voice:gemini-live:${this.sessionId}`
  }

  /** Submits one NON_BLOCKING delegation and resolves only when that exact turn settles. */
  async run(toolCallId: string, instruction: string): Promise<GeminiLiveDelegationOutcome | null> {
    if (this.disposed) {
      return null
    }
    const cleanInstruction = instruction.trim()
    if (!cleanInstruction) {
      return { status: 'refused', summary: 'Delegation instruction was empty.' }
    }
    // Ignore replays. A second response to the same ID could settle a still-running call.
    if (this.seenToolCallIds.has(toolCallId)) {
      return null
    }
    this.seenToolCallIds.add(toolCallId)
    const record = this.host.deps.store.getConversation(this.sessionId)
    if (!record) {
      return { status: 'refused', summary: 'This chat session is no longer available.' }
    }
    const entry: ActiveDelegation = {
      toolCallId,
      controller: new AbortController(),
      cancelled: false,
      admitted: null,
      runningTurnId: null,
      lastBlocked: null
    }
    this.active.set(toolCallId, entry)
    this.onStatus(toolCallId, 'started')

    try {
      const operationId = createStructuredAgentSessionOperationId(randomUUID)
      const body: AgentJournalMessageItem = {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: cleanInstruction }]
      }
      const fingerprint = agentSessionSendBodyFingerprint(this.sessionId, body)
      const outcome = await sendAgentTurn({
        kind: 'structured-session',
        host: this.host,
        sessionId: this.sessionId,
        callerKey: this.callerKey(),
        admissionOnly: true,
        turn: {
          body,
          operationId,
          expectedRuntimeFence: record.currentFence,
          delivery: 'queue',
          personsMessage: true
        }
      })
      if (outcome.kind === 'refused') {
        if (this.disposed || entry.cancelled) {
          return null
        }
        const summary = 'The chat agent refused the delegated request.'
        this.onStatus(toolCallId, 'failed', summary)
        return { status: 'refused', summary }
      }
      entry.admitted =
        outcome.kind === 'queued'
          ? { messageId: outcome.queued.messageId, queued: true }
          : { messageId: outcome.clientMessageId, queued: false }
      if (entry.cancelled) {
        // Cancelled during admission: keep watching only until what was admitted is stopped.
        this.stopCancelled(entry)
      } else if (this.disposed) {
        return null
      }
      const result = await this.waitForExactTurn(entry, outcome.clientMessageId, fingerprint)
      if (this.disposed || entry.cancelled || !result) {
        return null
      }
      const nextStatus =
        result.status === 'completed'
          ? 'completed'
          : result.status === 'cancelled'
            ? 'cancelled'
            : 'failed'
      this.onStatus(toolCallId, nextStatus, result.summary)
      return result
    } catch {
      if (this.disposed || entry.cancelled) {
        return null
      }
      const summary = 'Delegation failed. See the chat for details.'
      this.onStatus(toolCallId, 'failed', summary)
      return { status: 'failed', summary }
    } finally {
      this.active.delete(toolCallId)
    }
  }

  cancel(toolCallId: string): void {
    const entry = this.active.get(toolCallId)
    if (!entry || entry.cancelled) {
      return
    }
    entry.cancelled = true
    this.onStatus(toolCallId, 'cancelled')
    this.stopCancelled(entry)
  }

  private stopCancelled(entry: ActiveDelegation): void {
    stopCancelledDelegation(this.host, this.sessionId, this.callerKey(), entry)
  }

  cancelAllActive(): void {
    for (const toolCallId of this.active.keys()) {
      this.cancel(toolCallId)
    }
  }

  /** Disconnect/hang-up stops watching immediately without cancelling work already running;
   *  a cancelled delegation keeps watching until the turn it admitted is stopped. */
  dispose(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    for (const entry of this.active.values()) {
      if (!entry.cancelled) {
        entry.controller.abort()
      }
    }
    this.active.clear()
  }

  private async waitForExactTurn(
    entry: ActiveDelegation,
    clientMessageId: string,
    fingerprint: string
  ): Promise<GeminiLiveDelegationOutcome | null> {
    const { signal } = entry.controller
    let epoch: string | null = null
    let wake = (): void => {}
    let changes = 0
    let ended = false
    let debounceTimer: ReturnType<typeof setTimeout> | null = null
    const bumpNow = (): void => {
      changes += 1
      wake()
    }
    const bumpDebounced = (): void => {
      if (debounceTimer === null) {
        debounceTimer = setTimeout(() => {
          debounceTimer = null
          bumpNow()
        }, POLL_DEBOUNCE_MS)
      }
    }
    const deadlineTimer = setTimeout(() => entry.controller.abort(), DELEGATION_TIMEOUT_MS)
    const stopCompletions = this.host.subscribeTurnCompletions({
      id: `gemini-live-delegation:${randomUUID()}`,
      sessionId: this.sessionId,
      includePrompts: true,
      emit: (event) => {
        if (event.type === 'end') {
          ended = true
          bumpNow()
        } else if (
          (event.type === 'completion' && event.completion.sessionId === this.sessionId) ||
          (event.type === 'prompt' && event.prompt.sessionId === this.sessionId)
        ) {
          bumpNow()
        }
      }
    })
    let seeded = false
    const stopJournal = this.host.observeConversationPublications(this.sessionId, {
      next: (hint) => {
        if (hint.kind === 'end') {
          ended = true
          bumpNow()
        } else if (seeded && (epoch === null || structuredSendEvidenceChanged(hint, epoch))) {
          bumpDebounced()
        }
        seeded = true
      },
      error: bumpNow
    })
    const onAbort = (): void => bumpNow()
    signal.addEventListener('abort', onAbort, { once: true })

    try {
      for (;;) {
        if (signal.aborted) {
          return entry.cancelled || this.disposed
            ? null
            : { status: 'unavailable', summary: 'The delegated task timed out before finishing.' }
        }
        const before = changes
        const observed = await observeStructuredSend(
          this.host,
          { sessionId: this.sessionId, clientMessageId },
          { throughAnchoredTurns: true, withoutToolOutput: true, sendTurnEvidence: true },
          { signal }
        )
        if (signal.aborted) {
          return null
        }
        epoch ??= observed.journal.cursor.epoch
        if (observed.journal.cursor.epoch !== epoch) {
          return {
            status: 'unavailable',
            summary: 'The chat context changed before the task finished.'
          }
        }
        const inspected = await inspectDelegatedTurn(observed, clientMessageId, fingerprint)
        if (inspected.kind === 'done') {
          return inspected.outcome
        }
        entry.runningTurnId = inspected.runningTurnId
        if (entry.cancelled) {
          if (inspected.runningTurnId) {
            this.stopCancelled(entry)
            return null
          }
        } else if (inspected.blockedOn && entry.lastBlocked !== inspected.blockedOn) {
          entry.lastBlocked = inspected.blockedOn
          this.onStatus(
            entry.toolCallId,
            inspected.blockedOn === 'permission' ? 'awaiting-approval' : 'awaiting-answer'
          )
        }
        if (ended) {
          return {
            status: 'unavailable',
            summary: 'The chat host stopped before the task finished.'
          }
        }
        if (changes === before) {
          await new Promise<void>((resolve) => {
            wake = resolve
          })
          wake = () => {}
        }
      }
    } finally {
      clearTimeout(deadlineTimer)
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer)
      }
      signal.removeEventListener('abort', onAbort)
      stopJournal()
      stopCompletions()
    }
  }
}
