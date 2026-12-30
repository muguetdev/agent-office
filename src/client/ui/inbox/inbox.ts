// Your 💬 WhatsOffice inbox (server/whatsoffice/people.ts, http/routes/inbox.ts): the workers can
// message you as a WhatsOffice contact, and here you read and answer them, a picture too, like a
// messaging app: your conversations down the side (unread ones counted), one open as bubbles with a
// box to write in, and ✏️ New for any worker on the floors you may go to. The same window in the 3D
// office (☰ menu), the 2D view and the phone app (☰ More), where a push's tap opens it.
import '../whatsoffice/tab.css';
import './inbox.css';
import type { WoImage, WoVoice } from '../../../shared/protocol';
import { h, openModal, toast, type Modal } from '../dom';
import { pickFiles } from '../pickfiles';
import { avatar, day, hour, when } from '../whatsoffice/look';
import { previewText, woPicture } from '../whatsoffice/image';
import { stopVoice, woVoice } from '../whatsoffice/voice';
import { L } from '../../i18n';

/** How often it looks again while it's open, and for the unread count while it's not. */
const POLL_MS = 4000;
const COUNT_MS = 30_000;
const MAX_IMAGE = 10 * 1024 * 1024;
const TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

interface WorkerRef {
  id: string;
  name: string;
  floor: string;
  floorName: string;
  status?: string;
}
interface Conversation {
  id: string;
  worker: WorkerRef;
  count: number;
  unread: number;
  last?: { mine: boolean; text: string; at: number; image?: true; voice?: true };
}
interface Message {
  mine: boolean;
  text: string;
  at: number;
  image?: WoImage;
  voice?: WoVoice;
}
type Pick = { id: string } | { floor: string; worker: string };

async function get<T>(u: string): Promise<T | undefined> {
  try {
    const r = await fetch(u, { credentials: 'same-origin', cache: 'no-store' });
    return r.ok ? ((await r.json()) as T) : undefined;
  } catch {
    return undefined;
  }
}

// ---- The unread count, for the ☰ menu ---------------------------------------------------------------

let unread = 0;
let counting: ReturnType<typeof setInterval> | undefined;
const countListeners = new Set<(n: number) => void>();

async function recount() {
  const r = await get<{ unread: number }>('/api/inbox');
  if (!r || r.unread === unread) return;
  unread = r.unread;
  countListeners.forEach((fn) => fn(unread));
}

/** How many messages from workers you haven't read (looked at every so often once asked). */
export function inboxUnread(onChange?: (n: number) => void): number {
  if (onChange) countListeners.add(onChange);
  if (!counting) {
    void recount();
    counting = setInterval(() => !document.hidden && void recount(), COUNT_MS);
  }
  return unread;
}

// ---- The window --------------------------------------------------------------------------------------

let current: Modal | undefined;

/** Opens your inbox, at conversation `open` if given. */
export function openInbox(open?: string) {
  current?.close();
  const list = h('div.wo-list', { role: 'list' });
  const head = h('div.wo-chat-head');
  const msgs = h('div.wo-msgs', { role: 'log', 'aria-live': 'polite' });
  const input = h('textarea.inbox-input', { rows: 1, placeholder: L.whatsoffice.write, 'aria-label': L.whatsoffice.write, enterkeyhint: 'send' }) as HTMLTextAreaElement;
  const chip = h('span.inbox-chip.hidden');
  const attachBtn = h('button.btn.inbox-attach', { type: 'button', title: L.whatsoffice.attach, 'aria-label': L.whatsoffice.attach }, '📎');
  const sendBtn = h('button.btn.primary.inbox-send', { type: 'submit' }, L.whatsoffice.send);
  const form = h('form.inbox-reply.hidden', {}, attachBtn, h('div.inbox-field', {}, chip, input), sendBtn);
  const chat = h('section.wo-chat', {}, head, msgs, form);
  const pane = h('div.wo-pane', {}, h('aside.wo-side', {}, list), chat);
  const newBtn = h('button.btn', { type: 'button' }, L.whatsoffice.newChat);
  const close = h('button.btn.close', { type: 'button', 'aria-label': L.common.close, title: L.common.closeEsc }, '✕');
  const el = h('div.modal.inbox', { role: 'dialog', 'aria-label': L.whatsoffice.inboxTitle }, h('header', {}, h('h2', {}, L.whatsoffice.inboxTitle), newBtn, close), h('div.inbox-body', {}, pane));

  let picked: Pick | undefined = open ? { id: open } : undefined;
  let drawn = '';
  let picking = false;
  let image: { data: string; name: string } | undefined;
  let busy = false;

  const pickedKey = () => (!picked ? '' : 'id' in picked ? picked.id : `${picked.floor}:${picked.worker}`);
  const query = (p: Pick) => new URLSearchParams('id' in p ? { id: p.id } : { floor: p.floor, worker: p.worker }).toString();

  function row(c: Conversation): HTMLElement {
    const preview = c.last ? `${c.last.mine ? `${L.whatsoffice.you}: ` : ''}${c.last.voice ? L.whatsoffice.voiceMsg : previewText(c.last.text, c.last.image)}` : '';
    return h(
      'button.wo-item',
      { type: 'button', role: 'listitem', class: picked && 'id' in picked && picked.id === c.id ? 'on' : '', onclick: () => pick({ id: c.id }) },
      avatar(c.worker.name),
      h(
        'span.wo-item-text',
        {},
        h('span.wo-item-top', {}, h('span.wo-name', {}, c.worker.name), h('span.wo-time', {}, c.last ? when(c.last.at) : '')),
        h('span.wo-floor', {}, c.worker.floorName),
        h('span.wo-item-bottom', {}, h('span.wo-preview', {}, preview), c.unread ? h('span.wo-unread', { title: L.whatsoffice.unreadTip }, String(c.unread)) : null),
      ),
    );
  }

  async function showWorkers() {
    picking = true;
    const r = await get<{ workers: WorkerRef[] }>('/api/inbox/workers');
    if (!picking || !r) return;
    const rows = r.workers.map((w) =>
      h(
        'button.wo-item',
        { type: 'button', role: 'listitem', onclick: () => ((picking = false), pick({ floor: w.floor, worker: w.id })) },
        avatar(w.name),
        h('span.wo-item-text', {}, h('span.wo-item-top', {}, h('span.wo-name', {}, w.name)), h('span.wo-floor', {}, w.floorName), h('span.wo-preview', {}, w.status ? (L.common.status as Record<string, string>)[w.status] ?? w.status : '')),
      ),
    );
    list.replaceChildren(h('div.wo-side-head.inbox-pick', {}, L.whatsoffice.pickWorker), ...(rows.length ? rows : [h('p.wo-empty', {}, L.whatsoffice.noWorkers)]));
    pane.classList.remove('wo-reading');
  }

  function paintChat(worker: WorkerRef, messages: Message[], convId?: string) {
    const key = `${convId ?? pickedKey()}:${messages.length}`;
    if (key === drawn) return;
    if (!key.startsWith(drawn.split(':')[0] + ':')) stopVoice();
    const atEnd = msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < 40;
    drawn = key;
    const back = h('button.wo-back', { type: 'button', 'aria-label': L.whatsoffice.back, onclick: () => pane.classList.remove('wo-reading') }, '←');
    head.replaceChildren(back, avatar(worker.name), h('span.wo-chat-title', {}, h('span.wo-chat-name', {}, worker.name), h('span.wo-chat-floor', {}, worker.floorName)));
    let today = '';
    const items: HTMLElement[] = [];
    for (const m of messages) {
      const d = day(m.at);
      if (d !== today) {
        today = d;
        items.push(h('div.wo-day', {}, d));
      }
      const src = m.image && convId ? `/api/inbox/image?${new URLSearchParams({ id: convId, image: m.image.id })}` : '';
      const sound = m.voice?.id && convId ? `/api/voice/inbox?${new URLSearchParams({ id: convId, voice: m.voice.id })}` : undefined;
      const words = m.voice ? woVoice(m.voice, m.text, sound) : m.text ? h('span.wo-text', {}, m.text) : null;
      items.push(h(`div.wo-bubble.${m.mine ? 'mine' : 'theirs'}`, {}, m.image && src ? woPicture(m.image, src) : null, words, h('span.wo-at', {}, hour(m.at))));
    }
    msgs.replaceChildren(...(items.length ? items : [h('p.wo-empty', {}, L.whatsoffice.write)]));
    if (atEnd || !msgs.dataset.seen) msgs.scrollTop = msgs.scrollHeight;
    msgs.dataset.seen = '1';
    form.classList.remove('hidden');
  }

  async function refresh() {
    const r = await get<{ conversations: Conversation[]; unread: number }>('/api/inbox');
    if (!r || !current) return;
    picked ??= r.conversations[0] && { id: r.conversations[0].id };
    if (!picking) list.replaceChildren(...(r.conversations.length ? r.conversations.map(row) : [h('p.wo-empty', {}, L.whatsoffice.inboxNone)]));
    if (!picked) {
      head.replaceChildren();
      form.classList.add('hidden');
      msgs.replaceChildren(h('p.wo-empty', {}, L.whatsoffice.inboxNone));
      return;
    }
    const want = pickedKey();
    const t = await get<{ conversation?: Conversation; worker: WorkerRef; messages: Message[] }>(`/api/inbox/thread?${query(picked)}`);
    if (!t || !current || want !== pickedKey()) return;
    if (t.conversation) picked = { id: t.conversation.id };
    paintChat(t.worker, t.messages, t.conversation?.id);
    if (unread !== r.unread) void recount();
  }

  function pick(p: Pick) {
    picked = p;
    drawn = '';
    delete msgs.dataset.seen;
    pane.classList.add('wo-reading');
    void refresh();
  }

  function attach(file: File | undefined) {
    if (!file) return;
    if (!TYPES.includes(file.type) || file.size > MAX_IMAGE) return void toast(L.whatsoffice.notImage, 'warn');
    const reader = new FileReader();
    reader.onload = () => {
      image = { data: String(reader.result).replace(/^data:[^,]*,/, ''), name: file.name || 'image' };
      chip.replaceChildren(`🖼️ ${image.name}`, h('button.inbox-chip-x', { type: 'button', 'aria-label': L.whatsoffice.removeAttach, onclick: () => clearImage() }, '✕'));
      chip.classList.remove('hidden');
    };
    reader.readAsDataURL(file);
  }
  function clearImage() {
    image = undefined;
    chip.classList.add('hidden');
    chip.replaceChildren();
  }

  async function submit() {
    if (!picked || busy) return;
    const text = input.value.trim();
    if (!text && !image) return void toast(L.whatsoffice.errEmpty, 'warn');
    busy = true;
    sendBtn.toggleAttribute('disabled', true);
    try {
      const body = { ...('id' in picked ? { id: picked.id } : { floor: picked.floor, worker: picked.worker }), text, ...(image ? { image: image.data } : {}) };
      const r = await fetch('/api/inbox/send', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const a = (await r.json().catch(() => ({}))) as { id?: string; error?: string };
      if (!r.ok || !a.id) {
        const why: Record<string, string> = { empty: L.whatsoffice.errEmpty, long: L.whatsoffice.errLong, rate: L.whatsoffice.errRate, nobody: L.whatsoffice.errNobody, image: L.whatsoffice.notImage };
        return void toast(why[a.error ?? ''] ?? L.whatsoffice.sendFailed, 'warn');
      }
      input.value = '';
      clearImage();
      picked = { id: a.id };
      drawn = '';
      await refresh();
      msgs.scrollTop = msgs.scrollHeight;
    } catch {
      toast(L.whatsoffice.sendFailed, 'warn');
    } finally {
      busy = false;
      sendBtn.toggleAttribute('disabled', false);
    }
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    void submit();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      void submit();
    }
  });
  input.addEventListener('paste', (e) => {
    const file = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith('image/'));
    if (file) {
      e.preventDefault();
      attach(file);
    }
  });
  attachBtn.addEventListener('click', () => pickFiles((files) => attach(files.find((f) => f.type.startsWith('image/')) ?? files[0])));
  newBtn.addEventListener('click', () => void showWorkers());

  const timer = setInterval(() => !document.hidden && void refresh(), POLL_MS);
  const modal = openModal(el, {
    doing: L.whatsoffice.inboxTitle,
    onClose: () => {
      clearInterval(timer);
      stopVoice();
      if (current === modal) current = undefined;
    },
  });
  current = modal;
  close.addEventListener('click', () => modal.close());
  if (open) pane.classList.add('wo-reading');
  void refresh();
}
