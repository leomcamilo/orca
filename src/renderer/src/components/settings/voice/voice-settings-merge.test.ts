// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { getDefaultVoiceSettings } from '../../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { VoiceSettings } from '../../../../../shared/speech/speech-types'
import {
  VoiceSettingsPendingMerger,
  useMergedVoiceSettingsUpdate
} from './voice-settings-merge'

afterEach(() => {
  cleanup()
})

describe('VoiceSettingsPendingMerger', () => {
  it('preserves a pending switch from Gemini Live back to Codex when an async key status update lands before commit', () => {
    const initial: VoiceSettings = {
      ...getDefaultVoiceSettings(),
      liveVoiceEngine: 'gemini-live',
      geminiLiveApiKeyConfigured: false
    }
    const writes: VoiceSettings[] = []
    const updateSettings = (updates: Partial<GlobalSettings>): void => {
      if (updates.voice) {
        writes.push(updates.voice)
      }
    }

    const { result, rerender } = renderHook(
      ({ voice }: { voice: VoiceSettings }) => useMergedVoiceSettingsUpdate(voice, updateSettings),
      { initialProps: { voice: initial } }
    )

    // User switches engine from Gemini Live to Codex (removes optional liveVoiceEngine),
    // and an in-flight geminiLiveApiKeyStatus response writes before the first write commits.
    act(() => {
      result.current({ liveVoiceEngine: undefined })
      result.current({ geminiLiveApiKeyConfigured: true })
    })

    expect(writes).toHaveLength(2)
    expect('liveVoiceEngine' in writes[0]).toBe(false)
    expect('liveVoiceEngine' in writes[1]).toBe(false)
    expect(writes[1].geminiLiveApiKeyConfigured).toBe(true)

    // A stale intermediate prop commit that still carries liveVoiceEngine must not resurrect Gemini.
    rerender({ voice: { ...initial, enabled: true } })
    act(() => {
      result.current({ codexVoice: 'juniper' })
    })
    expect('liveVoiceEngine' in writes[2]).toBe(false)
    expect(writes[2].enabled).toBe(true)
    expect(writes[2].codexVoice).toBe('juniper')

    // Once the committed prop reflects the cleared engine, subsequent external updates flow through.
    const committed: VoiceSettings = {
      ...initial,
      enabled: true,
      geminiLiveApiKeyConfigured: true,
      codexVoice: 'juniper'
    }
    Reflect.deleteProperty(committed, 'liveVoiceEngine')
    rerender({ voice: committed })

    const externallySwitched: VoiceSettings = { ...committed, liveVoiceEngine: 'gemini-live' }
    rerender({ voice: externallySwitched })
    act(() => {
      result.current({ geminiLiveVoice: 'Kore' })
    })
    expect(writes[3].liveVoiceEngine).toBe('gemini-live')
    expect(writes[3].geminiLiveVoice).toBe('Kore')
  })

  it('tracks pending deletions accurately in the pure merger helper', () => {
    const initial: VoiceSettings = {
      ...getDefaultVoiceSettings(),
      liveVoiceEngine: 'gemini-live',
      codexVoice: 'ember'
    }
    const merger = new VoiceSettingsPendingMerger(initial)
    const afterClear = merger.applyUpdate({ liveVoiceEngine: undefined })
    expect('liveVoiceEngine' in afterClear).toBe(false)

    const afterConcurrent = merger.applyUpdate({ geminiLiveApiKeyConfigured: true })
    expect('liveVoiceEngine' in afterConcurrent).toBe(false)
    expect(afterConcurrent.geminiLiveApiKeyConfigured).toBe(true)
    expect(afterConcurrent.codexVoice).toBe('ember')
  })

  it('settles a pending list edit once the committed settings carry an equal clone', () => {
    const merger = new VoiceSettingsPendingMerger(getDefaultVoiceSettings())
    const terms = [{ term: 'Orca' }]
    merger.applyUpdate({ dictationTerms: terms })
    merger.syncCommitted({ ...getDefaultVoiceSettings(), dictationTerms: structuredClone(terms) })

    const external = [{ term: 'Gemini' }]
    const synced = merger.syncCommitted({ ...getDefaultVoiceSettings(), dictationTerms: external })
    expect(synced.dictationTerms).toEqual(external)
  })
})
