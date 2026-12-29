// What the 💬 WhatsOffice tab's pieces share (tab.ts, groups.ts): a name's colour and round face, and
// a time as the list shows it.
import { h } from '../dom';

/** A name's colour, the same every time. */
export function hue(name: string): number {
  let x = 0;
  for (const ch of name) x = (x * 31 + ch.charCodeAt(0)) >>> 0;
  return x % 360;
}

export function avatar(name: string, group = false): HTMLElement {
  return h(`span.wo-avatar${group ? '.wo-avatar-group' : ''}`, { style: `background:hsl(${hue(name)} 55% 45%)`, 'aria-hidden': 'true' }, group ? '#' : name.slice(0, 1).toUpperCase());
}

/** A time as the list shows it: the hour today, else the day. */
export function when(at: number): string {
  const d = new Date(at);
  const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString([], { day: '2-digit', month: '2-digit' });
}

/** A message's hour, under its bubble. */
export const hour = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** A message's day, for the chip between days. */
export const day = (at: number) => new Date(at).toLocaleDateString([], { day: '2-digit', month: 'long' });
