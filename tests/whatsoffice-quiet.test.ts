// Keeping WhatsOffice's groups cheap (server/whatsoffice/quiet.ts): a group message wakes only the
// members it @mentions (or all, with @all / @todos); the others hear of it in a line they get anyway,
// when they finish a turn of their own (not one a line of only those started), or in a digest once it
// has waited DIGEST_MS, never while asleep. A group takes GROUP_RATE messages an hour and is paused
// past that, and counts its messages and wake-ups a day, for list_groups and the 💬 tab.
import test from 'node:test';
import assert from 'node:assert/strict';
import { WhatsOffice, type WoData, type WoFloor } from '../src/server/whatsoffice/store.ts';
import { bump, DIGEST_MS, GROUP_RATE, GROUP_RATE_MS, mentions, spendOf, tellLine } from '../src/server/whatsoffice/quiet.ts';
import type { WorkerInfo, WorkerStatus } from '../src/shared/protocol.ts';
import { formatRead, CHAT_INSTRUCTIONS, CHAT_TOOLS } from '../bin/whatsoffice.js';
import { formatGroups, postedTo, GROUP_RATE as BIN_GROUP_RATE } from '../bin/whatsoffice-groups.js';

/** Vito on hq, Ana, Bia and another Ana on api and lab, all one account's, with a clock to move. */
function office(saved?: WoData) {
  const typed: Record<string, string[]> = {};
  const clock = { t: Date.UTC(2027, 0, 1, 12, 0) };
  let kept: WoData | undefined;
  const mk = (id: string, people: [string, string][]): WoFloor & { infos: Map<string, WorkerInfo> } => {
    const infos = new Map(people.map(([wid, name]) => [wid, { id: wid, name, kind: 'agent', status: 'idle' } as WorkerInfo]));
    return {
      id,
      name: id.toUpperCase(),
      infos,
      workers: {
        get: (wid) => infos.get(wid),
        list: () => [...infos.values()],
        ownerOf: () => 'A',
        prompt: (wid, text) => void (typed[wid] ??= []).push(text),
        resume: () => undefined,
        relaunch: () => undefined,
      },
    };
  };
  const floors = [mk('hq', [['v', 'Vito']]), mk('api', [['a', 'Ana'], ['b', 'Bia']]), mk('lab', [['a2', 'Ana'], ['s', 'Sol 🐚']])];
  const wo = new WhatsOffice({ floors: () => floors, floor: (id) => floors.find((f) => f.id === id), may: () => true, save: (d) => void (kept = JSON.parse(JSON.stringify(d))), now: () => clock.t }, saved);
  /** A worker's status changes, as the office hears of it. */
  const set = (floor: string, id: string, status: WorkerStatus) => {
    const w = floors.find((f) => f.id === floor)!.infos.get(id)!;
    w.status = status;
    wo.workerChanged(floor, w);
  };
  /** A turn of its own: working, then idle. */
  const turn = (floor: string, id: string) => {
    set(floor, id, 'working');
    set(floor, id, 'idle');
  };
  return { wo, typed, clock, set, turn, saved: () => kept };
}

const vito = { floor: 'hq', id: 'v' };
const ana = { floor: 'api', id: 'a' };
const bia = { floor: 'api', id: 'b' };

test('mentions: @name in any case, @name@floor when names clash, @all / @todos, only members, never the author', () => {
  const m = [
    { floor: 'hq', id: 'v', name: 'Vito', floorName: 'HQ' },
    { floor: 'api', id: 'a', name: 'Ana', floorName: 'API' },
    { floor: 'lab', id: 'a2', name: 'Ana', floorName: 'Lab' },
    { floor: 'api', id: 'b', name: 'Bia', floorName: 'API' },
    { floor: 'lab', id: 's', name: 'Sol 🐚', floorName: 'Lab' },
  ];
  const to = (text: string) => mentions(text, m, vito);
  assert.deepEqual(to('@bia can you look?').to, ['api:b']);
  assert.deepEqual(to('@BIA, and @Sol.').to, ['api:b', 'lab:s']);
  assert.deepEqual(to('@Ana@api please').to, ['api:a'], 'that Ana only');
  assert.deepEqual(to('@Ana@Lab please').to, ['lab:a2'], 'by the floor’s name too');
  assert.deepEqual(to('@Ana please').to.sort(), ['api:a', 'lab:a2'], 'a name two share: both');
  assert.deepEqual(to('ana@api.com, bia@x, @Biatriz, @Vito, @Nobody').to, [], 'addresses, longer names, the author and strangers wake nobody');
  assert.deepEqual(to('@all: deploy at 5'), { all: true, to: ['api:a', 'lab:a2', 'api:b', 'lab:s'] });
  assert.equal(to('@todos atenção').all, true);
  assert.equal(to('@allison').all, false);
  assert.equal(to('mail me@all.com').all, false);
});

test('a group message wakes only whom it mentions; the rest hear of it after a turn of their own, or in a digest', () => {
  const { wo, typed, clock, set, turn } = office();
  wo.groups.create(vito, 'backend', undefined, ['Ana@api', 'Bia@api']);
  assert.equal(typed.b.length, 1, 'told it was added');
  const quiet = wo.groups.send(vito, '#backend', 'Deployed v2 to staging.', 20_000);
  assert.ok(typeof quiet !== 'string');
  assert.deepEqual(quiet.woke, []);
  assert.equal(typed.a.length, 1);
  assert.equal(typed.b.length, 1, 'not woken');
  // Ticks don't tell it either, until the message has waited DIGEST_MS.
  wo.tick();
  assert.equal(typed.b.length, 1);
  // Bia finishes a turn of its own: now it hears, in a line that says none of it is for it.
  turn('api', 'b');
  assert.equal(typed.b.length, 2);
  assert.match(typed.b[1], /^📬 WhatsOffice: 1 new message in #backend \(none for you specifically\)\. Catch up with read_messages if it matters/);
  // The turn that line starts doesn't start another when it ends, even with more waiting.
  wo.groups.send(vito, '#backend', 'And prod.', 20_000);
  turn('api', 'b');
  assert.equal(typed.b.length, 2);
  // A turn of its own after that does.
  turn('api', 'b');
  assert.equal(typed.b.length, 3);
  // A mention wakes it at once, idle or not (busy: once its turn is over).
  set('api', 'a', 'working');
  wo.groups.send(vito, '#backend', '@Ana @Bia review please', 20_000);
  assert.equal(typed.b.length, 4);
  assert.match(typed.b[3], /1 message in #backend \(you are mentioned\)/);
  assert.equal(typed.a.length, 1, 'busy');
  set('api', 'a', 'idle');
  assert.equal(typed.a.length, 2);
  // Both unmentioned messages came along in the line the mention gave it.
  assert.match(typed.a[1], /^📬 WhatsOffice: 3 messages in #backend \(you are mentioned\)\./);

  // The digest: an idle worker that never finishes a turn hears after DIGEST_MS, at most that often.
  wo.read(ana);
  wo.groups.send(vito, '#backend', 'fyi 1', 20_000);
  clock.t += DIGEST_MS - 1000;
  wo.tick();
  assert.equal(typed.a.length, 2);
  clock.t += 1000;
  wo.tick();
  assert.equal(typed.a.length, 3);
  assert.match(typed.a[2], /none for you specifically/);
  wo.groups.send(vito, '#backend', 'fyi 2', 20_000);
  clock.t += DIGEST_MS / 2;
  wo.tick();
  assert.equal(typed.a.length, 3, 'not twice in DIGEST_MS');
});

test('an asleep worker isn’t woken for group messages that don’t mention it, only for one that does', () => {
  const { wo, typed, set, clock } = office();
  wo.groups.create(vito, 'ops', undefined, ['Bia@api']);
  set('api', 'b', 'working');
  set('api', 'b', 'exited');
  wo.groups.send(vito, '#ops', 'quiet', 20_000);
  clock.t += DIGEST_MS * 2;
  wo.tick();
  assert.equal(typed.b.length, 1, 'only that it was added');
  wo.groups.send(vito, '#ops', '@all wake up', 20_000);
  assert.equal(typed.b.length, 2);
});

test(`a group takes ${GROUP_RATE} messages in a rolling hour, then it’s paused, and says until when`, () => {
  const { wo, clock } = office();
  wo.groups.create(vito, 'chatty', undefined, ['Ana@api']);
  const first = clock.t;
  for (let i = 0; i < GROUP_RATE; i++) {
    const r = wo.groups.send(i % 2 ? ana : vito, '#chatty', `msg ${i}`, 20_000);
    assert.ok(typeof r !== 'string', String(r));
    clock.t += 60_000;
  }
  const refused = wo.groups.send(vito, '#chatty', 'one more', 20_000);
  assert.equal(typeof refused, 'string');
  assert.match(String(refused), /^#chatty is paused until 13:00 UTC \(in \d+ min\): it reached 30 messages this hour\. Put what matters in one message then, or message the one person directly/);
  const listed = wo.groups.list(vito)[0];
  assert.equal(listed.pausedUntil, new Date(first + GROUP_RATE_MS).toISOString());
  assert.equal(wo.groups.ofPeople(vito, () => true)[0].pausedUntil, first + GROUP_RATE_MS);
  // Pair messages still go.
  assert.ok(typeof wo.send(vito, 'Ana@api', 'direct') !== 'string');
  clock.t = first + GROUP_RATE_MS + 1;
  assert.ok(typeof wo.groups.send(vito, '#chatty', 'back', 20_000) !== 'string');
  // Rolling: that took the place of the first, so it's paused again until the second falls out.
  assert.equal(wo.groups.list(vito)[0].pausedUntil, new Date(first + 60_000 + GROUP_RATE_MS).toISOString());
});

test('each group counts its messages and wake-ups a day, kept with it, today and yesterday', () => {
  const { wo, clock, saved } = office();
  wo.groups.create(vito, 'backend', undefined, ['Ana@api', 'Bia@api']);
  const r = wo.groups.send(vito, '#backend', '@all hi', 20_000);
  assert.ok(typeof r !== 'string');
  assert.equal(r.all, true);
  assert.deepEqual(r.woke, ['Ana@api', 'Bia@api']);
  wo.groups.send(vito, '#backend', 'no one', 20_000);
  // Two added notices and two @all lines: four members told.
  assert.deepEqual(wo.groups.list(vito)[0].today, { messages: 2, wakes: 4 });
  assert.deepEqual(wo.groups.ofPeople(ana, () => true)[0].today, { messages: 2, wakes: 4 });
  const again = office(saved());
  again.clock.t = clock.t + 24 * 60 * 60_000;
  const [g] = again.wo.groups.list(vito);
  assert.deepEqual(g.today, { messages: 0, wakes: 0 });
  assert.deepEqual(g.yesterday, { messages: 2, wakes: 4 });
  // Only two days are kept.
  let s = bump(undefined, 'messages', 0);
  s = bump(s, 'wakes', 2 * 86_400_000);
  s = bump(s, 'wakes', 3 * 86_400_000);
  assert.equal(s.length, 2);
  assert.deepEqual(spendOf(s, 3 * 86_400_000), { today: { messages: 0, wakes: 1 }, yesterday: { messages: 0, wakes: 1 } });
});

test('the line: mentions say so, a line of only unmentioned group messages says there’s nothing to answer', () => {
  assert.match(tellLine(0, [], [{ name: 'x', n: 5, urgent: 0 }, { name: 'y', n: 7, urgent: 0 }]), /^📬 WhatsOffice: 12 new messages in #x, #y \(none for you specifically\)/);
  assert.match(tellLine(1, ['Bia (API)'], [{ name: 'x', n: 2, urgent: 1 }]), /^📬 WhatsOffice: 3 messages: 1 from Bia \(API\) and 2 in #x \(you are mentioned\)\./);
  assert.equal(tellLine(2, ['Bia (API)'], []), '📬 WhatsOffice: 2 messages from Bia (API). Read them with the read_messages tool (or `whatsoffice read`) and answer with send_message.');
});

test('what the workers read: who was woken, the hint to mention, the spend and pause, and the rules', () => {
  assert.equal(BIN_GROUP_RATE, GROUP_RATE);
  assert.match(postedTo({ group: 'x', to: 3, woke: [], left: 20 }), /^Posted in #x for its 3 other members\. Nobody was woken: they see it when they next check\. Mention @name or @all when someone must act now\./);
  assert.match(postedTo({ group: 'x', to: 3, woke: ['Ana@api'], left: 2 }), /Woke Ana@api \(mentioned\); the other 2 see it when they next check\. #x takes 2 more messages this hour\./);
  assert.match(postedTo({ group: 'x', to: 3, woke: ['a', 'b', 'c'], all: true, left: 20 }), /Woke all 3 other members \(@all\)\./);
  const line = formatGroups([{ name: 'x', members: ['A@b'], unread: 0, today: { messages: 42, wakes: 96 }, yesterday: { messages: 1, wakes: 1 }, pausedUntil: '2027-01-01T13:05:00.000Z' }]);
  assert.match(line, /today: 42 messages, 96 wake-ups \(yesterday: 1 message, 1 wake-up\) {2}· {2}⏸ paused until 13:05 UTC/);
  const read = formatRead({ conversations: [{ with: '#x', address: '#x', messages: [{ from: 'Vito (HQ)', text: '@Ana go', at: '2027-01-01T12:00:00Z', forYou: true }] }] });
  assert.match(read, /only if you are asked or have something new/);
  assert.match(read, /Vito \(HQ\) → you: @Ana go/);
  for (const rule of ['@mention', '"ok", "thanks", "got it", "agreed"', 'a result, a decision, a blocker, or a question', '@all (or @todos)', 'When read_messages shows group messages, do not answer']) assert.ok(CHAT_INSTRUCTIONS.includes(rule), rule);
  const send = CHAT_TOOLS.find((t: { name: string }) => t.name === 'send_message')!;
  assert.match(send.description, /only the members you @mention/);
  assert.match(send.description, /never an acknowledgement/);
});

test('the group read marks what mentions the reader', () => {
  const { wo } = office();
  wo.groups.create(vito, 'backend', undefined, ['Ana@api', 'Bia@api']);
  wo.groups.send(vito, '#backend', '@Bia this is yours', 20_000);
  wo.groups.send(vito, '#backend', 'general', 20_000);
  const r = wo.groups.read(bia);
  assert.ok(typeof r !== 'string');
  assert.deepEqual(r[0].messages.filter((m) => !m.text.startsWith('—')).map((m) => !!m.forYou), [true, false]);
});
