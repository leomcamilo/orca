import type { IpcMainInvokeEvent } from 'electron'
import type { Store } from '../persistence/loading-store/store'
import {
  clearElevenLabsApiKey,
  hasElevenLabsApiKey,
  listElevenLabsVoices,
  saveElevenLabsApiKey
} from '../speech/elevenlabs-speech'
import {
  clearOpenAiCompatibleSpeechVoice,
  saveOpenAiCompatibleSpeechVoice,
  summarizeOpenAiCompatibleSpeechVoice
} from '../speech/openai-compatible-speech-voice-store'
import { createSpokenReplySynthesis } from '../speech/spoken-reply-synthesis'
import { speechSynthesisUsage } from '../speech/speech-synthesis-usage'
import {
  DEFAULT_SPOKEN_REPLY_MONTHLY_CHARACTER_LIMIT,
  type SpeechSynthesisResult
} from '../../shared/speech/speech-synthesis'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import { abortWhenRendererGone } from './renderer-requests/renderer-lifetime-abort'
import { isFullTrustRendererSender } from './renderer-requests/main-renderer-sender-trust'

const UNTRUSTED = new Error('Unauthorized speech IPC sender')

function trusted(event: IpcMainInvokeEvent): void {
  if (!isFullTrustRendererSender(event.sender)) {
    throw UNTRUSTED
  }
}

/** Spoken replies read by a speech service. They spend from the person's accounts and hold their
 *  keys, so only the app's own windows may ask. */
export function registerSpeechSynthesisHandlers(ipc: IpcHandleRegistrar, store: Store): void {
  const synthesis = createSpokenReplySynthesis({
    usage: speechSynthesisUsage,
    monthlyLimit: () => {
      const limit = store.getSettings().voice?.spokenReplyMonthlyCharacterLimit
      return limit === null
        ? null
        : Number.isSafeInteger(limit) && limit !== undefined && limit >= 0
          ? limit
          : DEFAULT_SPOKEN_REPLY_MONTHLY_CHARACTER_LIMIT
    }
  })
  ipc.handle(
    'speech:synthesizeSpeech',
    async (event, request: unknown): Promise<SpeechSynthesisResult> => {
      if (!isFullTrustRendererSender(event.sender)) {
        return { ok: false, failure: 'unavailable' }
      }
      // A window reloaded mid-request has no one left to play the answer.
      const rendererLifetime = abortWhenRendererGone(event.sender)
      try {
        return await synthesis.synthesize(request, rendererLifetime.signal)
      } finally {
        rendererLifetime.dispose()
      }
    }
  )
  ipc.handle('speech:cancelSpeechSynthesis', (event, requestId: unknown) => {
    trusted(event)
    synthesis.cancel(requestId)
  })
  ipc.handle('speech:getSpeechSynthesisUsage', (event) => {
    trusted(event)
    return speechSynthesisUsage.read()
  })
  ipc.handle('speech:getElevenLabsKeyStatus', async (event) => {
    trusted(event)
    return { configured: await hasElevenLabsApiKey() }
  })
  ipc.handle('speech:saveElevenLabsApiKey', async (event, apiKey: unknown) => {
    trusted(event)
    await saveElevenLabsApiKey(apiKey)
    return { configured: await hasElevenLabsApiKey() }
  })
  ipc.handle('speech:clearElevenLabsApiKey', async (event) => {
    trusted(event)
    await clearElevenLabsApiKey()
    return { configured: await hasElevenLabsApiKey() }
  })
  ipc.handle('speech:listElevenLabsVoices', (event) => {
    trusted(event)
    return listElevenLabsVoices()
  })
  ipc.handle('speech:getOpenAiCompatibleSpeechVoice', (event) => {
    trusted(event)
    return summarizeOpenAiCompatibleSpeechVoice()
  })
  ipc.handle('speech:saveOpenAiCompatibleSpeechVoice', async (event, input: unknown) => {
    trusted(event)
    await saveOpenAiCompatibleSpeechVoice(input)
    return summarizeOpenAiCompatibleSpeechVoice()
  })
  ipc.handle('speech:clearOpenAiCompatibleSpeechVoice', async (event) => {
    trusted(event)
    await clearOpenAiCompatibleSpeechVoice()
  })
}
