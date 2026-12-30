// The text-to-speech settings (ELEVENLABS_API_KEY and the rest, see elevenlabs.ts), read once from the
// office's environment as the office loads, and then taken out of it: nothing the office starts (a
// worker of any kind, a terminal, a task, a clone, a machine, git or gh) inherits them, whether it's
// given childEnv() (workers/env.ts, which drops ELEVENLABS_* too) or the office's environment as it is.
import { ttsConfig, type TtsConfig } from './elevenlabs.js';

/** Whether an environment variable is one of the text-to-speech settings, kept from every child. */
export const isTtsEnv = (k: string) => k.toUpperCase().startsWith('ELEVENLABS_');

/** Reads the settings from `env` and removes them from it. */
export function takeTtsEnv(env: NodeJS.ProcessEnv): TtsConfig {
  const cfg = ttsConfig(env);
  for (const k of Object.keys(env)) if (isTtsEnv(k)) delete env[k];
  return cfg;
}

/** The office's text-to-speech settings, as its environment had them when it started. */
export const OFFICE_TTS: TtsConfig = takeTtsEnv(process.env);
