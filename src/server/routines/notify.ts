// A worker telling people something they must act on (`office-workers notify "…"`, the notify_people
// MCP tool): a push notification to every phone and browser subscribed (see push/) whose account may
// go to the worker's floor, and a toast in the office for everyone signed in who may go there. Its
// title is "<worker> · <floor>", and tapping it opens that worker. At most RATE per worker an hour, and
// MAX_NOTE characters, so a worker in a loop can't flood anyone's phone.

/** The longest a notification's text may be, and how many one worker may send an hour. */
export const MAX_NOTE = 500;
export const RATE = 10;
const HOUR = 3_600_000;

export interface NoteTarget {
  floor: { id: string; name: string };
  worker: { id: string; name: string };
}

export interface NotifyDeps {
  /** Sends the push to every subscription that may go to `floor`; resolves to how many it went to. */
  push(floor: string, payload: { title: string; body: string; tag: string; url: string; workerId: string; floor: string }): number;
  /** Shows the toast to everyone in the office who may go to `floor`; how many saw it. */
  toast(floor: string, text: string): number;
  now?: () => number;
}

export class WorkerNotes {
  private sent = new Map<string, number[]>();
  private now: () => number;

  constructor(private deps: NotifyDeps) {
    this.now = deps.now ?? Date.now;
  }

  /** Sends it: how many phones and people it reached, or why not (in English: the agent reads it). */
  notify(to: NoteTarget, raw: string): { pushed: number; toasted: number; left: number } | string {
    const text = raw.replace(/\r\n?/g, '\n').trim();
    if (!text) return 'Say what to tell people: text';
    if (text.length > MAX_NOTE) return `Keep it to ${MAX_NOTE} characters: a short summary, with the details left in your terminal`;
    const now = this.now();
    const recent = (this.sent.get(to.worker.id) ?? []).filter((t) => now - t < HOUR);
    if (recent.length >= RATE) {
      const wait = Math.ceil((recent[0] + HOUR - now) / 60_000);
      return `You've sent ${RATE} notifications in the last hour: wait ${wait} min, or put it all in one`;
    }
    recent.push(now);
    this.sent.set(to.worker.id, recent);
    const title = `${to.worker.name} · ${to.floor.name}`;
    const url = `/lite?floor=${encodeURIComponent(to.floor.id)}&worker=${encodeURIComponent(to.worker.id)}`;
    const pushed = this.deps.push(to.floor.id, { title, body: text, tag: `note-${to.worker.id}`, url, workerId: to.worker.id, floor: to.floor.id });
    const toasted = this.deps.toast(to.floor.id, `🔔 ${title}: ${text}`);
    return { pushed, toasted, left: RATE - recent.length };
  }
}
