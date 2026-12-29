// ⏰ Routines and notifications, for the workers (see routines/ and bin/office-routines.js, the
// `office-workers routine …` and `office-workers notify` commands and their MCP tools). GET
// /office/routines lists the routines on every floor the worker may reach; POST /office/routines/add
// makes one for a worker it could message (an agent on such a floor, itself included), and /pause,
// /resume, /remove and /run change one by id or name. POST /office/notify tells the people who may go
// to the worker's floor something (see routines/notify.ts). The worker's own hook token says who's
// asking, and its owner's floors are where it may reach, as in WhatsOffice.
import type http from 'node:http';
import type { Ctx } from '../office/context.js';
import type { Floor } from '../floor.js';
import type { Routine, WorkerInfo } from '../../shared/protocol.js';
import { readRoutineInput, ROUTINE_ERRORS, type RoutineError } from '../../shared/routines.js';
import { mayEnter } from '../office/access.js';
import { str } from '../office/input.js';
import { readBody, send } from '../http/util.js';
import { findWorker } from '../office-workers.js';
import { parseAddress } from '../whatsoffice/store.js';
import { notesOf, officeTz, routinesOf } from '../routines/index.js';
import { REFUSALS, type RoutineRefusal } from '../routines/engine.js';
import { L } from '../i18n.js';

/** A refusal in words, for the agent. */
const why = (r: RoutineRefusal) => (r in ROUTINE_ERRORS ? ROUTINE_ERRORS[r as RoutineError] : REFUSALS[r as keyof typeof REFUSALS]);

/** A routine as an agent sees it. */
function row(ctx: Ctx, f: Floor, r: Routine) {
  const w = f.workers.get(r.workerId);
  return {
    id: r.id,
    name: r.name,
    floor: f.id,
    floorName: f.def.name,
    worker: w?.name ?? r.workerName,
    workerId: r.workerId,
    ...(w ? {} : { missing: true }),
    schedule: r.schedule,
    tz: r.tz,
    enabled: r.enabled,
    ...(r.nextRun !== undefined ? { nextRun: new Date(r.nextRun).toISOString() } : {}),
    ...(r.lastRun ? { lastRun: { ...r.lastRun, at: new Date(r.lastRun.at).toISOString() } } : {}),
    ...(r.pendingSince !== undefined ? { waitingSince: new Date(r.pendingSince).toISOString() } : {}),
    createdBy: r.createdBy,
    prompt: r.prompt.length > 300 ? `${r.prompt.slice(0, 299)}…` : r.prompt,
  };
}

/** The worker `to` names (name@floor, a name here or else the only one anywhere it may reach, or an id): an agent, or why not. */
function target(floors: Floor[], mine: Floor, to: string): { floor: Floor; w: WorkerInfo } | string {
  const { who, floor } = parseAddress(to);
  if (!who) return 'Say which worker: --worker name (or name@floor)';
  const agents = (f: Floor) => f.workers.list().filter((x) => x.kind === 'agent');
  if (floor) {
    const f = floors.find((x) => x.id === floor || x.def.name.toLowerCase() === floor.toLowerCase());
    if (!f) return `No floor ${floor} you may reach (floors: ${floors.map((x) => x.id).join(', ')})`;
    const w = findWorker(agents(f), who);
    return typeof w === 'string' ? w : { floor: f, w };
  }
  for (const f of floors) {
    const w = f.workers.get(who);
    if (w?.kind === 'agent') return { floor: f, w };
  }
  const here = findWorker(agents(mine), who);
  if (typeof here !== 'string') return { floor: mine, w: here };
  const all = floors.flatMap((f) => agents(f).filter((x) => x.name.toLowerCase() === who.toLowerCase()).map((w) => ({ floor: f, w })));
  if (all.length === 1) return all[0];
  if (all.length > 1) return `More than one worker is called ${who}: say which with name@floor (${all.map((x) => `${x.w.name}@${x.floor.id}`).join(', ')})`;
  const shell = typeof findWorker(mine.workers.list(), who) !== 'string';
  return shell ? `${who} is a shell, not an agent: a person can give a shell a routine in its ⚙️ settings` : here;
}

/** The routine `key` (an id, or a name) names on the floors it may reach, or why not. */
function routineOf(ctx: Ctx, floors: Floor[], key: string): { floor: Floor; r: Routine } | string {
  const k = key.trim();
  if (!k) return 'Say which routine: its id or name (office-workers routine list)';
  const all = floors.flatMap((f) => routinesOf(ctx).list(f.id).map((r) => ({ floor: f, r })));
  const byId = all.find((x) => x.r.id === k);
  if (byId) return byId;
  const named = all.filter((x) => x.r.name.toLowerCase() === k.toLowerCase());
  if (named.length === 1) return named[0];
  if (named.length > 1) return `More than one routine is called ${k}: use its id (${named.map((x) => `${x.r.id} on ${x.floor.id}`).join(', ')})`;
  return `No routine ${k} on the floors you may reach${all.length ? ` (there's ${all.map((x) => x.r.name).join(', ')})` : ''}`;
}

export async function officeRoutines(ctx: Ctx, req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  const workerId = url.searchParams.get('worker') ?? '';
  const token = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
  const floor = ctx.workerFloor(workerId);
  const me = floor?.workers.authenticate(workerId, token);
  if (!floor || !me) return send(res, 401, { error: 'Send your own AGENT_OFFICE_WORKER_ID as ?worker= and AGENT_OFFICE_HOOK_TOKEN as the bearer token' });
  const owner = floor.workers.ownerOf(me.id);
  const floors = [...ctx.floors.values()].filter((f) => mayEnter(ctx.accounts, { accountId: owner }, f.id));
  const routines = routinesOf(ctx);
  const notify = url.pathname === '/office/notify';
  const action = notify ? '/notify' : url.pathname.slice('/office/routines'.length);
  if (req.method === 'GET' && !action) {
    return send(res, 200, { tz: officeTz(), routines: floors.flatMap((f) => routines.list(f.id).map((r) => row(ctx, f, r))) });
  }
  if (req.method !== 'POST' || !['/add', '/pause', '/resume', '/remove', '/run', '/notify'].includes(action)) {
    return send(res, 405, { error: 'GET /office/routines, or POST to /office/routines/add, /pause, /resume, /remove, /run, or /office/notify' });
  }
  let b: Record<string, unknown>;
  try {
    b = JSON.parse((await readBody(req, 64 * 1024)) || '{}') ?? {};
  } catch {
    return send(res, 400, { error: 'Send JSON' });
  }

  if (action === '/notify') {
    const r = notesOf(ctx).notify({ floor: { id: floor.id, name: floor.def.name }, worker: { id: me.id, name: me.name } }, typeof b.text === 'string' ? b.text : '');
    return typeof r === 'string' ? send(res, r.includes('last hour') ? 429 : 400, { error: r }) : send(res, 200, { ok: true, ...r });
  }

  const who = me.name;
  if (action === '/add') {
    const to = target(floors, floor, str(b.worker, 200));
    if (typeof to === 'string') return send(res, 404, { error: to });
    const input = readRoutineInput(b, officeTz());
    if (typeof input === 'string') return send(res, 400, { error: why(input) });
    const r = routines.add(to.floor.id, to.w.id, input, who);
    if (typeof r === 'string') return send(res, 400, { error: why(r) });
    ctx.toastFloor(to.floor, L.routines.added(who, r.name, r.workerName));
    return send(res, 200, { ok: true, routine: row(ctx, to.floor, r) });
  }

  const found = routineOf(ctx, floors, str(b.routine, 200));
  if (typeof found === 'string') return send(res, 404, { error: found });
  const { floor: f, r: was } = found;
  if (action === '/remove') {
    routines.remove(f.id, was.id);
    ctx.toastFloor(f, L.routines.removedBy(who, was.name));
    return send(res, 200, { ok: true, routine: row(ctx, f, was) });
  }
  if (action === '/run') {
    const ran = routines.run(f.id, was.id);
    if (typeof ran === 'string') return send(res, 400, { error: why(ran) });
    return send(res, 200, { ok: true, ...(ran.pending ? { pending: true } : { run: ran.run }), routine: row(ctx, f, ran.routine) });
  }
  const on = action === '/resume';
  const r = routines.setEnabled(f.id, was.id, on);
  if (typeof r === 'string') return send(res, 400, { error: why(r) });
  ctx.toastFloor(f, on ? L.routines.resumedBy(who, r.name) : L.routines.pausedBy(who, r.name));
  return send(res, 200, { ok: true, routine: row(ctx, f, r) });
}
