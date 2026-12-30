// 🎙️ Workers' voice messages (server/voice/, http/routes/voice.ts): the ElevenLabs key comes only from
// the office's environment and never reaches a child process or a browser; a worker's text is spoken
// with its voice (ElevenLabs mocked here, no network) and kept like a picture, only for people, within
// the limits, else sent as text with a note (or, with no key, read aloud by the browser); people hear
// it only through a conversation they may see, a range at a time; and a worker's voice is picked in its ⚙️.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ElevenLabs, ttsConfig, type TtsFetch } from '../src/server/voice/elevenlabs.ts';
import { isTtsEnv, takeTtsEnv } from '../src/server/voice/env.ts';
import { isMp3, sendAudio } from '../src/server/voice/audio.ts';
import { MAX_VOICE_CHARS, RATE_MAX, setVoiceOf, VoiceOffice } from '../src/server/voice/index.ts';
import { childEnv } from '../src/server/workers/env.ts';
import { officeChat } from '../src/server/hooks/office-chat.ts';
import { voiceRoutes } from '../src/server/http/routes/voice.ts';
import { inboxRoutes } from '../src/server/http/routes/inbox.ts';
import { stripVoiceTags, voiceParts } from '../src/shared/voice.ts';
import type { WorkerInfo } from '../src/shared/protocol.ts';
import { CHAT_TOOLS, main } from '../bin/whatsoffice.js';

const KEY = 'sk_test_secret_key_123';
const MP3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(32_000, 7)]);
const tmp = () => mkdtempSync(path.join(os.tmpdir(), 'voice-'));

/** A stand-in for ElevenLabs: what was asked, and voices and sound to answer with. */
function fakeEleven(opts: { fail?: number } = {}) {
  const calls: { url: string; headers: Record<string, string>; body?: string }[] = [];
  const fetchFn: TtsFetch = async (url, init) => {
    calls.push({ url, headers: init.headers, body: init.body });
    const json = async () => (url.includes('/v2/voices') ? { voices: [{ voice_id: 'v-rachel', name: 'Rachel', labels: { accent: 'american' }, preview_url: 'https://storage.example/rachel.mp3' }, { voice_id: 'v-bia', name: 'Bia' }], has_more: false } : { detail: { message: `bad key ${KEY}`.replace(KEY, 'invalid') } });
    if (url.includes('/v1/text-to-speech/') && opts.fail) return { ok: false, status: opts.fail, json, arrayBuffer: async () => new ArrayBuffer(0) };
    const bytes = url.includes('/v1/text-to-speech/') || url.startsWith('https://storage.example/') ? MP3 : Buffer.alloc(0);
    return { ok: true, status: 200, json, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) as ArrayBuffer };
  };
  return { calls, fetchFn };
}

test('the settings come from the environment, and are taken out of it and of every child process', () => {
  const env: NodeJS.ProcessEnv = { ELEVENLABS_API_KEY: ` ${KEY} `, ELEVENLABS_MODEL: 'eleven_v3_alpha', ELEVENLABS_DAILY_CHARS: '500', PATH: '/bin' };
  const cfg = takeTtsEnv(env);
  assert.deepEqual(cfg, { key: KEY, model: 'eleven_v3_alpha', defaultVoice: undefined, dailyChars: 500 });
  assert.deepEqual(env, { PATH: '/bin' }, 'nothing of ElevenLabs left in it');
  assert.deepEqual(ttsConfig({}), { key: undefined, model: 'eleven_v3', defaultVoice: undefined, dailyChars: 20_000 });
  assert.ok(isTtsEnv('ELEVENLABS_API_KEY') && isTtsEnv('elevenlabs_whatever') && !isTtsEnv('PATH'));
  // A worker's environment never has it, even if something put it back in the office's.
  process.env.ELEVENLABS_API_KEY = KEY;
  process.env.ELEVENLABS_DEFAULT_VOICE = 'v-bia';
  try {
    const worker = childEnv();
    assert.ok(!Object.keys(worker).some((k) => k.startsWith('ELEVENLABS_')), 'no ELEVENLABS_* in a worker');
    assert.ok(!Object.values(worker).includes(KEY));
    assert.ok(worker.PATH !== undefined, 'the rest is there');
  } finally {
    delete process.env.ELEVENLABS_API_KEY;
    delete process.env.ELEVENLABS_DEFAULT_VOICE;
  }
});

test('ElevenLabs: the voices, kept a while, and a text spoken as an MP3 with v3, its key only in the header', async () => {
  const { calls, fetchFn } = fakeEleven();
  const tts = new ElevenLabs({ key: KEY, model: 'eleven_v3', dailyChars: 1000 }, fetchFn);
  const voices = await tts.voices();
  assert.deepEqual(voices.map((v) => [v.id, v.name, v.about]), [['v-rachel', 'Rachel', 'american'], ['v-bia', 'Bia', undefined]]);
  await tts.voices();
  assert.equal(calls.length, 1, 'kept');
  assert.match(calls[0].url, /^https:\/\/api\.elevenlabs\.io\/v2\/voices\?/);
  assert.equal(await tts.voiceFor('gone'), 'v-rachel', 'the first, when its own is gone');
  assert.equal(await tts.voiceFor('v-bia'), 'v-bia');
  const sound = await tts.speak('v-bia', '[laughs] Pronto!');
  assert.ok(Buffer.isBuffer(sound) && isMp3(sound));
  const call = calls.at(-1)!;
  assert.equal(call.url, 'https://api.elevenlabs.io/v1/text-to-speech/v-bia?output_format=mp3_44100_128');
  assert.equal(call.headers['xi-api-key'], KEY);
  assert.deepEqual(JSON.parse(call.body!), { text: '[laughs] Pronto!', model_id: 'eleven_v3' });
  assert.ok(!call.url.includes(KEY));
  assert.equal(await tts.speak('../v1/user', 'x'), 'no such voice');
  // A refusal says why, never with the key.
  const failing = new ElevenLabs({ key: KEY, model: 'eleven_v3', dailyChars: 1000 }, fakeEleven({ fail: 401 }).fetchFn);
  const why = await failing.speak('v-bia', 'hi');
  assert.equal(typeof why, 'string');
  assert.match(why as string, /401/);
  assert.ok(!(why as string).includes(KEY));
  // Without a key, nothing is asked.
  assert.deepEqual(await new ElevenLabs({ model: 'eleven_v3', dailyChars: 1 }, async () => assert.fail('no call')).voices(), []);
});

test('speaking: only within the limits; past them it goes as text with a note, and without a key it is read aloud', async () => {
  const { fetchFn } = fakeEleven();
  let now = Date.UTC(2026, 11, 30, 12);
  const v = new VoiceOffice(path.join(tmp(), 'voice.json'), tmp(), { key: KEY, model: 'eleven_v3', dailyChars: 30 }, fetchFn, () => now);
  assert.match((await v.speak('hq', 'v1', 'x'.repeat(MAX_VOICE_CHARS + 1))) as string, /at most 1000/);
  const ok = await v.speak('hq', 'v1', 'Feito! [laughs]');
  assert.ok(typeof ok !== 'string' && ok.voice?.id && /^[0-9a-f]{32}$/.test(ok.voice.id));
  assert.deepEqual(v.clips.read((ok as { voice: { id: string } }).voice), MP3);
  assert.equal(v.left(), 30 - 'Feito! [laughs]'.length);
  const over = await v.speak('hq', 'v1', 'This one is far too long for today.');
  assert.ok(typeof over !== 'string' && !over.voice && /budget/.test(over.note!));
  now += 24 * 3_600_000;
  assert.equal(v.left(), 30, 'a new day');
  // A worker's hourly rate.
  const many = new VoiceOffice(undefined, tmp(), { key: KEY, model: 'eleven_v3', dailyChars: 1e6 }, fetchFn, () => now);
  for (let i = 0; i < RATE_MAX; i++) assert.ok(((await many.speak('hq', 'v1', 'hi')) as { voice?: object }).voice);
  const rated = await many.speak('hq', 'v1', 'hi');
  assert.ok(typeof rated !== 'string' && !rated.voice && /last hour/.test(rated.note!));
  // No key: a voice message with no sound, which the browser reads aloud.
  const none = await new VoiceOffice(undefined, tmp(), { model: 'eleven_v3', dailyChars: 100 }, fetchFn).speak('hq', 'v1', 'Olá');
  assert.ok(typeof none !== 'string' && none.voice && none.voice.id === undefined && /ELEVENLABS_API_KEY/.test(none.note!));
});

test('the transcript: audio tags taken out to read, set apart to show', () => {
  assert.equal(stripVoiceTags('[excited] Terminei o deploy! [laughs] Tudo verde [pause] .'), 'Terminei o deploy! Tudo verde.');
  assert.deepEqual(voiceParts('Oi [whispers] segredo'), [{ text: 'Oi ' }, { text: '[whispers]', tag: true }, { text: ' segredo' }]);
});

// ---- Through the hook server and the HTTP routes, with a stand-in office ------------------------------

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

function fakeReq(method: string, body?: object, headers: Record<string, string> = {}) {
  const data = body ? Buffer.from(JSON.stringify(body)) : Buffer.alloc(0);
  const handlers: Record<string, ((x?: Buffer) => void)[]> = {};
  const req = {
    method,
    headers: { authorization: 'Bearer tok', origin: 'http://office', host: 'office', ...headers },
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

function fakeCtx(key: string | null = KEY) {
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
  const floors = new Map([
    ['hq', mk('hq', [['v1', 'Vito']])],
    ['api', mk('api', [['a1', 'Ana']])],
  ]);
  const list = [
    { id: 'ada', name: 'Ada', role: 'member', floors: ['hq'] },
    { id: 'ben', name: 'Ben', role: 'member', floors: ['hq'] },
  ];
  const accounts = { get: (id?: string) => list.find((a) => a.id === id), state: () => ({ accounts: list }), sharedPassword: false };
  const toasts: { to?: string; text: string }[] = [];
  const clients = new Map([['c1', { accountId: 'ada', guest: false }]]);
  const dir = tmp();
  const ctx = {
    cfg: { dataDir: dir },
    floors,
    accounts,
    clients,
    workerFloor: (w: string) => [...floors.values()].find((f) => f.workers.get(w)),
    sendTo: (c: { accountId?: string }, m: { text: string }) => void toasts.push({ to: c.accountId, text: m.text }),
  };
  const eleven = fakeEleven();
  setVoiceOf(ctx as never, new VoiceOffice(path.join(dir, 'voice.json'), path.join(dir, 'clips'), { key: key ?? undefined, model: 'eleven_v3', dailyChars: 20_000 }, eleven.fetchFn));
  return { ctx: ctx as never, toasts, eleven };
}

async function hook(ctx: never, worker: string, body: object) {
  const res = fakeRes();
  await officeChat(ctx, fakeReq('POST', body) as never, res as never, new URL(`http://x/office/chat/send?worker=${worker}`));
  return { status: res.status, json: JSON.parse(res.body.toString() || '{}') };
}

async function route(r: typeof voiceRoutes.voice | typeof inboxRoutes.inbox, ctx: never, session: object, method: string, pathAndQuery: string, body?: object, headers?: Record<string, string>) {
  const res = fakeRes();
  const url = new URL(`http://office${pathAndQuery}`);
  await r.handle(ctx, { req: fakeReq(method, body, headers), res, url, path: url.pathname, session } as never);
  return res;
}

test('a voice message goes only to a person, who hears it in their inbox; nobody else does', async () => {
  const { ctx, toasts } = fakeCtx();
  const ada = { account: { id: 'ada' } };
  const toWorker = await hook(ctx, 'v1', { to: 'Ana@api', message: 'hi', voice: true });
  assert.equal(toWorker.status, 400);
  assert.match(toWorker.json.error, /only to people/);
  assert.equal((await hook(ctx, 'v1', { to: '#team', message: 'hi', voice: true })).status, 400);
  const sent = await hook(ctx, 'v1', { to: 'Ada@people', message: '[excited] O deploy terminou!', voice: true });
  assert.equal(sent.status, 200, JSON.stringify(sent.json));
  assert.equal(sent.json.voice, true);
  assert.deepEqual(toasts, [{ to: 'ada', text: '🎙️ Voice message from Vito · hq' }]);
  const inbox = JSON.parse((await route(inboxRoutes.inbox, ctx, ada, 'GET', '/api/inbox')).body.toString());
  const id = inbox.conversations[0].id;
  assert.equal(inbox.conversations[0].last.voice, true);
  const thread = JSON.parse((await route(inboxRoutes.inbox, ctx, ada, 'GET', `/api/inbox/thread?id=${id}`)).body.toString());
  const m = thread.messages[0];
  assert.equal(m.text, '[excited] O deploy terminou!');
  assert.ok(/^[0-9a-f]{32}$/.test(m.voice.id) && m.voice.ms > 0);
  // Ada hears it, as an MP3 never sniffed as anything else, a range at a time too.
  const got = await route(voiceRoutes.voice, ctx, ada, 'GET', `/api/voice/inbox?id=${id}&voice=${m.voice.id}`);
  assert.equal(got.status, 200);
  assert.equal(got.headers['content-type'], 'audio/mpeg');
  assert.equal(got.headers['x-content-type-options'], 'nosniff');
  assert.deepEqual(got.body, MP3);
  const part = await route(voiceRoutes.voice, ctx, ada, 'GET', `/api/voice/inbox?id=${id}&voice=${m.voice.id}`, undefined, { range: 'bytes=0-9' });
  assert.equal(part.status, 206);
  assert.equal(part.headers['content-range'], `bytes 0-9/${MP3.length}`);
  assert.deepEqual(part.body, MP3.subarray(0, 10));
  // Ben, a guest, or a made-up id: no.
  assert.equal((await route(voiceRoutes.voice, ctx, { account: { id: 'ben' } }, 'GET', `/api/voice/inbox?id=${id}&voice=${m.voice.id}`)).status, 404);
  assert.equal((await route(voiceRoutes.voice, ctx, { guest: true }, 'GET', `/api/voice/inbox?id=${id}&voice=${m.voice.id}`)).status, 403);
  assert.equal((await route(voiceRoutes.voice, ctx, ada, 'GET', `/api/voice/inbox?id=${id}&voice=../../accounts`)).status, 404);
  // In Vito's 💬 tab, for whoever may go to hq.
  const tab = `/api/voice/worker?floor=hq&worker=v1&thread=${id}&voice=${m.voice.id}`;
  assert.equal((await route(voiceRoutes.voice, ctx, { account: { id: 'ben' } }, 'GET', tab)).status, 200);
  assert.equal((await route(voiceRoutes.voice, ctx, { account: { id: 'ben' } }, 'GET', tab.replace('floor=hq&worker=v1', 'floor=api&worker=a1'))).status, 404);
});

test('without a key the voice message still goes, as text the browser reads aloud, and the worker is told', async () => {
  const { ctx, eleven } = fakeCtx(null);
  const sent = await hook(ctx, 'v1', { to: 'Ada@people', message: 'Olá [laughs]', voice: true });
  assert.equal(sent.status, 200);
  assert.match(sent.json.note, /ELEVENLABS_API_KEY/);
  assert.equal(eleven.calls.length, 0);
  const inbox = JSON.parse((await route(inboxRoutes.inbox, ctx, { account: { id: 'ada' } }, 'GET', '/api/inbox')).body.toString());
  const thread = JSON.parse((await route(inboxRoutes.inbox, ctx, { account: { id: 'ada' } }, 'GET', `/api/inbox/thread?id=${inbox.conversations[0].id}`)).body.toString());
  assert.deepEqual(thread.messages[0].voice, {});
  const voices = JSON.parse((await route(voiceRoutes.voice, ctx, { account: { id: 'ada' } }, 'GET', '/api/voice/voices?floor=hq&worker=v1')).body.toString());
  assert.deepEqual(voices, { enabled: false, voices: [] });
});

test("a worker's voice is picked in its ⚙️ by whoever may go to its floor, and it speaks with it", async () => {
  const { ctx, eleven } = fakeCtx();
  const ada = { account: { id: 'ada' } };
  const list = JSON.parse((await route(voiceRoutes.voice, ctx, ada, 'GET', '/api/voice/voices?floor=hq&worker=v1')).body.toString());
  assert.equal(list.enabled, true);
  assert.deepEqual(list.voices.map((v: { id: string }) => v.id), ['v-rachel', 'v-bia']);
  assert.equal(list.default, 'v-rachel');
  assert.ok(!JSON.stringify(list).includes(KEY) && !JSON.stringify(list).includes('storage.example'), 'no key, no preview address');
  assert.equal((await route(voiceRoutes.voice, ctx, { account: { id: 'ada' } }, 'GET', '/api/voice/voices?floor=api&worker=a1')).status, 404, 'not her floor');
  assert.equal((await route(voiceRoutes.voice, ctx, ada, 'POST', '/api/voice/pick', { floor: 'hq', worker: 'v1', voice: 'nope' })).status, 400);
  assert.equal((await route(voiceRoutes.voice, ctx, ada, 'POST', '/api/voice/pick', { floor: 'api', worker: 'a1', voice: 'v-bia' })).status, 404);
  assert.equal((await route(voiceRoutes.voice, ctx, ada, 'POST', '/api/voice/pick', { floor: 'hq', worker: 'v1', voice: 'v-bia' }, { origin: 'http://evil' })).status, 403);
  assert.equal((await route(voiceRoutes.voice, ctx, ada, 'POST', '/api/voice/pick', { floor: 'hq', worker: 'v1', voice: 'v-bia' })).status, 200);
  await hook(ctx, 'v1', { to: 'Ada@people', message: 'Oi', voice: true });
  assert.match(eleven.calls.at(-1)!.url, /\/v1\/text-to-speech\/v-bia\?/);
  // Its sample, through the office.
  const sample = await route(voiceRoutes.voice, ctx, ada, 'GET', '/api/voice/preview?floor=hq&voice=v-rachel');
  assert.equal(sample.status, 200);
  assert.equal(sample.headers['content-type'], 'audio/mpeg');
});

test('the command and the tool: --voice and voice: true ask for a voice message, with time to speak it', async () => {
  const send = CHAT_TOOLS.find((t) => t.name === 'send_message')!;
  assert.equal((send.inputSchema.properties as Record<string, { type: string; description: string }>).voice.type, 'boolean');
  assert.match((send.inputSchema.properties as Record<string, { description: string }>).voice.description, /\[laughs\].*\[whispers\]/);
  const asked: { body: { voice?: boolean; to?: string }; timeout: number }[] = [];
  const io = {
    env: { AGENT_OFFICE_HOOK_URL: 'http://office', AGENT_OFFICE_WORKER_ID: 'v1', AGENT_OFFICE_HOOK_TOKEN: 'tok' },
    send: async (r: { body: Buffer; timeout: number }) => {
      asked.push({ body: JSON.parse(r.body.toString()), timeout: r.timeout });
      return { status: 200, data: Buffer.from(JSON.stringify({ ok: true, voice: true, to: { name: 'Ada', floor: 'people' } })) };
    },
    err: (s: string) => void asked.push({ body: { to: s }, timeout: 0 }),
    out: () => undefined,
  };
  assert.equal(await main(['send', 'Ada@people', '--voice', '--message', 'Pronto!'], io as never), 0);
  assert.equal(asked[0].body.voice, true);
  assert.ok(asked[0].timeout >= 60_000);
  assert.match(String(asked[1].body.to), /Voice message sent to Ada/);
});

test('sendAudio refuses a range past the end', () => {
  const res = fakeRes();
  sendAudio({ headers: { range: 'bytes=999999-' } } as never, res as never, MP3, 'x');
  assert.equal(res.status, 416);
});

test('a worker chooses its own voice; one a person picked in its ⚙️ stands; speaking with none says to choose', async () => {
  const { workerVoices, chooseVoice } = await import('../src/server/voice/worker.ts');
  const { fetchFn } = fakeEleven();
  const v = new VoiceOffice(path.join(tmp(), 'voice.json'), path.join(tmp(), 'clips'), ttsConfig({ ELEVENLABS_API_KEY: KEY }), fetchFn);
  const list = (await workerVoices(v, 'f', 'w')).body as { enabled: boolean; voices: { id: string; about?: string }[]; mine?: string };
  assert.equal(list.enabled, true);
  assert.deepEqual(list.voices.map((x) => x.id), ['v-rachel', 'v-bia']);
  assert.equal(list.mine, undefined);
  const first = await v.speak('f', 'w', 'Oi');
  assert.ok(typeof first === 'object' && first.voice && /choose_voice/.test(first.note ?? ''), 'told to choose');
  assert.equal((await chooseVoice(v, 'f', 'w', 'v-nope')).status, 400);
  assert.equal((await chooseVoice(v, 'f', 'w', 'v-bia')).status, 200);
  assert.equal(v.picked('f', 'w'), 'v-bia');
  assert.equal(v.pickedBy('f', 'w'), 'worker');
  const again = await v.speak('f', 'w', 'Oi de novo');
  assert.ok(typeof again === 'object' && again.voice && !again.note, 'no nudge once chosen');
  assert.equal((await chooseVoice(v, 'f', 'w', 'v-rachel')).status, 200, 'it may change its mind');
  v.pick('f', 'w', 'v-bia');
  assert.equal(v.pickedBy('f', 'w'), 'person');
  const refused = await chooseVoice(v, 'f', 'w', 'v-rachel');
  assert.equal(refused.status, 400, "a person's pick stands");
  assert.equal(v.picked('f', 'w'), 'v-bia');
  v.pick('f', 'w', '');
  assert.equal((await chooseVoice(v, 'f', 'w', 'v-rachel')).status, 200, 'back to the default, the worker chooses again');
  const reloaded = new VoiceOffice(path.join(path.dirname((v as unknown as { file: string }).file), 'voice.json'), path.join(tmp(), 'clips'), ttsConfig({ ELEVENLABS_API_KEY: KEY }), fetchFn);
  assert.equal(reloaded.pickedBy('f', 'w'), 'worker', 'kept through a restart');
});
