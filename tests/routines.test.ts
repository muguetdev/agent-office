// ⏰ Routines (shared/routines.ts, server/routines/): when one runs next in its own time zone (DST
// included) and on the weekdays picked; that they outlive a restart; that a run missed while the
// office was down is made once, never a burst; how one is delivered to a worker that's asleep, busy,
// waiting on someone, a shell, or gone; what a worker may see and change across two accounts' floors
// (hooks/office-routines.ts); and notify's rate limit and who hears it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import type http from 'node:http';
import { lastDue, nextRun, readRoutineInput, readSchedule, zonedTime } from '../src/shared/routines.ts';
import { Routines, routineNote, type RFloor } from '../src/server/routines/engine.ts';
import { WorkerNotes, RATE } from '../src/server/routines/notify.ts';
import { officeRoutines } from '../src/server/hooks/office-routines.ts';
import { routinesHandlers } from '../src/server/ws/handlers/routines.ts';
import { officeTz } from '../src/server/routines/index.ts';
import type { Routine, ServerMsg, WorkerInfo, WorkerStatus } from '../src/shared/protocol.ts';
import type { Ctx } from '../src/server/office/context.ts';
import type { Client } from '../src/server/office/client.ts';

const H = 3_600_000;
const iso = (t: number) => new Date(t).toISOString();

// ---- Schedules ----------------------------------------------------------------------------------------

test('daily at 09:00 in São Paulo is 12:00 UTC, whatever the server clock; the next day once it has passed', () => {
  const s = { kind: 'daily' as const, time: '09:00' };
  const at = Date.parse('2026-12-29T10:00:00Z'); // 07:00 in São Paulo
  assert.equal(iso(nextRun(s, 'America/Sao_Paulo', at, 0)), '2026-12-29T12:00:00.000Z');
  assert.equal(iso(nextRun(s, 'America/Sao_Paulo', Date.parse('2026-12-29T12:00:00Z'), 0)), '2026-12-30T12:00:00.000Z');
  assert.equal(iso(nextRun(s, 'UTC', at, 0)), '2026-12-30T09:00:00.000Z');
  // Late at night in UTC is still the evening before in Brazil.
  assert.equal(iso(nextRun({ kind: 'daily', time: '23:30' }, 'America/Sao_Paulo', Date.parse('2026-12-30T01:00:00Z'), 0)), '2026-12-30T02:30:00.000Z');
});

test('weekdays picked: only on those days, in the zone’s own calendar', () => {
  // Tuesday 2026-12-29, 10:00 in São Paulo.
  const tue = Date.parse('2026-12-29T13:00:00Z');
  const s = readSchedule({ kind: 'daily', time: '09:00', days: ['mon', 'wed', 'fri'] });
  assert.ok(typeof s !== 'string');
  assert.deepEqual(s, { kind: 'daily', time: '09:00', days: [1, 3, 5] });
  assert.equal(iso(nextRun(s, 'America/Sao_Paulo', tue, 0)), '2026-12-30T12:00:00.000Z');
  const fri = Date.parse('2027-01-01T13:00:00Z');
  assert.equal(iso(nextRun(s, 'America/Sao_Paulo', fri, 0)), '2027-01-04T12:00:00.000Z');
  // Sunday 22:00 in São Paulo is already Monday in UTC: Monday's run is the next morning there.
  assert.equal(iso(nextRun({ kind: 'daily', time: '09:00', days: [1] }, 'America/Sao_Paulo', Date.parse('2027-01-04T01:00:00Z'), 0)), '2027-01-04T12:00:00.000Z');
  // Weekly is one day.
  assert.equal(iso(nextRun({ kind: 'weekly', day: 1, time: '08:30' }, 'America/Sao_Paulo', tue, 0)), '2027-01-04T11:30:00.000Z');
  // Every day picked is the same as none.
  assert.deepEqual(readSchedule({ kind: 'daily', time: '9:00', days: [0, 1, 2, 3, 4, 5, 6] }), { kind: 'daily', time: '09:00' });
});

test('daylight saving: the wall clock time holds; a time skipped goes after the gap, one repeated is the first', () => {
  const ny = 'America/New_York';
  // 09:00 is 14:00 UTC in winter and 13:00 in summer.
  assert.equal(iso(nextRun({ kind: 'daily', time: '09:00' }, ny, Date.parse('2025-03-08T15:00:00Z'), 0)), '2025-03-09T13:00:00.000Z');
  assert.equal(iso(nextRun({ kind: 'daily', time: '09:00' }, ny, Date.parse('2025-03-07T15:00:00Z'), 0)), '2025-03-08T14:00:00.000Z');
  // 02:30 never happens on 2025-03-09: it's 03:30 EDT.
  assert.equal(iso(zonedTime(2025, 3, 9, 2, 30, ny)), '2025-03-09T07:30:00.000Z');
  // 01:30 happens twice on 2025-11-02: the first, EDT.
  assert.equal(iso(zonedTime(2025, 11, 2, 1, 30, ny)), '2025-11-02T05:30:00.000Z');
  assert.equal(iso(nextRun({ kind: 'daily', time: '01:30' }, ny, Date.parse('2025-11-02T00:00:00Z'), 0)), '2025-11-02T05:30:00.000Z');
  // Every N hours is by the clock, not the wall: 24h stays 24h across the change.
  const anchor = Date.parse('2025-03-08T14:00:00Z');
  assert.equal(nextRun({ kind: 'every', hours: 24 }, ny, anchor + 1, anchor) - anchor, 24 * H);
});

test('every N hours counts from its anchor; a schedule or time zone that isn’t one is refused', () => {
  const anchor = Date.parse('2026-12-29T00:00:00Z');
  const s = { kind: 'every' as const, hours: 6 };
  assert.equal(nextRun(s, 'UTC', anchor, anchor), anchor + 6 * H);
  assert.equal(nextRun(s, 'UTC', anchor + 7 * H, anchor), anchor + 12 * H);
  assert.equal(lastDue(s, 'UTC', anchor + 6 * H, anchor + 31 * H, anchor), anchor + 30 * H);
  assert.equal(readSchedule({ kind: 'every', hours: 0 }), 'hours');
  assert.equal(readSchedule({ kind: 'every', hours: 1.5 }), 'hours');
  assert.equal(readSchedule({ kind: 'daily', time: '25:00' }), 'time');
  assert.equal(readSchedule({ kind: 'daily', time: '09:00', days: [] }), 'days');
  assert.equal(readSchedule({ kind: 'weekly', day: 'someday', time: '09:00' }), 'days');
  assert.equal(readSchedule({ kind: 'hourly' }), 'schedule');
  assert.equal(readRoutineInput({ name: 'x', prompt: 'y', schedule: { kind: 'every', hours: 2 }, tz: 'Mars/Olympus' }, 'UTC'), 'tz');
  assert.equal(readRoutineInput({ name: 'x', prompt: 'y'.repeat(20_001), schedule: { kind: 'every', hours: 2 } }, 'UTC'), 'promptLong');
  assert.equal(readRoutineInput({ name: '', prompt: 'y', schedule: { kind: 'every', hours: 2 } }, 'UTC'), 'name');
  const ok = readRoutineInput({ name: '  Daily   check ', prompt: 'look\r\n', schedule: { kind: 'every', hours: 2 } }, 'America/Sao_Paulo');
  assert.deepEqual(ok, { name: 'Daily check', prompt: 'look', schedule: { kind: 'every', hours: 2 }, tz: 'America/Sao_Paulo' });
  assert.equal(officeTz({ AGENT_OFFICE_TZ: 'America/Sao_Paulo' }), 'America/Sao_Paulo');
  assert.notEqual(officeTz({ AGENT_OFFICE_TZ: 'nowhere' }), 'nowhere');
});

// ---- The engine -----------------------------------------------------------------------------------------

interface FakeFloor extends RFloor {
  infos: Map<string, WorkerInfo>;
  typed: { id: string; text: string; how: 'prompt' | 'resume' }[];
}

function floorOf(dir: string, id: string, workers: [string, string, WorkerStatus, ('agent' | 'shell')?][]): FakeFloor {
  const infos = new Map(workers.map(([wid, name, status, kind]) => [wid, { id: wid, name, status, kind: kind ?? 'agent' } as WorkerInfo]));
  const typed: FakeFloor['typed'] = [];
  return {
    id,
    name: id.toUpperCase(),
    dataDir: dir,
    ready: true,
    infos,
    typed,
    workers: {
      get: (wid) => infos.get(wid),
      list: () => [...infos.values()],
      prompt: (wid, text) => {
        typed.push({ id: wid, text, how: 'prompt' });
        return undefined;
      },
      resume: (wid, text) => {
        typed.push({ id: wid, text: text ?? '', how: 'resume' });
        return undefined;
      },
    },
  };
}

function engine(floors: FakeFloor[], clock: { now: number }) {
  const changed: string[] = [];
  const r = new Routines({
    floors: () => floors,
    floor: (id) => floors.find((f) => f.id === id),
    officeTz: () => 'UTC',
    changed: (f) => void changed.push(f),
    now: () => clock.now,
  });
  return { r, changed };
}

const tmp = () => mkdtempSync(path.join(os.tmpdir(), 'routines-'));
const daily9 = { name: 'Morning check', prompt: 'Look for updates.', schedule: { kind: 'daily' as const, time: '09:00' }, tz: 'UTC' };

test('routines outlive a restart: kept in the floor’s routines.json, next run and last run with them', () => {
  const dir = tmp();
  try {
    const clock = { now: Date.parse('2026-12-29T08:00:00Z') };
    const hq = floorOf(dir, 'hq', [['s', 'Sentry', 'idle']]);
    const { r } = engine([hq], clock);
    const made = r.add('hq', 's', daily9, 'Vito');
    assert.ok(typeof made !== 'string');
    assert.equal(iso(made.nextRun!), '2026-12-29T09:00:00.000Z');
    assert.equal(r.add('hq', 's', daily9, 'Vito'), 'taken');
    assert.equal(r.add('hq', 'nobody', { ...daily9, name: 'Other' }, 'Vito'), 'worker');
    clock.now = Date.parse('2026-12-29T09:00:10Z');
    r.tick();
    assert.equal(hq.typed.length, 1);
    const saved = JSON.parse(readFileSync(path.join(dir, 'routines.json'), 'utf8')).routines as Routine[];
    assert.equal(saved[0].lastRun?.outcome, 'ok');

    // The office starts again: a new engine reads it all back.
    const again = engine([floorOf(dir, 'hq', [['s', 'Sentry', 'idle']])], clock).r;
    const [back] = again.view('hq');
    assert.equal(back.name, 'Morning check');
    assert.equal(back.createdBy, 'Vito');
    assert.equal(iso(back.nextRun!), '2026-12-30T09:00:00.000Z');
    assert.equal(back.lastRun?.outcome, 'ok');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a run missed while the office was down is made once if it was due in the last 12 hours; never a burst', () => {
  const dir = tmp();
  try {
    const clock = { now: Date.parse('2026-12-27T08:00:00Z') };
    const hq = floorOf(dir, 'hq', [['s', 'Sentry', 'idle']]);
    const { r } = engine([hq], clock);
    r.add('hq', 's', daily9, 'Vito');
    r.add('hq', 's', { ...daily9, name: 'Hourly', schedule: { kind: 'every', hours: 1 } }, 'Vito');
    // Down from the 27th at 08:00 to the 29th at 10:00: two daily runs and 50 hourly ones missed.
    clock.now = Date.parse('2026-12-29T10:00:00Z');
    r.tick();
    assert.equal(hq.typed.length, 2, 'one run of each, for the latest missed');
    const [d, hr] = r.view('hq');
    assert.equal(d.lastRun?.outcome, 'ok');
    assert.equal(iso(d.nextRun!), '2026-12-30T09:00:00.000Z');
    assert.ok(hr.nextRun! > clock.now && hr.nextRun! <= clock.now + H);
    // Ticking on doesn't run them again.
    clock.now += 60_000;
    r.tick();
    assert.equal(hq.typed.length, 2);

    // Down past 12 hours after a run was due: skipped, as missed, and it goes on from the next.
    clock.now = Date.parse('2026-12-30T22:00:00Z');
    const before = hq.typed.length;
    r.tick();
    const daily = r.view('hq')[0];
    assert.deepEqual([daily.lastRun?.outcome, daily.lastRun?.why], ['skipped', 'missed']);
    assert.equal(iso(daily.nextRun!), '2026-12-31T09:00:00.000Z');
    assert.equal(hq.typed.length, before + 1, 'only the hourly one ran');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('delivery: an asleep worker wakes with it, a busy one or one waiting on someone gets it once free, a gone one skips and keeps it', () => {
  const dir = tmp();
  try {
    const clock = { now: Date.parse('2026-12-29T08:00:00Z') };
    const hq = floorOf(dir, 'hq', [
      ['z', 'Zzz', 'exited'],
      ['b', 'Busy', 'working'],
      ['q', 'Asking', 'needs_input'],
      ['g', 'Gone', 'idle'],
      ['sh', 'Shell 🐚', 'idle', 'shell'],
    ]);
    const { r } = engine([hq], clock);
    for (const [w, n] of [['z', 'A'], ['b', 'B'], ['q', 'C'], ['g', 'D'], ['sh', 'E']]) r.add('hq', w, { ...daily9, name: n, prompt: `do ${n}` }, 'Vito');
    hq.infos.delete('g');
    clock.now = Date.parse('2026-12-29T09:00:05Z');
    r.tick();
    const by = (id: string) => hq.typed.filter((t) => t.id === id);
    assert.deepEqual(by('z').map((t) => t.how), ['resume']);
    assert.equal(by('z')[0].text, `do A\n\n${routineNote('A')}`);
    assert.match(by('z')[0].text, /office-workers notify/);
    // A shell gets just the command.
    assert.equal(by('sh')[0].text, 'do E');
    assert.equal(by('b').length, 0);
    assert.equal(by('q').length, 0);
    const view = new Map(r.view('hq').map((x) => [x.name, x]));
    assert.ok(view.get('B')!.pendingSince);
    assert.deepEqual([view.get('D')!.lastRun?.why, view.get('D')!.missing], ['gone', true]);
    assert.equal(r.view('hq').length, 5, 'the gone worker’s routine is kept');

    // Busy finishes: it goes on the next tick, once.
    hq.infos.get('b')!.status = 'idle';
    clock.now += 30_000;
    r.tick();
    r.tick();
    assert.deepEqual(by('b').map((t) => t.how), ['prompt']);
    assert.equal(r.view('hq').find((x) => x.name === 'B')!.pendingSince, undefined);
    // Still asking after six hours: skipped.
    clock.now += 6 * H + 60_000;
    r.tick();
    const c = r.view('hq').find((x) => x.name === 'C')!;
    assert.deepEqual([c.lastRun?.outcome, c.lastRun?.why, c.pendingSince], ['skipped', 'busy', undefined]);
    assert.equal(by('q').length, 0);

    // Paused, it doesn't run; Run now runs it anyway.
    const a = r.view('hq').find((x) => x.name === 'A')!;
    r.setEnabled('hq', a.id, false);
    assert.equal(r.view('hq').find((x) => x.name === 'A')!.nextRun, undefined);
    clock.now = Date.parse('2026-12-30T09:00:05Z');
    r.tick();
    assert.equal(by('z').length, 1);
    const ran = r.run('hq', a.id);
    assert.ok(typeof ran !== 'string' && ran.run?.outcome === 'ok' && ran.run.manual);
    assert.equal(by('z').length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- Who may: the hook endpoint and the browser's messages -------------------------------------------------

/**
 * An office of two floors: hq is account A's (Sentry and Vito), lab account B's (Lia). Each worker
 * runs as its floor's account; a member of A may go only to hq.
 */
function office(dir: string) {
  const sent: { to: string; msg: ServerMsg }[] = [];
  const toasts: string[] = [];
  const mk = (id: string, owner: string, people: [string, string][]) => {
    const fdir = path.join(dir, id);
    const infos = new Map(people.map(([wid, name]) => [wid, { id: wid, name, kind: 'agent', status: 'idle' } as WorkerInfo]));
    const typed: string[] = [];
    return {
      id,
      dir: fdir,
      def: { name: id.toUpperCase() },
      ready: Promise.resolve(),
      typed,
      workers: {
        get: (w: string) => infos.get(w),
        list: () => [...infos.values()],
        ownerOf: () => owner,
        authenticate: (w: string, token: string) => (token === `t-${w}` ? infos.get(w) : undefined),
        prompt: (_w: string, text: string) => void typed.push(text),
        resume: () => undefined,
      },
    };
  };
  const floors = new Map([
    ['hq', mk('hq', 'A', [['s', 'Sentry'], ['v', 'Vito']])],
    ['lab', mk('lab', 'B', [['l', 'Lia']])],
  ]);
  for (const f of floors.values()) mkdirSync(path.join(f.dir, '.agent-office'), { recursive: true });
  const accounts = new Map([
    ['A', { id: 'A', role: 'member', floors: ['hq'] }],
    ['B', { id: 'B', role: 'member', floors: ['lab'] }],
  ]);
  const clients = new Map<string, Client>();
  const ctx = {
    cfg: { dataDir: dir },
    floors,
    accounts: { get: (id: string | undefined) => (id ? accounts.get(id) : undefined) },
    clients,
    workerFloor: (wid: string) => [...floors.values()].find((f) => f.workers.get(wid)),
    floorOf: (c: Client) => floors.get(c.peer.floor ?? ''),
    toFloor: (f: { id: string }, msg: ServerMsg) => void sent.push({ to: f.id, msg }),
    toastFloor: (_f: unknown, text: string) => void toasts.push(text),
    sendTo: (c: Client, msg: ServerMsg) => void sent.push({ to: c.id, msg }),
    warn: (c: Client, text?: string) => text && void sent.push({ to: c.id, msg: { t: 'toast', text, level: 'warn' } }),
  } as unknown as Ctx;
  return { ctx, floors, sent, toasts, clients };
}

/** Calls the hook endpoint as worker `wid`: its status and JSON. */
async function hook(ctx: Ctx, wid: string, method: string, p: string, body?: unknown): Promise<{ status: number; body: any }> {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]) as unknown as http.IncomingMessage;
  Object.assign(req, { method, headers: { authorization: `Bearer t-${wid}` } });
  let status = 0;
  let text = '';
  const res = { writeHead: (s: number) => void (status = s), end: (t: string) => void (text = t) } as unknown as http.ServerResponse;
  await officeRoutines(ctx, req, res, new URL(`http://127.0.0.1${p}?worker=${wid}`));
  return { status, body: JSON.parse(text || '{}') };
}

test('a worker manages routines only on floors its account may reach, for workers it could message', async () => {
  const dir = tmp();
  try {
    const { ctx, floors } = office(dir);
    const add = { name: 'Security', prompt: 'Check advisories', schedule: { kind: 'daily', time: '09:00', days: ['mon', 'fri'] }, tz: 'America/Sao_Paulo' };
    // Sentry (A, on hq) schedules for Vito and for itself.
    const ok = await hook(ctx, 's', 'POST', '/office/routines/add', { ...add, worker: 'Vito' });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.routine.worker, 'Vito');
    assert.deepEqual(ok.body.routine.schedule, { kind: 'daily', time: '09:00', days: [1, 5] });
    assert.equal((await hook(ctx, 's', 'POST', '/office/routines/add', { ...add, name: 'Mine', worker: 'Sentry', schedule: { kind: 'every', hours: 6 } })).status, 200);
    // Not Lia on B's lab, by name or name@floor.
    const lia = await hook(ctx, 's', 'POST', '/office/routines/add', { ...add, name: 'Spy', worker: 'Lia@lab' });
    assert.equal(lia.status, 404);
    assert.match(lia.body.error, /No floor lab you may reach/);
    assert.equal((await hook(ctx, 's', 'POST', '/office/routines/add', { ...add, name: 'Spy', worker: 'Lia' })).status, 404);
    // A bad schedule says why, in English.
    const bad = await hook(ctx, 's', 'POST', '/office/routines/add', { ...add, name: 'Bad', worker: 'Vito', schedule: { kind: 'every', hours: 0 } });
    assert.match(bad.body.error, /whole number from 1 to 168/);

    // Lia (B) sees none of hq's routines, and can't pause, run or remove them, by name or id.
    assert.deepEqual((await hook(ctx, 'l', 'GET', '/office/routines')).body.routines, []);
    for (const act of ['pause', 'run', 'remove']) {
      assert.equal((await hook(ctx, 'l', 'POST', `/office/routines/${act}`, { routine: 'Security' })).status, 404);
      assert.equal((await hook(ctx, 'l', 'POST', `/office/routines/${act}`, { routine: ok.body.routine.id })).status, 404);
    }
    // Sentry can.
    const list = (await hook(ctx, 's', 'GET', '/office/routines')).body.routines;
    assert.deepEqual(list.map((r: { name: string }) => r.name), ['Security', 'Mine']);
    assert.equal((await hook(ctx, 's', 'POST', '/office/routines/pause', { routine: 'security' })).body.routine.enabled, false);
    const ran = await hook(ctx, 's', 'POST', '/office/routines/run', { routine: 'Security' });
    assert.equal(ran.body.run.outcome, 'ok');
    assert.match(floors.get('hq')!.typed[0], /^Check advisories\n\n\(Scheduled routine 'Security'/);
    assert.equal((await hook(ctx, 's', 'POST', '/office/routines/remove', { routine: 'Mine' })).status, 200);
    // A token that isn't the worker's gets nothing.
    const req = Readable.from([]) as unknown as http.IncomingMessage;
    Object.assign(req, { method: 'GET', headers: { authorization: 'Bearer wrong' } });
    let status = 0;
    await officeRoutines(ctx, req, { writeHead: (s: number) => void (status = s), end() {} } as unknown as http.ServerResponse, new URL('http://x/office/routines?worker=s'));
    assert.equal(status, 401);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('in the office: someone may only see and change the routines of a floor they may go to', async () => {
  const dir = tmp();
  try {
    const { ctx, sent } = office(dir);
    const client = (id: string, accountId: string, floor: string) => ({ id, accountId, peer: { name: id, floor } }) as unknown as Client;
    const ana = client('ana', 'A', 'hq');
    // Bob (B) somehow on hq (a stale page): turned away, and nothing is made.
    const bob = client('bob', 'B', 'hq');
    const save = { t: 'routine.save' as const, workerId: 's', name: 'Daily', prompt: 'Look', schedule: { kind: 'daily' as const, time: '09:00' }, tz: 'America/Sao_Paulo' };
    routinesHandlers['routine.save'](ctx, bob, save);
    routinesHandlers['routines.get'](ctx, bob, { t: 'routines.get' });
    assert.equal(sent.filter((s) => s.msg.t === 'routines').length, 0);
    routinesHandlers['routine.save'](ctx, ana, save);
    const update = sent.filter((s) => s.msg.t === 'routines').pop()!;
    assert.equal(update.to, 'hq');
    const items = (update.msg as Extract<ServerMsg, { t: 'routines' }>).items;
    assert.equal(items.length, 1);
    assert.equal(items[0].tz, 'America/Sao_Paulo');
    assert.equal(items[0].createdBy, 'ana');
    routinesHandlers['routine.remove'](ctx, bob, { t: 'routine.remove', id: items[0].id });
    routinesHandlers['routines.get'](ctx, ana, { t: 'routines.get' });
    const seen = sent.filter((s) => s.to === 'ana' && s.msg.t === 'routines').pop()!.msg as Extract<ServerMsg, { t: 'routines' }>;
    assert.equal(seen.items.length, 1, 'Bob’s remove did nothing');
    // A bad one is refused in the person's words.
    routinesHandlers['routine.save'](ctx, ana, { ...save, name: 'Other', schedule: { kind: 'every', hours: 0 } });
    assert.ok(sent.some((s) => s.to === 'ana' && s.msg.t === 'toast' && /1 to 168/.test(s.msg.text)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- Notifying people ------------------------------------------------------------------------------------------

test('notify: up to 500 characters, 10 an hour per worker, titled with the worker and floor, opening the worker', () => {
  let now = 0;
  const pushes: { floor: string; title: string; url: string }[] = [];
  const toasts: string[] = [];
  const notes = new WorkerNotes({ push: (floor, p) => (pushes.push({ floor, title: p.title, url: p.url }), 1), toast: (_f, t) => (toasts.push(t), 1), now: () => now });
  const to = { floor: { id: 'hq', name: 'HQ' }, worker: { id: 's', name: 'Sentry' } };
  assert.match(String(notes.notify(to, 'x'.repeat(501))), /500 characters/);
  assert.match(String(notes.notify(to, '  ')), /Say what/);
  for (let i = 0; i < RATE; i++) assert.ok(typeof notes.notify(to, `update ${i}`) !== 'string');
  assert.match(String(notes.notify(to, 'one more')), /10 notifications in the last hour/);
  // Another worker has its own.
  assert.ok(typeof notes.notify({ ...to, worker: { id: 'v', name: 'Vito' } }, 'hi') !== 'string');
  now += 3_600_001;
  assert.ok(typeof notes.notify(to, 'later') !== 'string');
  assert.deepEqual(pushes[0], { floor: 'hq', title: 'Sentry · HQ', url: '/lite?floor=hq&worker=s' });
  assert.equal(toasts[0], '🔔 Sentry · HQ: update 0');
});

test('notify reaches only the people, and phones, that may go to the worker’s floor', async () => {
  const dir = tmp();
  const log = console.error;
  console.error = () => {};
  try {
    const { ctx, sent, clients } = office(dir);
    const { pushOf } = await import('../src/server/push/index.ts');
    const key = 'B' + 'A'.repeat(86);
    for (const [n, accountId] of [['1', 'A'], ['2', 'B'], ['3', 'A']] as const)
      pushOf(ctx).store.put({ endpoint: `https://push.example.com/${n}`, keys: { p256dh: key, auth: 'A'.repeat(22) }, accountId, lang: 'en', createdAt: 0, kinds: { needsInput: true, done: true, chat: n !== '3' } });
    const c = (id: string, accountId: string | undefined, floor: string, guest = false) => ({ id, accountId, guest, peer: { name: id, floor } }) as unknown as Client;
    clients.set('ana', c('ana', 'A', 'lab'));
    clients.set('bob', c('bob', 'B', 'lab'));
    clients.set('guest', c('guest', undefined, 'roof', true));
    const r = await hook(ctx, 's', 'POST', '/office/notify', { text: 'Node 22.12 fixes a CVE: update' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    // Account A's phone that wants it; not B's, nor A's other that turned these off.
    assert.equal(r.body.pushed, 1);
    // Ana, wherever she is in the building; not Bob, nor the guest up at the bar.
    assert.equal(r.body.toasted, 1);
    assert.deepEqual(
      sent.filter((s) => s.msg.t === 'toast').map((s) => s.to),
      ['ana'],
    );
  } finally {
    console.error = log;
    rmSync(dir, { recursive: true, force: true });
  }
});
