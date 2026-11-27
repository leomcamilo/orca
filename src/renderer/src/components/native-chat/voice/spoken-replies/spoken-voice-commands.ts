/** `stop`: stops the agent while it works, and quiets a reply being read. `quiet`: quiets the
 *  reply; the agent's work goes on. */
export type SpokenVoiceCommand = 'stop' | 'quiet'

// The commands in the app's two languages, said alone: inside a sentence they are part of what
// the person says. "Para de ler" stays out: it can be an instruction to the agent.
const STOP_WORDS = new Set(['para', 'pare', 'parar', 'stop'])
// A lone "para" is often heard as another word; "para tudo" rarely is.
const STOP_PHRASES = new Set(['para tudo', 'pare tudo'])
const QUIET_WORDS = new Set(['cala', 'calar', 'cale', 'silencio', 'psiu', 'xiu', 'shh', 'quiet'])
const QUIET_PHRASES = new Set([
  'cala a boca',
  'cala se',
  'cale se',
  'fica quieto',
  'fica quieta',
  'para de falar',
  'pare de falar',
  'be quiet',
  'stop talking'
])
// "Para, para!" is still the command; a longer run of it is not someone talking.
const MOST_REPEATS = 3

/** The command a dictated phrase is, when it is nothing else. */
export function spokenVoiceCommand(text: string): SpokenVoiceCommand | null {
  const words = text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0)
  if (words.length === 0) {
    return null
  }
  const phrase = words.join(' ')
  if (STOP_PHRASES.has(phrase)) {
    return 'stop'
  }
  if (QUIET_PHRASES.has(phrase)) {
    return 'quiet'
  }
  if (words.length > MOST_REPEATS) {
    return null
  }
  if (words.every((word) => STOP_WORDS.has(word))) {
    return 'stop'
  }
  return words.every((word) => QUIET_WORDS.has(word)) ? 'quiet' : null
}
