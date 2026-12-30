// The people using the office as WhatsOffice contacts (server/whatsoffice/people.ts, http/routes/inbox.ts):
// a worker sees and writes to only people who may go to its floor (Name@people), each told with a
// toast and a push; a person reads and answers in their inbox, only with workers on floors they may go
// to, and the worker is told of it like any message; guests are never people; it all survives a restart.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WhatsOffice, type WoData, type WoFloor } from '../src/server/whatsoffice/store.ts';
import { NOTE_RATE, type Person } from '../src/server/whatsoffice/people.ts';
import { inboxRoutes } from '../src/server/http/routes/inbox.ts';
import { whatsOfficeOf } from '../src/server/whatsoffice/index.ts';
import type { WorkerInfo } from '../src/shared/protocol.ts';

const ADA: Person = { key: 'acct:ada', name: 'Ada' };
const BEN: Person = { key: 'acct:ben', name: 'Ben' };
const OFFICE: Person = { key: 'office', name: 'Office' };
/** Ada may go to hq, Ben to api, the shared password everywhere. */
const MAY: Record<string, string[]> = { 'acct:ada': ['hq'], 'acct:ben': ['api'], office: ['hq', 'api'] };

function office(saved?: WoData) {
  const typed: Record<string, string[]> = {};
  const notes: { to: string; text: string; from: string }[] = [];
  let data: WoData | undefined;
  const mk = (id: string, people: [string, string][]): WoFloor => {
    const infos = new Map(people.map(([wid, name]) => [wid, { id: wid, name, kind: 'agent', status: 'idle' } as WorkerInfo]));
    return {
      id,
      name: id.toUpperCase(),
      workers: {
        get: (w) => infos.get(w),
        list: () => [...infos.values()],
        ownerOf: () => undefined,
        prompt: (w, text) => void (typed[w] ??= []).push(text),
        resume: () => undefined,
        relaunch: () => undefined,
      },
    };
  };
  const floors = [mk('hq', [['v1', 'Vito']]), mk('api', [['a1', 'Ana']])];
  let now = 1_000_000;
  const wo = new WhatsOffice(
    {
      floors: () => floors,
      floor: (id) => floors.find((f) => f.id === id),
      may: () => true,
      save: (d) => void (data = JSON.parse(JSON.stringify(d))),
      now: () => (now += 1000),
      people: {
        people: () => [ADA, BEN, OFFICE],
        may: (key, floor) => (MAY[key] ?? []).includes(floor),
        notify: (p, from, text) => void notes.push({ to: p.key, text, from: `${from.worker}@${from.floor}` }),
      },
    },
    saved,
  );
  return { wo, typed, notes, data: () => data };
}

const vito = { floor: 'hq', id: 'v1' };
const ana = { floor: 'api', id: 'a1' };

test("a worker sees only people who may go to its floor, and writes to one, who's told", () => {
  const { wo, notes } = office();
  const people = (p: typeof vito) => wo.contacts(p).filter((c) => c.person).map((c) => c.address);
  assert.deepEqual(people(vito), ['Ada@people', 'Office@people']);
  assert.deepEqual(people(ana), ['Ben@people', 'Office@people']);
  assert.match(String(wo.send(vito, 'Ben@people', 'hi')), /No person called Ben who may come to your floor/);
  const r = wo.send(vito, 'ada@people', 'Approve the new pricing page?', { id: 'd'.repeat(32), type: 'image/png', bytes: 9 });
  assert.ok(typeof r !== 'string', String(r));
  assert.deepEqual(r.to, { name: 'Ada', floor: 'people' });
  assert.deepEqual(notes, [{ to: 'acct:ada', text: 'Approve the new pricing page?', from: 'Vito@hq' }]);
  // People looking at Vito's 💬 WhatsOffice tab see it too, the person marked as one.
  const tab = wo.conversationsOf(vito);
  assert.equal(tab[0].members[1].person, true);
  assert.equal(wo.messagesOf(vito, tab[0].id)!.messages[0].image?.id, 'd'.repeat(32));
  // Ada only: Ben doesn't see it, nor can open it by its id.
  assert.equal(wo.people.conversationsOfPerson(ADA)[0].unread, 1);
  assert.deepEqual(wo.people.conversationsOfPerson(BEN), []);
  assert.equal(wo.people.personThread(BEN, { id: tab[0].id }), undefined);
  assert.equal(wo.people.personImage(BEN, tab[0].id, 'd'.repeat(32)), undefined);
  assert.equal(wo.people.personImage(ADA, tab[0].id, 'd'.repeat(32))?.type, 'image/png');
});

test("a person answers in their inbox; the worker is told in its line and reads it like any message", () => {
  const { wo, typed } = office();
  wo.send(vito, 'Ada@people', 'Approve?');
  const conv = wo.people.conversationsOfPerson(ADA)[0];
  const t = wo.people.personThread(ADA, { id: conv.id });
  assert.deepEqual(t?.messages.map((m) => [m.mine, m.text]), [[false, 'Approve?']]);
  assert.equal(wo.people.personUnread(ADA), 0, 'reading marks it read');
  assert.deepEqual(wo.people.personSend(ADA, { id: conv.id }, 'Yes, ship it', 4000), { id: conv.id });
  assert.match(typed.v1.at(-1)!, /^📬 WhatsOffice: 1 message from Ada \(a person, Ada@people\)\./);
  const read = wo.read(vito);
  assert.ok(typeof read !== 'string');
  assert.deepEqual(read.conversations.map((c) => [c.address, c.messages.map((m) => `${m.from}: ${m.text}`)]), [['Ada@people', ['Ada: Yes, ship it']]]);
  const one = wo.read(vito, 'Ada@people');
  assert.ok(typeof one !== 'string');
  assert.equal(one.conversations[0].messages.length, 2);
  assert.equal(wo.people.personSend(ADA, { id: conv.id }, '   ', 4000), 'empty');
});

test('a person writes only to workers on floors they may go to', () => {
  const { wo } = office();
  assert.deepEqual(wo.people.workersForPerson(BEN).map((w) => w.name), ['Ana']);
  assert.deepEqual(wo.people.workersForPerson(OFFICE).map((w) => w.name), ['Vito', 'Ana']);
  assert.equal(wo.people.personSend(BEN, { floor: 'hq', worker: 'v1' }, 'hi', 4000), 'nobody');
  assert.equal(wo.people.personThread(BEN, { floor: 'hq', worker: 'v1' }), undefined);
  const r = wo.people.personSend(BEN, { floor: 'api', worker: 'a1' }, 'hi Ana', 4000);
  assert.ok(typeof r !== 'string');
  // A floor taken away later hides the conversation and stops answers.
  MAY['acct:ben'] = [];
  try {
    assert.deepEqual(wo.people.conversationsOfPerson(BEN), []);
    assert.equal(wo.people.personSend(BEN, { id: r.id }, 'still there?', 4000), 'nobody');
    assert.ok(!wo.contacts(ana).some((c) => c.address === 'Ben@people'));
  } finally {
    MAY['acct:ben'] = ['api'];
  }
});

test("a worker writing in a loop stops pinging people, and it all survives a restart", () => {
  const { wo, notes, data } = office();
  for (let i = 0; i < NOTE_RATE + 5; i++) wo.send(vito, 'Ada@people', `msg ${i}`);
  assert.equal(notes.length, NOTE_RATE);
  assert.equal(wo.people.conversationsOfPerson(ADA)[0].count, NOTE_RATE + 5, 'every message still arrives');
  const again = office(data());
  assert.equal(again.wo.people.conversationsOfPerson(ADA)[0].count, NOTE_RATE + 5);
});

// ---- The inbox's HTTP routes, with a stand-in office ---------------------------------------------------

function fakeCtx(sharedPassword = true) {
  const mk = (id: string, people: [string, string][]) => {
    const infos = new Map(people.map(([wid, name]) => [wid, { id: wid, name, kind: 'agent', status: 'idle' } as WorkerInfo]));
    return { id, def: { name: id }, workers: { get: (w: string) => infos.get(w), list: () => [...infos.values()], ownerOf: () => undefined, prompt: () => undefined, resume: () => undefined, relaunch: () => undefined } };
  };
  const floors = new Map([
    ['hq', mk('hq', [['v1', 'Vito']])],
    ['api', mk('api', [['a1', 'Ana']])],
  ]);
  const list = [
    { id: 'ada', name: 'Ada', role: 'member', floors: ['hq'] },
    { id: 'boss', name: 'Boss', role: 'admin' },
  ];
  const accounts = { get: (id?: string) => list.find((a) => a.id === id), state: () => ({ accounts: list }), sharedPassword };
  const toasts: { to?: string; text: string }[] = [];
  const clients = new Map([['c1', { accountId: 'ada', guest: false }]]);
  const ctx = { cfg: { dataDir: mkdtempSync(path.join(os.tmpdir(), 'wo-people-')) }, floors, accounts, clients, sendTo: (c: { accountId?: string }, m: { text: string }) => void toasts.push({ to: c.accountId, text: m.text }) };
  return { ctx: ctx as never, toasts };
}

async function call(ctx: never, session: object, method: string, pathAndQuery: string, body?: object) {
  const res = { status: 0, body: '', writeHead(s: number) { res.status = s; }, end(b?: string) { res.body = String(b ?? ''); } };
  const data = body ? Buffer.from(JSON.stringify(body)) : undefined;
  const req = {
    method,
    headers: { origin: 'http://office', host: 'office' },
    on(ev: string, fn: (x?: Buffer) => void) {
      if (ev === 'data' && data) queueMicrotask(() => fn(data));
      if (ev === 'end') queueMicrotask(() => queueMicrotask(() => fn()));
      return req;
    },
    destroy() {},
  };
  const url = new URL(`http://office${pathAndQuery}`);
  await inboxRoutes.inbox.handle(ctx, { req, res, url, path: url.pathname, session } as never);
  return { status: res.status, json: res.body ? JSON.parse(res.body) : undefined };
}

test('the inbox: a person reads and answers; guests and floors they may not go to are refused', async () => {
  const { ctx, toasts } = fakeCtx();
  const ada = { account: { id: 'ada' } };
  const wo = whatsOfficeOf(ctx);
  // The office's people: its accounts and the shared password's.
  assert.deepEqual(wo.contacts({ floor: 'hq', id: 'v1' }).filter((c) => c.person).map((c) => c.address), ['Ada@people', 'Boss@people', 'Office@people']);
  assert.deepEqual(wo.contacts({ floor: 'api', id: 'a1' }).filter((c) => c.person).map((c) => c.address), ['Boss@people', 'Office@people']);
  wo.send({ floor: 'hq', id: 'v1' }, 'Ada@people', 'Look at this');
  assert.deepEqual(toasts, [{ to: 'ada', text: '💬 Vito · hq: Look at this' }]);
  const inbox = await call(ctx, ada, 'GET', '/api/inbox');
  assert.equal(inbox.status, 200);
  assert.equal(inbox.json.unread, 1);
  const id = inbox.json.conversations[0].id;
  assert.equal((await call(ctx, ada, 'GET', `/api/inbox/thread?id=${id}`)).json.messages[0].text, 'Look at this');
  assert.deepEqual((await call(ctx, ada, 'GET', '/api/inbox/workers')).json.workers.map((w: { name: string }) => w.name), ['Vito']);
  assert.equal((await call(ctx, ada, 'POST', '/api/inbox/send', { id, text: 'Nice!' })).status, 200);
  assert.equal((await call(ctx, ada, 'POST', '/api/inbox/send', { floor: 'api', worker: 'a1', text: 'hi' })).status, 404, "Ada may not go to api");
  assert.equal((await call(ctx, ada, 'GET', '/api/inbox/thread?floor=api&worker=a1')).status, 404);
  assert.equal((await call(ctx, ada, 'POST', '/api/inbox/send', { id, text: 'x', image: Buffer.from('#!/bin/sh').toString('base64') })).status, 400, 'not an image');
  assert.equal((await call(ctx, { guest: true }, 'GET', '/api/inbox')).status, 403);
  assert.equal((await call(ctx, { account: { id: 'gone' } }, 'GET', '/api/inbox')).status, 403, 'an account that is gone');
  // The shared password's people are one person, everywhere; with it off, nobody is.
  assert.deepEqual((await call(ctx, {}, 'GET', '/api/inbox/workers')).json.workers.map((w: { name: string }) => w.name), ['Vito', 'Ana']);
  const off = fakeCtx(false);
  assert.equal((await call(off.ctx, {}, 'GET', '/api/inbox')).status, 403);
  assert.ok(!whatsOfficeOf(off.ctx).contacts({ floor: 'hq', id: 'v1' }).some((c) => c.address === 'Office@people'));
});
