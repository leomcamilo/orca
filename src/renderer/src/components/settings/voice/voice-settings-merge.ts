import { useCallback, useEffect, useState } from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { VoiceSettings } from '../../../../../shared/speech/speech-types'

/** Applies a partial voice settings patch, removing keys explicitly reset to undefined. */
export function applyVoiceSettingsPatch(
  base: VoiceSettings,
  updates: Partial<VoiceSettings>
): VoiceSettings {
  const next: VoiceSettings = { ...base, ...updates }
  for (const [key, value] of Object.entries(updates)) {
    if (value === undefined) {
      Reflect.deleteProperty(next, key)
    }
  }
  return next
}

// Committed settings come back cloned over IPC, so lists such as dictationTerms compare by value.
function sameVoiceSettingValue(committed: unknown, expected: unknown): boolean {
  if (Object.is(committed, expected)) {
    return true
  }
  return (
    typeof committed === 'object' &&
    typeof expected === 'object' &&
    committed !== null &&
    expected !== null &&
    JSON.stringify(committed) === JSON.stringify(expected)
  )
}

/**
 * Tracks unacknowledged local voice writes so concurrent async updates (e.g. API key status
 * probes) or stale prop commits cannot revert a setting that was just changed or cleared.
 */
export class VoiceSettingsPendingMerger {
  private current: VoiceSettings
  private pending: Partial<VoiceSettings> = {}

  constructor(initial: VoiceSettings) {
    this.current = initial
  }

  /** Reconciles a committed settings prop while preserving still-unacknowledged local edits. */
  syncCommitted(committed: VoiceSettings): VoiceSettings {
    const committedEntries = new Map<string, unknown>(Object.entries(committed))
    for (const [key, expected] of Object.entries(this.pending)) {
      if (sameVoiceSettingValue(committedEntries.get(key), expected)) {
        Reflect.deleteProperty(this.pending, key)
      }
    }
    const merged =
      Object.keys(this.pending).length > 0
        ? applyVoiceSettingsPatch(committed, this.pending)
        : committed
    this.current = merged
    return merged
  }

  /** Applies a new local patch on top of the latest known state and marks its keys pending. */
  applyUpdate(updates: Partial<VoiceSettings>): VoiceSettings {
    this.pending = { ...this.pending, ...updates }
    const next = applyVoiceSettingsPatch(this.current, updates)
    this.current = next
    return next
  }
}

export function useMergedVoiceSettingsUpdate(
  voiceSettings: VoiceSettings,
  updateSettings: (updates: Partial<GlobalSettings>) => void
): (updates: Partial<VoiceSettings>) => void {
  const [merger] = useState(() => new VoiceSettingsPendingMerger(voiceSettings))

  useEffect(() => {
    merger.syncCommitted(voiceSettings)
  }, [merger, voiceSettings])

  return useCallback(
    (updates: Partial<VoiceSettings>): void => {
      updateSettings({ voice: merger.applyUpdate(updates) })
    },
    [merger, updateSettings]
  )
}
