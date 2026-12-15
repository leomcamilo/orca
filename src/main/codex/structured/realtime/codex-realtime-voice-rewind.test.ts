import { expect, it } from 'vitest'
import type { AgentSessionVoiceEvent } from '../../../../shared/agent-session/agent-session-voice-conversation'
import { codexProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { THREAD_ID, acquired, fakeCodex } from './codex-realtime-voice-rewind.test-fixture'

async function settle(): Promise<void> {
  for (let round = 0; round < 10; round += 1) {
    await Promise.resolve()
  }
}

const KEPT = [
  { role: 'user', text: 'Plan the cache' },
  { role: 'assistant', text: 'Use LRU.' }
]

async function heardCall(
  revert: Promise<unknown> = Promise.resolve({ thread: { id: THREAD_ID } })
) {
  const codex = fakeCodex({
    'thread/timeline/list': () => {
      throw new Error('thread/timeline/list is not supported yet')
    },
    'thread/turns/list': () => ({
      data: [
        {
          id: 'kept',
          startedAt: 1,
          items: [
            { type: 'userMessage', id: 'u1', content: [{ type: 'text', text: 'Plan the cache' }] },
            { type: 'agentMessage', id: 'a1', text: 'Use LRU.', phase: 'final_answer' }
          ]
        }
      ]
    }),
    'thread/read': () => ({ thread: { id: THREAD_ID, status: { type: 'idle' } } }),
    'thread/revert': () => revert
  })
  const adapter = await acquired(codex)
  const connection = codex.connections.at(-1)
  const notify = (method: string, params: Record<string, unknown>) =>
    connection?.handlers.onNotification?.(method, { threadId: THREAD_ID, ...params })
  const call = () => {
    const events: AgentSessionVoiceEvent[] = []
    const handle = adapter.startVoiceConversation({
      sessionId: 'session-1',
      offerSdp: 'v=0 offer',
      emit: (event) => events.push(event)
    })
    return { events, handle }
  }
  const starts = () =>
    connection?.calls.filter((request) => request.method === 'thread/realtime/start') ?? []
  const live = call()
  await settle()
  notify('thread/realtime/sdp', { sdp: 'v=0 answer' })
  notify('thread/realtime/item/completed', {
    item: { type: 'transcriptSegment', id: 's1', role: 'user', text: 'Drop the cache entirely' }
  })
  return { adapter, codex, connection, notify, call, starts, live }
}

it('refuses a voice call until the rewind settles, then starts without the undone speech', async () => {
  let reverted: (value: unknown) => void = () => {}
  const { adapter, notify, call, starts, live } = await heardCall(
    new Promise((resolve) => (reverted = resolve))
  )

  const rewound = adapter.rewind({ sessionId: 'session-1', fence: 7, beforeTurnId: 'undone' })
  await settle()
  expect(live.events.at(-1)).toEqual({ type: 'ended', reason: 'requested' })
  notify('thread/realtime/closed', { reason: 'requested' })

  const during = call()
  await settle()
  expect(during.events).toEqual([{ type: 'refused', reason: 'busy' }])
  expect(starts()).toHaveLength(1)

  reverted({ thread: { id: THREAD_ID } })
  await expect(rewound).resolves.toEqual({ ok: true })
  const next = call()
  await settle()
  expect(next.events).toEqual([])
  expect(starts()).toHaveLength(2)
  expect(starts().at(-1)?.params?.initialItems).toEqual(KEPT)
})

it('keeps the call and what it heard when Codex refuses to prepare the rewind', async () => {
  const { adapter, connection, notify, call, starts, live } = await heardCall()

  await expect(
    adapter.prepareRewind({ sessionId: 'session-1', fence: 8, beforeTurnId: 'kept' })
  ).resolves.toEqual({ ok: false, reason: 'invalid-target' })
  expect(live.events.some((event) => event.type === 'ended')).toBe(false)
  expect(connection?.calls.some((request) => request.method === 'thread/realtime/stop')).toBe(false)

  live.handle.stop()
  notify('thread/realtime/closed', { reason: 'requested' })
  call()
  await settle()
  expect(starts().at(-1)?.params?.initialItems).toEqual([
    ...KEPT,
    { role: 'user', text: 'Drop the cache entirely' }
  ])
})

it('keeps voice refused after an indeterminate revert timeout until definitive recovery succeeds', async () => {
  let rejectRevert: (error: Error) => void = () => {}
  const { adapter, notify, call, starts } = await heardCall(
    new Promise((_resolve, reject) => {
      rejectRevert = reject
    })
  )

  const rewound = adapter.rewind({ sessionId: 'session-1', fence: 7, beforeTurnId: 'undone' })
  await settle()
  notify('thread/realtime/closed', { reason: 'requested' })

  rejectRevert(new Error('codex request timed out'))
  await expect(rewound).rejects.toThrow('codex request timed out')

  // Without a definitive recovery outcome, voice remains refused on the live child.
  const whileUncertain = call()
  await settle()
  expect(whileUncertain.events).toEqual([{ type: 'refused', reason: 'busy' }])
  expect(starts()).toHaveLength(1)

  // A refused later rewind says nothing about the unknown revert, so the hold stays.
  await expect(
    adapter.rewind({ sessionId: 'session-1', fence: 99, beforeTurnId: 'undone' })
  ).resolves.toEqual({ ok: false, reason: 'invalid-target' })
  expect(call().events).toEqual([{ type: 'refused', reason: 'busy' }])
  expect(starts()).toHaveLength(1)

  await expect(
    adapter.recoverRewind({
      sessionId: 'session-1',
      fence: 7,
      beforeTurnId: 'undone',
      keptTurnId: 'kept'
    })
  ).resolves.toEqual({ ok: true })

  const afterRecovery = call()
  await settle()
  expect(afterRecovery.events).toEqual([])
  expect(starts()).toHaveLength(2)
  expect(starts().at(-1)?.params?.initialItems).toEqual(KEPT)
})

it('releases the indeterminate rewind voice hold when the child exits and a fresh child opens', async () => {
  let rejectRevert: (error: Error) => void = () => {}
  const { adapter, codex, connection, notify, call, starts } = await heardCall(
    new Promise((_resolve, reject) => {
      rejectRevert = reject
    })
  )

  const rewound = adapter.rewind({ sessionId: 'session-1', fence: 7, beforeTurnId: 'undone' })
  await settle()
  notify('thread/realtime/closed', { reason: 'requested' })

  rejectRevert(new Error('codex request timed out'))
  await expect(rewound).rejects.toThrow('codex request timed out')

  expect(call().events).toEqual([{ type: 'refused', reason: 'busy' }])
  expect(starts()).toHaveLength(1)

  await connection?.close()
  const reopened = await adapter.acquire({
    identity: {
      sessionId: 'session-1',
      workspaceId: 'ws-1',
      hostId: 'host-1',
      agent: 'codex',
      providerHandle: codexProviderHandle(THREAD_ID)
    },
    fence: 8,
    spawnToken: 'spawn-10'
  })
  await adapter.open({
    sessionId: 'session-1',
    fence: 8,
    acquisitionGeneration: reopened.acquisitionGeneration,
    signal: new AbortController().signal
  })

  const afterRestart = call()
  await settle()
  expect(afterRestart.events).toEqual([])
  expect(
    codex.connections.at(-1)?.calls.filter((request) => request.method === 'thread/realtime/start')
  ).toHaveLength(1)
})
