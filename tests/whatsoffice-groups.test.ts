// WhatsOffice's groups (server/whatsoffice/groups.ts, bin/whatsoffice-groups.js): a worker makes a
// #group with workers it may message, a message in it waits for every other member, the ones it
// mentions are told in the same one line as their pair messages (the author never; see
// whatsoffice-quiet.test.ts for who's told when), and reads it with read. Who may be in
// one follows who may message whom, across two accounts' floors, and people only see a group when
// they may go to every member's floor. Names, sizes and members are checked, and the command and
// the MCP tools say the right thing to the office.
import test from 'node:test';
import assert from 'node:assert/strict';
import { WhatsOffice, type WoData, type WoFloor } from '../src/server/whatsoffice/store.ts';
import { MAX_MEMBERS } from '../src/server/whatsoffice/groups.ts';
import { mayEnter } from '../src/server/office/access.ts';
import type { Accounts } from '../src/server/accounts.ts';
import type { WorkerInfo } from '../src/shared/protocol.ts';
import { main, runChatTool, CHAT_TOOLS } from '../bin/whatsoffice.js';

/**
 * An office of three floors: hq and api belong to account A (Vito the CEO on hq, Ana and Bia on api),
 * and lab to account B (Lia). An admin goes everywhere; a member of A only onto hq and api.
 */
function office(opts: { saved?: WoData; busy?: string[]; hqOwner?: string; labOwner?: string } = {}) {
  const typed: Record<string, string[]> = {};
  let saved: WoData | undefined;
  const floorsOf: Record<string, string[]> = { A: ['hq', 'api'], B: ['lab'], ADMIN: ['hq', 'api', 'lab'] };
  const mk = (id: string, owner: string, people: [string, string][]): WoFloor & { infos: Map<string, WorkerInfo> } => {
    const infos = new Map(people.map(([wid, name]) => [wid, { id: wid, name, kind: 'agent', status: opts.busy?.includes(wid) ? 'working' : 'idle' } as WorkerInfo]));
    return {
      id,
      name: id.toUpperCase(),
      infos,
      workers: {
        get: (wid) => infos.get(wid),
        list: () => [...infos.values()],
        ownerOf: () => owner,
        prompt: (wid, text) => void (typed[wid] ??= []).push(text),
        resume: () => undefined,
        relaunch: () => undefined,
      },
    };
  };
  const floors = [mk('hq', opts.hqOwner ?? 'A', [['v', 'Vito']]), mk('api', 'A', [['a', 'Ana'], ['b', 'Bia']]), mk('lab', opts.labOwner ?? 'B', [['l', 'Lia']])];
  let now = 1_000_000;
  const wo = new WhatsOffice(
    {
      floors: () => floors,
      floor: (id) => floors.find((f) => f.id === id),
      may: (owner, floor) => !owner || (floorsOf[owner] ?? []).includes(floor),
      save: (d) => void (saved = JSON.parse(JSON.stringify(d))),
      now: () => (now += 1000),
    },
    opts.saved,
  );
  return { wo, floors, typed, saved: () => saved };
}

const vito = { floor: 'hq', id: 'v' };
const ana = { floor: 'api', id: 'a' };
const bia = { floor: 'api', id: 'b' };
const lia = { floor: 'lab', id: 'l' };

test('a group: made with workers you may message, each told once it was added, messages wait for the others', () => {
  const { wo, typed } = office();
  const r = wo.groups.create(vito, '#backend', 'the payments API', ['Ana@api', 'Bia@api']);
  assert.ok(typeof r !== 'string', String(r));
  assert.deepEqual(r.group.members, ['Vito@hq', 'Ana@api', 'Bia@api']);
  assert.equal(r.group.name, 'backend');
  // Each member hears it was added, in the one line; Vito, who made it, hears nothing.
  assert.match(typed.a[0], /^📬 WhatsOffice: Vito added you to #backend \(the payments API\)\./);
  assert.equal(typed.v, undefined);

  const sent = wo.groups.send(vito, '#backend', '@ana who owns the webhook retries?', 20_000);
  assert.ok(typeof sent !== 'string');
  assert.deepEqual(sent.woke, ['Ana@api']);
  // A message: the member it mentions is told in a line, without the message in it; the others
  // (Bia) wait to hear of it, and the author isn't told.
  assert.match(typed.a[1], /^📬 WhatsOffice: 1 message in #backend \(you are mentioned\)\. Read them with the read_messages tool/);
  assert.doesNotMatch(typed.a[1], /webhook/);
  assert.equal(typed.b.length, 1);
  assert.equal(typed.v, undefined);
  assert.equal(wo.groups.list(bia)[0].unread, 1);
  assert.equal(wo.groups.list(ana)[0].unread, 1);

  // Read with everything else that's waiting, and marked read.
  const read = wo.read(ana);
  assert.ok(typeof read !== 'string');
  assert.equal(read.conversations.length, 1);
  assert.equal(read.conversations[0].address, '#backend');
  assert.match(read.conversations[0].with, /^#backend \(group of 3, about the payments API: Vito@hq, you, Bia@api\)/);
  assert.deepEqual(read.conversations[0].messages.map((m) => `${m.from}: ${m.text}`), ['Vito (HQ): @ana who owns the webhook retries?']);
  assert.equal(wo.groups.list(ana)[0].unread, 0);
  // Its answer goes back to the others; reading the group by name shows what came before.
  wo.groups.send(ana, 'backend', 'I do.', 20_000);
  const all = wo.groups.read(vito, '#backend');
  assert.ok(typeof all !== 'string');
  assert.deepEqual(all[0].messages.map((m) => m.from), ['you', 'you', 'you', 'Ana (API)']);
  assert.equal(all[0].messages[0].text, '— created the group');
});

test('one line for pair and group messages together, and no telling while a worker is busy', () => {
  const { wo, typed, floors } = office({ busy: ['a'] });
  wo.groups.create(vito, 'ops', undefined, ['Ana@api']);
  wo.groups.send(vito, '#ops', 'one', 20_000);
  wo.groups.send(vito, '#ops', 'two', 20_000);
  wo.send(bia, 'Ana@api', 'hi');
  assert.equal(typed.a, undefined, 'busy: it hears once its turn is over');
  floors[1].infos.get('a')!.status = 'done';
  wo.workerChanged('api', floors[1].infos.get('a')!);
  assert.equal(typed.a.length, 1);
  assert.match(typed.a[0], /^📬 WhatsOffice: 3 messages: 1 from Bia \(API\) and 2 in #ops\. Vito added you to #ops\./);
  // Told once: nothing new, nothing more.
  wo.tick();
  assert.equal(typed.a.length, 1);
});

test('names, topics, sizes and members are checked', () => {
  const { wo } = office();
  assert.match(String(wo.groups.create(vito, 'no spaces', undefined, ['Ana@api'])), /Name the group/);
  assert.match(String(wo.groups.create(vito, '-x', undefined, ['Ana@api'])), /Name the group/);
  assert.match(String(wo.groups.create(vito, 'a'.repeat(41), undefined, ['Ana@api'])), /Name the group/);
  assert.match(String(wo.groups.create(vito, 'ok', 'x'.repeat(201), ['Ana@api'])), /topic under 200/);
  assert.match(String(wo.groups.create(vito, 'ok', undefined, ['Nobody@api'])), /^Nobody@api: /);
  assert.match(String(wo.groups.create(vito, 'ok', undefined, Array.from({ length: MAX_MEMBERS + 1 }, () => 'Ana@api'))), /at most 32 members/);
  assert.ok(typeof wo.groups.create(vito, 'incident-42', undefined, ['Ana@api', 'Ana@api', 'v']) !== 'string');
  assert.deepEqual(wo.groups.list(vito)[0].members, ['Vito@hq', 'Ana@api'], 'yourself and the same worker twice count once');
  assert.match(String(wo.groups.create(vito, 'Incident-42', undefined, ['Bia@api'])), /already in a group called #Incident-42/);
  assert.match(String(wo.groups.create(bia, 'incident-42', undefined, ['Ana@api'])), /Ana@api is already in another group called #incident-42/);
  assert.match(String(wo.groups.send(vito, '#incident-42', '   ', 20_000)), /Say what/);
  assert.match(String(wo.groups.send(vito, '#incident-42', 'x'.repeat(20_001), 20_000)), /under 20000/);
  assert.match(String(wo.groups.send(bia, '#incident-42', 'hi', 20_000)), /not in a group called #incident-42/, 'only its members post in it');
  assert.match(String(wo.groups.add(vito, '#incident-42', ['Ana@api'])), /all in it already/);
});

test('across accounts: no adding a worker on a floor you may not reach, nor one a member can’t reach', () => {
  const { wo } = office();
  // Vito (account A) can't reach Lia's floor (account B): she's not someone it may message.
  assert.match(String(wo.groups.create(vito, 'mix', undefined, ['Lia@lab'])), /^Lia@lab: No floor lab you may reach/);
  // Nor can Lia make a group with A's workers.
  assert.match(String(wo.groups.create(lia, 'mix', undefined, ['Vito@hq'])), /^Vito@hq: No floor hq you may reach/);
  assert.equal(wo.groups.list(lia).length, 0);
  // Lia's group stays hers: Vito can't post in it, read it, add to it or find it.
  assert.ok(typeof wo.groups.create(lia, 'lab', undefined, []) !== 'string');
  assert.match(String(wo.groups.send(vito, '#lab', 'hi', 20_000)), /not in a group called #lab/);
  assert.match(String(wo.groups.read(vito, '#lab')), /not in a group called #lab/);
  assert.match(String(wo.groups.add(vito, '#lab', ['Ana@api'])), /not in a group called #lab/);
});

test('a worker whose owner may reach more floors still can’t pull in one a member can’t reach', () => {
  // Vito and Lia run as admins here, who may reach every floor; Ana (account A) can't reach lab.
  const { wo } = office({ hqOwner: 'ADMIN', labOwner: 'ADMIN' });
  assert.ok(typeof wo.groups.create(vito, 'all', undefined, ['Ana@api']) !== 'string');
  assert.match(String(wo.groups.add(vito, '#all', ['Lia@lab'])), /Lia@lab and Ana@api can't reach each other's floors/);
  assert.deepEqual(wo.groups.list(ana)[0].members, ['Vito@hq', 'Ana@api']);
});

test('people see a group only when they may go to every member’s floor, and looking marks nothing read', () => {
  const { wo } = office();
  wo.groups.create(vito, 'backend', undefined, ['Ana@api']);
  wo.groups.send(vito, '#backend', 'hi', 20_000);
  const accounts = {
    get: (id: string) => ({ admin: { role: 'admin' }, memberA: { role: 'member', floors: ['hq', 'api'] }, memberHq: { role: 'member', floors: ['hq'] }, memberB: { role: 'member', floors: ['lab'] } })[id],
  } as unknown as Accounts;
  const see = (accountId: string) => (f: string) => mayEnter(accounts, { accountId }, f);
  assert.equal(wo.groups.ofPeople(vito, see('admin')).length, 1);
  const [g] = wo.groups.ofPeople(ana, see('memberA'));
  assert.equal(g.name, 'backend');
  assert.equal(g.unread, 1);
  assert.equal(g.last?.text, 'hi');
  assert.deepEqual(wo.groups.ofPeople(vito, see('memberHq')), [], "one member's floor is out of reach");
  assert.equal(wo.groups.threadOf(vito, g.id, see('memberHq')), undefined);
  assert.deepEqual(wo.groups.ofPeople(vito, see('memberB')), []);
  const t = wo.groups.threadOf(ana, g.id, see('memberA'))!;
  assert.deepEqual(t.messages.map((m) => [m.event ?? 'text', m.from, m.mine]), [['created', 'Vito', false], ['added', 'Vito', false], ['text', 'Vito', false]]);
  assert.equal(wo.groups.threadOf(bia, g.id, see('admin')), undefined, "not a member's tab");
  assert.equal(wo.groups.list(ana)[0].unread, 1, 'still unread');
});

test('leaving, the last one out takes the group away; groups survive a restart; inbox counts them', () => {
  const first = office();
  first.wo.groups.create(vito, 'backend', undefined, ['Ana@api']);
  first.wo.groups.send(vito, '#backend', 'hi', 20_000);
  assert.deepEqual(first.floors[1].infos.get('a')!.inbox?.unread, 1);
  const again = office({ saved: first.saved() });
  assert.equal(again.wo.groups.list(ana)[0].unread, 1);
  assert.deepEqual(again.wo.groups.leave(ana, '#backend'), { group: 'backend' });
  assert.equal(again.wo.groups.list(ana).length, 0);
  const left = again.wo.groups.read(vito, '#backend');
  assert.ok(typeof left !== 'string');
  assert.equal(left[0].messages.at(-1)!.text, '— left the group');
  again.wo.groups.leave(vito, 'backend');
  assert.equal(again.saved()!.groups!.length, 0);
});

// --- The command and the MCP tools ------------------------------------------------------------------

function fakeOffice(answer: (what: string, body: unknown) => object) {
  const calls: { method: string; what: string; body?: unknown }[] = [];
  const send = async (req: { method: string; url: string; body?: Buffer }) => {
    const what = new URL(req.url).pathname.replace('/office/chat/', '');
    const body = req.body ? JSON.parse(req.body.toString('utf8')) : undefined;
    calls.push({ method: req.method, what, body });
    return { status: 200, data: Buffer.from(JSON.stringify({ ok: true, ...answer(what, body) })) };
  };
  const env = { AGENT_OFFICE_HOOK_URL: 'http://127.0.0.1:1', AGENT_OFFICE_WORKER_ID: 'v', AGENT_OFFICE_HOOK_TOKEN: 't' };
  const out: string[] = [];
  const err: string[] = [];
  return { calls, io: { env, send, out: (s: string) => void out.push(s), err: (s: string) => void err.push(s) }, out, err };
}

const answers = (what: string) =>
  what === 'groups'
    ? { groups: [{ id: 'g1', name: 'backend', members: ['Vito@hq', 'Ana@api'], unread: 2 }] }
    : what === 'group/create' || what === 'group/add'
      ? { group: { id: 'g1', name: 'backend', members: ['Vito@hq', 'Ana@api'] }, added: ['Ana@api'] }
      : what === 'group/leave'
        ? { group: 'backend' }
        : what === 'send'
          ? { group: 'backend', to: 1 }
          : { conversations: [] };

test('whatsoffice group create/add/leave, groups, and send/read with a #group', async () => {
  const f = fakeOffice(answers);
  assert.equal(await main(['group', 'create', 'backend', '--topic', 'payments', 'Ana@api', 'Bia@api'], f.io), 0);
  assert.deepEqual(f.calls.at(-1), { method: 'POST', what: 'group/create', body: { name: 'backend', topic: 'payments', members: ['Ana@api', 'Bia@api'] } });
  assert.match(f.out.at(-1)!, /^Made #backend with Vito@hq, Ana@api/);
  assert.equal(await main(['group', 'add', '#backend', 'Bia@api'], f.io), 0);
  assert.deepEqual(f.calls.at(-1)!.body, { group: '#backend', members: ['Bia@api'] });
  assert.equal(await main(['group', 'leave', '#backend'], f.io), 0);
  assert.deepEqual(f.calls.at(-1), { method: 'POST', what: 'group/leave', body: { group: '#backend' } });
  assert.equal(await main(['groups'], f.io), 0);
  assert.equal(f.calls.at(-1)!.method, 'GET');
  assert.match(f.out.at(-1)!, /^#backend {2}· {2}2 members: Vito@hq, Ana@api {2}· {2}📬 2 unread/);
  assert.equal(await main(['groups', '--json'], f.io), 0);
  assert.equal(JSON.parse(f.out.at(-1)!)[0].name, 'backend');
  assert.equal(await main(['send', '#backend', '--message', 'hello all'], f.io), 0);
  assert.deepEqual(f.calls.at(-1)!.body, { group: '#backend', message: 'hello all' });
  assert.match(f.err.at(-1)!, /^Posted in #backend for its 1 other member\./);
  assert.equal(await main(['send', '--group', 'backend', '--message=hi'], f.io), 0);
  assert.deepEqual(f.calls.at(-1)!.body, { group: 'backend', message: 'hi' });
  assert.equal(await main(['read', '#backend'], f.io), 0);
  assert.deepEqual(f.calls.at(-1)!.body, { group: '#backend' });
  // Pairs still work as they did.
  assert.equal(await main(['read', 'Ana@api'], f.io), 0);
  assert.deepEqual(f.calls.at(-1)!.body, { from: 'Ana@api' });
  // Said wrong: usage, exit 2.
  assert.equal(await main(['group', 'create', 'backend'], f.io), 2);
  assert.match(f.err.join('\n'), /Say who else is in it/);
  assert.equal(await main(['group', 'frobnicate'], f.io), 2);
  assert.equal(await main(['help'], f.io), 0);
  assert.match(f.out.at(-1)!, /whatsoffice group create <name>/);
});

test('the MCP tools: create_group, add_to_group, leave_group, list_groups, and send_message/read_messages with a group', async () => {
  const names = CHAT_TOOLS.map((t: { name: string }) => t.name);
  for (const n of ['list_contacts', 'send_message', 'read_messages', 'list_groups', 'create_group', 'add_to_group', 'leave_group']) assert.ok(names.includes(n), n);
  const f = fakeOffice(answers);
  const io = { env: f.io.env, send: f.io.send };
  assert.match((await runChatTool('create_group', { name: 'backend', members: ['Ana@api'] }, io)).text, /^Made #backend/);
  assert.deepEqual(f.calls.at(-1)!.body, { name: 'backend', members: ['Ana@api'] });
  await runChatTool('add_to_group', { group: '#backend', members: 'Bia@api, Lia@lab' }, io);
  assert.deepEqual(f.calls.at(-1)!.body, { group: '#backend', members: ['Bia@api', 'Lia@lab'] });
  assert.match((await runChatTool('leave_group', { group: 'backend' }, io)).text, /You left #backend/);
  assert.match((await runChatTool('list_groups', {}, io)).text, /#backend/);
  await runChatTool('send_message', { to: '#backend', message: 'hi' }, io);
  assert.deepEqual(f.calls.at(-1)!.body, { group: '#backend', message: 'hi' });
  await runChatTool('send_message', { group: 'backend', message: 'hi' }, io);
  assert.deepEqual(f.calls.at(-1)!.body, { group: 'backend', message: 'hi' });
  await runChatTool('read_messages', { group: '#backend' }, io);
  assert.deepEqual(f.calls.at(-1)!.body, { group: '#backend' });
  await runChatTool('send_message', { to: 'Ana@api', message: 'hi' }, io);
  assert.deepEqual(f.calls.at(-1)!.body, { to: 'Ana@api', message: 'hi' });
});

// --- The office's end of it: /office/chat, as each worker with its own token --------------------------

test('/office/chat groups: the worker’s token says who; members and names are checked; another account’s worker is out of reach', async (t) => {
  const http = await import('node:http');
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const { officeChat } = await import('../src/server/hooks/office-chat.ts');
  const mkFloor = (id: string, owner: string, people: [string, string][]) => {
    const infos = new Map(people.map(([wid, name]) => [wid, { id: wid, name, kind: 'agent', status: 'idle' } as WorkerInfo]));
    return {
      id,
      def: { name: id.toUpperCase() },
      workers: {
        get: (wid: string) => infos.get(wid),
        list: () => [...infos.values()],
        ownerOf: () => owner,
        authenticate: (wid: string, token: string) => (token === `tok-${wid}` ? infos.get(wid) : undefined),
        prompt: () => undefined,
        resume: () => undefined,
        relaunch: () => undefined,
      },
    };
  };
  const floors = new Map([
    ['hq', mkFloor('hq', 'A', [['v', 'Vito']])],
    ['api', mkFloor('api', 'A', [['a', 'Ana']])],
    ['lab', mkFloor('lab', 'B', [['l', 'Lia']])],
  ]);
  const accounts = { get: (id: string) => ({ A: { role: 'member', floors: ['hq', 'api'] }, B: { role: 'member', floors: ['lab'] } })[id] };
  const ctx = {
    cfg: { dataDir: mkdtempSync(path.join(tmpdir(), 'wo-groups-')) },
    floors,
    accounts,
    workerFloor: (wid: string) => [...floors.values()].find((f) => f.workers.get(wid)),
  };
  const server = http.createServer((req, res) => void officeChat(ctx as never, req, res, new URL(req.url!, 'http://office')));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const port = (server.address() as { port: number }).port;
  const ask = async (worker: string, what: string, body?: object, token = `tok-${worker}`) => {
    const r = await fetch(`http://127.0.0.1:${port}/office/chat/${what}?worker=${worker}`, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  };

  assert.equal((await ask('v', 'groups', undefined, 'wrong')).status, 401);
  assert.equal((await ask('v', 'group/create', { name: 'bad name', members: ['Ana@api'] })).status, 400);
  // Lia is another account's: Vito can't add her, and nothing is made.
  const mixed = await ask('v', 'group/create', { name: 'mix', members: ['Ana@api', 'Lia@lab'] });
  assert.equal(mixed.status, 400);
  assert.match(String(mixed.body.error), /^Lia@lab: No floor lab you may reach/);
  assert.deepEqual((await ask('v', 'groups')).body.groups, []);
  // Members that aren't strings are dropped, not trusted.
  const made = await ask('v', 'group/create', { name: 'backend', topic: 'payments', members: ['Ana@api', 42, { x: 1 }] });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  assert.deepEqual((made.body.group as { members: string[] }).members, ['Vito@hq', 'Ana@api']);
  assert.equal((await ask('v', 'send', { to: '#backend', message: 'hello' })).status, 200);
  assert.equal((await ask('v', 'send', { group: 'backend', message: 'x'.repeat(20_001) })).status, 400);
  const groups = (await ask('a', 'groups')).body.groups as { name: string; unread: number }[];
  assert.deepEqual(groups.map((g) => [g.name, g.unread]), [['backend', 1]]);
  const read = await ask('a', 'read', { from: '#backend' });
  assert.deepEqual((read.body.conversations as { messages: { text: string }[] }[])[0].messages.at(-1)!.text, 'hello');
  // Lia sees nothing of it, and can't post in it.
  assert.deepEqual((await ask('l', 'groups')).body.groups, []);
  assert.equal((await ask('l', 'send', { to: '#backend', message: 'hi' })).status, 400);
  assert.deepEqual((await ask('l', 'read', {})).body.conversations, []);
  assert.equal((await ask('a', 'group/leave', { group: '#backend' })).status, 200);
});
