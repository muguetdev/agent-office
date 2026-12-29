// ⏰ Routines (see engine.ts) and workers' notifications to people (notify.ts), one of each per office,
// made the first time a part of the office asks, with what they need of it. startRoutines (server.ts)
// starts the clock, which first looks as the floors' workers are back at their desks (a run missed
// while the office was down goes then), and every half minute after.
import path from 'node:path';
import type { Ctx } from '../office/context.js';
import type { Floor } from '../floor.js';
import { mayEnter } from '../office/access.js';
import { pushOf } from '../push/index.js';
import { validTimeZone } from '../../shared/routines.js';
import { L } from '../i18n.js';
import { Routines, type RFloor } from './engine.js';
import { WorkerNotes } from './notify.js';

const TICK_MS = 30_000;

/** The office's time zone: AGENT_OFFICE_TZ if it's set to one, else the machine's (UTC on most servers). */
export function officeTz(env: Record<string, string | undefined> = process.env): string {
  const set = env.AGENT_OFFICE_TZ?.trim();
  if (set && validTimeZone(set)) return set;
  const own = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return validTimeZone(own) ? own : 'UTC';
}

const offices = new WeakMap<Ctx, { routines: Routines; notes: WorkerNotes; timer?: NodeJS.Timeout }>();
/** Floors whose workers are back at their desks since the office started. */
const ready = new WeakSet<Floor>();
const watching = new WeakSet<Floor>();

function asRFloor(f: Floor): RFloor {
  if (!watching.has(f)) {
    watching.add(f);
    void f.ready.then(() => ready.add(f), () => ready.add(f));
  }
  return { id: f.id, name: f.def.name, dataDir: path.join(f.dir, '.agent-office'), ready: ready.has(f), workers: f.workers };
}

function make(ctx: Ctx) {
  const routines = new Routines({
    floors: () => [...ctx.floors.values()].map(asRFloor),
    floor: (id) => {
      const f = ctx.floors.get(id);
      return f && asRFloor(f);
    },
    officeTz: () => officeTz(),
    changed: (id) => {
      const f = ctx.floors.get(id);
      if (f) ctx.toFloor(f, { t: 'routines', floor: id, items: routines.view(id), tz: officeTz() });
    },
    ran: (rf, r, run) => {
      const f = ctx.floors.get(rf.id);
      if (run.outcome === 'ok') ctx.toastFloor(f, L.routines.ran(r.name, r.workerName));
      else if (run.why === 'gone') ctx.toastFloor(f, L.routines.skippedGone(r.name, r.workerName), 'warn');
      else if (run.outcome === 'error') ctx.toastFloor(f, L.routines.failed(r.name, run.detail ?? ''), 'warn');
    },
  });
  const notes = new WorkerNotes({
    push: (floor, payload) => {
      const push = pushOf(ctx);
      let n = 0;
      for (const sub of push.store.list()) {
        if (!sub.kinds.chat || !mayEnter(ctx.accounts, { accountId: sub.accountId }, floor)) continue;
        n++;
        void push.notifier.send(sub, { ...payload, kind: 'chat', waiting: push.notifier.waiting(sub) }).catch(() => {});
      }
      return n;
    },
    toast: (floor, text) => {
      let n = 0;
      for (const c of ctx.clients.values()) {
        if (c.guest || !mayEnter(ctx.accounts, c, floor)) continue;
        n++;
        ctx.sendTo(c, { t: 'toast', text, level: 'info' });
      }
      return n;
    },
  });
  return { routines, notes };
}

function office(ctx: Ctx) {
  let o = offices.get(ctx);
  if (!o) {
    o = make(ctx);
    offices.set(ctx, o);
  }
  return o;
}

export const routinesOf = (ctx: Ctx): Routines => office(ctx).routines;
export const notesOf = (ctx: Ctx): WorkerNotes => office(ctx).notes;

/** Starts the routines' clock: a first look once the floors' workers are back, then every TICK_MS. */
export function startRoutines(ctx: Ctx) {
  const o = office(ctx);
  const tick = () => {
    try {
      o.routines.tick();
    } catch (err) {
      console.error(`agent-office: routines: ${(err as Error).message}`);
    }
  };
  for (const f of ctx.floors.values()) asRFloor(f);
  void Promise.allSettled([...ctx.floors.values()].map((f) => f.ready)).then(() => setTimeout(tick, 1000).unref());
  o.timer = setInterval(tick, TICK_MS);
  o.timer.unref();
}

export function stopRoutines(ctx: Ctx) {
  const o = offices.get(ctx);
  if (o?.timer) clearInterval(o.timer);
}
