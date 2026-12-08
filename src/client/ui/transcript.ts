// A worker's conversation as a chat, beside its terminal (the 💬 Chat tab, see termtabs.ts): your
// prompts, what it said back and what it did, from its transcript (shared/protocol/transcript.ts),
// in a page that scrolls like any chat does. Prompts go in as from the terminal's prompt box, and a
// permission prompt is answered with the same keys the keypad sends.
import './transcript.css';
import type { Net } from '../net';
import { store } from '../state';
import { h, timeAgo, toast } from './dom';
import { markdown } from './markdown';
import { dictateField } from './dictate';
import type { ChatItem, ServerMsg, WorkerInfo } from '../../shared/protocol';
import { isAsleep } from '../../shared/status';
import { resolvedProvider } from './provider';
import { L } from '../i18n';
import { toClipboard } from './termcopy';

/** Within this many pixels of the bottom counts as reading the latest, so new items keep the view there. */
const STUCK_PX = 48;

const TOOL_ICON: Record<string, string> = { Bash: '💻', Read: '📖', Edit: '✏️', MultiEdit: '✏️', Write: '✏️', NotebookEdit: '✏️', Grep: '🔍', Glob: '🔍', WebFetch: '🌐', WebSearch: '🌐', Agent: '🤖', Task: '🤖', AskUserQuestion: '❓', TodoWrite: '📝', Skill: '🧩' };

export interface TranscriptPaneOptions {
  /** Types keys into the worker's terminal (1 2 3 for a prompt, Esc to interrupt). */
  key(keys: string): void;
  /** Shows the terminal tab, for what only it can answer. */
  toTerminal(): void;
}

export interface TranscriptPane {
  el: HTMLElement;
  onMsg(msg: ServerMsg): void;
  refresh(w: WorkerInfo): void;
  /** The tab's showing: follow the chat. */
  show(): void;
  /** Hidden behind another tab: stop following. */
  hide(): void;
  /** The agent's last reply, word for word from its transcript (fetched first if the tab hasn't been opened). */
  lastReply(): Promise<string | undefined>;
  dispose(): void;
}

/** A tool's name as a person would say it: an MCP tool is "Server · tool", not mcp__server__tool. */
function toolLabel(name: string): string {
  const m = /^mcp__(.+?)__(.+)$/.exec(name);
  if (!m) return name;
  const server = m[1].replace(/^claude_ai_/, '').replace(/_/g, ' ');
  return `${server} · ${m[2]}`;
}

function firstLine(s: string): string {
  const line = s.split('\n')[0];
  return line.length > 90 ? `${line.slice(0, 90)}…` : line;
}

/** A small 📋 that puts `text()` on the clipboard and says so. */
function copyButton(text: () => string, cls = 'chat-copy'): HTMLElement {
  const b = h(`button.${cls}`, { type: 'button', title: L.transcript.copy, 'aria-label': L.transcript.copy }, '📋');
  b.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const t = text();
    void toClipboard(t).then((ok) => {
      if (ok && t) {
        b.textContent = '✓';
        b.classList.add('done');
        setTimeout(() => ((b.textContent = '📋'), b.classList.remove('done')), 1400);
      } else toast(L.transcript.copyFailed, 'warn');
    });
  });
  return b;
}

/** The agent's words, with a 📋 on each code block (the code alone, as written) and one on the whole message. */
function agentMessage(text: string, when: Record<string, string>): HTMLElement {
  const body = markdown(text);
  for (const pre of body.querySelectorAll('pre')) {
    const wrap = h('div.chat-code');
    pre.replaceWith(wrap);
    wrap.append(pre, copyButton(() => pre.textContent ?? '', 'chat-copy.code'));
  }
  return h('div.chat-msg.agent', when, body, h('div.chat-msg-tools', {}, copyButton(() => text)));
}

/** A run of tool calls one after another, as one line that opens up: "🔧 9 steps · 💻 6 🔍 2", or the one running now. */
class ToolRun {
  readonly el: HTMLDetailsElement;
  private readonly list = h('div.chat-run-list');
  private readonly head = h('span.chat-run-head');
  private readonly tail = h('span.chat-run-tail');
  readonly items = new Map<string, ChatItem>();
  private readonly rows = new Map<string, HTMLElement>();

  constructor() {
    this.el = h('details.chat-run', {}, h('summary', {}, this.head, this.tail), this.list) as HTMLDetailsElement;
  }

  /** Puts in (or replaces) a tool call, at the end or the start of the run. */
  put(item: ChatItem, where: 'end' | 'start' = 'end') {
    const row = toolRow(item);
    const old = this.rows.get(item.id);
    if (old) {
      if (old instanceof HTMLDetailsElement && old.open) (row as HTMLDetailsElement).open = true;
      old.replaceWith(row);
    } else if (where === 'end') this.list.append(row);
    else this.list.prepend(row);
    this.rows.set(item.id, row);
    this.items.set(item.id, item);
    this.sum();
  }

  private sum() {
    const tools = [...this.list.children].map((r) => this.items.get((r as HTMLElement).dataset.id ?? '')!).filter(Boolean).map((i) => i.tool!);
    const running = tools.find((t) => t.result === undefined);
    const failed = tools.filter((t) => t.error).length;
    this.el.classList.toggle('running', !!running);
    this.el.classList.toggle('single', tools.length === 1);
    if (tools.length === 1 || running) {
      const t = running ?? tools[0];
      this.head.replaceChildren(h('span.chat-tool-icon', {}, TOOL_ICON[t.name] ?? '🔧'), h('span.chat-tool-name', { title: t.name }, toolLabel(t.name)), h(t.desc ? 'span.chat-tool-gist.desc' : 'span.chat-tool-gist', { title: t.input }, t.desc ?? firstLine(t.input)));
    } else {
      const counts = new Map<string, number>();
      for (const t of tools) counts.set(TOOL_ICON[t.name] ?? '🔧', (counts.get(TOOL_ICON[t.name] ?? '🔧') ?? 0) + 1);
      this.head.replaceChildren(h('span.chat-run-count', {}, L.transcript.steps(tools.length)), ...[...counts].map(([icon, n]) => h('span.chat-run-chip', {}, `${icon} ${n}`)));
    }
    const mark = running ? h('span.chat-tool-mark.running', { title: L.transcript.running }, tools.length > 1 ? `${tools.length}` : '') : failed ? h('span.chat-tool-mark.failed', { title: L.transcript.failed }, failed > 1 || tools.length > 1 ? `✗ ${failed}` : '✗') : h('span.chat-tool-mark.ok', { title: L.transcript.done }, '✓');
    this.tail.replaceChildren(mark);
  }
}

/** One tool call: what it ran, and what came back, each with a 📋. */
function toolRow(item: ChatItem): HTMLElement {
  const t = item.tool!;
  const mark = t.result === undefined ? h('span.chat-tool-mark.running', { title: L.transcript.running }) : t.error ? h('span.chat-tool-mark.failed', { title: L.transcript.failed }, '✗') : h('span.chat-tool-mark.ok', { title: L.transcript.done }, '✓');
  const summary = h('summary', {}, h('span.chat-tool-icon', {}, TOOL_ICON[t.name] ?? '🔧'), h('span.chat-tool-name', { title: t.name }, toolLabel(t.name)), h(t.desc ? 'span.chat-tool-gist.desc' : 'span.chat-tool-gist', { title: t.input }, t.desc ?? firstLine(t.input)), mark);
  const block = (text: string, cls: string) => h('div.chat-code', {}, h('pre', { class: cls }, text), copyButton(() => text, 'chat-copy.code'));
  const body = h('div.chat-tool-body', {}, block(t.input, 'chat-tool-input'), t.result !== undefined ? block(t.result || L.transcript.noOutput, t.error ? 'chat-tool-result failed' : 'chat-tool-result') : null);
  return h('details.chat-tool', { title: new Date(item.at).toLocaleString(), 'data-id': item.id }, summary, body);
}

export function transcriptPane(net: Net, workerId: string, opts: TranscriptPaneOptions): TranscriptPane {
  const older = h('button.btn.chat-older.hidden', { type: 'button' }, L.transcript.earlier);
  const empty = h('p.chat-empty', {}, L.transcript.loading);
  const log = h('div.chat-log', { role: 'log', 'aria-live': 'polite' }, older, empty);
  const busy = h('div.chat-busy.hidden');
  const askText = h('span.chat-ask-text');
  const askKeys = h('div.chat-ask-keys');
  const toTerm = h('button.btn', { type: 'button', title: L.transcript.toTerminalTip }, L.termTabs.terminal);
  const ask = h('div.chat-ask.hidden', { role: 'status' }, askText, askKeys, toTerm);
  const say = h('input', { type: 'text', placeholder: L.term2.reply, 'aria-label': L.hints.prompt, enterkeyhint: 'send', autocomplete: 'off' }) as HTMLInputElement;
  const stop = h('button.btn', { type: 'button', title: L.transcript.stopTip, 'aria-label': L.transcript.stop }, '⏹');
  const sendBtn = h('button.btn.primary', { type: 'submit' }, L.transcript.send);
  const compose = h('form.chat-compose', {}, stop, dictateField(say), sendBtn);
  const el = h('div.chat-pane.hidden', {}, log, busy, ask, compose);

  const rows = new Map<string, HTMLElement>();
  let first: ChatItem | undefined;
  let more = false;
  let shown = false;
  let loading = false;

  const stuck = () => log.scrollHeight - log.scrollTop - log.clientHeight < STUCK_PX;
  const toBottom = () => (log.scrollTop = log.scrollHeight);

  /** Every item by id, in order, for the copy of the last reply. */
  const byId = new Map<string, ChatItem>();
  /** The run each tool call sits in. */
  const runOf = new Map<string, ToolRun>();
  const runs = new WeakMap<Element, ToolRun>();

  /** The row for an item that isn't a tool call: a bubble, or a note between them. */
  const render = (item: ChatItem): HTMLElement => {
    const when = { title: new Date(item.at).toLocaleString() };
    if (item.role === 'agent') return agentMessage(item.text ?? '', when);
    if (item.role === 'note') return h('div.chat-note', when, item.note === 'interrupted' ? L.transcript.interrupted : (item.text ?? ''));
    return h('div.chat-msg.you', when, item.text ?? '');
  };

  const newRun = (): ToolRun => {
    const run = new ToolRun();
    runs.set(run.el, run);
    return run;
  };

  /** Items in order at the end of the log; tool calls one after another share a run. */
  const append = (list: ChatItem[]) => {
    for (const item of list) {
      byId.set(item.id, item);
      if (item.role === 'tool' && item.tool) {
        const lastEl = log.lastElementChild;
        let run = lastEl ? runs.get(lastEl) : undefined;
        if (!run) log.append((run = newRun()).el);
        run.put(item);
        runOf.set(item.id, run);
      } else {
        const row = render(item);
        rows.set(item.id, row);
        log.append(row);
      }
    }
  };

  /** Older items before the first: built backwards from the top, so a run carries on across the seam. */
  const prepend = (list: ChatItem[]) => {
    for (const item of [...list].reverse()) {
      byId.set(item.id, item);
      const top = older.nextElementSibling;
      if (item.role === 'tool' && item.tool) {
        let run = top ? runs.get(top) : undefined;
        if (!run) older.after((run = newRun()).el);
        run.put(item, 'start');
        runOf.set(item.id, run);
      } else {
        const row = render(item);
        rows.set(item.id, row);
        older.after(row);
      }
    }
  };

  const clear = () => {
    for (const el of [...log.children]) if (el !== older && el !== empty) el.remove();
    rows.clear();
    byId.clear();
    runOf.clear();
  };

  /** The agent's words since the last thing a person sent, in order. */
  const lastReplyText = (): string | undefined => {
    const all = [...byId.values()];
    let i = all.length - 1;
    while (i >= 0 && all[i].role !== 'agent') i--;
    if (i < 0) return undefined;
    const parts: string[] = [];
    for (; i >= 0 && all[i].role !== 'you'; i--) if (all[i].role === 'agent' && all[i].text) parts.unshift(all[i].text!.trim());
    return parts.join('\n\n') || undefined;
  };
  /** Waiting on the first `reset` after an attach made only to read the last reply. */
  let waiters: (() => void)[] = [];

  const onMsg = (msg: ServerMsg) => {
    if (msg.t === 'transcript.none') {
      if (msg.workerId !== workerId) return;
      empty.textContent = msg.why;
      empty.classList.remove('hidden');
      return;
    }
    if (msg.t !== 'transcript.items' || msg.workerId !== workerId) return;
    const { items, mode } = msg;
    if (mode === 'reset') {
      clear();
      more = !!msg.more;
      first = items[0];
      empty.classList.toggle('hidden', items.length > 0);
      if (!items.length) empty.textContent = L.transcript.nothingSaid;
      append(items);
      older.classList.toggle('hidden', !more);
      requestAnimationFrame(toBottom);
      for (const w of waiters.splice(0)) w();
    } else if (mode === 'append') {
      const follow = stuck();
      empty.classList.add('hidden');
      append(items);
      first ??= items[0];
      if (follow) requestAnimationFrame(toBottom);
    } else if (mode === 'prepend') {
      loading = false;
      older.toggleAttribute('disabled', false);
      const before = log.scrollHeight;
      prepend(items);
      if (items.length) first = items[0];
      more = !!msg.more;
      older.classList.toggle('hidden', !more);
      // Stay on the line you were reading: the new rows push it down by their height.
      log.scrollTop += log.scrollHeight - before;
    } else if (mode === 'patch') {
      const follow = stuck();
      for (const item of items) {
        if (!byId.has(item.id)) continue;
        byId.set(item.id, item);
        const run = runOf.get(item.id);
        if (run) {
          run.put(item);
          continue;
        }
        const old = rows.get(item.id);
        if (!old) continue;
        const row = render(item);
        old.replaceWith(row);
        rows.set(item.id, row);
      }
      if (follow) requestAnimationFrame(toBottom);
    }
  };

  const refresh = (w: WorkerInfo) => {
    const asleep = isAsleep(w.status);
    sendBtn.toggleAttribute('disabled', asleep);
    stop.toggleAttribute('disabled', asleep);
    busy.classList.toggle('hidden', w.status !== 'working');
    if (w.status === 'working') busy.textContent = `✍️ ${w.activity || L.transcript.working}`;
    const asking = w.status === 'needs_input' && !asleep;
    ask.classList.toggle('hidden', !asking);
    if (asking) {
      // The office says it in English (workers/lifecycle.ts); a translated one is matched too.
      const permission = /^wants permission/i.test(w.activity ?? '') || (w.activity ?? '').startsWith(L.workers.wantsPermission(''));
      askText.textContent = w.activity || L.transcript.waiting;
      const labels = permission ? [`1 · ${L.transcript.yes}`, `2 · ${L.transcript.always}`, `3 · ${L.transcript.no}`] : ['1', '2', '3'];
      askKeys.replaceChildren(
        ...labels.map((label, i) =>
          h('button.btn', { type: 'button', title: L.transcript.answer(i + 1), onclick: () => opts.key(String(i + 1)) }, label),
        ),
      );
      toTerm.classList.toggle('hidden', permission);
    }
    if (w.lastInput) say.title = L.transcript.typedLast(w.lastInput.by, timeAgo(w.lastInput.at));
  };

  older.addEventListener('click', () => {
    if (loading || !first) return;
    loading = true;
    older.toggleAttribute('disabled', true);
    net.send({ t: 'transcript.more', workerId, before: first.id });
  });
  toTerm.addEventListener('click', () => opts.toTerminal());
  stop.addEventListener('click', () => {
    if (!stop.hasAttribute('disabled')) opts.key('\x1b');
  });
  compose.addEventListener('submit', (e) => {
    e.preventDefault();
    const prompt = say.value.trim();
    if (!prompt || sendBtn.hasAttribute('disabled')) return;
    net.send({ t: 'worker.prompt', workerId, prompt });
    say.value = '';
  });

  return {
    el,
    onMsg,
    refresh,
    show() {
      el.classList.remove('hidden');
      if (!shown) net.send({ t: 'transcript.attach', workerId });
      shown = true;
      const w = store.workers.get(workerId);
      if (w) refresh(w);
      requestAnimationFrame(toBottom);
    },
    hide() {
      el.classList.add('hidden');
      if (shown) net.send({ t: 'transcript.detach', workerId });
      shown = false;
    },
    dispose() {
      if (shown) net.send({ t: 'transcript.detach', workerId });
      shown = false;
      for (const w of waiters.splice(0)) w();
    },
    async lastReply() {
      if (shown || byId.size) return lastReplyText();
      // Not opened yet: follow it just long enough for its latest items.
      const got = new Promise<void>((resolve) => {
        waiters.push(resolve);
        setTimeout(resolve, 4000);
      });
      net.send({ t: 'transcript.attach', workerId });
      await got;
      if (!shown) net.send({ t: 'transcript.detach', workerId });
      return lastReplyText();
    },
  };
}

/** The chat tab for a Claude Code worker's terminal (see terminal.ts), or null for any other worker, which has a terminal only. */
export function chatPane(net: Net, w: WorkerInfo, opts: TranscriptPaneOptions): TranscriptPane | null {
  return w.kind === 'agent' && resolvedProvider(w.provider, store.project) === 'claude' ? transcriptPane(net, w.id, opts) : null;
}
