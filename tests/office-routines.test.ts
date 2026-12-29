// `office-workers routine …` and `office-workers notify` (bin/office-routines.js): how the command
// line is read, what each sends the office, and the MCP tools that do the same.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { handleMcp, main, parseArgs, UsageError } from '../bin/office-workers.js';
import { RoutineUsageError, formatRoutine, scheduleText } from '../bin/office-routines.js';

const ENV = { AGENT_OFFICE_HOOK_URL: 'http://127.0.0.1:4455/', AGENT_OFFICE_WORKER_ID: 'w1', AGENT_OFFICE_HOOK_TOKEN: 'tok' };

test('routine add: --daily with --days, --every and --weekly, a time zone, the worker and a name', () => {
  assert.deepEqual(parseArgs(['routine', 'add', '--worker', 'Sentry', '--name', 'Security', '--daily', '9:00', '--days', 'mon,Wed,fri', '--tz', 'America/Sao_Paulo']), {
    cmd: 'routine',
    action: 'add',
    worker: 'Sentry',
    name: 'Security',
    schedule: { kind: 'daily', time: '09:00', days: [1, 3, 5] },
    tz: 'America/Sao_Paulo',
    json: false,
  });
  assert.deepEqual(parseArgs(['routine', 'add', '--worker=Ana@api', '--name', 'Deps', '--every', '6h']).schedule, { kind: 'every', hours: 6 });
  assert.deepEqual(parseArgs(['routine', 'add', '--worker', 'x', '--name', 'n', '--every', '12']).schedule, { kind: 'every', hours: 12 });
  assert.deepEqual(parseArgs(['routine', 'add', '--worker', 'x', '--name', 'n', '--weekly', 'mon@08:30']).schedule, { kind: 'weekly', day: 1, time: '08:30' });
  assert.deepEqual(parseArgs(['routine', 'add', '--worker', 'x', '--name', 'n', '--daily', '07:00', '--days', 'weekdays']).schedule, { kind: 'daily', time: '07:00', days: [1, 2, 3, 4, 5] });
  assert.equal(parseArgs(['routine', 'add', '--worker', 'x', '--name', 'n', '--every', '2h', '--prompt', 'go']).prompt, 'go');
});

test('routine add says what’s wrong: no when, two whens, a bad time, hours or day, no worker or name', () => {
  const bad = (args: string[], re: RegExp) => assert.throws(() => parseArgs(['routine', 'add', ...args]), (e: Error) => (e instanceof RoutineUsageError || e instanceof UsageError) && re.test(e.message));
  bad(['--worker', 'x', '--name', 'n'], /one of --daily/);
  bad(['--worker', 'x', '--name', 'n', '--daily', '09:00', '--every', '2h'], /one of --daily/);
  bad(['--worker', 'x', '--name', 'n', '--daily', '24:00'], /HH:MM/);
  bad(['--worker', 'x', '--name', 'n', '--every', '0h'], /1 to 168/);
  bad(['--worker', 'x', '--name', 'n', '--every', '30m'], /whole hours/);
  bad(['--worker', 'x', '--name', 'n', '--weekly', 'funday@09:00'], /day of the week/);
  bad(['--worker', 'x', '--name', 'n', '--every', '2h', '--days', 'mon'], /--days goes with --daily/);
  bad(['--name', 'n', '--every', '2h'], /--worker/);
  bad(['--worker', 'x', '--every', '2h'], /--name/);
  bad(['--worker', 'x', '--name', 'n', '--every', '2h', 'extra'], /Unexpected argument/);
  assert.throws(() => parseArgs(['routine', 'explode', 'x']), /Unknown routine command/);
  assert.throws(() => parseArgs(['routine', 'pause']), /one routine/);
  assert.deepEqual(parseArgs(['routine', 'run', 'Security']), { cmd: 'routine', action: 'run', routine: 'Security' });
  assert.deepEqual(parseArgs(['routine', 'list', '--json']), { cmd: 'routine', action: 'list', json: true });
  assert.deepEqual(parseArgs(['notify', 'Node', '22', 'is', 'out']), { cmd: 'notify', text: 'Node 22 is out' });
});

/** A fetch that records what it was sent and answers `answer`. */
function office(answer: unknown, status = 200) {
  const calls: { url: string; method: string; body?: unknown }[] = [];
  const fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET', ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    return new Response(JSON.stringify(answer), { status });
  }) as unknown as typeof globalThis.fetch;
  return { calls, fetch };
}

const routine = { id: 'abc123', name: 'Security', floor: 'hq', worker: 'Sentry', schedule: { kind: 'daily', time: '09:00', days: [1, 5] }, tz: 'America/Sao_Paulo', enabled: true, nextRun: '2027-01-04T12:00:00.000Z' };

test('routine add sends the prompt from stdin; list, pause and notify go where they should', async () => {
  const o = office({ ok: true, routine });
  const out: string[] = [];
  const err: string[] = [];
  const io = { env: ENV, fetch: o.fetch, out: (s: string) => out.push(s), err: (s: string) => err.push(s) };
  const stdin = Readable.from(['Check for advisories.\n']);
  assert.equal(await main(['routine', 'add', '--worker', 'Sentry', '--name', 'Security', '--daily', '09:00', '--days', 'mon,fri'], { ...io, stdin }), 0);
  assert.equal(o.calls[0].url, 'http://127.0.0.1:4455/office/routines/add?worker=w1');
  assert.deepEqual(o.calls[0].body, { worker: 'Sentry', name: 'Security', schedule: { kind: 'daily', time: '09:00', days: [1, 5] }, prompt: 'Check for advisories.' });
  assert.equal(out[0], 'abc123');
  assert.match(err[0], /Added Security for Sentry@hq: Mon, Fri at 09:00 \(America\/Sao_Paulo\)/);

  const l = office({ tz: 'UTC', routines: [routine] });
  assert.equal(await main(['routine', 'list'], { ...io, fetch: l.fetch }), 0);
  assert.equal(l.calls[0].method, 'GET');
  assert.match(out.at(-1)!, /^abc123 {2}Security · Sentry@hq · Mon, Fri at 09:00/);

  const p = office({ ok: true, routine: { ...routine, enabled: false } });
  assert.equal(await main(['routine', 'pause', 'Security'], { ...io, fetch: p.fetch }), 0);
  assert.deepEqual([p.calls[0].url, p.calls[0].body], ['http://127.0.0.1:4455/office/routines/pause?worker=w1', { routine: 'Security' }]);

  const n = office({ ok: true, pushed: 2, toasted: 1, left: 9 });
  assert.equal(await main(['notify', 'Update Node: CVE-2026-1'], { ...io, fetch: n.fetch }), 0);
  assert.deepEqual([n.calls[0].url, n.calls[0].body], ['http://127.0.0.1:4455/office/notify?worker=w1', { text: 'Update Node: CVE-2026-1' }]);
  assert.match(err.at(-1)!, /2 phones, 1 in the office/);

  // The office's refusal is the command's error; a usage mistake shows the usage, with exit 2.
  const no = office({ error: "You've sent 10 notifications in the last hour" }, 429);
  assert.equal(await main(['notify', 'again'], { ...io, fetch: no.fetch }), 1);
  assert.match(err.at(-1)!, /10 notifications/);
  assert.equal(await main(['routine', 'add', '--worker', 'x'], io), 2);
});

test('the MCP tools: add_routine, change_routine and notify_people', async () => {
  const o = office({ ok: true, routine });
  const add = await handleMcp({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'add_routine', arguments: { worker: 'Sentry', name: 'Security', prompt: 'Check', schedule: { kind: 'weekly', day: 'mon', time: '09:00' } } } }, { env: ENV, fetch: o.fetch });
  assert.match(add?.result.content[0].text, /^Added Security \(abc123\) for Sentry@hq/);
  assert.equal(o.calls[0].url, 'http://127.0.0.1:4455/office/routines/add?worker=w1');
  const r = office({ ok: true, pending: true, routine });
  const run = await handleMcp({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'change_routine', arguments: { routine: 'Security', action: 'run' } } }, { env: ENV, fetch: r.fetch });
  assert.match(run?.result.content[0].text, /as soon as it's free/);
  const bad = await handleMcp({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'change_routine', arguments: { routine: 'Security', action: 'explode' } } }, { env: ENV, fetch: r.fetch });
  assert.equal(bad?.result.isError, true);
  const n = office({ ok: true, pushed: 1, toasted: 0, left: 9 });
  const told = await handleMcp({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'notify_people', arguments: { text: 'hi' } } }, { env: ENV, fetch: n.fetch });
  assert.match(told?.result.content[0].text, /1 phone, 0 in the office/);
});

test('routines in words', () => {
  assert.equal(scheduleText({ kind: 'every', hours: 1 }), 'every hour');
  assert.equal(scheduleText({ kind: 'weekly', day: 1, time: '08:30' }, 'UTC'), 'every Monday at 08:30 (UTC)');
  assert.match(formatRoutine({ ...routine, enabled: false, missing: true, lastRun: { at: 'then', outcome: 'skipped', why: 'gone' } }), /gone: every run is skipped.*paused.*skipped \(gone\)/);
});
