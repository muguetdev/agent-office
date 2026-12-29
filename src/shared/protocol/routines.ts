// ⏰ Routines (see server/routines/ and shared/routines.ts): a prompt the office gives a worker on a
// schedule (every day at 09:00, every 6 hours, Mondays at 08:30), kept in the floor's
// .agent-office/routines.json so it outlives a restart. Anyone who may go to the floor sees its
// routines in a worker's ⚙️ settings; anyone signed in there (not a guest) adds and changes them.

/** When a routine runs, in its time zone (see Routine.tz). Days are 0 (Sunday) to 6 (Saturday). */
export type RoutineSchedule =
  /** Every day at `time` (HH:MM), or only on `days`. */
  | { kind: 'daily'; time: string; days?: number[] }
  /** Every `hours` hours (1 or more), counted from when it was made or last changed. */
  | { kind: 'every'; hours: number }
  /** Once a week, on `day` at `time`. */
  | { kind: 'weekly'; day: number; time: string };

/**
 * Why a run didn't happen: the worker isn't there any more (`gone`), it ran too long ago while the
 * office was down (`missed`), or the worker stayed busy (or waiting on someone) the whole time (`busy`).
 */
export type RoutineSkip = 'gone' | 'missed' | 'busy';

/** How its last run went. */
export interface RoutineRun {
  at: number;
  outcome: 'ok' | 'skipped' | 'error';
  why?: RoutineSkip;
  /** What went wrong, for an error. */
  detail?: string;
  /** Someone pressed ▶ Run now. */
  manual?: true;
}

export interface Routine {
  id: string;
  floor: string;
  /** Whom it prompts: a worker on its floor, by id, and its name as last seen (it may have gone since). */
  workerId: string;
  workerName: string;
  name: string;
  prompt: string;
  schedule: RoutineSchedule;
  /** An IANA time zone (America/Sao_Paulo): the browser's, made in the office; the office's otherwise. */
  tz: string;
  enabled: boolean;
  createdBy: string;
  createdAt: number;
  /** What every-N-hours counts from: when it was made, or its schedule last changed. */
  anchor: number;
  lastRun?: RoutineRun;
  /** When it runs next (ms), while it's on. */
  nextRun?: number;
  /** Due, and waiting for its worker to finish what it's on (or to be answered), since then. */
  pendingSince?: number;
}

/** A routine as people see it. */
export interface RoutineView extends Routine {
  /** Its worker isn't on the floor any more: it's kept, but each run is skipped. */
  missing?: true;
}

/** What a routine is made or changed with. */
export interface RoutineInput {
  name: string;
  prompt: string;
  schedule: RoutineSchedule;
  tz?: string;
  enabled?: boolean;
}

export type RoutinesClientMsg =
  /** The routines on the floor you're on; answered with `routines` (and sent again whenever they change). */
  | { t: 'routines.get' }
  /** Makes a routine for a worker on your floor, or (with `id`) changes one. */
  | ({ t: 'routine.save'; id?: string; workerId: string } & RoutineInput)
  /** Pauses (`enabled: false`) or resumes one. */
  | { t: 'routine.set'; id: string; enabled: boolean }
  | { t: 'routine.remove'; id: string }
  /** Runs it now, whatever its schedule. */
  | { t: 'routine.run'; id: string };

export type RoutinesServerMsg = { t: 'routines'; floor: string; items: RoutineView[]; tz: string };
