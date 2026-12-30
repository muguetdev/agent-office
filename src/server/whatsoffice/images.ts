// Pictures in WhatsOffice messages: a worker sends one with send_message (`image`), and the whatsoffice
// command reads the file where the worker is and sends its bytes (the office never opens a path a worker
// names). Only real pictures are kept (PNG, JPEG, GIF or WebP by their first bytes, never SVG, up to
// MAX_IMAGE_BYTES), copied into the office's .agent-office/whatsoffice-images/ under a random name, the
// latest MAX_FLOOR_IMAGES (and MAX_FLOOR_BYTES) of each floor, and each worker may send RATE_MAX of
// them every RATE_MS. People see them through http/routes/whatsoffice.ts and the receiving worker
// fetches them through hooks/office-chat.ts, each only for a message it may see.
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { WoImage, WoImageType } from '../../shared/protocol.js';

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_FLOOR_IMAGES = 200;
export const MAX_FLOOR_BYTES = 200 * 1024 * 1024;
export const RATE_MAX = 30;
export const RATE_MS = 10 * 60_000;

const EXT: Record<WoImageType, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
/** An image's id: its floor's key (8) and a random part (24), all hex. */
const ID = /^[0-9a-f]{32}$/;

/** What kind of picture `b` is by its first bytes, or undefined when it isn't one of the four. */
export function sniffImage(b: Uint8Array): WoImageType | undefined {
  const at = (i: number, ...bytes: number[]) => bytes.every((x, j) => b[i + j] === x);
  if (b.length >= 8 && at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (b.length >= 3 && at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (b.length >= 6 && (at(0, 0x47, 0x49, 0x46, 0x38, 0x37, 0x61) || at(0, 0x47, 0x49, 0x46, 0x38, 0x39, 0x61))) return 'image/gif';
  if (b.length >= 12 && at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp';
  return undefined;
}

/** Whether `v` is an image as a message keeps it (from the saved file, say). */
export function isWoImage(v: unknown): v is WoImage {
  const x = v as WoImage;
  return !!x && typeof x === 'object' && typeof x.id === 'string' && ID.test(x.id) && x.type in EXT && typeof x.bytes === 'number';
}

const floorKey = (floor: string) => createHash('sha1').update(floor).digest('hex').slice(0, 8);

export class WoImages {
  private sent = new Map<string, number[]>();

  constructor(
    readonly dir: string,
    private now: () => number = Date.now,
    private limits = { images: MAX_FLOOR_IMAGES, bytes: MAX_FLOOR_BYTES },
  ) {}

  /** Keeps a picture `sender` (floor:id) on `floor` sends: what the message keeps of it, or why not. */
  save(floor: string, sender: string, bytes: Buffer): WoImage | string {
    if (!bytes.length) return 'The image is empty';
    if (bytes.length > MAX_IMAGE_BYTES) return `The image is too big: at most ${MAX_IMAGE_BYTES / 1024 / 1024} MB`;
    const type = sniffImage(bytes);
    if (!type) return 'That is not an image: send a PNG, JPEG, GIF or WebP file';
    const t = this.now();
    const times = (this.sent.get(sender) ?? []).filter((x) => x > t - RATE_MS);
    if (times.length >= RATE_MAX) return `You have sent ${RATE_MAX} images in the last ${RATE_MS / 60_000} minutes: wait a little, or say it in words`;
    const img: WoImage = { id: floorKey(floor) + randomBytes(12).toString('hex'), type, bytes: bytes.length };
    try {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      const f = this.file(img)!;
      writeFileSync(f, bytes, { mode: 0o600, flag: 'wx' });
      utimesSync(f, t / 1000, t / 1000);
    } catch (err) {
      return `The office couldn't keep the image: ${(err as Error).message}`;
    }
    times.push(t);
    this.sent.set(sender, times);
    this.prune(floor);
    return img;
  }

  /** Where a kept picture is, while it's still kept. */
  path(img: WoImage): string | undefined {
    const f = this.file(img);
    try {
      return f && statSync(f).isFile() ? f : undefined;
    } catch {
      return undefined;
    }
  }

  /** A kept picture's bytes, while it's still kept. */
  read(img: WoImage): Buffer | undefined {
    const f = this.path(img);
    try {
      return f ? readFileSync(f) : undefined;
    } catch {
      return undefined;
    }
  }

  private file(img: WoImage): string | undefined {
    return isWoImage(img) ? path.join(this.dir, `${img.id}.${EXT[img.type]}`) : undefined;
  }

  /** Keeps `floor`'s latest MAX_FLOOR_IMAGES, and no more than MAX_FLOOR_BYTES of them (the newest first, by when they were saved). */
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
      if (i < this.limits.images && total <= this.limits.bytes) return;
      try {
        unlinkSync(x.f);
      } catch {
        // gone already
      }
    });
  }
}

/** Response headers for a picture: its own type, never sniffed as something else, and nothing it may run. */
export function imageHeaders(img: WoImage): Record<string, string> {
  return {
    'content-type': img.type,
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; sandbox",
    'content-disposition': `inline; filename="${img.id}.${EXT[img.type]}"`,
    'cache-control': 'private, max-age=86400',
  };
}
