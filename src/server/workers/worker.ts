// A worker's record as the manager keeps it (see Worker in types.ts): what a new one is called, its
// colour, and the record itself, fresh from hiring or from workers.json.
import { randomBytes } from 'node:crypto';
import type { WorkerInfo } from '../../shared/protocol.js';
import { MAX_WORKER_NAME } from '../../shared/worker-names.js';
import { L } from '../i18n.js';
import { providerAdapter } from '../providers/index.js';
import type { UsageTracker } from '../usage.js';
import type { Worker } from './types.js';

export const NAMES = [
  'Pixel', 'Byte', 'Nibble', 'Sprocket', 'Widget', 'Gizmo', 'Bolt', 'Cosmo', 'Dot', 'Echo',
  'Fizz', 'Glitch', 'Hopper', 'Jinx', 'Kilo', 'Lumen', 'Mochi', 'Noodle', 'Orbit', 'Pip',
  'Quark', 'Rivet', 'Sparky', 'Tofu', 'Uno', 'Volt', 'Waffle', 'Zippy',
];
/** A name without its shell's 🐚, lowercased: two workers on a floor never share one. */
const nameKey = (name: string) => name.replace(/ 🐚$/, '').toLowerCase();

/**
 * The name a new worker gets: the board agent's own at its station, else the one asked for when hiring
 * (spaces squeezed, control characters dropped, MAX_WORKER_NAME at most, unique on the floor ignoring
 * case), else the first of NAMES nobody on the floor has. Says why when the one asked for won't do.
 */
export function hireName(all: readonly Worker[], asked?: string, station?: string): { name: string } | { error: string } {
  const used = new Set(all.map((w) => nameKey(w.info.name)));
  const name = (asked ?? '').replace(/\p{Cc}/gu, '').replace(/\s+/g, ' ').trim().replace(/ ?🐚$/, '');
  if (station) return name ? { error: L.workers.agentKeepsName } : { name: station };
  if (name) {
    if ([...name].length > MAX_WORKER_NAME) return { error: L.workers.nameTooLong(MAX_WORKER_NAME) };
    return used.has(name.toLowerCase()) ? { error: L.workers.nameTaken(name) } : { name };
  }
  const free = NAMES.find((n) => !used.has(nameKey(n)));
  if (free) return { name: free };
  let n = all.length + 1;
  while (used.has(nameKey(`Worker ${n}`))) n++;
  return { name: `Worker ${n}` };
}

/** The worktree's and branch's name from a worker's: plain ASCII (accents dropped), so any name makes a good one. */
export function workerSlug(name: string, id: string): string {
  const base = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
  return `${base || 'worker'}-${id.slice(0, 4)}`;
}

export const COLORS = ['#ff8a5b', '#5bc0eb', '#9bc53d', '#fde74c', '#c3423f', '#b388eb', '#f7aef8', '#72ddf7', '#ffb400', '#00a6a6'];

export function newWorker(info: WorkerInfo, tracker: UsageTracker, hookToken = randomBytes(16).toString('hex')): Worker {
  return {
    info,
    viewers: new Map(),
    screenDirty: true,
    lastLines: [],
    leftNeedsInputAt: 0,
    keyframeAt: 0,
    hookToken,
    state: providerAdapter(info.provider)?.createState?.(),
    failStreak: 0,
    prompts: [],
    tools: [],
    toolsSinceNamed: 0,
    namedAt: 0,
    taskEpoch: 0,
    tracker,
  };
}
