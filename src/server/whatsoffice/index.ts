// WhatsOffice (see store.ts), one per office, made the first time a part of the office asks for it,
// with what it needs of it, and its conversations kept in the office's .agent-office/whatsoffice.json.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../office/context.js';
import type { Floor } from '../floor.js';
import { mayEnter, type Who } from '../office/access.js';
import { pushOf } from '../push/index.js';
import type { Session } from '../auth.js';
import { L } from '../i18n.js';
import { OFFICE_NAME, type Person } from './people.js';
import { WhatsOffice, type WoData, type WoFloor } from './store.js';
import { WoImages } from './images.js';
import { stripVoiceTags } from '../../shared/voice.js';

const offices = new WeakMap<Ctx, WhatsOffice>();
/** How often what's waiting is told again, and saving waits for more to come. */
const TICK_MS = 5000;
const SAVE_MS = 1000;

function asWoFloor(f: Floor): WoFloor {
  const ssh = f.def.ssh;
  return { id: f.id, name: f.def.name, project: f.def.repo ?? (ssh ? `server ${ssh.user}@${ssh.host}` : undefined), workers: f.workers };
}

export function whatsOfficeOf(ctx: Ctx): WhatsOffice {
  let wo = offices.get(ctx);
  if (wo) return wo;
  const file = path.join(ctx.cfg.dataDir, 'whatsoffice.json');
  let saved: WoData | undefined;
  try {
    saved = JSON.parse(readFileSync(file, 'utf8')) as WoData;
  } catch {
    // none yet
  }
  let pending: WoData | undefined;
  let timer: NodeJS.Timeout | undefined;
  const flush = () => {
    timer = undefined;
    if (!pending) return;
    try {
      writeFileSync(file, JSON.stringify(pending), { mode: 0o600 });
    } catch (err) {
      console.error(`agent-office: whatsoffice: couldn't save: ${(err as Error).message}`);
    }
    pending = undefined;
  };
  wo = new WhatsOffice(
    {
      floors: () => [...ctx.floors.values()].map(asWoFloor),
      floor: (id) => {
        const f = ctx.floors.get(id);
        return f && asWoFloor(f);
      },
      may: (owner, floor) => !owner || mayEnter(ctx.accounts, { accountId: owner }, floor),
      save: (data) => {
        pending = data;
        timer ??= setTimeout(flush, SAVE_MS);
      },
      people: {
        people: () => peopleOf(ctx),
        may: (key, floor) => mayEnter(ctx.accounts, whoOfKey(key), floor),
        notify: (person, from, text, conversation, voice) => {
          // A voice message says so, and its text without the audio tags (see shared/voice.ts).
          const title = voice ? L.whatsoffice.voiceFrom(from.worker, from.floorName) : L.whatsoffice.fromWorker(from.worker, from.floorName);
          const body = voice ? stripVoiceTags(text) : text;
          const toast = voice ? `🎙️ ${title}` : `💬 ${title}: ${body.slice(0, 200)}`;
          for (const c of ctx.clients.values()) if (!c.guest && keyOfWho(ctx, c) === person.key) ctx.sendTo(c, { t: 'toast', text: toast, level: 'info' });
          const push = pushOf(ctx);
          for (const sub of push.store.list()) {
            if (!sub.kinds.chat || (sub.accountId ? `acct:${sub.accountId}` : 'office') !== person.key) continue;
            void push.notifier.send(sub, { title: voice ? `🎙️ ${title}` : title, body: body.slice(0, 300), tag: `wo-${conversation}`, url: `/lite?wo=${conversation}`, kind: 'chat', waiting: push.notifier.waiting(sub) }).catch(() => {});
          }
        },
      },
    },
    saved,
  );
  const office = wo;
  setInterval(() => office.tick(), TICK_MS).unref();
  process.once('exit', flush);
  offices.set(ctx, wo);
  return wo;
}

const pictures = new WeakMap<Ctx, WoImages>();

/** The pictures sent with WhatsOffice messages (see images.ts), in the office's .agent-office/whatsoffice-images/. */
export function woImagesOf(ctx: Ctx): WoImages {
  let im = pictures.get(ctx);
  if (!im) pictures.set(ctx, (im = new WoImages(path.join(ctx.cfg.dataDir, 'whatsoffice-images'))));
  return im;
}

/** Who a person's key is, for the access checks: an account, or the shared password (everywhere). */
const whoOfKey = (key: string): Who => (key.startsWith('acct:') ? { accountId: key.slice(5) } : key === 'office' ? {} : { guest: true });

/** The people using the office: every account, and everyone on the shared password while it works. */
export function peopleOf(ctx: Ctx): Person[] {
  const out: Person[] = ctx.accounts.state(new Set()).accounts.map((a) => ({ key: `acct:${a.id}`, name: a.name }));
  if (ctx.accounts.sharedPassword) out.push({ key: 'office', name: out.some((p) => p.name.toLowerCase() === OFFICE_NAME.toLowerCase()) ? `${OFFICE_NAME}-password` : OFFICE_NAME });
  return out;
}

/** The person someone signed in is (none for a guest, or an account that's gone). */
export function personOf(ctx: Ctx, session: Pick<Session, 'account' | 'guest'>): Person | undefined {
  const key = keyOfWho(ctx, { accountId: session.account?.id, guest: session.guest });
  return key ? peopleOf(ctx).find((p) => p.key === key) : undefined;
}

function keyOfWho(ctx: Ctx, who: Who): string | undefined {
  if (who.guest) return undefined;
  if (who.accountId) return `acct:${who.accountId}`;
  return ctx.accounts.sharedPassword ? 'office' : undefined;
}
