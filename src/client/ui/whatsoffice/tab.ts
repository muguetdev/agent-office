// The 💬 WhatsOffice tab beside a worker's terminal (see termtabs.ts): its conversations with the other
// workers (server/whatsoffice/), like a messaging app: who it talks to down the side, with the last
// message and how many it hasn't read, and the conversation open as bubbles, its own on the right.
// Its groups (#backend) are in the same list, latest first with the rest (see groups.ts).
// Only to look at: the conversations are the workers' own, and looking doesn't mark anything read.
import './tab.css';
import type { WoGroup, WoGroupMessage, WoMessage, WoThread } from '../../../shared/protocol';
import { h } from '../dom';
import { store } from '../../state';
import { L } from '../../i18n';
import { avatar, day, hour, when } from './look';
import { groupBubbles, groupHead, groupRow } from './groups';
import { previewText, woPicture } from './image';
import { woVoice } from './voice';

/** How often it looks again while it's open. */
const POLL_MS = 4000;

type Conversation = WoThread & { me: 0 | 1; unread: number };

export interface WoTab {
  el: HTMLElement;
  shows(): boolean;
  show(on: boolean): void;
}

export function woTab(workerId: string): WoTab {
  const list = h('div.wo-list', { role: 'list' });
  const head = h('div.wo-chat-head');
  const msgs = h('div.wo-msgs', { role: 'log', 'aria-live': 'polite' });
  const chat = h('section.wo-chat', {}, head, msgs, h('div.wo-foot', {}, L.whatsoffice.readOnly));
  const el = h('div.wo-pane.hidden', {}, h('aside.wo-side', {}, h('div.wo-side-head', {}, L.whatsoffice.title), list), chat);
  let open = false;
  let picked: string | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  /** The conversation showing, so a look that changes nothing doesn't redraw it (and lose your scroll). */
  let drawn = '';

  const url = (path: string, extra: Record<string, string> = {}) => `${path}?${new URLSearchParams({ floor: store.floor ?? '', worker: workerId, ...extra })}`;
  const get = async <T>(u: string): Promise<T | undefined> => {
    try {
      const r = await fetch(u, { credentials: 'same-origin', cache: 'no-store' });
      return r.ok ? ((await r.json()) as T) : undefined;
    } catch {
      return undefined;
    }
  };

  /** A group's id in `picked`, apart from the pair conversations'. */
  const G = 'g:';

  function paintList(cs: Conversation[], gs: WoGroup[]) {
    if (!cs.length && !gs.length) return void list.replaceChildren(h('p.wo-empty', {}, L.whatsoffice.none));
    const rows = [
      ...gs.map((g) => ({ at: g.last?.at ?? g.createdAt, el: groupRow(g, G + g.id === picked, () => pick(G + g.id)) })),
      ...cs.map((c) => ({ at: c.last?.at ?? 0, el: pairRow(c) })),
    ];
    list.replaceChildren(...rows.sort((a, b) => b.at - a.at).map((r) => r.el));
  }

  function pairRow(c: Conversation): HTMLElement {
    const other = c.members[c.me === 0 ? 1 : 0];
    const preview = c.last ? `${c.last.from === c.me ? `${L.whatsoffice.you}: ` : ''}${c.last.voice ? L.whatsoffice.voiceMsg : previewText(c.last.text, c.last.image)}` : '';
    return h(
      'button.wo-item',
      { type: 'button', role: 'listitem', class: c.id === picked ? 'on' : '', onclick: () => pick(c.id) },
      avatar(other.name),
      h(
        'span.wo-item-text',
        {},
        h('span.wo-item-top', {}, h('span.wo-name', {}, other.name), h('span.wo-time', {}, c.last ? when(c.last.at) : '')),
        h('span.wo-floor', {}, other.person ? `👤 ${L.whatsoffice.person}` : other.floorName),
        h('span.wo-item-bottom', {}, h('span.wo-preview', {}, preview), c.unread ? h('span.wo-unread', { title: L.whatsoffice.unreadTip }, String(c.unread)) : null),
      ),
    );
  }

  const backButton = () => h('button.wo-back', { type: 'button', 'aria-label': L.whatsoffice.back, onclick: () => el.classList.remove('wo-reading') }, '←');

  function paintGroup(group: WoGroup, messages: WoGroupMessage[]) {
    const key = `${G}${group.id}:${group.count}:${messages.length}`;
    // The head says what it cost today and whether it's paused, which change without new messages.
    const spent = `${key}:${group.today?.wakes ?? 0}:${group.pausedUntil ?? 0}`;
    if (head.dataset.drawn !== spent) head.replaceChildren(...groupHead(group, backButton()));
    head.dataset.drawn = spent;
    if (key === drawn) return;
    const atEnd = msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < 40;
    drawn = key;
    msgs.replaceChildren(...groupBubbles(messages, (img) => url('/api/whatsoffice/image', { group: group.id, image: img.id })));
    if (atEnd || !msgs.dataset.seen) msgs.scrollTop = msgs.scrollHeight;
    msgs.dataset.seen = '1';
  }

  function paintChat(thread: WoThread & { me: 0 | 1 }, messages: WoMessage[]) {
    const key = `${thread.id}:${messages.length}`;
    if (key === drawn) return;
    const atEnd = msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < 40;
    drawn = key;
    delete head.dataset.drawn;
    const other = thread.members[thread.me === 0 ? 1 : 0];
    const back = backButton();
    head.replaceChildren(back, avatar(other.name), h('span.wo-chat-name', {}, other.name), h('span.wo-chat-floor', {}, other.person ? `👤 ${L.whatsoffice.person}` : other.floorName));
    let today = '';
    const items: HTMLElement[] = [];
    for (const m of messages) {
      const d = day(m.at);
      if (d !== today) {
        today = d;
        items.push(h('div.wo-day', {}, d));
      }
      const mine = m.from === thread.me;
      const words = m.voice ? woVoice(m.voice, m.text, m.voice.id ? url('/api/voice/worker', { thread: thread.id, voice: m.voice.id }) : undefined) : m.text ? h('span.wo-text', {}, m.text) : null;
      items.push(h(`div.wo-bubble.${mine ? 'mine' : 'theirs'}`, {}, m.image ? woPicture(m.image, url('/api/whatsoffice/image', { thread: thread.id, image: m.image.id })) : null, words, h('span.wo-at', {}, hour(m.at))));
    }
    msgs.replaceChildren(...items);
    if (atEnd || !msgs.dataset.seen) msgs.scrollTop = msgs.scrollHeight;
    msgs.dataset.seen = '1';
  }

  async function refresh() {
    const r = await get<{ conversations: Conversation[]; groups?: WoGroup[] }>(url('/api/whatsoffice'));
    if (!r || !open) return;
    const groups = r.groups ?? [];
    const groupFirst = groups[0] && (!r.conversations[0] || (groups[0].last?.at ?? groups[0].createdAt) > (r.conversations[0].last?.at ?? 0));
    picked ??= groupFirst ? G + groups[0].id : r.conversations[0]?.id;
    paintList(r.conversations, groups);
    if (!picked) {
      head.replaceChildren();
      msgs.replaceChildren(h('p.wo-empty', {}, L.whatsoffice.pick));
      return;
    }
    if (picked.startsWith(G)) {
      const g = await get<{ group: WoGroup; messages: WoGroupMessage[] }>(url('/api/whatsoffice/group', { id: picked.slice(G.length) }));
      if (g && open) paintGroup(g.group, g.messages);
      return;
    }
    const t = await get<{ thread: WoThread & { me: 0 | 1 }; messages: WoMessage[] }>(url('/api/whatsoffice/thread', { id: picked }));
    if (t && open) paintChat(t.thread, t.messages);
  }

  function pick(id: string) {
    picked = id;
    drawn = '';
    delete msgs.dataset.seen;
    el.classList.add('wo-reading');
    void refresh();
  }
  // On a phone the list and the conversation take turns: the ← in its header is the list again.

  return {
    el,
    shows: () => store.workers.get(workerId)?.kind === 'agent',
    show(on) {
      open = on;
      el.classList.toggle('hidden', !on);
      clearInterval(timer);
      timer = undefined;
      if (!on) return;
      void refresh();
      timer = setInterval(() => {
        if (!el.isConnected) return void clearInterval(timer);
        // Not while the page is out of sight: the next tick once it's back asks again.
        if (!document.hidden) void refresh();
      }, POLL_MS);
    },
  };
}
