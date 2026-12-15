import type { StructuredAgentSessionAdapter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { CodexRealtimeVoice } from '../realtime/codex-realtime-voice'
import { prepareCodexRewind, rewindCodexSession } from '../threads/codex-structured-rewind'
import { requireLiveCodexSession, type CodexSession } from './codex-structured-session-state'
import { recoverCodexRewindAtStart } from './codex-structured-start-verdict'

type Adapter = Required<
  Pick<
    StructuredAgentSessionAdapter,
    'rewindSupport' | 'prepareRewind' | 'rewind' | 'recoverRewind' | 'startVoiceConversation'
  >
>

/** Rewind undoes turns but keeps the thread, so Voice mode forgets what it heard there, ends a
 *  call that heard it, and refuses new calls until Codex has settled the revert. */
export function codexRewindsForgettingVoice(
  sessions: Map<string, CodexSession>,
  voice: Pick<CodexRealtimeVoice, 'forget' | 'start'>,
  timeoutMs: () => number | undefined
): {
  support: Adapter['rewindSupport']
  prepare: Adapter['prepareRewind']
  rewind: Adapter['rewind']
  recover: Adapter['recoverRewind']
  startVoice: Adapter['startVoiceConversation']
} {
  const rewinding = new Map<string, number>()
  // Indeterminate revert/recovery failures keep voice refused until a definitive recovery or child exit.
  const uncertain = new Map<string, CodexSession>()
  const forget = ({ sessionId, threadId }: { sessionId: string; threadId?: string }) =>
    voice.forget(sessionId, threadId ?? sessions.get(sessionId)?.threadId)
  const holdUncertain = (sessionId: string) => {
    const session = sessions.get(sessionId)
    if (session && !session.ended && !session.connection.closed) {
      uncertain.set(sessionId, session)
    }
  }
  const holding = async <T extends { ok: true } | { ok: false; reason: string }>(
    input: { sessionId: string; threadId?: string },
    run: () => Promise<T>
  ): Promise<T> => {
    rewinding.set(input.sessionId, (rewinding.get(input.sessionId) ?? 0) + 1)
    try {
      forget(input)
      const outcome = await run()
      // Only an applied revert or recovery's "unapplied" settles the thread; preflight refusals
      // say nothing about an earlier revert that is still unknown.
      if (outcome.ok || outcome.reason === 'provider-refused') {
        uncertain.delete(input.sessionId)
      } else if (outcome.reason === 'outcome-unknown') {
        holdUncertain(input.sessionId)
      }
      return outcome
    } catch (error) {
      holdUncertain(input.sessionId)
      throw error
    } finally {
      const left = (rewinding.get(input.sessionId) ?? 1) - 1
      if (left > 0) {
        rewinding.set(input.sessionId, left)
      } else {
        rewinding.delete(input.sessionId)
      }
    }
  }
  return {
    support: (id) =>
      sessions.get(id)?.historyMode === 'legacy'
        ? { supported: false, reason: 'history-not-paginated' }
        : { supported: true },
    // A refused preflight changes nothing, so the call and what it heard stay.
    prepare: async (input) => {
      const admission = await prepareCodexRewind(
        requireLiveCodexSession(sessions, input.sessionId),
        input,
        timeoutMs()
      )
      if (admission.ok) {
        forget(input)
      }
      return admission
    },
    rewind: (input) =>
      holding(input, () =>
        rewindCodexSession(requireLiveCodexSession(sessions, input.sessionId), input, timeoutMs())
      ),
    recover: (input) =>
      holding(input, () => recoverCodexRewindAtStart(sessions, input, timeoutMs())),
    startVoice: (input) => {
      const live = sessions.get(input.sessionId)
      const held = uncertain.get(input.sessionId)
      if (held && (held.ended || held.connection.closed || live !== held)) {
        uncertain.delete(input.sessionId)
      }
      if (rewinding.has(input.sessionId) || uncertain.has(input.sessionId)) {
        input.emit({ type: 'refused', reason: 'busy' })
        return { stop: () => {} }
      }
      return voice.start(live, input)
    }
  }
}
