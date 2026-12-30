// ElevenLabs text-to-speech, for the workers' voice messages (see index.ts): the account's voices
// (GET /v2/voices, kept a while) and a text spoken with one of them (POST /v1/text-to-speech/{voice},
// an MP3). The API key comes only from the office's environment (ELEVENLABS_API_KEY): the office never
// writes it anywhere, logs it, puts it in an error or sends it to a browser, and it's taken out of the
// environment of everything the office starts (see office/child-env.ts). With no key there's no
// text-to-speech, and voice messages go as text the person's browser reads aloud.

/** The model: Eleven v3, which reads audio tags ([laughs], [whispers]) as how to say it. */
export const DEFAULT_MODEL = 'eleven_v3';
/** How many characters the office may have spoken a day, all workers together, when not set. */
export const DEFAULT_DAILY_CHARS = 20_000;
const API = 'https://api.elevenlabs.io';
const VOICES_MS = 10 * 60_000;
const SPEAK_TIMEOUT_MS = 60_000;
const LIST_TIMEOUT_MS = 15_000;
/** The previews kept (each a few hundred kB), and the biggest one fetched. */
const PREVIEWS = 24;
const MAX_PREVIEW_BYTES = 2 * 1024 * 1024;

export interface TtsConfig {
  /** The API key, from ELEVENLABS_API_KEY: none, no text-to-speech. */
  key?: string;
  model: string;
  /** The voice of a worker that hasn't been given one (ELEVENLABS_DEFAULT_VOICE), else the account's first. */
  defaultVoice?: string;
  dailyChars: number;
}

/** The text-to-speech settings in `env`. */
export function ttsConfig(env: NodeJS.ProcessEnv = process.env): TtsConfig {
  const n = Number(env.ELEVENLABS_DAILY_CHARS);
  return {
    key: env.ELEVENLABS_API_KEY?.trim() || undefined,
    model: env.ELEVENLABS_MODEL?.trim() || DEFAULT_MODEL,
    defaultVoice: env.ELEVENLABS_DEFAULT_VOICE?.trim() || undefined,
    dailyChars: Number.isFinite(n) && n >= 0 && env.ELEVENLABS_DAILY_CHARS?.trim() ? Math.floor(n) : DEFAULT_DAILY_CHARS,
  };
}

/** One of the account's voices, as the ⚙️ picker shows it. */
export interface TtsVoice {
  id: string;
  name: string;
  /** What it sounds like, from its labels: accent, gender, age, use. */
  about?: string;
  preview?: string;
}

export type TtsFetch = (url: string, init: { method?: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<Pick<Response, 'ok' | 'status' | 'json' | 'arrayBuffer'>>;

export class ElevenLabs {
  private cached?: { at: number; voices: TtsVoice[] };
  private loading?: Promise<TtsVoice[]>;
  private previews = new Map<string, Buffer>();

  constructor(
    readonly cfg: TtsConfig,
    private fetchFn: TtsFetch = (url, init) => fetch(url, init),
    private now: () => number = Date.now,
  ) {}

  get enabled(): boolean {
    return !!this.cfg.key;
  }

  /** The account's voices (none without a key, or when ElevenLabs can't be reached), kept VOICES_MS. */
  async voices(): Promise<TtsVoice[]> {
    if (!this.cfg.key) return [];
    if (this.cached && this.now() - this.cached.at < VOICES_MS) return this.cached.voices;
    this.loading ??= this.list().finally(() => (this.loading = undefined));
    return this.loading;
  }

  /** The voice a worker speaks with: its own, while the account still has it, else the default. */
  async voiceFor(picked: string | undefined): Promise<string | undefined> {
    const voices = await this.voices();
    if (picked && voices.some((v) => v.id === picked)) return picked;
    if (this.cfg.defaultVoice) return this.cfg.defaultVoice;
    return voices[0]?.id ?? picked;
  }

  /** `text` spoken with `voice`: the MP3's bytes, or why not (never with the key in it). */
  async speak(voice: string, text: string): Promise<Buffer | string> {
    if (!this.cfg.key) return 'no text-to-speech';
    if (!/^[\w-]{1,64}$/.test(voice)) return 'no such voice';
    try {
      const res = await this.fetchFn(`${API}/v1/text-to-speech/${encodeURIComponent(voice)}?output_format=mp3_44100_128`, {
        method: 'POST',
        headers: { 'xi-api-key': this.cfg.key, 'content-type': 'application/json', accept: 'audio/mpeg' },
        body: JSON.stringify({ text, model_id: this.cfg.model }),
        signal: AbortSignal.timeout(SPEAK_TIMEOUT_MS),
      });
      if (!res.ok) return `ElevenLabs said no (${res.status}${await reason(res)})`;
      const bytes = Buffer.from(await res.arrayBuffer());
      return bytes.length ? bytes : 'ElevenLabs sent no sound';
    } catch (err) {
      return `couldn't reach ElevenLabs (${(err as Error).name === 'TimeoutError' ? 'it took too long' : 'network error'})`;
    }
  }

  /** A voice's sample, from the account's list (so only ElevenLabs' own preview addresses are fetched). */
  async preview(voice: string): Promise<Buffer | undefined> {
    const kept = this.previews.get(voice);
    if (kept) return kept;
    const url = (await this.voices()).find((v) => v.id === voice)?.preview;
    if (!url || !/^https:\/\//.test(url)) return undefined;
    try {
      const res = await this.fetchFn(url, { headers: {}, signal: AbortSignal.timeout(LIST_TIMEOUT_MS) });
      if (!res.ok) return undefined;
      const bytes = Buffer.from(await res.arrayBuffer());
      if (!bytes.length || bytes.length > MAX_PREVIEW_BYTES) return undefined;
      this.previews.set(voice, bytes);
      if (this.previews.size > PREVIEWS) this.previews.delete(this.previews.keys().next().value!);
      return bytes;
    } catch {
      return undefined;
    }
  }

  private async list(): Promise<TtsVoice[]> {
    const out: TtsVoice[] = [];
    let token: string | undefined;
    try {
      // A few pages at most: an account's own voices and the premade ones.
      for (let page = 0; page < 5; page++) {
        const q = new URLSearchParams({ page_size: '100', include_total_count: 'false', ...(token ? { next_page_token: token } : {}) });
        const res = await this.fetchFn(`${API}/v2/voices?${q}`, { headers: { 'xi-api-key': this.cfg.key!, accept: 'application/json' }, signal: AbortSignal.timeout(LIST_TIMEOUT_MS) });
        if (!res.ok) break;
        const body = (await res.json()) as { voices?: unknown[]; has_more?: boolean; next_page_token?: string | null };
        for (const v of body.voices ?? []) {
          const x = v as { voice_id?: unknown; name?: unknown; labels?: Record<string, unknown>; preview_url?: unknown; description?: unknown };
          if (typeof x.voice_id !== 'string' || !/^[\w-]{1,64}$/.test(x.voice_id)) continue;
          const labels = Object.values(x.labels ?? {}).filter((l): l is string => typeof l === 'string' && !!l).slice(0, 4);
          if (typeof x.description === 'string' && x.description.trim()) labels.push(x.description.replace(/\s+/g, ' ').trim().slice(0, 140));
          out.push({
            id: x.voice_id,
            name: typeof x.name === 'string' ? x.name.slice(0, 80) : x.voice_id,
            ...(labels.length ? { about: labels.join(', ').slice(0, 220) } : {}),
            ...(typeof x.preview_url === 'string' ? { preview: x.preview_url } : {}),
          });
        }
        token = body.has_more && body.next_page_token ? body.next_page_token : undefined;
        if (!token) break;
      }
    } catch {
      // Unreachable for now: what we had, and another try next time.
      return this.cached?.voices ?? out;
    }
    this.cached = { at: this.now(), voices: out };
    return out;
  }
}

/** ElevenLabs' short reason for a refusal (its detail's status or message), never more than a line. */
async function reason(res: Pick<Response, 'json'>): Promise<string> {
  try {
    const b = (await res.json()) as { detail?: { status?: unknown; message?: unknown } | string };
    const d = b.detail;
    const why = typeof d === 'string' ? d : typeof d?.message === 'string' ? d.message : typeof d?.status === 'string' ? d.status : '';
    return why ? `: ${why.replace(/\s+/g, ' ').slice(0, 160)}` : '';
  } catch {
    return '';
  }
}
