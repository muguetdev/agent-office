// ⏰ Routines and notifications, for bin/office-workers.js (the office-workers command and its MCP
// server): `office-workers routine add|list|pause|resume|remove|run` and `office-workers notify`, and
// the MCP tools list_routines, add_routine, change_routine and notify_people. A routine is a prompt
// the office gives a worker on a schedule (every day at 09:00, every 6 hours, Mondays at 08:30), even
// with nobody there; notify tells the people who may go to your floor something they must act on (a
// push to their phones, and a toast in the office). Both talk to /office/routines and /office/notify on
// the hook port (src/server/hooks/office-routines.ts). Plain Node, no build step, no dependencies.

export const ROUTINE_USAGE = `  office-workers routine add --worker <name[@floor]> --name <name> <when> [--tz <zone>] <<'EOF'
  …what to tell it…                             a prompt the office gives a worker on a schedule
  EOF                                           (or --prompt "…"); <when> is one of
                                                --daily HH:MM [--days mon,wed,fri|weekdays|weekends]
                                                --every <N>h (N from 1 to 168)
                                                --weekly <day>@HH:MM (e.g. mon@09:00)
                                                --tz defaults to the office's time zone
  office-workers routine list [--json]          the routines on the floors you may reach
  office-workers routine pause|resume|remove|run <id|name>
                                                pause or resume one, delete it, or run it now
  office-workers notify "<text>"                tell the people on your floor something they must
                                                act on: a push to their phones and a toast in the
                                                office (up to 500 characters, 10 an hour)`;

/** A mistake in how a routine or notify command was called: office-workers shows the usage with it. */
export class RoutineUsageError extends Error {}

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const ACTIONS = ['pause', 'resume', 'remove', 'run'];
const TIMEOUT_MS = 15_000;
const RETRY_MS = 6000;

/** A weekday's name (mon, Monday) or number as 0 (Sunday) to 6. */
function day(v) {
  const s = String(v).trim().toLowerCase();
  if (/^[0-6]$/.test(s)) return Number(s);
  const i = DAYS.indexOf(s.slice(0, 3));
  if (i < 0 || s.length < 3) throw new RoutineUsageError(`Not a day of the week: ${v} (sun, mon, tue, wed, thu, fri, sat)`);
  return i;
}

function time(v, flag) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(v).trim());
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new RoutineUsageError(`${flag} takes a time as HH:MM, like 09:00 (got ${v})`);
  return `${m[1].padStart(2, '0')}:${m[2]}`;
}

/** --days: names or numbers split on commas, or weekdays / weekends. */
function days(v) {
  const s = String(v).trim().toLowerCase();
  if (s === 'weekdays') return [1, 2, 3, 4, 5];
  if (s === 'weekends') return [0, 6];
  const list = s.split(/[\s,]+/).filter(Boolean).map(day);
  if (!list.length) throw new RoutineUsageError('--days takes days of the week, like mon,wed,fri');
  return [...new Set(list)].sort();
}

/** The schedule the options say: exactly one of --daily, --every and --weekly. */
export function scheduleOf(opts) {
  const given = ['--daily', '--every', '--weekly'].filter((f) => opts[f] !== undefined);
  if (given.length !== 1) throw new RoutineUsageError('Say when, with one of --daily HH:MM, --every <N>h or --weekly <day>@HH:MM');
  if (opts['--days'] !== undefined && given[0] !== '--daily') throw new RoutineUsageError('--days goes with --daily');
  if (given[0] === '--every') {
    const m = /^(\d+)\s*(h|hr|hrs|hours?)?$/i.exec(String(opts['--every']).trim());
    const hours = m ? Number(m[1]) : NaN;
    if (!Number.isInteger(hours) || hours < 1 || hours > 168) throw new RoutineUsageError(`--every takes whole hours from 1 to 168, like --every 6h (got ${opts['--every']})`);
    return { kind: 'every', hours };
  }
  if (given[0] === '--weekly') {
    const m = /^([a-z0-9]+)\s*[@ ]\s*(\d{1,2}:\d{2})$/i.exec(String(opts['--weekly']).trim());
    if (!m) throw new RoutineUsageError(`--weekly takes a day and a time, like mon@09:00 (got ${opts['--weekly']})`);
    return { kind: 'weekly', day: day(m[1]), time: time(m[2], '--weekly') };
  }
  const t = time(opts['--daily'], '--daily');
  return opts['--days'] === undefined ? { kind: 'daily', time: t } : { kind: 'daily', time: t, days: days(opts['--days']) };
}

/**
 * What `office-workers routine …` (rest: the words after "routine") or `office-workers notify …`
 * asks for. `options` is office-workers' own option reader.
 */
export function parseRoutineArgs(cmd, rest, options) {
  if (cmd === 'notify') {
    const { opts, words } = options(rest, ['--text'], []);
    const text = opts['--text'] !== undefined ? String(opts['--text']) : words.length ? words.join(' ') : undefined;
    return { cmd: 'notify', ...(text !== undefined ? { text } : {}) };
  }
  const [sub, ...args] = rest;
  if (sub === 'list' || sub === 'ls') {
    const { opts, words } = options(args, [], ['--json']);
    if (words.length) throw new RoutineUsageError(`routine list takes no arguments (got ${words.join(' ')})`);
    return { cmd: 'routine', action: 'list', json: opts['--json'] === true };
  }
  if (sub === 'add') {
    const { opts, words } = options(args, ['--worker', '--name', '--daily', '--days', '--every', '--weekly', '--tz', '--prompt'], ['--json']);
    if (words.length) throw new RoutineUsageError(`Unexpected argument: ${words[0]} (give the prompt on stdin or with --prompt)`);
    if (opts['--worker'] === undefined || !String(opts['--worker']).trim()) throw new RoutineUsageError('Say whose routine it is: --worker <name> (or name@floor; yourself too)');
    if (opts['--name'] === undefined || !String(opts['--name']).trim()) throw new RoutineUsageError('Give the routine a name: --name "Daily security check"');
    return {
      cmd: 'routine',
      action: 'add',
      worker: String(opts['--worker']).trim(),
      name: String(opts['--name']).trim(),
      schedule: scheduleOf(opts),
      ...(opts['--tz'] !== undefined ? { tz: String(opts['--tz']).trim() } : {}),
      ...(opts['--prompt'] !== undefined ? { prompt: String(opts['--prompt']) } : {}),
      json: opts['--json'] === true,
    };
  }
  if (ACTIONS.includes(sub)) {
    const { words } = options(args, [], []);
    if (words.length !== 1) throw new RoutineUsageError(`routine ${sub} takes one routine, its id or name`);
    return { cmd: 'routine', action: sub, routine: words[0] };
  }
  throw new RoutineUsageError(sub ? `Unknown routine command: ${sub} (add, list, pause, resume, remove or run)` : 'routine add, list, pause, resume, remove or run');
}

// ---- Talking to the office ----------------------------------------------------------------------

function officeOf(env) {
  const missing = ['AGENT_OFFICE_HOOK_URL', 'AGENT_OFFICE_WORKER_ID', 'AGENT_OFFICE_HOOK_TOKEN'].filter((k) => !env[k]);
  if (missing.length) throw new Error(`${missing.join(', ')} ${missing.length === 1 ? "isn't" : "aren't"} set. office-workers only works inside Agent Office, from a worker's terminal.`);
  return { url: env.AGENT_OFFICE_HOOK_URL.replace(/\/+$/, ''), worker: env.AGENT_OFFICE_WORKER_ID, token: env.AGENT_OFFICE_HOOK_TOKEN };
}

/**
 * The HTTP request for one call: list (GET /office/routines), add, pause, resume, remove, run
 * (POST /office/routines/<what>), or notify (POST /office/notify).
 */
export function routineRequest(what, office, body) {
  const url = new URL(`${office.url}${what === 'notify' ? '/office/notify' : what === 'list' ? '/office/routines' : `/office/routines/${what}`}`);
  url.searchParams.set('worker', office.worker);
  const headers = { authorization: `Bearer ${office.token}` };
  if (what === 'list') return { method: 'GET', url: url.href, headers };
  return { method: 'POST', url: url.href, headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) };
}

/** Makes one call; resolves to the office's answer, or throws with why it said no. */
export async function routineCall(what, body, io) {
  const req = routineRequest(what, officeOf(io.env), body);
  const until = Date.now() + RETRY_MS;
  let res;
  for (;;) {
    try {
      res = await io.fetch(req.url, { method: req.method, headers: req.headers, body: req.body, signal: AbortSignal.timeout(TIMEOUT_MS) });
      break;
    } catch (err) {
      const code = err?.cause?.code ?? err?.code;
      if (code === 'ECONNREFUSED' && Date.now() < until) {
        await new Promise((r) => setTimeout(r, 1000));
        continue;
      }
      throw new Error(`Couldn't reach the office at ${new URL(req.url).origin} (${code ?? err?.message ?? err}). Is it running?`);
    }
  }
  const text = await res.text();
  let answer;
  try {
    answer = text ? JSON.parse(text) : {};
  } catch {
    answer = { error: text.slice(0, 300) };
  }
  if (res.status === 401) throw new Error(`The office didn't accept this worker's token (401)${answer.error ? `: ${answer.error}` : ''}.`);
  if (res.status === 404 && !answer.error) throw new Error("The office doesn't know routines (404): it's running an older Agent Office. Restart or upgrade it.");
  if (res.status < 200 || res.status >= 300) throw new Error(answer.error || `The office said no (${res.status}).`);
  return answer;
}

// ---- In words -------------------------------------------------------------------------------------

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** A schedule in words: every day at 09:00 (America/Sao_Paulo). */
export function scheduleText(s, tz) {
  if (s.kind === 'every') return s.hours === 1 ? 'every hour' : `every ${s.hours} hours`;
  const at = `at ${s.time}${tz ? ` (${tz})` : ''}`;
  if (s.kind === 'weekly') return `every ${DAY_NAMES[s.day]} ${at}`;
  return s.days?.length ? `${s.days.map((d) => DAY_NAMES[d].slice(0, 3)).join(', ')} ${at}` : `every day ${at}`;
}

/** One routine, in a line. */
export function formatRoutine(r) {
  const parts = [r.name, `${r.worker}@${r.floor}${r.missing ? ' (gone: every run is skipped)' : ''}`, scheduleText(r.schedule, r.tz)];
  parts.push(r.enabled ? (r.nextRun ? `next ${r.nextRun}` : 'on') : 'paused');
  if (r.waitingSince) parts.push(`waiting for the worker since ${r.waitingSince}`);
  if (r.lastRun) parts.push(`last ${r.lastRun.at}: ${r.lastRun.outcome}${r.lastRun.why ? ` (${r.lastRun.why})` : ''}${r.lastRun.detail ? ` (${r.lastRun.detail})` : ''}`);
  return `${r.id}  ${parts.join(' · ')}`;
}

export function formatRoutines(view) {
  const list = view.routines ?? [];
  return list.length ? list.map(formatRoutine).join('\n') : `No routines on the floors you may reach (the office's time zone is ${view.tz}).`;
}

const DONE = { pause: 'Paused', resume: 'Resumed', remove: 'Removed', run: 'Ran' };

function formatChanged(action, answer) {
  const r = answer.routine ?? {};
  if (action === 'run') return answer.pending ? `${r.name} goes to ${r.worker} as soon as it's free (it's busy, or waiting on someone).` : `Ran ${r.name}: ${answer.run?.outcome}${answer.run?.why ? ` (${answer.run.why})` : ''}${answer.run?.detail ? `: ${answer.run.detail}` : ''}.`;
  return `${DONE[action]} ${r.name} (${r.id}).`;
}

const formatNotified = (a) => `Told the people on this floor (${a.pushed} phone${a.pushed === 1 ? '' : 's'}, ${a.toasted} in the office); ${a.left} more this hour.`;

// ---- The command -----------------------------------------------------------------------------------

/** Runs a parsed routine or notify command; resolves to its exit code. `text()` reads the prompt or text from stdin. */
export async function runRoutineCommand(cmd, io, out, err, text) {
  if (cmd.cmd === 'notify') {
    const said = (cmd.text ?? (await text('notify "…"'))).trim();
    if (!said) throw new RoutineUsageError('Say what to tell people: office-workers notify "…"');
    err(formatNotified(await routineCall('notify', { text: said }, io)));
    return 0;
  }
  if (cmd.action === 'list') {
    const view = await routineCall('list', undefined, io);
    out(cmd.json ? JSON.stringify(view, null, 2) : formatRoutines(view));
    return 0;
  }
  if (cmd.action === 'add') {
    const prompt = (cmd.prompt ?? (await text('routine add …'))).trim();
    if (!prompt) throw new RoutineUsageError('The routine needs a prompt: pipe it in or pass --prompt "…"');
    const answer = await routineCall('add', { worker: cmd.worker, name: cmd.name, schedule: cmd.schedule, ...(cmd.tz ? { tz: cmd.tz } : {}), prompt }, io);
    const r = answer.routine ?? {};
    if (cmd.json) out(JSON.stringify(r, null, 2));
    else {
      out(r.id ?? '');
      err(`Added ${r.name} for ${r.worker}@${r.floor}: ${scheduleText(r.schedule, r.tz)}, next ${r.nextRun}.`);
    }
    return 0;
  }
  out(formatChanged(cmd.action, await routineCall(cmd.action, { routine: cmd.routine }, io)));
  return 0;
}

// ---- The MCP tools -----------------------------------------------------------------------------------

const SCHEDULE = {
  type: 'object',
  description:
    'When it runs: {"kind":"daily","time":"09:00"} every day, or with "days":["mon","wed","fri"] only then; {"kind":"every","hours":6} every N hours (1 to 168); {"kind":"weekly","day":"mon","time":"08:30"} once a week.',
  properties: {
    kind: { type: 'string', enum: ['daily', 'every', 'weekly'] },
    time: { type: 'string', description: 'HH:MM, 24-hour, in tz (daily and weekly).' },
    days: { type: 'array', items: { type: 'string' }, description: 'Daily only: the days it runs (sun, mon, tue, wed, thu, fri, sat). Default: every day.' },
    hours: { type: 'integer', minimum: 1, maximum: 168, description: 'Every: how many hours apart.' },
    day: { type: 'string', description: 'Weekly: the day (sun … sat).' },
  },
  required: ['kind'],
};

export const ROUTINE_TOOLS = [
  {
    name: 'list_routines',
    title: 'List the scheduled routines',
    description: "The scheduled routines (prompts the office gives a worker on a schedule) on the floors you may reach: each one's id, name, worker, schedule, time zone, whether it's on, when it runs next and how its last run went.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'add_routine',
    title: 'Schedule a routine',
    description:
      'Schedules a routine: a prompt the office gives a worker (an agent you could message, yourself included) every day at a time, every N hours or once a week, even with nobody in the office, and after restarts. ' +
      "Use it when someone asks for something done regularly (\"every morning check for dependency updates and tell me\"). The office adds a line telling the worker to notify people with notify_people only when there's something to act on. " +
      'A run missed while the office was down is made once when it comes back, if it was due in the last 12 hours.',
    inputSchema: {
      type: 'object',
      properties: {
        worker: { type: 'string', description: 'Whose routine: a worker name (name@floor for another floor), or your own name.' },
        name: { type: 'string', description: 'A short name for it, unique on its floor: "Daily security check".' },
        prompt: { type: 'string', description: 'What to tell the worker each time (up to 20000 characters).' },
        schedule: SCHEDULE,
        tz: { type: 'string', description: "An IANA time zone for the schedule, like America/Sao_Paulo. Default: the office's." },
      },
      required: ['worker', 'name', 'prompt', 'schedule'],
      additionalProperties: false,
    },
    annotations: { destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'change_routine',
    title: 'Pause, resume, remove or run a routine',
    description: 'Changes a scheduled routine, by its id or name (list_routines): pause or resume it, remove it for good, or run it now whatever its schedule.',
    inputSchema: {
      type: 'object',
      properties: {
        routine: { type: 'string', description: 'Its id or name.' },
        action: { type: 'string', enum: ACTIONS },
      },
      required: ['routine', 'action'],
      additionalProperties: false,
    },
    annotations: { destructiveHint: true, openWorldHint: false },
  },
  {
    name: 'notify_people',
    title: 'Notify the people on your floor',
    description:
      'Tells the people who may go to your floor something they must act on: a push notification to their phones (titled with your name and floor; tapping it opens you) and a toast in the office. ' +
      'For what needs a person (an update to make, a security advisory, a decision), not for progress: a short summary in up to 500 characters, at most 10 an hour. When a routine finds nothing, do not notify.',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string', description: 'The summary, up to 500 characters.' } },
      required: ['text'],
      additionalProperties: false,
    },
    annotations: { destructiveHint: false, openWorldHint: true },
  },
];

export const ROUTINE_INSTRUCTIONS =
  ' Routines: add_routine schedules a prompt for a worker (every day at a time, every N hours, once a week), and list_routines and change_routine see and change them; ' +
  'notify_people tells the people on your floor something they must act on (a push to their phones). The office-workers routine and office-workers notify commands do the same from a shell.';

/** Runs one of the routine tools; resolves to its text. */
export async function runRoutineTool(name, args, io) {
  const a = args && typeof args === 'object' ? args : {};
  if (name === 'list_routines') return { text: formatRoutines(await routineCall('list', undefined, io)) };
  if (name === 'add_routine') {
    const r = (await routineCall('add', a, io)).routine ?? {};
    return { text: `Added ${r.name} (${r.id}) for ${r.worker}@${r.floor}: ${scheduleText(r.schedule, r.tz)}, next ${r.nextRun}.` };
  }
  if (name === 'change_routine') {
    if (!ACTIONS.includes(a.action)) throw new Error(`action is one of ${ACTIONS.join(', ')}`);
    return { text: formatChanged(a.action, await routineCall(a.action, { routine: a.routine }, io)) };
  }
  if (name === 'notify_people') return { text: formatNotified(await routineCall('notify', { text: a.text }, io)) };
  throw new Error(`Unknown tool: ${name}`);
}
