// The people using the office, as WhatsOffice contacts (see store.ts, which owns them): a worker
// messages one as `Name@people`, and that person reads and answers in their 💬 WhatsOffice inbox
// (http/routes/inbox.ts, the client's features/inbox/). A person is a signed-in account, or, while the
// shared office password works, everyone who came in with it, as one person (OFFICE_NAME). Guests at
// the bar never are. A worker sees, and may message, only people who may go to its floor; a person
// sees, and may message, only workers on floors they may go to. Each worker and person have one
// conversation; a person's message waits for the worker and is told in the same one line as the
// workers' messages, and a worker's tells the person with a toast and a push (NOTE_RATE an hour each).
import { createHash } from 'node:crypto';
import type { WoImage, WoMember, WoMessage, WoThread, WoVoice, WorkerInfo } from '../../shared/protocol.js';
import type { WoFloor } from './store.js';

/** What an address ends in to name a person (Ana@people), how the password's people are called, and the limits. */
export const PEOPLE = 'people';
export const OFFICE_NAME = 'Office';
export const MAX_CONVERSATIONS = 500;
export const MAX_PERSON_MESSAGES = 300;
/** Toasts and pushes a worker may send people an hour (its messages still arrive past that). */
export const NOTE_RATE = 20;
/** Messages a person may send a minute. */
export const PERSON_RATE = 20;

/** A person: `acct:<id>` for an account, `office` for the shared password's. */
export interface Person {
  key: string;
  name: string;
}

interface Party {
  floor: string;
  id: string;
}

type Found = { floor: WoFloor; w: WorkerInfo };

interface PMessage {
  /** Whether the person wrote it (else the worker). */
  person: boolean;
  text: string;
  at: number;
  image?: WoImage;
  /** A worker's voice message (see voice/). */
  voice?: WoVoice;
}

export interface PConversation {
  id: string;
  person: { key: string; name: string; read: number };
  worker: WoMember & { id: string; read: number; told: number };
  messages: PMessage[];
  dropped: number;
  at: number;
}

export interface PeopleDeps {
  now(): number;
  /** Everyone who is a person in the office now. */
  people(): Person[];
  /** Whether the person `key` may go to `floor`. */
  may(key: string, floor: string): boolean;
  floors(): Iterable<WoFloor>;
  party(p: Party): Found | undefined;
  changed(): void;
  show(p: Party): void;
  tell(p: Party): void;
  /** Tells the person a worker wrote to them (`voice`: a voice message): a toast and a push. */
  notify(person: Person, from: { worker: string; workerId: string; floor: string; floorName: string }, text: string, conversation: string, voice?: boolean): void;
}

/** A person's conversation in their inbox. */
export interface InboxConversation {
  id: string;
  worker: { id: string; name: string; floor: string; floorName: string; status?: string };
  count: number;
  unread: number;
  last?: { mine: boolean; text: string; at: number; image?: true; voice?: true };
}

/** A person's message as their inbox shows it (`mine`: they wrote it). */
export interface InboxMessage {
  mine: boolean;
  text: string;
  at: number;
  image?: WoImage;
  voice?: WoVoice;
}

const total = (c: PConversation) => c.dropped + c.messages.length;
const isWorker = (c: PConversation, p: Party) => c.worker.floor === p.floor && c.worker.id === p.id;
const convId = (key: string, p: Party) => createHash('sha1').update(`person|${key}|${p.floor}:${p.id}`).digest('hex').slice(0, 10);
const same = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'accent' }) === 0;
/** Whether an address names a person: Name@people. */
export const isPersonRef = (to: string) => /@\s*people\s*$/i.test(to.trim());
const nameOf = (to: string) => to.trim().replace(/@\s*people\s*$/i, '').trim();

export class WoPeople {
  private convs = new Map<string, PConversation>();
  private noted = new Map<string, number[]>();
  private wrote = new Map<string, number[]>();

  constructor(
    private deps: PeopleDeps,
    saved?: PConversation[],
  ) {
    for (const c of saved ?? []) if (c?.id && c.person?.key && c.worker?.id && Array.isArray(c.messages)) this.convs.set(c.id, { ...c, dropped: c.dropped ?? 0 });
  }

  data(): PConversation[] {
    return [...this.convs.values()];
  }

  // ---- For the workers --------------------------------------------------------------------------------

  /** The people `me` may message: those who may go to its floor. */
  contacts(me: Party): { name: string; address: string; person: true; unread?: number }[] {
    return this.reachable(me).map((p) => {
      const c = this.convs.get(convId(p.key, me));
      const unread = c ? total(c) - c.worker.read : 0;
      return { name: p.name, address: `${p.name}@${PEOPLE}`, person: true as const, ...(unread > 0 ? { unread } : {}) };
    });
  }

  /** Who `to` (Name@people) is among the people `me` may message, or why not. */
  find(me: Party, to: string): Person | string {
    const n = nameOf(to);
    if (!n) return `Say which person: Name@${PEOPLE} (list_contacts shows them)`;
    const p = this.reachable(me).find((x) => same(x.name, n));
    return p ?? `No person called ${n} who may come to your floor (list_contacts shows the people you can message, as Name@${PEOPLE})`;
  }

  /** `me` writes to a person (Name@people): where it went, or why not. */
  send(me: Party, to: string, text: string, image?: WoImage, voice?: WoVoice): { thread: string; to: { name: string; floor: string } } | string {
    const msg = text.trim();
    if (!msg && !image) return 'Say what to tell them: message';
    const self = this.deps.party(me);
    if (!self) return 'You are not in the office';
    const person = this.find(me, to);
    if (typeof person === 'string') return person;
    const c = this.conversation(person, me, self);
    this.push(c, { person: false, text: msg, at: this.deps.now(), ...(image ? { image } : {}), ...(voice ? { voice } : {}) });
    c.worker.read = c.worker.told = total(c);
    this.deps.changed();
    this.deps.show(me);
    const t = this.deps.now();
    const sent = (this.noted.get(`${me.floor}:${me.id}`) ?? []).filter((x) => x > t - 3_600_000);
    if (sent.length < NOTE_RATE) {
      sent.push(t);
      this.noted.set(`${me.floor}:${me.id}`, sent);
      this.deps.notify(person, { worker: self.w.name, workerId: self.w.id, floor: self.floor.id, floorName: self.floor.name }, msg || '🖼️', c.id, !!voice);
    }
    return { thread: c.id, to: { name: person.name, floor: PEOPLE } };
  }

  /** What people wrote to `me` that it hasn't read (or, with `ref`, that conversation's latest), marked read now. */
  read(me: Party, ref?: string, last = 30): { with: string; address: string; messages: { from: string; text: string; at: string; image?: WoImage; voice?: true }[] }[] | string {
    let pick: PConversation[];
    if (ref) {
      const person = this.find(me, ref);
      if (typeof person === 'string') return person;
      const c = this.convs.get(convId(person.key, me));
      if (!c) return `No messages with ${person.name} yet`;
      pick = [c];
    } else pick = this.mine(me).filter((c) => total(c) > c.worker.read && this.deps.may(c.person.key, me.floor));
    const out = pick.map((c) => {
      const start = ref ? Math.max(0, c.messages.length - last) : Math.max(0, c.worker.read - c.dropped);
      c.worker.read = c.worker.told = total(c);
      return {
        with: `${c.person.name} (a person using the office)`,
        address: `${c.person.name}@${PEOPLE}`,
        messages: c.messages.slice(start).map((m) => ({ from: m.person ? c.person.name : 'you', text: m.text, at: new Date(m.at).toISOString(), ...(m.image ? { image: m.image } : {}), ...(m.voice ? { voice: true as const } : {}) })),
      };
    });
    if (out.length) {
      this.deps.changed();
      this.deps.show(me);
    }
    return out;
  }

  /** What's waiting for `p` from people, for the line that tells it (see store.ts tell). */
  waiting(p: Party): { label: string; n: number; mark(): void }[] {
    return this.mine(p)
      .filter((c) => total(c) > Math.max(c.worker.read, c.worker.told))
      .map((c) => ({
        label: `${c.person.name} (a person, ${c.person.name}@${PEOPLE})`,
        n: total(c) - Math.max(c.worker.read, c.worker.told),
        mark: () => void (c.worker.told = total(c)),
      }));
  }

  /** How many of `p`'s people messages it hasn't read, and its latest such conversation. */
  inbox(p: Party): { unread: number; last?: { name: string; at: number } } {
    let unread = 0;
    let last: { name: string; at: number } | undefined;
    for (const c of this.mine(p)) {
      unread += Math.max(0, total(c) - c.worker.read);
      if (!last || c.at > last.at) last = { name: c.person.name, at: c.at };
    }
    return { unread, ...(last ? { last } : {}) };
  }

  *everyone(): Generator<{ p: Party; at: number; untold: boolean }> {
    for (const c of this.convs.values()) yield { p: c.worker, at: c.at, untold: total(c) > c.worker.told };
  }

  imageOf(me: Party, id: string): WoImage | undefined {
    for (const c of this.mine(me)) {
      const m = c.messages.find((x) => x.image?.id === id);
      if (m) return m.image;
    }
    return undefined;
  }

  // ---- For the worker's 💬 WhatsOffice tab (people who may go to its floor look) --------------------------

  threadsOf(p: Party): (WoThread & { me: 0 | 1; unread: number })[] {
    return this.mine(p).map((c) => ({ ...this.summary(c), me: 0 as const, unread: Math.max(0, total(c) - c.worker.read) }));
  }

  messagesOf(p: Party, id: string): { thread: WoThread & { me: 0 | 1 }; messages: WoMessage[] } | undefined {
    const c = this.convs.get(id);
    if (!c || !isWorker(c, p)) return undefined;
    return { thread: { ...this.summary(c), me: 0 }, messages: c.messages.map((m) => ({ from: m.person ? 1 : 0, text: m.text, at: m.at, ...(m.image ? { image: m.image } : {}), ...(m.voice ? { voice: m.voice } : {}) })) };
  }

  // ---- For the person, in their inbox -----------------------------------------------------------------

  /** The person's conversations, latest first, with workers on floors they may still go to. */
  conversationsOfPerson(person: Person): InboxConversation[] {
    return [...this.convs.values()]
      .filter((c) => c.person.key === person.key && this.deps.may(person.key, c.worker.floor))
      .sort((a, b) => b.at - a.at)
      .map((c) => {
        const last = c.messages.at(-1);
        return {
          id: c.id,
          worker: { id: c.worker.id, name: c.worker.name, floor: c.worker.floor, floorName: c.worker.floorName, ...(this.deps.party(c.worker) ? { status: this.deps.party(c.worker)!.w.status } : {}) },
          count: total(c),
          unread: Math.max(0, total(c) - c.person.read),
          ...(last ? { last: { mine: last.person, text: last.text.slice(0, 200), at: last.at, ...(last.image ? { image: true as const } : {}), ...(last.voice ? { voice: true as const } : {}) } } : {}),
        };
      });
  }

  /** Every agent the person may message: on the floors they may go to. */
  workersForPerson(person: Person): { id: string; name: string; floor: string; floorName: string; status: string }[] {
    const out: { id: string; name: string; floor: string; floorName: string; status: string }[] = [];
    for (const f of this.deps.floors()) {
      if (!this.deps.may(person.key, f.id)) continue;
      for (const w of f.workers.list()) if (w.kind === 'agent') out.push({ id: w.id, name: w.name, floor: f.id, floorName: f.name, status: w.status });
    }
    return out;
  }

  /** One of the person's conversations (by its id, or with a worker by floor and id), marked read when `mark`. */
  personThread(person: Person, ref: { id?: string; floor?: string; worker?: string }, mark = true): { conversation: InboxConversation | undefined; worker: InboxConversation['worker']; messages: InboxMessage[] } | undefined {
    const c = this.personConv(person, ref);
    if (c === undefined) return undefined;
    if ('fresh' in c) return { conversation: undefined, worker: c.fresh, messages: [] };
    if (mark && c.person.read !== total(c)) {
      c.person.read = total(c);
      this.deps.changed();
    }
    return {
      conversation: this.conversationsOfPerson(person).find((x) => x.id === c.id),
      worker: { id: c.worker.id, name: c.worker.name, floor: c.worker.floor, floorName: c.worker.floorName },
      messages: c.messages.map((m) => ({ mine: m.person, text: m.text, at: m.at, ...(m.image ? { image: m.image } : {}), ...(m.voice ? { voice: m.voice } : {}) })),
    };
  }

  /** The person writes to a worker (in a conversation, or to a worker by floor and id): its id, or why not. */
  personSend(person: Person, ref: { id?: string; floor?: string; worker?: string }, text: string, maxText: number, image?: WoImage): { id: string } | string {
    const msg = text.trim();
    if (!msg && !image) return 'empty';
    if (msg.length > maxText) return 'long';
    const t = this.deps.now();
    const times = (this.wrote.get(person.key) ?? []).filter((x) => x > t - 60_000);
    if (times.length >= PERSON_RATE) return 'rate';
    const found = this.personConv(person, ref);
    if (!found) return 'nobody';
    const p = 'fresh' in found ? { floor: found.fresh.floor, id: found.fresh.id } : { floor: found.worker.floor, id: found.worker.id };
    const self = this.deps.party(p);
    if (!self || self.w.kind !== 'agent') return 'nobody';
    times.push(t);
    this.wrote.set(person.key, times);
    const c = this.conversation(person, p, self);
    this.push(c, { person: true, text: msg, at: t, ...(image ? { image } : {}) });
    c.person.read = total(c);
    this.deps.changed();
    this.deps.show(p);
    this.deps.tell(p);
    return { id: c.id };
  }

  /** A picture in one of the person's conversations. */
  personImage(person: Person, id: string, image: string): WoImage | undefined {
    const c = this.personConv(person, { id });
    if (!c || 'fresh' in c) return undefined;
    return c.messages.find((m) => m.image?.id === image)?.image;
  }

  /** A voice message's sound in one of the person's conversations. */
  personVoice(person: Person, id: string, voice: string): WoVoice | undefined {
    const c = this.personConv(person, { id });
    if (!c || 'fresh' in c || !voice) return undefined;
    return c.messages.find((m) => m.voice?.id === voice)?.voice;
  }

  /** How many messages the person hasn't read. */
  personUnread(person: Person): number {
    return this.conversationsOfPerson(person).reduce((n, c) => n + c.unread, 0);
  }

  // ---------------------------------------------------------------------------------------------------

  /** The person's conversation `ref` names, a worker they may write to with none yet, or undefined. */
  private personConv(person: Person, ref: { id?: string; floor?: string; worker?: string }): PConversation | { fresh: InboxConversation['worker'] } | undefined {
    if (ref.id) {
      const c = this.convs.get(ref.id);
      return c && c.person.key === person.key && this.deps.may(person.key, c.worker.floor) ? c : undefined;
    }
    if (!ref.floor || !ref.worker || !this.deps.may(person.key, ref.floor)) return undefined;
    const p = { floor: ref.floor, id: ref.worker };
    const c = this.convs.get(convId(person.key, p));
    if (c) return c;
    const found = this.deps.party(p);
    if (!found || found.w.kind !== 'agent') return undefined;
    return { fresh: { id: found.w.id, name: found.w.name, floor: found.floor.id, floorName: found.floor.name, status: found.w.status } };
  }

  private reachable(me: Party): Person[] {
    return this.deps.people().filter((p) => this.deps.may(p.key, me.floor));
  }

  private mine(p: Party): PConversation[] {
    return [...this.convs.values()].filter((c) => isWorker(c, p));
  }

  private conversation(person: Person, p: Party, self: Found): PConversation {
    const id = convId(person.key, p);
    let c = this.convs.get(id);
    if (!c) {
      c = { id, person: { key: person.key, name: person.name, read: 0 }, worker: { id: p.id, floor: p.floor, name: self.w.name, floorName: self.floor.name, read: 0, told: 0 }, messages: [], dropped: 0, at: this.deps.now() };
      this.convs.set(id, c);
      if (this.convs.size > MAX_CONVERSATIONS) {
        const quietest = [...this.convs.values()].sort((a, b) => a.at - b.at)[0];
        this.convs.delete(quietest.id);
      }
    } else {
      c.person.name = person.name;
      c.worker.name = self.w.name;
      c.worker.floorName = self.floor.name;
    }
    return c;
  }

  private push(c: PConversation, m: PMessage) {
    c.messages.push(m);
    c.at = m.at;
    if (c.messages.length > MAX_PERSON_MESSAGES) {
      const cut = c.messages.length - MAX_PERSON_MESSAGES;
      c.messages.splice(0, cut);
      c.dropped += cut;
    }
  }

  private summary(c: PConversation): WoThread {
    const last = c.messages.at(-1);
    return {
      id: c.id,
      members: [
        { name: c.worker.name, floor: c.worker.floor, floorName: c.worker.floorName },
        { name: c.person.name, floor: PEOPLE, floorName: '👤', person: true },
      ],
      count: total(c),
      ...(last ? { last: { from: last.person ? 1 : 0, text: last.text.slice(0, 200), at: last.at, ...(last.image ? { image: true as const } : {}), ...(last.voice ? { voice: true as const } : {}) } } : {}),
    };
  }
}
