// Visitors: Claude Code sessions the office didn't start (a terminal, the Claude desktop app, an
// IDE) that work in a floor's checkout show up on that floor as characters, with their subagents
// round them. Read-only: the office looks at the transcripts Claude Code writes (see scan.ts) and
// never writes to them, never types into those sessions and never signals them.
//
// Who sees what: a session is only ever a visitor on the floor whose checkout it runs in, and only
// that floor is told of it (ctx.toFloor, and the floor's FloorView), so only those who may go onto
// that floor (office/access.ts) see it. Sessions anywhere else (another folder, another floor's
// worker's worktree under .agent-office, a headless `claude -p`) are never read past their folder's
// name, and no path outside the floor's checkout is ever sent.
import os from 'node:os';
import path from 'node:path';
import { VISITOR_SUBAGENTS, type Visitor, type VisitorsState } from '../../shared/protocol.js';
import { SessionScanner, type Sighting } from './scan.js';

/** How often the floors' project folders are looked over, while anyone is on one. */
const EVERY_MS = 4000;
/** A floor shows at most this many visitors. */
export const MAX_VISITORS = 8;

const NOBODY = JSON.stringify({ visitors: [] } satisfies VisitorsState);

/** Claude Code's projects folder: under CLAUDE_CONFIG_DIR when that's set, else ~/.claude. */
export function claudeProjectsDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
}

/** One floor, as the visitors need it. */
export interface VisitorFloor {
  id: string;
  /** Its checkout. */
  dir: string;
}

export interface VisitorsDeps {
  /** The floors someone is on right now: only theirs are looked at. */
  floors(): VisitorFloor[];
  /** The session ids of the office's own workers, on every floor: those are never visitors. */
  workerSessions(): Set<string>;
  /** A floor's visitors changed. */
  send(floor: string, state: VisitorsState): void;
}

/** Whether `child` is `dir` or inside it. */
function inside(child: string, dir: string): boolean {
  const rel = path.relative(dir, child);
  return rel === '' || (!!rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

/** The name Claude Code gives the project folder of a session run in `cwd`. */
export const projectName = (cwd: string) => cwd.replace(/[^a-zA-Z0-9]/g, '-');

/**
 * Whether project folder `name` may hold sessions run in `dir` or under it. Claude Code cuts a very
 * long name short (and adds a hash), so past 200 characters only the start is compared. What
 * matches is only a candidate: each session's own cwd is checked again (floorFor).
 */
export function projectOf(name: string, dir: string): boolean {
  const own = projectName(dir);
  // A floor's workers' worktrees and workspaces: the office's own, never looked in.
  if (name.startsWith(`${own}--agent-office`)) return false;
  if (name === own || name.startsWith(`${own}-`)) return true;
  return own.length > 200 && name.startsWith(own.slice(0, 200));
}

/**
 * The floor a session in `cwd` visits: the one whose checkout it's in (the deepest, when one floor's
 * checkout is inside another's). None for a folder that's no floor's, and for a worker's own under a
 * floor's .agent-office (a worktree, a workspace): there's no lobby for strays.
 */
export function floorFor(cwd: string | undefined, floors: VisitorFloor[]): VisitorFloor | undefined {
  if (!cwd || !path.isAbsolute(cwd)) return undefined;
  if (floors.some((f) => inside(cwd, path.join(f.dir, '.agent-office')))) return undefined;
  return floors.filter((f) => inside(cwd, f.dir)).sort((a, b) => b.dir.length - a.dir.length)[0];
}

/** The folder a session runs in, inside its floor's checkout: "." for the checkout itself. */
export function folderIn(cwd: string, dir: string): string {
  return path.relative(dir, cwd).split(path.sep).join('/') || '.';
}

/** What a sighting on `floor` looks like there. */
export function visitorOf(s: Sighting, floor: VisitorFloor): Visitor {
  const { facts, turn, subagents } = s;
  const folder = folderIn(facts.cwd ?? floor.dir, floor.dir);
  // Its own turn is over, but it has subagents at work (a workflow it started): it waits on them.
  const waiting = turn.status === 'done' && subagents.length > 0;
  return {
    id: s.id,
    title: facts.title ?? facts.prompt ?? folder,
    app: facts.app,
    folder,
    ...(facts.branch ? { branch: facts.branch } : {}),
    status: waiting ? 'working' : turn.status,
    ...(!waiting && turn.activity ? { activity: turn.activity } : {}),
    ...(waiting ? { waiting } : {}),
    seenAt: Math.round(s.seenAt),
    subagents: subagents.slice(0, VISITOR_SUBAGENTS),
    subagentCount: subagents.length,
  };
}

export class Visitors {
  readonly scanner: SessionScanner;
  private timer?: NodeJS.Timeout;
  private byFloor = new Map<string, Visitor[]>();
  private sent = new Map<string, string>();
  /** Every session the office's workers have had: one a worker left behind (a /clear) is no visitor either. */
  private workers = new Set<string>();

  constructor(
    private opts: { root: string; off?: boolean },
    private deps: VisitorsDeps,
  ) {
    this.scanner = new SessionScanner(opts.root);
  }

  start() {
    if (this.opts.off || this.timer) return;
    this.timer = setInterval(() => this.look(), EVERY_MS);
    this.timer.unref();
  }

  stop() {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /** The visitors on `floor`, for someone arriving there. */
  state(floor: string | undefined): VisitorsState {
    if (this.opts.off) return { visitors: [], off: true };
    return { visitors: (floor && this.byFloor.get(floor)) || [] };
  }

  /** Looks over the project folders of the floors someone is on, and tells each floor whose visitors changed. */
  look(now = Date.now()): void {
    if (this.opts.off) return;
    for (const id of this.deps.workerSessions()) this.workers.add(id);
    const floors = this.deps.floors();
    const next = new Map<string, Visitor[]>(floors.map((f) => [f.id, []]));
    if (floors.length) {
      const sightings = this.scanner.scan(
        (name) => floors.some((f) => projectOf(name, f.dir)),
        (id) => this.workers.has(id),
        now,
      );
      for (const s of sightings) {
        const floor = floorFor(s.facts.cwd, floors);
        if (floor) next.get(floor.id)!.push(visitorOf(s, floor));
      }
    }
    for (const list of next.values()) list.sort((a, b) => this.scanner.since(a.id) - this.scanner.since(b.id) || a.id.localeCompare(b.id)).splice(MAX_VISITORS);
    // A floor nobody's on any more is forgotten: whoever comes back hears of its visitors afresh.
    for (const id of this.byFloor.keys()) if (!next.has(id)) this.sent.delete(id);
    this.byFloor = next;
    for (const f of floors) {
      const state = this.state(f.id);
      const key = JSON.stringify(state);
      // What's been sent there so far: nobody visiting, until a look found someone.
      if ((this.sent.get(f.id) ?? NOBODY) === key) continue;
      this.sent.set(f.id, key);
      this.deps.send(f.id, state);
    }
  }
}
