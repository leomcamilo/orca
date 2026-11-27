import { describe, expect, it } from 'vitest'
import { spokenVoiceCommand } from './spoken-voice-commands'

describe('spokenVoiceCommand', () => {
  it('takes "para" and "calar" said alone, however the transcript writes them', () => {
    for (const heard of ['para', 'Para.', 'Pára!', 'para, para', 'Pare.', 'Para tudo!', 'Stop.']) {
      expect(spokenVoiceCommand(heard)).toBe('stop')
    }
    for (const heard of ['Calar.', 'Cala!', 'Cala-se.', 'Silêncio.', 'Psiu!', 'Para de falar.']) {
      expect(spokenVoiceCommand(heard)).toBe('quiet')
    }
  })

  it('leaves the words inside a sentence, and words that only start like them, as what was said', () => {
    for (const heard of [
      'para de ler isso',
      'Para, faz o teste antes',
      'paralelo',
      'pode parar',
      'calar o alarme do teste',
      'para cala',
      ''
    ]) {
      expect(spokenVoiceCommand(heard)).toBeNull()
    }
  })
})
