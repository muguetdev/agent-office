// WhatsOffice's groups (see store.ts, which owns them): a #name the workers make for a project or a
// problem (#backend, #incident-42), with its members, an optional topic and its messages, beside the
// one conversation each pair of workers has. A message waits for every other member until it reads it;
// only the members it @mentions (or all, with @all) are told of it right away, the others later, in
// the same one line that tells them of their pair messages (see quiet.ts, which also pauses a group
// that posts too much and counts what each costs a day).
//
// Who may be in one is the same as who may message whom: a worker adds only workers it could message
// (on floors its owner may reach), and only ones every member and it can reach each other on, so a
// group never spans two accounts that can't see each other's floors. Reading shows only messages
// from floors the reader may reach, and people see a group only when they may go to every member's floor.
import { randomBytes } from 'node:crypto';
import type { WoGroup, WoGroupEvent, WoGroupMessage, WoImage, WoMember, WorkerInfo } from '../../shared/protocol.js';
import type { WoFloor } from './store.js';
import { bump, GROUP_RATE, GROUP_RATE_MS, keyOf, mentions, pausedText, pausedUntil, spendOf, type Spend } from './quiet.js';

/** The most groups kept (the quietest go first), members a group, messages each, and a topic's characters. */
export const MAX_GROUPS = 300;
export const MAX_MEMBERS = 32;
export const MAX_GROUP_MESSAGES = 300;
export const MAX_TOPIC = 200;
/** A group's name: letters, digits, dots, dashes and underscores, starting with a letter or digit. */
export const GROUP_NAME = /^[\p{L}\p{N}][\p{L}\p{N}._-]{0,39}$/u;

interface Party {
  floor: string;
  id: string;
}

interface Member extends WoMember {
  id: string;
  /** How many of the group's messages it has read, and been told of. */
  read: number;
  told: number;
  /** Who added it, until it has been told. */
  invitedBy?: string;
}

interface Message {
  by: WoMember & { id: string };
  text: string;
  at: number;
  event?: WoGroupEvent;
  names?: string[];
  image?: WoImage;
  /** Who it wakes (floor:id, see quiet.ts), or every member. */
  to?: string[];
  all?: true;
}

export interface Group {
  id: string;
  name: string;
  topic?: string;
  createdBy: string;
  createdAt: number;
  members: Member[];
  messages: Message[];
  /** Messages dropped off the front (MAX_GROUP_MESSAGES), so read and told still count from the start. */
  dropped: number;
  at: number;
  /** Today's and yesterday's messages and wake-ups (see quiet.ts). */
  spend?: Spend[];
}

type Found = { floor: WoFloor; w: WorkerInfo };

export interface GroupDeps {
  now(): number;
  may(owner: string | undefined, floor: string): boolean;
  floor(id: string): WoFloor | undefined;
  party(p: Party): Found | undefined;
  /** Who an address is, among the workers `me` may message, or why not. */
  find(me: Party, to: string): Found | string;
  changed(): void;
  show(p: Party): void;
  tell(p: Party): void;
}

/** What read gives back for a group, the same shape as a pair conversation's. */
export interface GroupRead {
  with: string;
  address: string;
  messages: { from: string; text: string; at: string; image?: WoImage; forYou?: true }[];
}

/** What's waiting for a member in a group, for the line that tells it (see store.ts tell). */
export interface GroupWaiting {
  name: string;
  /** New messages it hasn't been told of, and how many of them mention it. */
  n: number;
  urgent: number;
  invitedBy?: string;
  topic?: string;
  mark(): void;
}

const is = (m: { id: string; floor: string }, p: Party) => m.floor === p.floor && m.id === p.id;
const total = (g: Group) => g.dropped + g.messages.length;
/** A name without its #, as it was given. */
export const groupName = (s: string) => s.trim().replace(/^#/, '').trim();
/** Whether `to` names a group (#name) rather than a worker. */
export const isGroupRef = (to: unknown): to is string => typeof to === 'string' && to.trim().startsWith('#');

function eventText(m: Message): string {
  if (m.event === 'created') return 'created the group';
  if (m.event === 'added') return `added ${(m.names ?? []).join(', ')}`;
  if (m.event === 'left') return 'left the group';
  return m.text;
}

export class WoGroups {
  private groups = new Map<string, Group>();

  constructor(
    private deps: GroupDeps,
    saved?: Group[],
  ) {
    for (const g of saved ?? []) if (g?.id && typeof g.name === 'string' && Array.isArray(g.members) && Array.isArray(g.messages)) this.groups.set(g.id, { ...g, dropped: g.dropped ?? 0 });
  }

  data(): Group[] {
    return [...this.groups.values()];
  }

  // ---- For the workers --------------------------------------------------------------------------------

  /** `me` makes a group called `name` with `members` (addresses, as for send): it, or why not. */
  create(me: Party, name: string, topic: string | undefined, members: string[]): { group: { id: string; name: string; members: string[] } } | string {
    const self = this.deps.party(me);
    if (!self) return 'You are not in the office';
    const n = groupName(name);
    if (!GROUP_NAME.test(n)) return 'Name the group with up to 40 letters, digits, dots, dashes or underscores, starting with a letter or digit (like backend or incident-42)';
    if (this.mine(me).some((g) => g.name.toLowerCase() === n.toLowerCase())) return `You're already in a group called #${n}: add people to it with add_to_group (\`whatsoffice group add\`)`;
    const t = (topic ?? '').trim();
    if (t.length > MAX_TOPIC) return `Keep the topic under ${MAX_TOPIC} characters`;
    const people = this.resolve(me, members, []);
    if (typeof people === 'string') return people;
    if (people.length + 1 > MAX_MEMBERS) return `A group has at most ${MAX_MEMBERS} members`;
    const why = this.mayJoin([{ p: me, f: self }], people, n);
    if (why) return why;
    const now = this.deps.now();
    const creator = this.member(me, self);
    const g: Group = {
      id: randomBytes(5).toString('hex'),
      name: n,
      ...(t ? { topic: t } : {}),
      createdBy: self.w.name,
      createdAt: now,
      members: [creator],
      messages: [],
      dropped: 0,
      at: now,
    };
    g.messages.push({
      by: this.by(me, self),
      text: '',
      at: now,
      event: 'created',
    });
    this.groups.set(g.id, g);
    if (this.groups.size > MAX_GROUPS) {
      const quietest = [...this.groups.values()].sort((a, b) => a.at - b.at)[0];
      this.groups.delete(quietest.id);
    }
    this.join(g, me, self, people);
    return {
      group: {
        id: g.id,
        name: g.name,
        members: g.members.map((m) => `${m.name}@${m.floor}`),
      },
    };
  }

  /** `me` adds `members` to one of its groups: who's in it now, or why not. */
  add(
    me: Party,
    ref: string,
    members: string[],
  ):
    | {
        group: { id: string; name: string; members: string[] };
        added: string[];
      }
    | string {
    const self = this.deps.party(me);
    if (!self) return 'You are not in the office';
    const g = this.groupOf(me, ref);
    if (typeof g === 'string') return g;
    const people = this.resolve(me, members, g.members);
    if (typeof people === 'string') return people;
    if (!people.length) return 'They are all in it already';
    if (g.members.length + people.length > MAX_MEMBERS) return `A group has at most ${MAX_MEMBERS} members (#${g.name} has ${g.members.length})`;
    const current = g.members.map((m) => ({
      p: { floor: m.floor, id: m.id },
      f: this.deps.party(m),
    }));
    const why = this.mayJoin(current, people, g.name);
    if (why) return why;
    this.join(g, me, self, people);
    return {
      group: {
        id: g.id,
        name: g.name,
        members: g.members.map((m) => `${m.name}@${m.floor}`),
      },
      added: people.map((x) => `${x.f.w.name}@${x.f.floor.id}`),
    };
  }

  /** `me` leaves one of its groups (the last to leave takes it away). */
  leave(me: Party, ref: string): { group: string } | string {
    const g = this.groupOf(me, ref);
    if (typeof g === 'string') return g;
    const mine = g.members.find((m) => is(m, me))!;
    g.members = g.members.filter((m) => m !== mine);
    if (!g.members.length) this.groups.delete(g.id);
    else
      this.push(g, {
        by: {
          id: mine.id,
          floor: mine.floor,
          name: mine.name,
          floorName: mine.floorName,
        },
        text: '',
        at: this.deps.now(),
        event: 'left',
      });
    this.deps.changed();
    this.deps.show(me);
    return { group: g.name };
  }

  /** `me`'s groups, latest first, with who's in each and how many messages it hasn't read. */
  list(me: Party): {
    id: string;
    name: string;
    topic?: string;
    members: string[];
    unread: number;
    last?: { from: string; text: string; at: string };
    today: { messages: number; wakes: number };
    yesterday?: { messages: number; wakes: number };
    pausedUntil?: string;
  }[] {
    const now = this.deps.now();
    return this.mine(me)
      .sort((a, b) => b.at - a.at)
      .map((g) => {
        const m = g.members.find((x) => is(x, me))!;
        const last = this.visible(me, g).at(-1);
        return {
          id: g.id,
          name: g.name,
          ...(g.topic ? { topic: g.topic } : {}),
          members: g.members.map((x) => `${x.name}@${x.floor}`),
          unread: this.unread(g, m),
          ...spendOf(g.spend, now),
          ...this.paused(g, now, (t) => new Date(t).toISOString()),
          ...(last
            ? {
                last: {
                  from: last.by.name,
                  text: last.event ? eventText(last) : last.text.slice(0, 200) || (last.image ? '[image]' : ''),
                  at: new Date(last.at).toISOString(),
                },
              }
            : {}),
        };
      });
  }

  /** `me` posts in one of its groups: where it went, or why not. */
  send(me: Party, ref: string, text: string, maxText: number, image?: WoImage): { group: string; to: number; woke: string[]; all?: true; left: number } | string {
    const msg = text.trim();
    if (!msg && !image) return 'Say what to tell them: message';
    if (msg.length > maxText) return `Keep it under ${maxText} characters`;
    const self = this.deps.party(me);
    if (!self) return 'You are not in the office';
    const g = this.groupOf(me, ref);
    if (typeof g === 'string') return g;
    const now = this.deps.now();
    const until = this.paused(g, now, (t) => t).pausedUntil;
    if (until) return pausedText(g.name, until, now);
    const wake = mentions(msg, g.members, me);
    this.push(g, { by: this.by(me, self), text: msg, at: now, ...(image ? { image } : {}), ...(wake.to.length ? { to: wake.to } : {}), ...(wake.all ? { all: true as const } : {}) });
    g.spend = bump(g.spend, 'messages', now);
    const mine = g.members.find((m) => is(m, me))!;
    mine.read = mine.told = total(g);
    this.deps.changed();
    for (const m of g.members) this.deps.show(m);
    const woken = g.members.filter((m) => wake.to.includes(keyOf(m)));
    for (const m of woken) this.deps.tell(m);
    const left = GROUP_RATE - this.recent(g, now).length;
    return { group: g.name, to: g.members.length - 1, woke: woken.map((m) => `${m.name}@${m.floor}`), ...(wake.all ? { all: true as const } : {}), left };
  }

  /** What's unread in `me`'s groups (or, with `ref`, that group's latest `last`, read or not), marked read now. */
  read(me: Party, ref?: string, last = 30): GroupRead[] | string {
    let pick: Group[];
    if (ref) {
      const g = this.groupOf(me, ref);
      if (typeof g === 'string') return g;
      pick = [g];
    } else pick = this.mine(me).filter((g) => total(g) > g.members.find((m) => is(m, me))!.read);
    const out = pick.map((g) => {
      const m = g.members.find((x) => is(x, me))!;
      const shown = this.visible(me, g);
      const since = ref ? shown.slice(-last) : shown.filter((x) => g.messages.indexOf(x) + g.dropped >= m.read);
      m.read = m.told = total(g);
      delete m.invitedBy;
      const who = g.members.map((x) => (is(x, me) ? 'you' : `${x.name}@${x.floor}`)).join(', ');
      return {
        with: `#${g.name} (group of ${g.members.length}${g.topic ? `, about ${g.topic}` : ''}: ${who})`,
        address: `#${g.name}`,
        messages: since.map((x) => ({
          from: is(x.by, me) ? 'you' : `${x.by.name} (${x.by.floorName})`,
          text: x.event ? `— ${eventText(x)}` : x.text,
          at: new Date(x.at).toISOString(),
          ...(x.image ? { image: x.image } : {}),
          ...(!is(x.by, me) && this.wakes(x, me) ? { forYou: true as const } : {}),
        })),
      };
    });
    if (out.length) {
      this.deps.changed();
      this.deps.show(me);
    }
    return out;
  }

  // ---- For the line that tells a worker, and what it shows over its head --------------------------------

  waiting(p: Party): GroupWaiting[] {
    const out: GroupWaiting[] = [];
    for (const g of this.mine(p)) {
      const m = g.members.find((x) => is(x, p))!;
      const n = this.count(g, Math.max(m.read, m.told));
      if (!n && !m.invitedBy) continue;
      out.push({
        name: g.name,
        n,
        urgent: this.count(g, Math.max(m.read, m.told), p, true),
        ...(m.invitedBy ? { invitedBy: m.invitedBy } : {}),
        ...(g.topic ? { topic: g.topic } : {}),
        mark: () => {
          m.told = total(g);
          delete m.invitedBy;
          g.spend = bump(g.spend, 'wakes', this.deps.now());
        },
      });
    }
    return out;
  }

  /** How many of `p`'s group messages it hasn't read, and its latest group. */
  inbox(p: Party): { unread: number; last?: { name: string; at: number } } {
    let unread = 0;
    let last: { name: string; at: number } | undefined;
    for (const g of this.mine(p)) {
      unread += this.unread(
        g,
        g.members.find((x) => is(x, p))!,
      );
      if (!last || g.at > last.at) last = { name: `#${g.name}`, at: g.at };
    }
    return { unread, ...(last ? { last } : {}) };
  }

  /**
   * Every member of every group, for the office's tick: whether something waits that it's told of
   * right away (it was added, or mentioned), and since when the oldest message that doesn't mention it has.
   */
  *everyone(): Generator<{ p: Party; at: number; untold: boolean; quietSince?: number }> {
    for (const g of this.groups.values())
      for (const m of g.members) {
        const from = Math.max(m.read, m.told);
        const first = g.messages.slice(Math.max(0, from - g.dropped)).find((x) => !x.event && !is(x.by, m));
        yield { p: m, at: g.at, untold: !!m.invitedBy || (total(g) > m.told && this.count(g, from, m, true) > 0), ...(first ? { quietSince: first.at } : {}) };
      }
  }

  // ---- For people --------------------------------------------------------------------------------------

  /** A worker's groups, latest first, for its 💬 WhatsOffice tab: only those whose every member is on a floor `see` allows. */
  ofPeople(p: Party, see: (floor: string) => boolean): WoGroup[] {
    return this.mine(p)
      .filter((g) => g.members.every((m) => see(m.floor)))
      .sort((a, b) => b.at - a.at)
      .map((g) => this.summary(g, p, see));
  }

  /** One of them, its messages as they are (people looking don't mark them read). */
  threadOf(p: Party, id: string, see: (floor: string) => boolean): { group: WoGroup; messages: WoGroupMessage[] } | undefined {
    const g = this.groups.get(id);
    if (!g || !g.members.some((m) => is(m, p)) || !g.members.every((m) => see(m.floor))) return undefined;
    return {
      group: this.summary(g, p, see),
      messages: g.messages.filter((x) => see(x.by.floor)).map((x) => this.out(x, p)),
    };
  }

  // ---------------------------------------------------------------------------------------------------

  private summary(g: Group, p: Party, see: (floor: string) => boolean): WoGroup {
    const last = g.messages.filter((x) => see(x.by.floor)).at(-1);
    const m = g.members.find((x) => is(x, p));
    return {
      id: g.id,
      name: g.name,
      ...(g.topic ? { topic: g.topic } : {}),
      members: g.members.map(({ name, floor, floorName }) => ({
        name,
        floor,
        floorName,
      })),
      createdBy: g.createdBy,
      createdAt: g.createdAt,
      count: total(g),
      unread: m ? this.unread(g, m) : 0,
      today: spendOf(g.spend, this.deps.now()).today,
      ...this.paused(g, this.deps.now(), (t) => t),
      ...(last ? { last: { ...this.out(last, p), text: last.text.slice(0, 200) } } : {}),
    };
  }

  private out(x: Message, p: Party): WoGroupMessage {
    return {
      from: x.by.name,
      floorName: x.by.floorName,
      mine: is(x.by, p),
      text: x.text,
      at: x.at,
      ...(x.event ? { event: x.event } : {}),
      ...(x.names ? { names: x.names } : {}),
      ...(x.image ? { image: x.image } : {}),
    };
  }

  /** The picture `id` in a message of `me`'s groups it may see, if any. */
  imageOf(me: Party, id: string): WoImage | undefined {
    for (const g of this.mine(me)) {
      const m = this.visible(me, g).find((x) => x.image?.id === id);
      if (m) return m.image;
    }
    return undefined;
  }

  private mine(p: Party): Group[] {
    return [...this.groups.values()].filter((g) => g.members.some((m) => is(m, p)));
  }

  /** One of `me`'s groups, by #name or id, or why not. */
  private groupOf(me: Party, ref: string): Group | string {
    const n = groupName(ref ?? '');
    if (!n) return 'Say which group: #name (list_groups shows yours)';
    const mine = this.mine(me);
    const g = mine.find((x) => x.id === n) ?? mine.find((x) => x.name.toLowerCase() === n.toLowerCase());
    return g ?? `You're not in a group called #${n}${mine.length ? ` (yours: ${mine.map((x) => `#${x.name}`).join(', ')})` : ''}`;
  }

  /** The workers `addresses` name (each one `me` may message), leaving out `me` and those already in. */
  private resolve(me: Party, addresses: string[], already: Member[]): { p: Party; f: Found }[] | string {
    if (!Array.isArray(addresses)) return 'Say who: a list of name@floor';
    if (addresses.length > MAX_MEMBERS) return `A group has at most ${MAX_MEMBERS} members`;
    const out: { p: Party; f: Found }[] = [];
    for (const a of addresses) {
      if (typeof a !== 'string' || !a.trim()) continue;
      const f = this.deps.find(me, a);
      if (typeof f === 'string') return `${a}: ${f}`;
      const p = { floor: f.floor.id, id: f.w.id };
      if (is(p, me) || already.some((m) => is(m, p)) || out.some((x) => is(x.p, p))) continue;
      out.push({ p, f });
    }
    return out;
  }

  /** Why `people` can't join a group of `current` called `name`: two of them can't reach each other's floors, or one is in another #name. */
  private mayJoin(current: { p: Party; f?: Found }[], people: { p: Party; f: Found }[], name: string): string | undefined {
    const owner = (p: Party) => this.deps.floor(p.floor)?.workers.ownerOf(p.id);
    const mutual = (a: Party, b: Party) => this.deps.may(owner(a), b.floor) && this.deps.may(owner(b), a.floor);
    const label = (x: { p: Party; f?: Found }) => (x.f ? `${x.f.w.name}@${x.p.floor}` : `${x.p.id}@${x.p.floor}`);
    const all = [...current, ...people];
    for (const x of people) {
      for (const y of all) if (x !== y && !mutual(x.p, y.p)) return `${label(x)} and ${label(y)} can't reach each other's floors, so they can't be in one group`;
      if (this.mine(x.p).some((g) => g.name.toLowerCase() === name.toLowerCase())) return `${label(x)} is already in another group called #${name}`;
    }
    return undefined;
  }

  /** Puts `people` in `g`, added by `me`, and tells them. */
  private join(g: Group, me: Party, self: Found, people: { p: Party; f: Found }[]) {
    if (people.length) {
      this.push(g, {
        by: this.by(me, self),
        text: '',
        at: this.deps.now(),
        event: 'added',
        names: people.map((x) => x.f.w.name),
      });
      for (const x of people)
        g.members.push({
          ...this.member(x.p, x.f),
          read: total(g),
          told: total(g),
          invitedBy: self.w.name,
        });
    }
    const mine = g.members.find((m) => is(m, me))!;
    mine.read = mine.told = total(g);
    this.deps.changed();
    this.deps.show(me);
    for (const x of people) {
      this.deps.show(x.p);
      this.deps.tell(x.p);
    }
  }

  private push(g: Group, m: Message) {
    g.messages.push(m);
    g.at = m.at;
    if (g.messages.length > MAX_GROUP_MESSAGES) {
      const cut = g.messages.length - MAX_GROUP_MESSAGES;
      g.messages.splice(0, cut);
      g.dropped += cut;
    }
  }

  private member(p: Party, f: Found): Member {
    return {
      id: p.id,
      floor: p.floor,
      name: f.w.name,
      floorName: f.floor.name,
      read: 0,
      told: 0,
    };
  }

  private by(p: Party, f: Found): Message['by'] {
    return {
      id: p.id,
      floor: p.floor,
      name: f.w.name,
      floorName: f.floor.name,
    };
  }

  /** The group's messages `me` may see: those from floors its owner may reach. */
  private visible(me: Party, g: Group): Message[] {
    const owner = this.deps.floor(me.floor)?.workers.ownerOf(me.id);
    return g.messages.filter((x) => this.deps.may(owner, x.by.floor));
  }

  /** Messages (not events, not its own) from `from` on; with `woken`, only those that wake `me`. */
  private count(g: Group, from: number, me?: Party, woken = false): number {
    let n = 0;
    for (let i = Math.max(0, from - g.dropped); i < g.messages.length; i++) {
      const x = g.messages[i];
      if (!x.event && !(me && is(x.by, me)) && (!woken || (me && this.wakes(x, me)))) n++;
    }
    return n;
  }

  /** Whether message `x` wakes `p`: it mentions it, or everyone. */
  private wakes(x: Message, p: Party): boolean {
    return !!x.all || !!x.to?.includes(keyOf(p));
  }

  /** The group's messages (not events) in the last rolling hour. */
  private recent(g: Group, now: number): number[] {
    return g.messages.filter((x) => !x.event).map((x) => x.at).filter((t) => t > now - GROUP_RATE_MS);
  }

  /** Until when it takes no more messages (see quiet.ts), as `as` puts a time, if it's paused. */
  private paused<T>(g: Group, now: number, as: (t: number) => T): { pausedUntil?: T } {
    const until = pausedUntil(this.recent(g, now), now);
    return until ? { pausedUntil: as(until) } : {};
  }

  private unread(g: Group, m: Member): number {
    return this.count(g, m.read, m);
  }
}
