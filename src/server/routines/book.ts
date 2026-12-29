// One floor's ⏰ routines (see engine.ts), kept in the floor's .agent-office/routines.json (only the
// office's user may read it) so they, their last runs and when each runs next outlive a restart.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { Routine } from '../../shared/protocol.js';
import { MAX_ROUTINES, readSchedule, validTimeZone } from '../../shared/routines.js';

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A routine read back from the file, or undefined if it isn't one (a hand edit gone wrong, say). */
function revive(v: unknown, floor: string): Routine | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const r = v as Routine;
  const schedule = readSchedule(r.schedule);
  if (typeof r.id !== 'string' || typeof r.workerId !== 'string' || typeof r.name !== 'string' || typeof r.prompt !== 'string' || typeof schedule === 'string' || !validTimeZone(r.tz)) return undefined;
  const run = r.lastRun && isNum(r.lastRun.at) && ['ok', 'skipped', 'error'].includes(r.lastRun.outcome) ? r.lastRun : undefined;
  return {
    id: r.id.slice(0, 32),
    floor,
    workerId: r.workerId.slice(0, 32),
    workerName: typeof r.workerName === 'string' ? r.workerName.slice(0, 64) : '',
    name: r.name,
    prompt: r.prompt,
    schedule,
    tz: r.tz,
    enabled: r.enabled !== false,
    createdBy: typeof r.createdBy === 'string' ? r.createdBy.slice(0, 64) : '',
    createdAt: isNum(r.createdAt) ? r.createdAt : 0,
    anchor: isNum(r.anchor) ? r.anchor : isNum(r.createdAt) ? r.createdAt : 0,
    ...(run ? { lastRun: run } : {}),
    ...(isNum(r.nextRun) ? { nextRun: r.nextRun } : {}),
    ...(isNum(r.pendingSince) ? { pendingSince: r.pendingSince } : {}),
  };
}

export class RoutineBook {
  private items: Routine[] = [];

  constructor(
    private file: string,
    readonly floor: string,
  ) {
    try {
      const saved = JSON.parse(readFileSync(file, 'utf8')) as { routines?: unknown[] };
      for (const v of saved.routines ?? []) {
        const r = revive(v, floor);
        if (r && this.items.length < MAX_ROUTINES) this.items.push(r);
      }
    } catch {
      // none yet
    }
  }

  list(): Routine[] {
    return this.items;
  }

  get(id: string): Routine | undefined {
    return this.items.find((r) => r.id === id);
  }

  add(r: Routine) {
    this.items.push(r);
    this.save();
  }

  remove(id: string): boolean {
    const n = this.items.length;
    this.items = this.items.filter((r) => r.id !== id);
    if (this.items.length === n) return false;
    this.save();
    return true;
  }

  /** Writes it out (a routine's fields were changed in place). */
  save() {
    const tmp = `${this.file}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify({ routines: this.items }, null, 1), { mode: 0o600 });
      renameSync(tmp, this.file);
    } catch (err) {
      console.error(`agent-office: routines: couldn't save ${this.file}: ${(err as Error).message}`);
    }
  }
}
