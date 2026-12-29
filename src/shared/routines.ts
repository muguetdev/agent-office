// ⏰ Routines' schedules (see protocol/routines.ts): when one runs next, worked out in its own time
// zone with Intl (so 09:00 in São Paulo is 09:00 there whatever the server's clock is set to, and
// a daylight-saving change moves it with the wall clock), and what a routine may be made with. Pure
// code: the office runs it to know what's due, the page to show when that is.
import type { RoutineInput, RoutineSchedule } from './protocol/routines.js';

/** The most routines a floor has, the longest prompt (as hiring's) and name. */
export const MAX_ROUTINES = 50;
export const MAX_ROUTINE_PROMPT = 20_000;
export const MAX_ROUTINE_NAME = 60;
/** Every N hours goes from 1 hour to a week. */
export const MIN_HOURS = 1;
export const MAX_HOURS = 168;
const HOUR = 3_600_000;
/** A run missed while the office was down is still made, once, if it was due no longer ago than this. */
export const CATCH_UP_MS = 12 * HOUR;
/** A run waits this long at most for its worker to be free; then it's skipped. */
export const PENDING_MAX_MS = 6 * HOUR;

export const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;

/** What's wrong with a routine, as one word: people read it in their language, agents in English (ROUTINE_ERRORS). */
export type RoutineError = 'name' | 'prompt' | 'promptLong' | 'schedule' | 'time' | 'days' | 'hours' | 'tz';

export const ROUTINE_ERRORS: Record<RoutineError, string> = {
  name: `Give the routine a name (up to ${MAX_ROUTINE_NAME} characters)`,
  prompt: 'Say what to tell the worker: prompt',
  promptLong: `The prompt is over ${MAX_ROUTINE_PROMPT} characters`,
  schedule: 'schedule is daily (time, days), every (hours) or weekly (day, time)',
  time: 'time is HH:MM, 00:00 to 23:59',
  days: 'days are weekdays: sun, mon, tue, wed, thu, fri, sat (or 0-6)',
  hours: `Every N hours: N is a whole number from ${MIN_HOURS} to ${MAX_HOURS}`,
  tz: 'tz is an IANA time zone, like America/Sao_Paulo or UTC',
};

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Whether `tz` is a time zone this machine knows. */
export function validTimeZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** `09:00`, or `9:5`, as HH:MM; undefined if it isn't a time. */
export function normalTime(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const m = /^(\d{1,2}):(\d{2})$/.exec(v.trim());
  if (!m) return undefined;
  const t = `${m[1].padStart(2, '0')}:${m[2]}`;
  return TIME_RE.test(t) ? t : undefined;
}

/** A weekday from its number (0 Sunday) or its English name (mon, Monday). */
export function weekday(v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isInteger(v) && v >= 0 && v <= 6 ? v : undefined;
  if (typeof v !== 'string') return undefined;
  const s = v.trim().toLowerCase();
  if (/^[0-6]$/.test(s)) return Number(s);
  const i = WEEKDAYS.indexOf(s.slice(0, 3) as (typeof WEEKDAYS)[number]);
  return i >= 0 && s.length >= 3 ? i : undefined;
}

/** A schedule as sent (a browser's, an agent's), checked and tidied; a RoutineError when it isn't one. */
export function readSchedule(v: unknown): RoutineSchedule | RoutineError {
  if (!v || typeof v !== 'object') return 'schedule';
  const s = v as Record<string, unknown>;
  if (s.kind === 'every') {
    const hours = Number(s.hours);
    return Number.isInteger(hours) && hours >= MIN_HOURS && hours <= MAX_HOURS ? { kind: 'every', hours } : 'hours';
  }
  if (s.kind !== 'daily' && s.kind !== 'weekly') return 'schedule';
  const time = normalTime(s.time);
  if (!time) return 'time';
  if (s.kind === 'weekly') {
    const day = weekday(s.day);
    return day === undefined ? 'days' : { kind: 'weekly', day, time };
  }
  if (s.days === undefined || s.days === null) return { kind: 'daily', time };
  if (!Array.isArray(s.days) || s.days.length > 7) return 'days';
  const days = s.days.map(weekday);
  if (days.some((d) => d === undefined)) return 'days';
  const set = [...new Set(days as number[])].sort();
  // None is no day at all; every day is the same as saying none.
  if (!set.length) return 'days';
  return set.length === 7 ? { kind: 'daily', time } : { kind: 'daily', time, days: set };
}

/** A routine as sent, checked: its name, prompt, schedule and time zone (`tz`, else `fallbackTz`). */
export function readRoutineInput(v: unknown, fallbackTz: string): Required<Omit<RoutineInput, 'enabled'>> & { enabled?: boolean } | RoutineError {
  const b = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const name = typeof b.name === 'string' ? b.name.replace(/\s+/g, ' ').trim() : '';
  if (!name || name.length > MAX_ROUTINE_NAME) return 'name';
  const prompt = typeof b.prompt === 'string' ? b.prompt.replace(/\r\n?/g, '\n').trim() : '';
  if (!prompt) return 'prompt';
  if (prompt.length > MAX_ROUTINE_PROMPT) return 'promptLong';
  const schedule = readSchedule(b.schedule);
  if (typeof schedule === 'string') return schedule;
  const tz = b.tz === undefined || b.tz === '' ? fallbackTz : b.tz;
  if (!validTimeZone(tz)) return 'tz';
  return { name, prompt, schedule, tz, ...(typeof b.enabled === 'boolean' ? { enabled: b.enabled } : {}) };
}

// ---- Time zones -------------------------------------------------------------------------------------

const formats = new Map<string, Intl.DateTimeFormat>();
const formatOf = (tz: string) => {
  let f = formats.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    formats.set(tz, f);
  }
  return f;
};

/** The wall clock in `tz` at `t`: its date, time and weekday (0 Sunday). */
export function zonedParts(t: number, tz: string): { y: number; mo: number; d: number; h: number; mi: number; s: number; wd: number } {
  const p: Record<string, number> = {};
  for (const x of formatOf(tz).formatToParts(new Date(t))) if (x.type !== 'literal') p[x.type] = Number(x.value);
  const h = p.hour === 24 ? 0 : p.hour;
  return { y: p.year, mo: p.month, d: p.day, h, mi: p.minute, s: p.second, wd: new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay() };
}

/** How far `tz` is ahead of UTC at `t` (ms). */
function offsetAt(t: number, tz: string): number {
  const p = zonedParts(t, tz);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(t / 1000) * 1000;
}

/**
 * The moment the wall clock in `tz` reads that date and time. A time that happens twice (the clocks
 * going back) is the first; one that never happens (going forward) is as far after the gap as it
 * was into it (02:30 on the night the clocks jump from 02:00 to 03:00 is 03:30).
 */
export function zonedTime(y: number, mo: number, d: number, h: number, mi: number, tz: string): number {
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  const o1 = offsetAt(wall, tz);
  let t = wall - o1;
  const o2 = offsetAt(t, tz);
  if (o2 !== o1) {
    const t2 = wall - o2;
    if (offsetAt(t2, tz) === o2) t = t2;
  }
  return t;
}

/** When `s` runs next, strictly after `after`, in `tz`; every-N-hours counts from `anchor`. */
export function nextRun(s: RoutineSchedule, tz: string, after: number, anchor: number): number {
  if (s.kind === 'every') {
    const step = s.hours * HOUR;
    if (after < anchor) return anchor + step;
    return anchor + (Math.floor((after - anchor) / step) + 1) * step;
  }
  const days = s.kind === 'weekly' ? [s.day] : s.days;
  const [h, mi] = s.time.split(':').map(Number);
  const today = zonedParts(after, tz);
  // A day either side of the wall clock's date covers any offset; a week and a day finds any weekday.
  for (let i = -1; i <= 8; i++) {
    const date = new Date(Date.UTC(today.y, today.mo - 1, today.d + i));
    if (days && !days.includes(date.getUTCDay())) continue;
    const t = zonedTime(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), h, mi, tz);
    if (t > after) return t;
  }
  // Not reached: every weekday comes round within the week.
  return after + 24 * HOUR;
}

/**
 * The last time `s` was due at or before `now`, counting on from `from` (a run that was due then):
 * what a restart catches up on, once, however many it missed.
 */
export function lastDue(s: RoutineSchedule, tz: string, from: number, now: number, anchor: number): number {
  if (s.kind === 'every') {
    const step = s.hours * HOUR;
    return now < anchor ? from : Math.max(from, anchor + Math.floor((now - anchor) / step) * step);
  }
  let t = from;
  // Bounded: a year of daily runs, and then it's long missed anyway.
  for (let i = 0; i < 400; i++) {
    const n = nextRun(s, tz, t, anchor);
    if (n > now) return t;
    t = n;
  }
  return t;
}
