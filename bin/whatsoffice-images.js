// Pictures in WhatsOffice messages, for bin/whatsoffice.js: sending one reads the file here, where the
// worker is (the office never opens a path a worker names), checks it really is a PNG, JPEG, GIF or
// WebP of at most 10 MB, and sends its bytes; reading messages fetches each picture into a folder of
// this computer's temp folder and gives its path, so the agent can open it (Claude Code's Read tool
// shows it). The office checks the bytes again and keeps its own copy (src/server/whatsoffice/images.ts).
// Plain Node, no build step, no dependencies.

import { lstatSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };

/** What kind of picture these bytes are, by their first bytes (the same test as the office's). */
export function sniffImage(b) {
  const at = (i, ...bytes) => bytes.every((x, j) => b[i + j] === x);
  if (b.length >= 8 && at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (b.length >= 3 && at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (b.length >= 6 && (at(0, 0x47, 0x49, 0x46, 0x38, 0x37, 0x61) || at(0, 0x47, 0x49, 0x46, 0x38, 0x39, 0x61))) return 'image/gif';
  if (b.length >= 12 && at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp';
  return undefined;
}

/** Reads the picture at `file` (relative to `cwd`) for a message: { data: base64 }, or throws with why not. */
export function readImage(file, cwd = process.cwd()) {
  if (typeof file !== 'string' || !file.trim()) throw new Error('Say which image: a path to a PNG, JPEG, GIF or WebP file');
  const asked = path.resolve(cwd, file.trim());
  let real;
  try {
    real = realpathSync(asked);
  } catch {
    throw new Error(`No such file: ${asked}`);
  }
  const s = statSync(real);
  if (!s.isFile() || !lstatSync(real).isFile()) throw new Error(`Not a file: ${asked}`);
  if (s.size > MAX_IMAGE_BYTES) throw new Error(`The image is too big: at most ${MAX_IMAGE_BYTES / 1024 / 1024} MB (it is ${(s.size / 1024 / 1024).toFixed(1)} MB)`);
  const bytes = readFileSync(real);
  if (!sniffImage(bytes)) throw new Error(`${asked} is not an image: send a PNG, JPEG, GIF or WebP file`);
  return { data: bytes.toString('base64') };
}

/** Where the pictures this worker reads are put. */
export function imageDir(env) {
  return path.join(os.tmpdir(), 'whatsoffice-images', String(env.AGENT_OFFICE_WORKER_ID ?? 'worker').replace(/[^\w-]/g, '_'));
}

/**
 * Fetches every picture in what read gave back (`get(id)` resolves to its bytes, or throws) and sets
 * each such message's `path` to where it is now, or `imageError` to why it couldn't be.
 */
export async function fetchImages(r, get, dir) {
  for (const c of r?.conversations ?? [])
    for (const m of c.messages ?? []) {
      if (!m.image || typeof m.image.id !== 'string' || !/^[0-9a-f]{32}$/.test(m.image.id)) continue;
      try {
        const bytes = await get(m.image.id);
        const type = sniffImage(bytes);
        if (!type) throw new Error('what came back was not an image');
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        const file = path.join(dir, `${m.image.id}.${EXT[type]}`);
        writeFileSync(file, bytes, { mode: 0o600 });
        m.path = file;
      } catch (e) {
        m.imageError = e.message;
      }
    }
  return r;
}

/** A message's picture, as a line after its text. */
export function imageLine(m) {
  if (!m.image) return '';
  if (m.path) return `\n  🖼️ image: ${m.path} (open it with your Read tool to see it)`;
  return `\n  🖼️ image (couldn't fetch it: ${m.imageError ?? 'unknown'})`;
}
