/**
 * Visitors: Claude Code sessions the office didn't start (a terminal, the Claude desktop app, an
 * IDE) that work in this floor's checkout, waiting by the elevator, each with a card saying what
 * it's called and what it's on, and its subagents round it. Only to look at: nothing here can drive
 * them, and the office never writes to their files (see server/visitors/). On a phone they just
 * stand there like everything else; a Light graphics profile shows fewer of them.
 */
import * as THREE from 'three';
import { QUALITY } from '../../core/quality';
import type { Visitor } from '../../../shared/protocol';
import type { Ctx } from '../../core/context';
import { aside, hintTitle } from '../../core/hint';
import { noOutline } from '../../core/outline';
import { store } from '../../state';
import { SubagentCrowd, Worker, subagentColor } from '../../world/character';
import { L } from '../../i18n';
import { VISITOR_SPOTS, subagentSpot } from './spots';

// The kinds of thing you can use that this defines (see InteractKinds in world/types.ts).
declare module '../../world/types' {
  interface InteractKinds {
    visitor: true;
  }
}

/** How big a visitor's subagents are, next to it. */
const SUBAGENT_SIZE = 0.5;
/** How many visitors stand on the floor, and how many subagents round each: fewer on the Light profile (phones). */
const LIGHT = QUALITY.level === 'low';
const SHOWN = LIGHT ? 4 : VISITOR_SPOTS.length;
const SUBAGENTS = LIGHT ? 3 : 6;

interface VisitorView {
  model: Worker;
  holder: THREE.Group;
  crowd: SubagentCrowd;
  status: string;
}

/** What a visitor's card says: its title, and where it is and what it's doing. */
export function visitorCard(v: Visitor): { name: string; summary: string } {
  // In the checkout itself the folder says nothing ("."): just its branch.
  const where = v.folder === '.' ? (v.branch ?? '') : `${v.folder}${v.branch ? ` (${v.branch})` : ''}`;
  const doing = v.waiting ? L.visitors.waiting(v.subagentCount) : v.activity;
  return { name: v.title, summary: [where, doing].filter(Boolean).join(' · ') };
}

/** Follows the floor's visitors (the 'visitors' topic), and their tick ('others'). */
export function installVisitors(ctx: Ctx) {
  const views = new Map<string, VisitorView>();
  const group = new THREE.Group();
  ctx.scene.add(group);
  noOutline(group);
  const shown = () => store.visitors.visitors.slice(0, SHOWN);

  function drop(id: string) {
    const v = views.get(id);
    if (!v) return;
    v.crowd.dispose();
    v.holder.removeFromParent();
    v.model.dispose();
    views.delete(id);
  }

  function sync() {
    const list = shown();
    const ids = new Set(list.map((v) => v.id));
    for (const id of [...views.keys()]) if (!ids.has(id)) drop(id);
    list.forEach((v, i) => {
      let view = views.get(v.id);
      if (!view) {
        const holder = new THREE.Group();
        const model = new Worker(L.visitors.app[v.app], subagentColor(v.id));
        holder.add(model.root);
        group.add(holder);
        view = { model, holder, crowd: new SubagentCrowd(holder, subagentSpot, SUBAGENT_SIZE), status: '' };
        views.set(v.id, view);
      }
      const [x, z, rotY] = VISITOR_SPOTS[i];
      view.holder.position.set(x, 0, z);
      view.holder.rotation.y = rotY;
      if (view.status !== v.status) {
        view.status = v.status;
        // Waiting on you in its own app: it hops, the way a worker that needs you does.
        view.model.setStatus(v.status, v.status === 'needs_input');
      }
      view.model.setTask(visitorCard(v));
      const subs = v.subagents.slice(0, SUBAGENTS);
      view.crowd.sync(subs, v.subagentCount - subs.length);
    });
  }
  store.on('visitors', sync);

  ctx.ticks.add('others', ({ dt, t }) => {
    // They visit the office: on a map of its own they stay away.
    group.visible = views.size > 0 && ctx.inOffice();
    if (!group.visible) return;
    for (const v of views.values()) {
      v.model.update(dt, t);
      v.crowd.update(dt, t);
    }
  });

  // Aimed at, a visitor says who it is; there's nothing to press: it's someone else's session.
  ctx.usables.add({
    usable: () => (group.visible ? shown().map((v, i) => ({ kind: 'visitor' as const, x: VISITOR_SPOTS[i][0], z: VISITOR_SPOTS[i][1], radius: 0.6, seatId: v.id })) : []),
    pickable: () => group,
  });
  ctx.interactions.define('visitor', {
    reach: 4,
    hint: (it) => {
      const v = store.visitors.visitors.find((x) => x.id === it.seatId);
      if (!v) return { k: 'visitor', parts: [hintTitle(L.visitors.someone)] };
      return { k: `visitor|${v.id}|${v.status}|${v.subagentCount}`, parts: [hintTitle(`👋 ${v.title}`), aside(L.visitors.about(L.visitors.app[v.app], v.folder, v.subagentCount))] };
    },
    use: () => {},
  });
}
