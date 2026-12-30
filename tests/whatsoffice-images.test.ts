// Pictures in WhatsOffice messages (server/whatsoffice/images.ts, bin/whatsoffice-images.js): only real
// PNG, JPEG, GIF and WebP files are kept, copied under a random name, the latest few per floor, at a
// rate a worker can't flood; a message carries one in a pair conversation or a #group; people fetch it
// only through a conversation they may see, and a worker only through a message it may read; and the
// command reads the file where the worker is, never sending anything that isn't a picture.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RATE_MAX, WoImages, imageHeaders, sniffImage } from '../src/server/whatsoffice/images.ts';
import { WhatsOffice, type WoFloor } from '../src/server/whatsoffice/store.ts';
import { officeChat } from '../src/server/hooks/office-chat.ts';
import { whatsOfficeRoutes } from '../src/server/http/routes/whatsoffice.ts';
import type { WorkerInfo } from '../src/shared/protocol.ts';
import { fetchImages, readImage } from '../bin/whatsoffice-images.js';
import { CHAT_INSTRUCTIONS, CHAT_TOOLS, formatRead, runChatTool } from '../bin/whatsoffice.js';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32)]);
const GIF = Buffer.from('GIF89a......');
const WEBP = Buffer.from('RIFF\0\0\0\0WEBPVP8 ');
const tmp = () => mkdtempSync(path.join(os.tmpdir(), 'wo-img-'));

test('only PNG, JPEG, GIF and WebP by their first bytes: never SVG, text or a key file', () => {
  assert.equal(sniffImage(PNG), 'image/png');
  assert.equal(sniffImage(JPEG), 'image/jpeg');
  assert.equal(sniffImage(GIF), 'image/gif');
  assert.equal(sniffImage(WEBP), 'image/webp');
  for (const bad of ['<svg xmlns="http://www.w3.org/2000/svg"/>', '{"accounts":[]}', '-----BEGIN OPENSSH PRIVATE KEY-----', 'RIFF\0\0\0\0WAVEfmt ', '']) assert.equal(sniffImage(Buffer.from(bad)), undefined, bad);
});

test('a picture is copied under a random name, served as its own type; not an image, too big or too many is refused', () => {
  const dir = tmp();
  let now = 1_000_000;
  const im = new WoImages(dir, () => now);
  assert.match(String(im.save('f', 'f:w', Buffer.from('{"secret":1}'))), /not an image/);
  assert.match(String(im.save('f', 'f:w', Buffer.alloc(0))), /empty/);
  assert.match(String(im.save('f', 'f:w', Buffer.concat([PNG, Buffer.alloc(10 * 1024 * 1024)]))), /too big/);
  const img = im.save('f', 'f:w', PNG);
  assert.ok(typeof img !== 'string');
  assert.match(img.id, /^[0-9a-f]{32}$/);
  assert.equal(img.type, 'image/png');
  const file = im.path(img)!;
  assert.equal(path.dirname(file), dir);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(im.read(img), PNG);
  // A doctored id (from a saved file, say) never reaches outside the folder.
  assert.equal(im.read({ ...img, id: '../../accounts' }), undefined);
  assert.equal(im.read({ ...img, type: 'image/svg+xml' as never }), undefined);
  const h = imageHeaders(img);
  assert.equal(h['content-type'], 'image/png');
  assert.equal(h['x-content-type-options'], 'nosniff');
  assert.match(h['content-security-policy'], /sandbox/);
  // A worker sending in a loop is stopped, and others aren't.
  for (let i = 1; i < RATE_MAX; i++) assert.ok(typeof im.save('f', 'f:w', PNG) !== 'string');
  assert.match(String(im.save('f', 'f:w', PNG)), /wait a little/);
  assert.ok(typeof im.save('f', 'f:other', PNG) !== 'string');
  now += 11 * 60_000;
  assert.ok(typeof im.save('f', 'f:w', PNG) !== 'string', 'later it may again');
});

test('each floor keeps only its latest pictures', () => {
  const dir = tmp();
  let now = 1_000_000;
  const im = new WoImages(dir, () => (now += 1000), { images: 3, bytes: 1e9 });
  const a = [1, 2, 3, 4, 5].map(() => im.save('alpha', 'alpha:w', PNG));
  const other = im.save('beta', 'beta:w', PNG);
  assert.equal(readdirSync(dir).length, 4);
  assert.deepEqual(
    a.map((x) => typeof x !== 'string' && !!im.path(x)),
    [false, false, true, true, true],
  );
  assert.ok(typeof other !== 'string' && im.path(other));
  const small = new WoImages(tmp(), () => (now += 1000), { images: 100, bytes: PNG.length * 2 });
  const b = [1, 2, 3].map(() => small.save('alpha', 'alpha:w', PNG));
  assert.deepEqual(
    b.map((x) => typeof x !== 'string' && !!small.path(x)),
    [false, true, true],
  );
});

function floors(may: (owner: string | undefined, floor: string) => boolean = () => true) {
  const mk = (id: string, people: [string, string][], owner?: string): WoFloor => {
    const infos = new Map(people.map(([wid, name]) => [wid, { id: wid, name, kind: 'agent', status: 'idle' } as WorkerInfo]));
    return {
      id,
      name: id,
      workers: { get: (w) => infos.get(w), list: () => [...infos.values()], ownerOf: () => owner, prompt: () => undefined, resume: () => undefined, relaunch: () => undefined },
    };
  };
  const list = [mk('hq', [['v1', 'Vito']], 'acc1'), mk('api', [['a1', 'Ana'], ['b1', 'Bia']], 'acc2')];
  const wo = new WhatsOffice({ floors: () => list, floor: (id) => list.find((f) => f.id === id), may, save: () => undefined });
  return { wo, list };
}

test('a message carries a picture, in a pair and in a group; only those who may read it find it', () => {
  const { wo } = floors();
  const img = { id: 'a'.repeat(32), type: 'image/png' as const, bytes: 72 };
  const vito = { floor: 'hq', id: 'v1' };
  const ana = { floor: 'api', id: 'a1' };
  const bia = { floor: 'api', id: 'b1' };
  const r = wo.send(vito, 'Ana@api', '', img);
  assert.ok(typeof r !== 'string', String(r));
  assert.match(String(wo.send(vito, 'Ana@api', '  ')), /Say what/);
  const read = wo.read(ana);
  assert.ok(typeof read !== 'string');
  assert.deepEqual(read.conversations[0].messages[0].image, img);
  assert.equal(wo.conversationsOf(ana)[0].last?.image, true);
  assert.deepEqual(wo.imageOf(ana, img.id), img);
  assert.equal(wo.imageOf(bia, img.id), undefined, 'not in that conversation');

  const g = wo.groups.create(vito, 'ui', undefined, ['Ana@api']);
  assert.ok(typeof g !== 'string');
  const img2 = { id: 'b'.repeat(32), type: 'image/webp' as const, bytes: 20 };
  assert.ok(typeof wo.groups.send(vito, '#ui', 'before/after', 4000, img2) !== 'string');
  assert.deepEqual(wo.imageOf(ana, img2.id), img2);
  assert.equal(wo.imageOf(bia, img2.id), undefined, 'not in that group');
  const gr = wo.groups.read(ana, '#ui');
  assert.ok(typeof gr !== 'string');
  assert.deepEqual(gr[0].messages.at(-1)!.image, img2);
  assert.deepEqual(wo.groups.threadOf(ana, g.group.id, () => true)!.messages.at(-1)!.image, img2);
});

// ---- Through the hook server and the HTTP route, with a stand-in office ----------------------------

function fakeRes() {
  const r = { status: 0, headers: {} as Record<string, string>, body: Buffer.alloc(0) };
  return Object.assign(r, {
    writeHead(s: number, h: Record<string, string>) {
      r.status = s;
      r.headers = h;
    },
    end(b?: string | Buffer) {
      r.body = Buffer.from(b ?? '');
    },
  });
}

function fakeReq(method: string, body?: object) {
  const data = body ? Buffer.from(JSON.stringify(body)) : Buffer.alloc(0);
  const handlers: Record<string, ((x?: Buffer) => void)[]> = {};
  const req = {
    method,
    headers: { authorization: 'Bearer tok' },
    on(ev: string, fn: (x?: Buffer) => void) {
      (handlers[ev] ??= []).push(fn);
      if (ev === 'end')
        queueMicrotask(() => {
          if (data.length) for (const f of handlers.data ?? []) f(data);
          for (const f of handlers.end ?? []) f();
        });
      return req;
    },
    destroy() {},
  };
  return req;
}

function fakeCtx() {
  const mk = (id: string, people: [string, string][]) => {
    const infos = new Map(people.map(([wid, name]) => [wid, { id: wid, name, kind: 'agent', status: 'idle' } as WorkerInfo]));
    return {
      id,
      def: { name: id },
      workers: {
        get: (w: string) => infos.get(w),
        list: () => [...infos.values()],
        ownerOf: () => undefined,
        prompt: () => undefined,
        resume: () => undefined,
        relaunch: () => undefined,
        authenticate: (w: string, tok: string) => (tok === 'tok' ? infos.get(w) : undefined),
      },
    };
  };
  const fl = new Map([
    ['hq', mk('hq', [['v1', 'Vito']])],
    ['api', mk('api', [['a1', 'Ana'], ['b1', 'Bia']])],
  ]);
  const accounts = new Map([
    ['admin', { id: 'admin', role: 'admin' }],
    ['hqOnly', { id: 'hqOnly', role: 'member', floors: ['hq'] }],
    ['apiOnly', { id: 'apiOnly', role: 'member', floors: ['api'] }],
  ]);
  const ctx = { cfg: { dataDir: tmp() }, floors: fl, accounts, workerFloor: (w: string) => [...fl.values()].find((f) => f.workers.get(w)) };
  return ctx as never;
}

async function hook(ctx: never, worker: string, what: string, body?: object, query = '') {
  const res = fakeRes();
  await officeChat(ctx, fakeReq(body ? 'POST' : 'GET', body) as never, res as never, new URL(`http://x/office/chat/${what}?worker=${worker}${query}`));
  return res;
}

async function people(ctx: never, accountId: string | undefined, q: Record<string, string>, guest = false) {
  const res = fakeRes();
  const url = new URL(`http://x/api/whatsoffice/image?${new URLSearchParams(q)}`);
  await whatsOfficeRoutes.read.handle(ctx, { res, url, path: url.pathname, session: { ...(accountId ? { account: { id: accountId } } : {}), guest } } as never);
  return res;
}

test('a worker sends a picture to another, which fetches it; people see it only where they may see the conversation', async () => {
  const ctx = fakeCtx();
  const bad = await hook(ctx, 'v1', 'send', { to: 'Ana@api', message: 'look', image: { data: Buffer.from('{"password":"x"}').toString('base64') } });
  assert.equal(bad.status, 400);
  assert.match(bad.body.toString(), /not an image/);
  const ok = await hook(ctx, 'v1', 'send', { to: 'Ana@api', message: 'the new login page', image: { data: PNG.toString('base64') } });
  assert.equal(ok.status, 200, ok.body.toString());
  const thread = JSON.parse(ok.body.toString()).thread as string;
  const read = JSON.parse((await hook(ctx, 'a1', 'read', {})).body.toString());
  const img = read.conversations[0].messages[0].image;
  assert.equal(img.type, 'image/png');
  // The receiving worker gets the bytes; another worker, not in the conversation, doesn't.
  const got = await hook(ctx, 'a1', 'image', undefined, `&id=${img.id}`);
  assert.equal(got.status, 200);
  assert.equal(got.headers['content-type'], 'image/png');
  assert.equal(got.headers['x-content-type-options'], 'nosniff');
  assert.deepEqual(got.body, PNG);
  assert.equal((await hook(ctx, 'b1', 'image', undefined, `&id=${img.id}`)).status, 404);
  // People: on Ana's floor, through her conversation.
  const q = { floor: 'api', worker: 'a1', thread, image: img.id };
  assert.equal((await people(ctx, 'admin', q)).status, 200);
  assert.deepEqual((await people(ctx, 'apiOnly', q)).body, PNG);
  assert.equal((await people(ctx, 'hqOnly', q)).status, 404, "may not go to Ana's floor");
  assert.equal((await people(ctx, undefined, q, true)).status, 404, 'a guest');
  assert.equal((await people(ctx, 'admin', { ...q, worker: 'b1' })).status, 404, "not Bia's conversation");
  assert.equal((await people(ctx, 'admin', { ...q, image: '../../accounts' })).status, 404);
});

// ---- The command's side ------------------------------------------------------------------------------

test('the command reads only real pictures, following links to the file they point at', () => {
  const dir = tmp();
  writeFileSync(path.join(dir, 'shot.png'), PNG);
  writeFileSync(path.join(dir, 'accounts.json'), '{"accounts":[{"password":"x"}]}');
  writeFileSync(path.join(dir, 'fake.png'), '-----BEGIN OPENSSH PRIVATE KEY-----');
  symlinkSync(path.join(dir, 'shot.png'), path.join(dir, 'link.png'));
  symlinkSync(path.join(dir, 'accounts.json'), path.join(dir, 'sneaky.png'));
  mkdirSync(path.join(dir, 'folder.png'));
  assert.deepEqual(readImage('shot.png', dir), { data: PNG.toString('base64') });
  assert.deepEqual(readImage('link.png', dir), { data: PNG.toString('base64') });
  assert.throws(() => readImage('accounts.json', dir), /not an image/);
  assert.throws(() => readImage('fake.png', dir), /not an image/);
  assert.throws(() => readImage('sneaky.png', dir), /not an image/);
  assert.throws(() => readImage('folder.png', dir), /Not a file/);
  assert.throws(() => readImage('nope.png', dir), /No such file/);
  writeFileSync(path.join(dir, 'huge.png'), Buffer.concat([PNG, Buffer.alloc(10 * 1024 * 1024)]));
  assert.throws(() => readImage('huge.png', dir), /too big/);
});

test('send_message sends the picture, and read_messages saves the ones it gets and gives their paths', async () => {
  const send = CHAT_TOOLS.find((t: { name: string }) => t.name === 'send_message');
  assert.ok(send.inputSchema.properties.image);
  assert.match(send.description, /screenshot/);
  assert.match(CHAT_INSTRUCTIONS, /image/);
  const dir = tmp();
  writeFileSync(path.join(dir, 'chart.png'), PNG);
  const calls: { url: string; body?: unknown }[] = [];
  const id = 'c'.repeat(32);
  const io = {
    cwd: dir,
    env: { AGENT_OFFICE_HOOK_URL: 'http://127.0.0.1:1', AGENT_OFFICE_WORKER_ID: `w${process.pid}`, AGENT_OFFICE_HOOK_TOKEN: 't' },
    send: async (req: { url: string; body?: Buffer }) => {
      calls.push({ url: req.url, body: req.body && JSON.parse(req.body.toString()) });
      if (req.url.includes('/office/chat/image')) return { status: 200, data: PNG };
      if (req.url.includes('/office/chat/read')) return { status: 200, data: Buffer.from(JSON.stringify({ conversations: [{ with: 'Ana (api)', address: 'Ana@api', messages: [{ from: 'Ana', text: 'here', at: new Date(0).toISOString(), image: { id, type: 'image/png', bytes: 72 } }] }] })) };
      return { status: 200, data: Buffer.from(JSON.stringify({ ok: true, to: { name: 'Ana', floor: 'api' } })) };
    },
  };
  await runChatTool('send_message', { to: 'Ana@api', image: 'chart.png' }, io);
  assert.deepEqual(calls.at(-1)!.body, { to: 'Ana@api', message: '', image: { data: PNG.toString('base64') } });
  await assert.rejects(runChatTool('send_message', { to: 'Ana@api', message: 'x', image: 'missing.png' }, io), /No such file/);
  const text = (await runChatTool('read_messages', {}, io)).text;
  const shown = /image: (\S+)/.exec(text)?.[1];
  assert.ok(shown, text);
  assert.deepEqual(readFileSync(shown), PNG);
  assert.match(calls.at(-1)!.url, new RegExp(`/office/chat/image\\?worker=.*&id=${id}`));
  // What came back wasn't a picture: it isn't saved, and the line says so.
  const r = await fetchImages({ conversations: [{ messages: [{ image: { id } }] }] }, async () => Buffer.from('<svg/>'), tmp());
  assert.match(formatRead({ conversations: [{ with: 'x', address: 'x', messages: [{ from: 'x', text: '', at: new Date(0).toISOString(), ...r.conversations[0].messages[0] }] }] }), /couldn't fetch it: what came back was not an image/);
});
