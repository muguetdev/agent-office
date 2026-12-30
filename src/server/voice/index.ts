// 🎙️ Workers' voice messages to people: send_message with `voice` (whatsoffice send --voice) has the
// worker's text spoken with its own voice (ElevenLabs v3, see elevenlabs.ts), the sound kept like a
// picture (audio.ts) and played in the person's 💬 WhatsOffice inbox. Only to people: workers read.
// Each worker's voice is picked in its ⚙️ (http/routes/voice.ts), kept in the office's
// .agent-office/voice.json with today's count of characters spoken. The limits: MAX_VOICE_CHARS a
// message, RATE_MAX a worker an hour, and the office's daily budget (ELEVENLABS_DAILY_CHARS); past one
// it still goes, as text, and the worker is told why. Without ELEVENLABS_API_KEY it goes as text
// marked as voice, and the person's browser reads it aloud.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../office/context.js';
import type { WoVoice } from '../../shared/protocol.js';
import { ElevenLabs, type TtsConfig, type TtsFetch } from './elevenlabs.js';
import { VoiceClips } from './audio.js';
import { OFFICE_TTS } from './env.js';

/** The longest text one voice message may be, and how many a worker may send an hour. */
export const MAX_VOICE_CHARS = 1000;
export const RATE_MAX = 20;
export const RATE_MS = 3_600_000;

interface VoiceData {
  /** Each worker's voice, by floor:worker. */
  picks: Record<string, string>;
  /** Who picked it, by the same key: a person in the worker's ⚙️ (it stands), or the worker itself. */
  by?: Record<string, 'person' | 'worker'>;
  /** The day (in the office's time) and how many characters were spoken on it. */
  day?: string;
  chars?: number;
}

/** What became of a voice message: its sound (or none, read aloud), else sent as text, with why. */
export type Spoken = { voice: WoVoice; note?: string } | { voice?: undefined; note: string };

export class VoiceOffice {
  readonly tts: ElevenLabs;
  readonly clips: VoiceClips;
  private data: VoiceData = { picks: {} };
  private sent = new Map<string, number[]>();

  constructor(
    private file: string | undefined,
    clipsDir: string,
    cfg: TtsConfig,
    fetchFn?: TtsFetch,
    private now: () => number = Date.now,
  ) {
    this.tts = new ElevenLabs(cfg, fetchFn, now);
    this.clips = new VoiceClips(clipsDir, now);
    try {
      const saved = file ? (JSON.parse(readFileSync(file, 'utf8')) as VoiceData) : undefined;
      if (saved && typeof saved.picks === 'object') this.data = { picks: { ...saved.picks }, by: { ...(saved.by ?? {}) }, day: saved.day, chars: Number(saved.chars) || 0 };
    } catch {
      // none yet
    }
  }

  /** The voice picked for a worker, if one was. */
  picked(floor: string, worker: string): string | undefined {
    return this.data.picks[`${floor}:${worker}`];
  }

  /** Who picked a worker's voice: a person in its ⚙️, or the worker itself (none yet: undefined). */
  pickedBy(floor: string, worker: string): 'person' | 'worker' | undefined {
    const k = `${floor}:${worker}`;
    return this.data.picks[k] ? (this.data.by?.[k] ?? 'person') : undefined;
  }

  /** Gives a worker a voice (an empty one: back to the default, and the worker may choose again). */
  pick(floor: string, worker: string, voice: string, by: 'person' | 'worker' = 'person') {
    const k = `${floor}:${worker}`;
    const who = (this.data.by ??= {});
    if (voice) {
      this.data.picks[k] = voice;
      who[k] = by;
    } else {
      delete this.data.picks[k];
      delete who[k];
    }
    this.save();
  }

  /** How many characters the office may still have spoken today. */
  left(): number {
    return Math.max(0, this.tts.cfg.dailyChars - (this.data.day === this.today() ? (this.data.chars ?? 0) : 0));
  }

  /** Speaks `text` for worker `floor:worker`: its sound, or why it goes as text (a string: it doesn't go). */
  async speak(floor: string, worker: string, text: string): Promise<Spoken | string> {
    const msg = text.trim();
    if (!msg) return 'Say what to tell them: a voice message needs its text (message)';
    if (msg.length > MAX_VOICE_CHARS) return `A voice message is at most ${MAX_VOICE_CHARS} characters (this is ${msg.length}): say it shorter, or send it as text`;
    const who = `${floor}:${worker}`;
    const t = this.now();
    const times = (this.sent.get(who) ?? []).filter((x) => x > t - RATE_MS);
    if (times.length >= RATE_MAX) return { note: `Sent as text, not voice: you have sent ${RATE_MAX} voice messages in the last hour` };
    if (!this.tts.enabled) {
      times.push(t);
      this.sent.set(who, times);
      return { voice: {}, note: "The office has no text-to-speech set up (ELEVENLABS_API_KEY), so it went as a voice message the person's browser reads aloud" };
    }
    const chars = msg.length;
    if (chars > this.left()) return { note: `Sent as text, not voice: the office's daily voice budget (${this.tts.cfg.dailyChars} characters) is used up` };
    const voice = await this.tts.voiceFor(this.picked(floor, worker));
    if (!voice) return { note: 'Sent as text, not voice: the ElevenLabs account has no voices' };
    const sound = await this.tts.speak(voice, msg);
    if (typeof sound === 'string') return { note: `Sent as text, not voice: ${sound}` };
    const kept = this.clips.save(floor, sound);
    if (typeof kept === 'string') return { note: `Sent as text, not voice: ${kept}` };
    times.push(t);
    this.sent.set(who, times);
    this.spend(chars);
    return this.picked(floor, worker)
      ? { voice: kept }
      : { voice: kept, note: "It went with the office's default voice: choose your own (list_voices, then choose_voice) that fits your name, role and personality" };
  }

  private spend(chars: number) {
    const day = this.today();
    this.data.chars = (this.data.day === day ? (this.data.chars ?? 0) : 0) + chars;
    this.data.day = day;
    this.save();
  }

  private today(): string {
    const d = new Date(this.now());
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  }

  private save() {
    if (!this.file) return;
    try {
      writeFileSync(this.file, JSON.stringify(this.data), { mode: 0o600 });
    } catch (err) {
      console.error(`agent-office: voice: couldn't save: ${(err as Error).message}`);
    }
  }
}

const offices = new WeakMap<Ctx, VoiceOffice>();

/** The office's voice messages, made the first time a part of it asks. */
export function voiceOf(ctx: Ctx): VoiceOffice {
  let v = offices.get(ctx);
  if (!v) offices.set(ctx, (v = new VoiceOffice(path.join(ctx.cfg.dataDir, 'voice.json'), path.join(ctx.cfg.dataDir, 'whatsoffice-voice'), OFFICE_TTS)));
  return v;
}

/** For tests: the office's voice messages with these settings and this fetch. */
export function setVoiceOf(ctx: Ctx, v: VoiceOffice) {
  offices.set(ctx, v);
}
