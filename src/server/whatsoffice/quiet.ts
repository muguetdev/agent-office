// Keeping WhatsOffice's groups from burning the workers' tokens (see groups.ts and store.ts): every
// worker told of a message starts a turn that re-reads its whole context, so a busy group of five told
// everyone of everything woke them over a thousand times a day. Now:
//
// - a group message wakes (tells right away) only the members it @mentions by name (`@Ana`, or
//   `@Ana@api` when two members share a name), or everyone with `@all` / `@todos`;
// - the rest wait unread: a worker hears of them in the one line it gets anyway (a mention, a pair
//   message), when it next finishes a turn of its own, or, while it stays idle, in a digest at most
//   every DIGEST_MS once the oldest has waited that long;
// - a group takes at most GROUP_RATE messages in a rolling GROUP_RATE_MS, past which it's paused;
// - each group counts, per day, the messages posted in it and the wake-ups they caused.
import { isAsleep, isBusy } from '../../shared/status.js';
import type { WorkerStatus } from '../../shared/protocol.js';

/** The most messages a group takes in a rolling hour, and the hour. */
export const GROUP_RATE = 30;
export const GROUP_RATE_MS = 60 * 60_000;
/** How long unmentioned group messages wait before an idle worker hears of them, and how often at most. */
export const DIGEST_MS = 30 * 60_000;
/** The words that wake every member. */
export const EVERYONE = ['all', 'todos'];

interface Who {
  floor: string;
  id: string;
  name: string;
  floorName: string;
}

const NAME_CHAR = '[\\p{L}\\p{N}_-]';
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A worker's name as it's written in a mention: without the 🐚 a shell worker wears. */
const plain = (name: string) => name.replace(/\s*🐚$/u, '').trim();
export const keyOf = (p: { floor: string; id: string }) => `${p.floor}:${p.id}`;

/**
 * Who `text` mentions among `members` (never `by`, the author): `@Name` (any case) for every member
 * so called, `@Name@floor` (its id or name) for that one, and `@all` / `@todos` for every one.
 */
export function mentions(text: string, members: Who[], by: { floor: string; id: string }): { all: boolean; to: string[] } {
  const all = new RegExp(`(?:^|[^\\p{L}\\p{N}_@])@(?:${EVERYONE.join('|')})(?!${NAME_CHAR})`, 'iu').test(text);
  const others = members.filter((m) => keyOf(m) !== keyOf(by));
  if (all) return { all: true, to: others.map(keyOf) };
  const to = new Set<string>();
  for (const m of others) {
    const name = plain(m.name);
    if (!name) continue;
    const re = new RegExp(`(?:^|[^\\p{L}\\p{N}_@])@${escape(name)}(?!${NAME_CHAR})(?:@([\\p{L}\\p{N}._-]+))?`, 'giu');
    for (const hit of text.matchAll(re)) {
      const floor = hit[1]?.replace(/\.+$/, '').toLowerCase();
      // `@Ana@api` is that Ana; a floor that's no member's is just punctuation after `@Ana`.
      const named = floor && others.some((o) => plain(o.name).toLowerCase() === name.toLowerCase() && (o.floor.toLowerCase() === floor || o.floorName.toLowerCase() === floor));
      if (!named || m.floor.toLowerCase() === floor || m.floorName.toLowerCase() === floor) to.add(keyOf(m));
    }
  }
  return { all: false, to: [...to] };
}

/** When a group that took these messages (their times, oldest first) takes one again, if it's paused now. */
export function pausedUntil(times: number[], now: number): number | undefined {
  const recent = times.filter((t) => t > now - GROUP_RATE_MS);
  return recent.length >= GROUP_RATE ? recent[recent.length - GROUP_RATE] + GROUP_RATE_MS : undefined;
}

/** What a worker posting in a paused group is told. */
export function pausedText(name: string, until: number, now: number): string {
  const hhmm = new Date(until).toISOString().slice(11, 16);
  const mins = Math.max(1, Math.ceil((until - now) / 60_000));
  return `#${name} is paused until ${hhmm} UTC (in ${mins} min): it reached ${GROUP_RATE} messages this hour. Put what matters in one message then, or message the one person directly (send_message to name@floor).`;
}

/** A group's spend on one day: messages posted in it, and members told of them (each a turn of theirs). */
export interface Spend {
  day: string;
  messages: number;
  wakes: number;
}

/** The server's local day of `at`, as YYYY-MM-DD. */
export function dayOf(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Counts one more of `what` today in `spend` (today's first, then yesterday's; older ones go). */
export function bump(spend: Spend[] | undefined, what: 'messages' | 'wakes', now: number): Spend[] {
  const day = dayOf(now);
  const out = (spend ?? []).filter((s) => s && typeof s.day === 'string');
  if (out[0]?.day !== day) out.unshift({ day, messages: 0, wakes: 0 });
  out[0][what]++;
  return out.slice(0, 2);
}

/** Today's and yesterday's spend, nothing where there was none. */
export function spendOf(spend: Spend[] | undefined, now: number): { today: { messages: number; wakes: number }; yesterday?: { messages: number; wakes: number } } {
  const pick = (day: string) => {
    const s = spend?.find((x) => x?.day === day);
    return s ? { messages: s.messages, wakes: s.wakes } : undefined;
  };
  const yesterday = pick(dayOf(now - 24 * 60 * 60_000));
  return { today: pick(dayOf(now)) ?? { messages: 0, wakes: 0 }, ...(yesterday ? { yesterday } : {}) };
}

/** Why a worker is being told: something for it now, it just finished a turn, or a digest is due. */
export type TellWhy = 'now' | 'turn' | 'digest';

/**
 * What the office remembers of each worker between lines (not kept: a restart starts afresh): whether
 * it was busy when last seen, whether the turn it's on was started by a line of only unmentioned group
 * messages (so finishing it doesn't start another), and when it last got a digest.
 */
export class Pacer {
  private busy = new Map<string, boolean>();
  private quiet = new Set<string>();
  private digested = new Map<string, number>();

  /** A worker's status now: why to tell it (a turn of its own just ended, or just anything for it now). */
  seen(key: string, status: WorkerStatus): TellWhy {
    const was = this.busy.get(key);
    const busy = isBusy(status);
    this.busy.set(key, busy);
    if (!was || busy) return 'now';
    if (this.quiet.delete(key)) return 'now';
    return isAsleep(status) ? 'now' : 'turn';
  }

  /** Whether `why` lets a worker with `status` hear of group messages that don't mention it. */
  mayTellQuiet(why: TellWhy, status: WorkerStatus): boolean {
    return why !== 'now' && !isBusy(status) && !isAsleep(status);
  }

  /** A digest is due for `key`, whose oldest unmentioned group message came at `since`. */
  digestDue(key: string, since: number | undefined, now: number): boolean {
    return since !== undefined && now - since >= DIGEST_MS && now - (this.digested.get(key) ?? 0) >= DIGEST_MS;
  }

  /** It was told: of only unmentioned group messages (`quiet`), as a digest or not. */
  told(key: string, quiet: boolean, why: TellWhy, now: number) {
    if (quiet) this.quiet.add(key);
    else this.quiet.delete(key);
    if (why === 'digest') this.digested.set(key, now);
  }
}

/** A group as the line that tells a worker sees it (see groups.ts waiting). */
export interface LineGroup {
  name: string;
  n: number;
  /** Of those, how many mention it (or @all). */
  urgent: number;
  invitedBy?: string;
  topic?: string;
}

/**
 * The one line that tells a worker what's waiting: `n` pair messages from `from`, and its groups'
 * (new messages, or that it was added). With pair messages alone it reads as it always has; with
 * only group messages that don't mention it, it says so and that there's nothing to answer.
 */
export function tellLine(n: number, from: string[], groups: LineGroup[]): string {
  const inGroups = groups.filter((g) => g.n > 0);
  const added = groups.filter((g) => g.invitedBy).map((g) => `${g.invitedBy} added you to #${g.name}${g.topic ? ` (${g.topic})` : ''}.`);
  const groupTotal = inGroups.reduce((a, g) => a + g.n, 0);
  if (!from.length && !added.length && inGroups.every((g) => !g.urgent)) {
    return `📬 WhatsOffice: ${groupTotal} new message${groupTotal === 1 ? '' : 's'} in ${inGroups.map((g) => `#${g.name}`).join(', ')} (none for you specifically). Catch up with read_messages if it matters to your work; answer only if asked or you have something new.`;
  }
  const total = n + groupTotal;
  const counted = from.length > 0 || inGroups.length > 1;
  const parts: string[] = [];
  if (from.length) parts.push(`${inGroups.length ? `${n > 0 ? n : 'new'} ` : ''}from ${from.join(', ')}`);
  if (inGroups.length) parts.push(inGroups.map((g) => `${counted ? `${g.n} ` : ''}in #${g.name}${g.urgent ? ' (you are mentioned)' : ''}`).join(', '));
  const what = `${total > 0 ? total : 'new'} message${total === 1 ? '' : 's'}`;
  const head = !parts.length ? '' : from.length && inGroups.length ? `${what}: ${parts.join(' and ')}.` : inGroups.length > 1 ? `${what}: ${parts[0]}.` : `${what} ${parts[0]}.`;
  const how = groups.length
    ? 'Read them with the read_messages tool (or `whatsoffice read`) and answer with send_message (to: "#group" for a group) where you are asked or have something new.'
    : 'Read them with the read_messages tool (or `whatsoffice read`) and answer with send_message.';
  return `📬 WhatsOffice: ${[head, ...added].filter(Boolean).join(' ')} ${how}`;
}
