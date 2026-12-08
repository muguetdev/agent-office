import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { VisitorsState } from '../src/shared/protocol.js';
import { appOf, sessionOf, turnOf } from '../src/server/visitors/transcript.js';
import { SessionScanner } from '../src/server/visitors/scan.js';
import { Visitors, claudeProjectsDir, floorFor, folderIn, projectName, projectOf, visitorOf } from '../src/server/visitors/index.js';

const NOW = Date.UTC(2026, 10, 9, 12);
const lines = (...es: object[]) => es.map((e) => JSON.stringify(e)).join('\n') + '\n';
const assistant = (content: object[], stop_reason: string | null, extra: object = {}) => ({ type: 'assistant', message: { model: 'claude-opus-5-5', content, stop_reason }, ...extra });
const user = (content: unknown, extra: object = {}) => ({ type: 'user', message: { role: 'user', content }, ...extra });
const toolUse = (name: string, input: object) => ({ type: 'tool_use', id: 't1', name, input });

test("how a session is getting on, from its transcript's last messages", () => {
  assert.deepEqual(turnOf([user('fix it'), assistant([toolUse('Bash', { command: 'npm test' })], 'tool_use')]), { status: 'working', activity: 'Bash: npm test', model: 'claude-opus-5-5', found: true });
  // A tool's result came last: still at work, on the call before it.
  assert.equal(turnOf([assistant([toolUse('Read', { file_path: '/a.ts' })], 'tool_use'), user([{ type: 'tool_result', tool_use_id: 't1', content: 'x' }])]).activity, 'Read: /a.ts');
  assert.equal(turnOf([assistant([toolUse('AskUserQuestion', { questions: [] })], 'tool_use')]).status, 'needs_input');
  assert.deepEqual(turnOf([assistant([{ type: 'text', text: 'All   done\nhere.' }], 'end_turn'), { type: 'system', subtype: 'stop_hook_summary' }]), { status: 'done', activity: 'All done here.', model: 'claude-opus-5-5', found: true });
  assert.equal(turnOf([assistant([{ type: 'text', text: 'x' }], 'tool_use'), user('[Request interrupted by user]')]).status, 'done');
  assert.equal(turnOf([user('go')]).status, 'working');
  assert.equal(turnOf([assistant([toolUse('mcp__Claude_Browser__browser_batch', {})], 'tool_use')]).activity, 'browser_batch');
  // A subagent's transcript is all off the main thread.
  const side = [assistant([toolUse('Grep', { pattern: 'login' })], 'tool_use', { isSidechain: true })];
  assert.equal(turnOf(side).found, false);
  assert.equal(turnOf(side, true).activity, 'Grep: login');
  assert.equal(turnOf([]).found, false);
});

test("what a session is called, where it runs, and in which app", () => {
  const head = [
    { type: 'queue-operation', operation: 'enqueue' },
    user('<system-reminder>not a prompt</system-reminder>', { entrypoint: 'claude-desktop', cwd: '/Users/o/Work/site', gitBranch: 'HEAD' }),
    user('Make the hero section load faster on phones', { entrypoint: 'claude-desktop', cwd: '/Users/o/Work/site' }),
  ];
  assert.deepEqual(sessionOf(head, head), { app: 'desktop', prompt: 'Make the hero section load faster on phones', cwd: '/Users/o/Work/site' });
  const tail = [{ type: 'custom-title', customTitle: 'Old name' }, { type: 'custom-title', customTitle: 'Hero speed' }, user('ok', { gitBranch: 'dev' })];
  assert.equal(sessionOf(head, tail).title, 'Hero speed');
  assert.equal(sessionOf(head, tail).branch, 'dev');
  assert.equal(sessionOf([{ type: 'summary', summary: 'Login fix' }], []).title, 'Login fix');
  assert.equal(appOf('cli'), 'cli');
  assert.equal(appOf('claude-vscode'), 'ide');
  assert.equal(appOf('sdk-cli'), 'other');
  // A headless run (`claude -p`, the Agent SDK) is a program's, not a person's.
  assert.equal(sessionOf([user('name this task', { entrypoint: 'sdk-cli', cwd: '/x' })], []).headless, true);
  assert.equal(sessionOf(head, head).headless, undefined);
  assert.equal(claudeProjectsDir({ CLAUDE_CONFIG_DIR: '/x/claude' }), path.join('/x/claude', 'projects'));
});

/** Claude Code's projects folder, as it lays it out, with files dated `ago` ms before NOW. */
function projects(t: test.TestContext) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ao-visitors-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (rel: string, body: string, ago: number) => {
    const file = path.join(root, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, body);
    const at = (NOW - ago) / 1000;
    utimesSync(file, at, at);
  };
  return { root, put };
}

const UUID = (n: number) => `0000000${n}-aaaa-bbbb-cccc-000000000000`;

/** Every file under `dir`, with what's in it and when it was written. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = path.join(d, name);
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else out[path.relative(dir, p)] = `${st.mtimeMs}|${createHash('sha1').update(readFileSync(p)).digest('hex')}`;
    }
  };
  walk(dir);
  return out;
}

test('the scanner finds the sessions in use and their subagents at work, and never writes a byte', (t) => {
  const { root, put } = projects(t);
  const cwd = '/Users/o/Work/site';
  // In use: written a minute ago, with one subagent at work, one finished and one long quiet.
  put(`-Users-o-Work-site/${UUID(1)}.jsonl`, lines({ type: 'custom-title', customTitle: 'Hero speed' }, user('go', { entrypoint: 'claude-desktop', cwd }), assistant([toolUse('Agent', { description: 'Measure LCP' })], 'tool_use')), 60_000);
  put(`-Users-o-Work-site/${UUID(1)}/subagents/agent-a1.jsonl`, lines(assistant([toolUse('Bash', { command: 'lighthouse' })], 'tool_use', { isSidechain: true })), 5_000);
  put(`-Users-o-Work-site/${UUID(1)}/subagents/agent-a1.meta.json`, JSON.stringify({ agentType: 'general-purpose', description: 'Measure LCP' }), 5_000);
  put(`-Users-o-Work-site/${UUID(1)}/subagents/agent-a2.jsonl`, lines(assistant([{ type: 'text', text: 'ok' }], 'end_turn', { isSidechain: true })), 5_000);
  put(`-Users-o-Work-site/${UUID(1)}/subagents/agent-a2.meta.json`, JSON.stringify({ agentType: 'Explore', finished: true }), 5_000);
  put(`-Users-o-Work-site/${UUID(1)}/subagents/agent-a3.jsonl`, lines(assistant([{ type: 'text', text: 'ok' }], 'end_turn', { isSidechain: true })), 30 * 60_000);
  // Its own turn ended an hour ago, but a workflow it started is still at work.
  put(`-Users-o-Work-api/${UUID(2)}.jsonl`, lines(user('run the audit', { entrypoint: 'cli', cwd: '/Users/o/Work/api' }), assistant([{ type: 'text', text: 'Started.' }], 'end_turn')), 60 * 60_000);
  put(`-Users-o-Work-api/${UUID(2)}/subagents/workflows/wf_1/agent-b1.jsonl`, lines(assistant([toolUse('Read', { file_path: 'LICENSE' })], 'tool_use', { isSidechain: true })), 2_000);
  put(`-Users-o-Work-api/${UUID(2)}/subagents/workflows/wf_1/agent-b1.meta.json`, JSON.stringify({ agentType: 'workflow-subagent', description: 'verify:licence', workflowPhase: 'Verify' }), 2_000);
  // Done an hour ago, with nothing at work: gone home. And the office's own worker.
  put(`-Users-o-Work-api/${UUID(3)}.jsonl`, lines(user('hi', { cwd: '/Users/o/Work/api' }), assistant([{ type: 'text', text: 'hi' }], 'end_turn')), 60 * 60_000);
  put(`-Users-o-Work-site/${UUID(4)}.jsonl`, lines(user('worker task', { cwd }), assistant([toolUse('Edit', {})], 'tool_use')), 1_000);
  // Not a session's transcript at all.
  put('-Users-o-Work-site/memory/notes.jsonl', 'x\n', 1_000);

  // Somewhere no floor works: never looked in.
  put(`-Users-o-Private/${UUID(7)}.jsonl`, lines(user('my diary', { entrypoint: 'cli', cwd: '/Users/o/Private' }), assistant([toolUse('Bash', { command: 'ls' })], 'tool_use')), 1_000);
  const before = snapshot(root);

  const scanner = new SessionScanner(root);
  const work = (name: string) => name.startsWith('-Users-o-Work');
  const seen = scanner.scan(work, (id) => id === UUID(4), NOW).sort((a, b) => a.id.localeCompare(b.id));
  assert.deepEqual(seen.map((s) => s.id), [UUID(1), UUID(2)]);
  const [site, api] = seen;
  assert.equal(site.facts.title, 'Hero speed');
  assert.equal(site.facts.app, 'desktop');
  assert.equal(site.turn.activity, 'Agent: Measure LCP');
  assert.deepEqual(site.subagents.map((s) => [s.id, s.type, s.title, s.activity]), [['a1', 'general-purpose', 'Measure LCP', 'Bash: lighthouse']]);
  assert.equal(api.turn.status, 'done');
  assert.deepEqual(api.subagents.map((s) => [s.id, s.phase, s.activity]), [['b1', 'Verify', 'Read: LICENSE']]);
  // Waiting on its workflow, it's at work too.
  const v = visitorOf(api, { id: 'api', dir: '/Users/o/Work/api' });
  assert.equal(v.status, 'working');
  assert.equal(v.waiting, true);
  assert.equal(v.activity, undefined);
  assert.equal(v.title, 'run the audit');
  assert.equal(v.folder, '.');
  // Again, from what it kept, and with nothing changed on disk.
  assert.equal(scanner.scan(work, (id) => id === UUID(4), NOW + 1000).length, 2);
  assert.deepEqual(snapshot(root), before);
});

test('a visitor goes only to the floor whose checkout it works in: no lobby, no worktrees, no paths outside', () => {
  const floors = [
    { id: 'web', dir: '/srv/office/acme/web' },
    { id: 'site', dir: '/srv/office/o/site' },
    { id: 'docs', dir: '/srv/office/o/site/docs' },
  ];
  assert.equal(floorFor('/srv/office/o/site/src', floors)?.id, 'site');
  assert.equal(floorFor('/srv/office/o/site', floors)?.id, 'site');
  // One floor's checkout inside another's: the deepest is its.
  assert.equal(floorFor('/srv/office/o/site/docs/api', floors)?.id, 'docs');
  // Anywhere else is no floor's: no lobby to send strays to.
  assert.equal(floorFor('/Users/o/Work/portfolio', floors), undefined);
  assert.equal(floorFor('/srv/office/o/site-old', floors), undefined);
  assert.equal(floorFor('/srv/office/o', floors), undefined);
  assert.equal(floorFor(undefined, floors), undefined);
  assert.equal(floorFor('relative/site', floors), undefined);
  // A worker's own worktree: the office's, never a visitor.
  assert.equal(floorFor('/srv/office/o/site/.agent-office/worktrees/w1', floors), undefined);
  assert.equal(floorFor('/x', []), undefined);
  assert.equal(folderIn('/srv/office/o/site/src/app', '/srv/office/o/site'), 'src/app');
  assert.equal(folderIn('/srv/office/o/site', '/srv/office/o/site'), '.');
  // Which of Claude Code's project folders are worth looking in.
  assert.equal(projectName('/srv/office/o/site'), '-srv-office-o-site');
  assert.ok(projectOf('-srv-office-o-site', '/srv/office/o/site'));
  assert.ok(projectOf('-srv-office-o-site-src', '/srv/office/o/site'));
  assert.ok(!projectOf('-srv-office-o-site--agent-office-worktrees-w1', '/srv/office/o/site'));
  assert.ok(!projectOf('-srv-office-acme-web', '/srv/office/o/site'));
  assert.ok(!projectOf('-Users-o-Private', '/srv/office/o/site'));
});

test("each floor hears only of its own visitors, never the office's own workers or headless runs, and can be switched off", (t) => {
  const { root, put } = projects(t);
  const now = Date.now();
  const a = '/srv/office/acme/web';
  const b = '/srv/office/beta/api';
  const fresh = (rel: string, body: string) => {
    put(rel, body, 0);
    utimesSync(path.join(root, rel), now / 1000, now / 1000);
  };
  const busy = (cwd: string, prompt: string, extra: object = {}) => lines(user(prompt, { entrypoint: 'cli', cwd, ...extra }), assistant([toolUse('Bash', { command: 'ls' })], 'tool_use'));
  fresh(`${projectName(a)}/${UUID(1)}.jsonl`, busy(a, 'fix the login'));
  fresh(`${projectName(b)}-src/${UUID(2)}.jsonl`, busy(`${b}/src`, 'beta secret plan'));
  // The office's own worker, in A's checkout; a headless run there; a worker's worktree; and somewhere no floor is.
  fresh(`${projectName(a)}/${UUID(3)}.jsonl`, busy(a, 'worker task'));
  fresh(`${projectName(a)}/${UUID(4)}.jsonl`, busy(a, 'name this task', { entrypoint: 'sdk-cli' }));
  fresh(`${projectName(a)}--agent-office-worktrees-w1/${UUID(5)}.jsonl`, busy(`${a}/.agent-office/worktrees/w1`, 'worktree'));
  fresh(`-home-admin-private/${UUID(6)}.jsonl`, busy('/home/admin/private', 'my diary'));
  const sent: [string, VisitorsState][] = [];
  let on = [{ id: 'A', dir: a }];
  const visitors = new Visitors({ root }, { floors: () => on, workerSessions: () => new Set([UUID(3)]), send: (floor, state) => void sent.push([floor, state]) });

  // Only A has anyone on it: only A is looked at, and only A is told.
  visitors.look(now);
  assert.deepEqual(sent.map(([f, s]) => [f, s.visitors.map((v) => [v.id, v.app, v.status, v.folder, v.title])]), [['A', [[UUID(1), 'cli', 'working', '.', 'fix the login']]]]);
  assert.deepEqual(visitors.state('B'), { visitors: [] });
  assert.equal(visitors.state('A').visitors[0].activity, 'Bash: ls');
  visitors.look(now + 1);
  assert.equal(sent.length, 1, 'nothing changed, nothing sent');

  // Someone arrives on B: B hears of its own, A of nothing new.
  on = [{ id: 'A', dir: a }, { id: 'B', dir: b }];
  visitors.look(now + 2);
  assert.deepEqual(sent.slice(1).map(([f, s]) => [f, s.visitors.map((v) => [v.id, v.folder])]), [['B', [[UUID(2), 'src']]]]);
  // What goes out names no path outside the floor's checkout, and nothing of the other sessions.
  const out = JSON.stringify(sent);
  for (const secret of ['/srv/office', 'my diary', 'worker task', 'name this task', 'worktree', UUID(3), UUID(4), UUID(5), UUID(6)]) assert.ok(!out.includes(secret), secret);
  assert.ok(!JSON.stringify(sent.filter(([f]) => f === 'A')).includes('beta secret'));

  const off = new Visitors({ root, off: true }, { floors: () => on, workerSessions: () => new Set(), send: () => assert.fail('sent while off') });
  off.look(now);
  assert.deepEqual(off.state('A'), { visitors: [], off: true });
});
