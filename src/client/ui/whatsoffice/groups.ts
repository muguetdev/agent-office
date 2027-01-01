// The groups in the 💬 WhatsOffice tab (tab.ts): a worker's #groups in its list, beside its pair
// conversations (# for a face, how many are in it, the last message with who said it, and how many
// it hasn't read), and one open as bubbles with each author's name over theirs, and what happened in
// it (made, someone added, someone left) as chips between them. Each shows what it cost today
// (messages posted, members woken by them) and when it's paused for having posted too much.
import type { WoGroup, WoGroupMessage, WoImage } from '../../../shared/protocol';
import { previewText, woPicture } from './image';
import { h } from '../dom';
import { L } from '../../i18n';
import { avatar, day, hour, hue, when } from './look';

/** An event as a line: who made the group, added whom, or left. */
function eventLine(m: Pick<WoGroupMessage, 'from' | 'event' | 'names'>): string {
  const t = L.whatsoffice;
  if (m.event === 'created') return t.created(m.from);
  if (m.event === 'added') return t.added(m.from, (m.names ?? []).join(', '));
  return t.left(m.from);
}

/** What a group cost today, and whether it's paused, as a line (none when it's been quiet). */
function groupSpend(g: WoGroup): HTMLElement | null {
  const t = L.whatsoffice;
  const spent = g.today && (g.today.messages || g.today.wakes) ? h('span.wo-spend', { title: t.spendTip }, t.spendToday(g.today.messages, g.today.wakes)) : null;
  const paused = g.pausedUntil ? h('span.wo-paused', { title: t.pausedTip }, t.paused(hour(g.pausedUntil))) : null;
  return spent || paused ? h('span.wo-group-meta', {}, spent, paused) : null;
}

/** A group's row in the list. */
export function groupRow(g: WoGroup, on: boolean, pick: () => void): HTMLElement {
  const t = L.whatsoffice;
  const last = g.last;
  const preview = !last ? '' : last.event ? eventLine(last) : `${last.mine ? t.you : last.from}: ${previewText(last.text, last.image)}`;
  return h(
    'button.wo-item.wo-item-group',
    {
      type: 'button',
      role: 'listitem',
      class: on ? 'on' : '',
      onclick: pick,
      'aria-label': `${t.group} #${g.name}`,
    },
    avatar(g.name, true),
    h(
      'span.wo-item-text',
      {},
      h('span.wo-item-top', {}, h('span.wo-name', {}, `#${g.name}`), h('span.wo-time', {}, last ? when(last.at) : '')),
      h('span.wo-floor', {}, g.topic ? `${t.members(g.members.length)} · ${g.topic}` : t.members(g.members.length)),
      groupSpend(g),
      h('span.wo-item-bottom', {}, h('span.wo-preview', {}, preview), g.unread ? h('span.wo-unread', { title: t.unreadTip }, String(g.unread)) : null),
    ),
  );
}

/** A group's header: #name, and who's in it. */
export function groupHead(g: WoGroup, back: HTMLElement): HTMLElement[] {
  const names = g.members.map((m) => m.name).join(', ');
  return [back, avatar(g.name, true), h('span.wo-chat-title', {}, h('span.wo-chat-name', {}, `#${g.name}`), h('span.wo-chat-floor', { title: names }, g.topic ? `${g.topic} · ${names}` : names), groupSpend(g))];
}

/** A group's messages as bubbles, with each other author's name and floor over theirs (`src`: where a picture's served). */
export function groupBubbles(messages: WoGroupMessage[], src: (img: WoImage) => string): HTMLElement[] {
  let today = '';
  let prev = '';
  const items: HTMLElement[] = [];
  for (const m of messages) {
    const d = day(m.at);
    if (d !== today) {
      today = d;
      prev = '';
      items.push(h('div.wo-day', {}, d));
    }
    if (m.event) {
      prev = '';
      items.push(h('div.wo-day.wo-event', {}, eventLine(m)));
      continue;
    }
    const who = `${m.from}·${m.floorName}`;
    const named = !m.mine && who !== prev;
    prev = who;
    items.push(
      h(
        `div.wo-bubble.${m.mine ? 'mine' : 'theirs'}`,
        {},
        named ? h('span.wo-author', { style: `color:hsl(${hue(m.from)} 60% 35%)` }, m.from, h('span.wo-author-floor', {}, ` · ${m.floorName}`)) : null,
        m.image ? woPicture(m.image, src(m.image)) : null,
        m.text ? h('span.wo-text', {}, m.text) : null,
        h('span.wo-at', {}, hour(m.at)),
      ),
    );
  }
  return items;
}
