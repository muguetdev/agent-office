// The sound of the workers' voice messages (see index.ts), kept like WhatsOffice's pictures
// (whatsoffice/images.ts): an MP3 ElevenLabs made, checked by its first bytes, copied into the office's
// .agent-office/whatsoffice-voice/ under a random name, the latest MAX_FLOOR_CLIPS (and
// MAX_FLOOR_BYTES) of each floor. People hear one through http/routes/voice.ts, only for a message
// they may see, as audio/mpeg that's never sniffed as anything else, a range at a time (Safari asks so).
import { createHash, randomBytes } from 'node:crypto';
import type http from 'node:http';
import { mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { WoVoice } from '../../shared/protocol.js';

export const MAX_CLIP_BYTES = 10 * 1024 * 1024;
export const MAX_FLOOR_CLIPS = 200;
export const MAX_FLOOR_BYTES = 100 * 1024 * 1024;
/** mp3_44100_128: 16 000 bytes a second, for how long a clip is. */
const BYTES_PER_SECOND = 16_000;
/** A clip's id: its floor's key (8) and a random part (24), all hex. */
const ID = /^[0-9a-f]{32}$/;

/** Whether `b` starts like an MP3: an ID3 tag, or an MPEG audio frame. */
export function isMp3(b: Uint8Array): boolean {
  if (b.length >= 3 && b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) return true;
  return b.length >= 2 && b[0] === 0xff && (b[1] & 0xe0) === 0xe0;
}

/** Whether `v` is a voice message's sound as a message keeps it (from the saved file, say). */
export function isWoVoice(v: unknown): v is WoVoice {
  const x = v as WoVoice;
  return !!x && typeof x === 'object' && (x.id === undefined || (typeof x.id === 'string' && ID.test(x.id)));
}

const floorKey = (floor: string) => createHash('sha1').update(floor).digest('hex').slice(0, 8);

export class VoiceClips {
  constructor(
    readonly dir: string,
    private now: () => number = Date.now,
    private limits = { clips: MAX_FLOOR_CLIPS, bytes: MAX_FLOOR_BYTES },
  ) {}

  /** Keeps a clip for a message on `floor`: what the message keeps of it, or why not. */
  save(floor: string, bytes: Buffer): WoVoice | string {
    if (!bytes.length) return 'the sound was empty';
    if (bytes.length > MAX_CLIP_BYTES) return 'the sound was too long';
    if (!isMp3(bytes)) return 'what came back was not an MP3';
    const v: WoVoice = { id: floorKey(floor) + randomBytes(12).toString('hex'), bytes: bytes.length, ms: Math.round((bytes.length / BYTES_PER_SECOND) * 1000) };
    const t = this.now();
    try {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      const f = this.file(v)!;
      writeFileSync(f, bytes, { mode: 0o600, flag: 'wx' });
      utimesSync(f, t / 1000, t / 1000);
    } catch (err) {
      return `the office couldn't keep the sound: ${(err as Error).message}`;
    }
    this.prune(floor);
    return v;
  }

  /** A kept clip's bytes, while it's still kept. */
  read(v: WoVoice): Buffer | undefined {
    const f = this.file(v);
    try {
      return f && statSync(f).isFile() ? readFileSync(f) : undefined;
    } catch {
      return undefined;
    }
  }

  private file(v: WoVoice): string | undefined {
    return isWoVoice(v) && v.id ? path.join(this.dir, `${v.id}.mp3`) : undefined;
  }

  /** Keeps `floor`'s latest clips, no more than the limits (the newest first). */
  private prune(floor: string) {
    const key = floorKey(floor);
    let files: { f: string; at: number; size: number }[];
    try {
      files = readdirSync(this.dir)
        .filter((n) => n.startsWith(key))
        .map((n) => {
          const s = statSync(path.join(this.dir, n));
          return { f: path.join(this.dir, n), at: s.mtimeMs, size: s.size };
        })
        .sort((a, b) => b.at - a.at);
    } catch {
      return;
    }
    let total = 0;
    files.forEach((x, i) => {
      total += x.size;
      if (i < this.limits.clips && total <= this.limits.bytes) return;
      try {
        unlinkSync(x.f);
      } catch {
        // gone already
      }
    });
  }
}

/** Sends an MP3 (all of it, or the range asked for): its own type, never sniffed, nothing it may run. */
export function sendAudio(req: http.IncomingMessage, res: http.ServerResponse, bytes: Buffer, name: string, cache = 'private, max-age=86400') {
  const headers: Record<string, string> = {
    'content-type': 'audio/mpeg',
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; sandbox",
    'content-disposition': `inline; filename="${name.replace(/[^\w.-]/g, '_')}.mp3"`,
    'cache-control': cache,
    'accept-ranges': 'bytes',
  };
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? '').trim());
  if (m && (m[1] || m[2])) {
    const size = bytes.length;
    let start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    let end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (!m[1]) end = size - 1;
    if (start >= size || start > end) {
      res.writeHead(416, { ...headers, 'content-range': `bytes */${size}` });
      return void res.end();
    }
    start = Math.max(0, start);
    end = Math.max(start, end);
    res.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': String(end - start + 1) });
    return void res.end(bytes.subarray(start, end + 1));
  }
  res.writeHead(200, { ...headers, 'content-length': String(bytes.length) });
  res.end(bytes);
}
