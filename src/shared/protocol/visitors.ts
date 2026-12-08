// Visitors: Claude Code sessions the office didn't start (a terminal, the Claude desktop app, an
// IDE) that work in a floor's checkout, seen through the transcripts Claude Code writes under its
// projects folder (see server/visitors/). The office only ever reads those: a visitor can be looked
// at, never driven. Only that floor hears of them.

/** How a visitor is getting on, from the latest entries of its transcript. */
export type VisitorStatus = 'working' | 'needs_input' | 'done';

/** Where a visitor's session runs. */
export type VisitorApp = 'desktop' | 'cli' | 'ide' | 'other';

/** One of a visitor's subagents (the Agent tool, a workflow's agents) at work. */
export interface VisitorSubagent {
  /** Claude Code's agent id. */
  id: string;
  /** Its agent type: "general-purpose", "Explore", a workflow's "workflow-subagent"... */
  type: string;
  /** What it was asked to do, once known. */
  title?: string;
  /** The workflow phase it's in, for a workflow's agent. */
  phase?: string;
  /** Its latest tool call, as "Bash: npm test". */
  activity?: string;
  /** When its transcript was last written (ms). */
  seenAt: number;
}

export interface Visitor {
  /** Its session id. */
  id: string;
  /** Its title in the app, else its first prompt, else its folder. */
  title: string;
  app: VisitorApp;
  /** The folder it runs in, inside the floor's checkout ("." for the checkout itself): never a path outside it. */
  folder: string;
  branch?: string;
  status: VisitorStatus;
  /** Its latest tool call, or what it last said. */
  activity?: string;
  /** When its transcript (or one of its subagents') was last written (ms). */
  seenAt: number;
  /** Its turn is over but subagents it started are still at work: it waits on them. */
  waiting?: boolean;
  /** The subagents it has running, most recent first, at most VISITOR_SUBAGENTS of them. */
  subagents: VisitorSubagent[];
  /** How many it has running in all. */
  subagentCount: number;
}

/** A visitor carries at most this many of its subagents; the rest are a count. */
export const VISITOR_SUBAGENTS = 6;

/** The visitors on one floor. `off`: the office was started with --no-visitors. */
export interface VisitorsState {
  visitors: Visitor[];
  off?: boolean;
}

export type VisitorsServerMsg = { t: 'visitors'; state: VisitorsState };
