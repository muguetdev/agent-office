// A worker choosing its own voice (whatsoffice voices / voice, the list_voices and choose_voice tools,
// see bin/whatsoffice-voice.js): GET /office/chat/voices lists the office's voices with which is the
// worker's and who picked it, POST /office/chat/voice { voice } takes one. A voice a person picked in
// the worker's ⚙️ stands: the worker can't change it.
import type { VoiceOffice } from './index.js';

type Answer = { status: number; body: object };

export async function workerVoices(v: VoiceOffice, floor: string, worker: string): Promise<Answer> {
  if (!v.tts.enabled) return { status: 200, body: { enabled: false, voices: [] } };
  const voices = (await v.tts.voices()).map(({ id, name, about }) => ({ id, name, ...(about ? { about } : {}) }));
  const mine = v.picked(floor, worker);
  return { status: 200, body: { enabled: true, voices, ...(mine ? { mine, by: v.pickedBy(floor, worker) } : {}) } };
}

export async function chooseVoice(v: VoiceOffice, floor: string, worker: string, voice: string): Promise<Answer> {
  if (!v.tts.enabled) return { status: 400, body: { error: "The office has no text-to-speech set up: there's no voice to choose" } };
  if (v.picked(floor, worker) && v.pickedBy(floor, worker) === 'person') return { status: 400, body: { error: 'A person picked your voice in your ⚙️, and theirs stands: ask them if you want another' } };
  const found = (await v.tts.voices()).find((x) => x.id === voice);
  if (!found) return { status: 400, body: { error: 'No such voice: take an id from list_voices (whatsoffice voices)' } };
  v.pick(floor, worker, voice, 'worker');
  return { status: 200, body: { ok: true, voice, name: found.name } };
}
