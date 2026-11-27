import { useEffect, useEffectEvent } from 'react'
import { claimDictatedText } from '@/components/dictation/dictation-text-claims'
import { spokenVoiceCommand, type SpokenVoiceCommand } from './spoken-voice-commands'

/** While `listening`, offers "para" or "calar" said alone to `take`. A command it takes never
 *  lands in the draft. */
export function useSpokenVoiceCommands(
  listening: boolean,
  take: (command: SpokenVoiceCommand) => boolean
): void {
  const taken = useEffectEvent(take)
  useEffect(() => {
    if (!listening) {
      return
    }
    return claimDictatedText((text) => {
      const command = spokenVoiceCommand(text)
      return command !== null && taken(command)
    })
  }, [listening])
}
