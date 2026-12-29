// ⏰ Routines (see server/routines/): the floor's, for anyone on it, and making, changing, pausing,
// removing and running one for anyone signed in there (a guest can't send these at all, see access.ts).
import type { RoutinesClientMsg } from '../../../shared/protocol.js';
import { readRoutineInput } from '../../../shared/routines.js';
import { officeTz, routinesOf } from '../../routines/index.js';
import type { RoutineRefusal } from '../../routines/engine.js';
import type { Ctx } from '../../office/context.js';
import type { Client } from '../../office/client.js';
import { mayEnter } from '../../office/access.js';
import { str } from '../../office/input.js';
import { here } from './common.js';
import type { HandlerMap } from './types.js';
import { L } from '../../i18n.js';

/** The floor `c` is on, if they may be there. */
const floorFor = (ctx: Ctx, c: Client) => {
  const f = here(ctx, c);
  return f && mayEnter(ctx.accounts, c, f.id) ? f : undefined;
};

/** Tells `c` why, if it's a refusal; true when it went through. */
const went = <T>(ctx: Ctx, c: Client, r: T | RoutineRefusal): r is T => {
  if (typeof r !== 'string') return true;
  ctx.warn(c, L.routines.bad[r as RoutineRefusal]);
  return false;
};

export const routinesHandlers = {
  'routines.get'(ctx, c) {
    const f = ctx.floorOf(c);
    if (f && mayEnter(ctx.accounts, c, f.id)) ctx.sendTo(c, { t: 'routines', floor: f.id, items: routinesOf(ctx).view(f.id), tz: officeTz() });
  },
  'routine.save'(ctx, c, msg) {
    const f = floorFor(ctx, c);
    if (!f) return;
    const input = readRoutineInput(msg, officeTz());
    if (!went(ctx, c, input)) return;
    const workerId = str(msg.workerId, 32);
    const id = str(msg.id, 32);
    const r = id ? routinesOf(ctx).update(f.id, id, input, workerId || undefined) : routinesOf(ctx).add(f.id, workerId, input, c.peer.name);
    if (went(ctx, c, r)) ctx.toastFloor(f, id ? L.routines.changed(c.peer.name, r.name) : L.routines.added(c.peer.name, r.name, r.workerName));
  },
  'routine.set'(ctx, c, msg) {
    const f = floorFor(ctx, c);
    if (!f) return;
    const r = routinesOf(ctx).setEnabled(f.id, str(msg.id, 32), msg.enabled === true);
    if (went(ctx, c, r)) ctx.toastFloor(f, r.enabled ? L.routines.resumedBy(c.peer.name, r.name) : L.routines.pausedBy(c.peer.name, r.name));
  },
  'routine.remove'(ctx, c, msg) {
    const f = floorFor(ctx, c);
    if (!f) return;
    const r = routinesOf(ctx).remove(f.id, str(msg.id, 32));
    if (went(ctx, c, r)) ctx.toastFloor(f, L.routines.removedBy(c.peer.name, r.name));
  },
  'routine.run'(ctx, c, msg) {
    const f = floorFor(ctx, c);
    if (!f) return;
    const r = routinesOf(ctx).run(f.id, str(msg.id, 32));
    if (went(ctx, c, r) && r.pending) ctx.sendTo(c, { t: 'toast', text: L.routines.waiting(r.routine.name, r.routine.workerName), level: 'info' });
  },
} satisfies HandlerMap<RoutinesClientMsg>;
