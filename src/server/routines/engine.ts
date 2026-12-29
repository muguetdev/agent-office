// ⏰ Routines: prompts the office gives a worker on a schedule, with nobody there to type them. Each
// floor keeps its own (book.ts); this is the office's clock for all of them. A routine that's due is
// delivered as a person's prompt is (typed into its session, waking it if it's asleep), but only once
// its worker is free: in the middle of a turn, or waiting on someone's answer (which the prompt would
// answer), it waits, as WhatsOffice's messages do, for up to PENDING_MAX_MS. A worker that isn't
// there any more skips the run and keeps the routine, for someone to point at another worker or
// remove. A run missed while the office was down is made once when it's back, if it was due in the
// last CATCH_UP_MS; never one for each missed. The office's own clock and floors are its deps, so
// the tests drive it with their own.
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import type { Routine, RoutineInput, RoutineRun, RoutineView, WorkerInfo } from '../../shared/protocol.js';
import { CATCH_UP_MS, lastDue, MAX_ROUTINES, nextRun, PENDING_MAX_MS, type RoutineError } from '../../shared/routines.js';
import { isAsleep, isBusy } from '../../shared/status.js';
import { RoutineBook } from './book.js';

/** A floor, as the routines see it. */
export interface RFloor {
  id: string;
  name: string;
  /** Its .agent-office folder. */
  dataDir: string;
  /** Its workers are back at their desks after a restart: nothing is delivered until they are. */
  ready: boolean;
  workers: {
    get(id: string): WorkerInfo | undefined;
    list(): WorkerInfo[];
    prompt(id: string, text: string, by?: string): string | undefined;
    resume(id: string, prompt?: string): string | undefined;
  };
}

export interface RoutinesDeps {
  floors(): Iterable<RFloor>;
  floor(id: string): RFloor | undefined;
  /** The office's time zone, for routines made without one (by an agent). */
  officeTz(): string;
  /** A floor's routines changed: tell whoever's looking. */
  changed(floor: string): void;
  /** One ran (or was skipped), for the floor's toast. */
  ran?(floor: RFloor, r: Routine, run: RoutineRun): void;
  now?: () => number;
}

/** Why a change to a routine didn't happen: what's wrong with it, or the floor is full, there's no such worker, the name's taken, no such routine. */
export type RoutineRefusal = RoutineError | 'full' | 'worker' | 'taken' | 'none';

export const REFUSALS: Record<Exclude<RoutineRefusal, RoutineError>, string> = {
  full: `This floor has ${MAX_ROUTINES} routines already: remove one first`,
  worker: 'No such worker on that floor',
  taken: 'A routine on that floor already has that name',
  none: 'No such routine',
};

/** The line the office adds to an agent's routine prompt, so it knows how to reach people. */
export const routineNote = (name: string) =>
  `(Scheduled routine '${name}'. If there's something a person must act on, run \`office-workers notify "…"\` (or the notify_people tool) with a short summary; if there's nothing, don't notify.)`;

/** Someone's name for the worker's lastInput, so the floor sees the routine typed it. */
const byOf = (r: Routine) => `⏰ ${r.name}`;

export class Routines {
  private books = new Map<string, RoutineBook>();
  private now: () => number;

  constructor(private deps: RoutinesDeps) {
    this.now = deps.now ?? Date.now;
  }

  /** A floor's routines, from its file the first time. */
  book(floor: RFloor): RoutineBook {
    let b = this.books.get(floor.id);
    if (!b) {
      b = new RoutineBook(path.join(floor.dataDir, 'routines.json'), floor.id);
      this.books.set(floor.id, b);
    }
    return b;
  }

  /** A floor that closed: its routines stay in its folder, for if it's added again. */
  forget(floorId: string) {
    this.books.delete(floorId);
  }

  list(floorId: string): Routine[] {
    const f = this.deps.floor(floorId);
    return f ? this.book(f).list() : [];
  }

  /** A floor's routines as people see them: each one's worker's name as it is now, or that it's gone. */
  view(floorId: string): RoutineView[] {
    const f = this.deps.floor(floorId);
    if (!f) return [];
    return this.book(f)
      .list()
      .map((r) => {
        const w = f.workers.get(r.workerId);
        return w ? { ...r, workerName: w.name } : { ...r, missing: true as const };
      });
  }

  /** Makes a routine for worker `workerId` on `floorId`. */
  add(floorId: string, workerId: string, input: Required<Omit<RoutineInput, 'enabled'>> & { enabled?: boolean }, by: string): Routine | RoutineRefusal {
    const f = this.deps.floor(floorId);
    const w = f?.workers.get(workerId);
    if (!f || !w) return 'worker';
    const book = this.book(f);
    if (book.list().length >= MAX_ROUTINES) return 'full';
    if (this.named(book, input.name)) return 'taken';
    const now = this.now();
    const enabled = input.enabled !== false;
    const r: Routine = {
      id: randomBytes(5).toString('hex'),
      floor: f.id,
      workerId: w.id,
      workerName: w.name,
      name: input.name,
      prompt: input.prompt,
      schedule: input.schedule,
      tz: input.tz,
      enabled,
      createdBy: by.slice(0, 64),
      createdAt: now,
      anchor: now,
      ...(enabled ? { nextRun: nextRun(input.schedule, input.tz, now, now) } : {}),
    };
    book.add(r);
    this.deps.changed(f.id);
    return r;
  }

  /** Changes a routine: its name, prompt, schedule, time zone, and (if given) its worker. */
  update(floorId: string, id: string, input: Required<Omit<RoutineInput, 'enabled'>> & { enabled?: boolean }, workerId?: string): Routine | RoutineRefusal {
    const f = this.deps.floor(floorId);
    const r = f && this.book(f).get(id);
    if (!f || !r) return 'none';
    const book = this.book(f);
    if (input.name.toLowerCase() !== r.name.toLowerCase() && this.named(book, input.name)) return 'taken';
    if (workerId && workerId !== r.workerId) {
      const w = f.workers.get(workerId);
      if (!w) return 'worker';
      r.workerId = w.id;
      r.workerName = w.name;
    }
    const now = this.now();
    const rescheduled = JSON.stringify(r.schedule) !== JSON.stringify(input.schedule) || r.tz !== input.tz;
    r.name = input.name;
    r.prompt = input.prompt;
    r.schedule = input.schedule;
    r.tz = input.tz;
    if (input.enabled !== undefined) r.enabled = input.enabled;
    if (rescheduled) r.anchor = now;
    this.reschedule(r, now);
    book.save();
    this.deps.changed(f.id);
    return r;
  }

  /** Pauses or resumes one. */
  setEnabled(floorId: string, id: string, on: boolean): Routine | RoutineRefusal {
    const f = this.deps.floor(floorId);
    const r = f && this.book(f).get(id);
    if (!f || !r) return 'none';
    if (r.enabled !== on) {
      r.enabled = on;
      this.reschedule(r, this.now());
      this.book(f).save();
      this.deps.changed(f.id);
    }
    return r;
  }

  remove(floorId: string, id: string): Routine | RoutineRefusal {
    const f = this.deps.floor(floorId);
    const r = f && this.book(f).get(id);
    if (!f || !r) return 'none';
    this.book(f).remove(id);
    this.deps.changed(f.id);
    return r;
  }

  /** Runs one now, whatever its schedule (and paused or not): delivered, or waiting for its worker. */
  run(floorId: string, id: string): { routine: Routine; run?: RoutineRun; pending?: true } | RoutineRefusal {
    const f = this.deps.floor(floorId);
    const r = f && this.book(f).get(id);
    if (!f || !r) return 'none';
    const now = this.now();
    const run = this.deliver(f, r, now, true);
    if (run) this.finish(f, r, run);
    else r.pendingSince ??= now;
    this.book(f).save();
    this.deps.changed(f.id);
    return { routine: r, ...(run ? { run } : { pending: true as const }) };
  }

  /** Delivers what's due (and what was waiting for its worker): the office's clock calls it every half minute. */
  tick() {
    const now = this.now();
    for (const f of this.deps.floors()) {
      if (!f.ready) continue;
      const book = this.book(f);
      let dirty = false;
      for (const r of book.list()) {
        if (r.pendingSince !== undefined) {
          const run = now - r.pendingSince > PENDING_MAX_MS ? { at: now, outcome: 'skipped' as const, why: 'busy' as const } : this.deliver(f, r, now, false);
          if (run) {
            delete r.pendingSince;
            this.finish(f, r, run);
            dirty = true;
          }
        }
        if (!r.enabled) continue;
        if (r.nextRun === undefined) {
          r.nextRun = nextRun(r.schedule, r.tz, now, r.anchor);
          dirty = true;
          continue;
        }
        if (r.nextRun > now) continue;
        dirty = true;
        // However many runs it missed (the office was down), it's due once: for the latest of them.
        const due = lastDue(r.schedule, r.tz, r.nextRun, now, r.anchor);
        r.nextRun = nextRun(r.schedule, r.tz, now, r.anchor);
        if (now - due > CATCH_UP_MS) {
          this.finish(f, r, { at: now, outcome: 'skipped', why: 'missed' });
          continue;
        }
        // Still waiting to deliver the last one: this one is the same prompt, so it's one run.
        if (r.pendingSince !== undefined) continue;
        const run = this.deliver(f, r, now, false);
        if (run) this.finish(f, r, run);
        else r.pendingSince = now;
      }
      if (dirty) {
        book.save();
        this.deps.changed(f.id);
      }
    }
  }

  // ---------------------------------------------------------------------------------------------------

  /** A routine on `book` called `name` (in any case). */
  private named(book: RoutineBook, name: string): Routine | undefined {
    const n = name.toLowerCase();
    return book.list().find((r) => r.name.toLowerCase() === n);
  }

  /** When it runs next, now that it's on or off or changed. */
  private reschedule(r: Routine, now: number) {
    if (r.enabled) r.nextRun = nextRun(r.schedule, r.tz, now, r.anchor);
    else {
      delete r.nextRun;
      // Paused while it waited for its worker: it doesn't go after all.
      delete r.pendingSince;
    }
  }

  /** Types the routine's prompt to its worker: how that went, or undefined while the worker isn't free. */
  private deliver(f: RFloor, r: Routine, now: number, manual: boolean): RoutineRun | undefined {
    const tag = manual ? { manual: true as const } : {};
    const w = f.workers.get(r.workerId);
    if (!w) return { at: now, outcome: 'skipped', why: 'gone', ...tag };
    r.workerName = w.name;
    const agent = w.kind === 'agent';
    // An agent mid-turn, or asking someone something; a shell still coming up.
    if (agent ? isBusy(w.status) : w.status === 'starting') return undefined;
    const text = agent ? `${r.prompt}\n\n${routineNote(r.name)}` : r.prompt;
    let err = isAsleep(w.status) ? f.workers.resume(w.id, text) : f.workers.prompt(w.id, text, byOf(r));
    // Not running after all (it stopped since it was last seen): it wakes up with this as its next message.
    if (err && !isAsleep(w.status)) err = f.workers.resume(w.id, text) ? err : undefined;
    return err ? { at: now, outcome: 'error', detail: err.slice(0, 300), ...tag } : { at: now, outcome: 'ok', ...tag };
  }

  private finish(f: RFloor, r: Routine, run: RoutineRun) {
    r.lastRun = run;
    this.deps.ran?.(f, r, run);
  }
}
