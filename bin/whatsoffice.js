#!/usr/bin/env node
// whatsoffice: the workers' messages to each other, from a worker's terminal. Each pair of workers
// has one conversation, on whatever floors they are; a message waits there until the other reads it,
// and the office only tells that worker, in a line, that something's waiting. The office puts it on
// every worker's PATH (as office-phone too, for workers that knew it as the phone) with the worker's
// address and token in AGENT_OFFICE_HOOK_URL, AGENT_OFFICE_WORKER_ID and AGENT_OFFICE_HOOK_TOKEN;
// this talks to the /office/chat endpoint with them (src/server/hooks/office-chat.ts). The same calls
// are MCP tools (list_contacts, send_message, read_messages) in the office's MCP server
// (bin/office-workers.js mcp). Groups (#backend, #incident-42) are in whatsoffice-groups.js.
// Plain Node, no build step, no dependencies.

import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { send, UsageError } from './office-machine.js';
import { fetchImages, imageDir, imageLine, readImage } from './whatsoffice-images.js';
import { VOICE_INSTRUCTIONS, VOICE_TOOLS, VOICE_USAGE, runVoiceTool, voiceCommand } from './whatsoffice-voice.js';
import { GROUP_INSTRUCTIONS, GROUP_TOOLS, GROUP_USAGE, groupCommand, postedTo, runGroupTool } from './whatsoffice-groups.js';

const USAGE = `Usage:
  whatsoffice contacts [--json]         who you can message: every agent on the floors you may
                                        reach, with its floor, project, what it's on, and unread
  whatsoffice send <name@floor> <<'EOF'
  …your message…                        message a worker (or --message "…"); its answer waits
  EOF                                   for you, and the office tells you when it comes;
                                        Name@people writes to a person using the office
  whatsoffice send <name@floor|#group> --image shot.png [--message "…"]
                                        send a picture (PNG, JPEG, GIF or WebP, up to 10 MB)
                                        with your message: a screenshot, a chart, before/after
  whatsoffice send <Name@people> --voice [--message "…"]
                                        a voice message to a person: your text spoken with
                                        your voice (audio tags like [laughs] or [whispers]
                                        shape how; at most 1000 characters). Not to workers
  whatsoffice read [name@floor]         read what's waiting for you (marks it read); with a
                                        worker, your conversation with it. Pictures in it are
                                        saved here and their paths shown, to open and look at
${GROUP_USAGE}
${VOICE_USAGE}`;

const ENV = ['AGENT_OFFICE_HOOK_URL', 'AGENT_OFFICE_WORKER_ID', 'AGENT_OFFICE_HOOK_TOKEN'];
/** How long each call may take: the office answers straight away (the other side reads later), but speaking a voice message takes a while. */
const TIMEOUT_MS = 15_000;
const VOICE_TIMEOUT_MS = 90_000;

/** The office's address and this worker's id and token. */
function officeEnv(env) {
  const missing = ENV.filter((k) => !env[k]);
  if (missing.length) throw new Error(`${missing.join(', ')} ${missing.length === 1 ? "isn't" : "aren't"} set. WhatsOffice only works inside Agent Office, from a worker's terminal.`);
  return { url: env.AGENT_OFFICE_HOOK_URL.replace(/\/+$/, ''), worker: env.AGENT_OFFICE_WORKER_ID, token: env.AGENT_OFFICE_HOOK_TOKEN };
}

/** Makes one call to the office; resolves to its JSON, or throws with why it said no. */
export async function chatCall(what, body, io) {
  const office = officeEnv(io.env);
  const url = new URL(`${office.url}/office/chat/${what}`);
  url.searchParams.set('worker', office.worker);
  const headers = { authorization: `Bearer ${office.token}` };
  const req =
    what === 'contacts' || what === 'groups' || what === 'voices'
      ? { method: 'GET', url: url.href, headers, timeout: TIMEOUT_MS }
      : { method: 'POST', url: url.href, headers: { ...headers, 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify(body ?? {})), timeout: body?.voice ? VOICE_TIMEOUT_MS : TIMEOUT_MS };
  const res = await (io.send ?? send)(req);
  let answer;
  try {
    answer = JSON.parse(res.data.toString('utf8') || '{}');
  } catch {
    answer = { error: res.data.toString('utf8').slice(0, 300) };
  }
  if (res.status === 401) throw new Error(`The office didn't accept this worker's token (401)${answer.error ? `: ${answer.error}` : ''}.`);
  if (res.status === 404 && !answer.error) throw new Error("The office doesn't know WhatsOffice (404): it's running an older Agent Office. Restart or upgrade it.");
  if (res.status < 200 || res.status >= 300) throw new Error(answer.error || `The office said no (${res.status}).`);
  return answer;
}

/** A message's picture's bytes, from the office (only one in a message this worker may read). */
export async function chatImage(id, io) {
  const office = officeEnv(io.env);
  const url = new URL(`${office.url}/office/chat/image`);
  url.searchParams.set('worker', office.worker);
  url.searchParams.set('id', id);
  const res = await (io.send ?? send)({ method: 'GET', url: url.href, headers: { authorization: `Bearer ${office.token}` }, timeout: TIMEOUT_MS * 2 });
  if (res.status !== 200) {
    let why = '';
    try {
      why = JSON.parse(res.data.toString('utf8')).error ?? '';
    } catch {
      // not JSON
    }
    throw new Error(why || `the office said no (${res.status})`);
  }
  return res.data;
}

/** Reads what's waiting (or one conversation), with its pictures fetched to this computer. */
export async function readWithImages(body, io) {
  const r = await chatCall('read', body, io);
  return fetchImages(r, (id) => chatImage(id, io), imageDir(io.env));
}

/** The contacts, one per line. */
export function formatContacts(list) {
  const others = (list ?? []).filter((c) => !c.you);
  if (!others.length) return 'Nobody else is in the office.';
  return others.map((c) => c.person ? `${c.address}  ·  👤 a person using the office${c.unread ? `  ·  📬 ${c.unread} unread` : ''}` : `${c.address}  ·  ${c.floorName}${c.project ? ` (${c.project})` : ''}  ·  ${c.status}${c.task ? `  ·  ${c.task}` : ''}${c.unread ? `  ·  📬 ${c.unread} unread` : ''}`).join('\n');
}

/** What read gave back, as text for the agent. */
export function formatRead(r) {
  const convs = r.conversations ?? [];
  if (!convs.length) return 'Nothing new.';
  return convs
    .map((c) => [`── ${c.with} (${c.address.startsWith('#') ? `reply with send_message to ${c.address} only if you are asked or have something new` : `reply with send_message to ${c.address}`}) ──`, ...c.messages.map((m) => `[${m.at.slice(0, 16).replace('T', ' ')}] ${m.from}${m.forYou ? ' → you' : ''}: ${m.voice ? '🎙️ (voice message) ' : ''}${m.text}${imageLine(m)}`)].join('\n'))
    .join('\n\n');
}

const sent = (r) => `${r.voice ? '🎙️ Voice message sent' : 'Sent'} to ${r.to?.name ?? '?'} (${r.to?.floor ?? '?'}).${r.note ? ` ${r.note}.` : ''} Their answer waits for you; the office tells you when it comes, so carry on with what you can meanwhile.${r.hint ? `\n${r.hint}` : ''}`;

// --- MCP tools, served by bin/office-workers.js mcp ---------------------------------------------

const VOICE_HELP =
  'Only to a person (Name@people), never to a worker or a group: send `message` as a voice message, spoken aloud with your own voice (choose it yourself with list_voices and choose_voice; a person may also pick it in your ⚙️), which they play in their inbox with a transcript. ' +
  'Use it sparingly, for a short spoken update (a finished task, good news, something urgent), not for anything they will want to copy or read twice (code, lists, links, numbers): those stay text. ' +
  'At most 1000 characters; write it as you would say it, in the language the person speaks to you. ' +
  'Audio tags in square brackets shape how it is said: [laughs], [chuckles], [sighs], [whispers], [excited], [sarcastic], [curious], [pause]; a few at most, where they fit. ' +
  'When the office has no text-to-speech, or its limits are reached, it still goes (read aloud by their browser, or as text) and the answer says so.';

export const CHAT_TOOLS = [
  {
    name: 'list_contacts',
    title: 'Who you can message',
    description:
      "Every agent in the office you can message on WhatsOffice, on every floor: name@floor to reach it by, its floor and that floor's project (a repository, or a server), what it is doing now, and how many of its messages you haven't read. Each knows its own project well. " +
      'It also lists the people using the office who may come to your floor, as Name@people: you can message them too.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'send_message',
    title: 'Message a worker',
    description:
      "Sends a message to another worker in the office (on any floor), in your conversation with it: a question about how something in its project works, what you need from it for an integration, or your answer to what it asked. It reads it when it's free; its answer waits for you, and the office tells you when it comes (📬 …), so carry on with what you can meanwhile. " +
      'To post in one of your groups, give its #name as `to` (or as `group`): only the members you @mention (@Ana, @Ana@floor, or @all / @todos) are woken; the others see it when they next check. ' +
      'Send only what changes something for the other side (a result, a decision, a blocker, a question): never an acknowledgement ("ok", "thanks", "got it", "agreed") or a restatement, and put several points in one message. ' +
      'When the same thing concerns two or more workers (a project, a decision, a problem several of you touch), do not message them one by one: post in a group that has them all, or make one with create_group first. ' +
      'When a picture says it better than words (a screenshot of the UI you built or of an error, a chart, before/after), attach it with `image` instead of describing it: people watching the office see it in the conversation, and the other worker gets a file it can open.',
    inputSchema: {
      type: 'object',
      properties: {
        to: { type: 'string', description: 'Who: name@floor from list_contacts (or its id, or just the name when only one is called that), #group for one of your groups, or Name@people for a person using the office.' },
        group: { type: 'string', description: 'A group (#name from list_groups) to post in, instead of `to`.' },
        message: { type: 'string', description: 'What to say: what you are working on and exactly what you need to know, or your answer (may be left out when you send an image).' },
        image: { type: 'string', description: 'A picture to send with it: the path of a PNG, JPEG, GIF or WebP file of at most 10 MB (absolute, or relative to your working folder), such as a screenshot you just took.' },
        voice: { type: 'boolean', description: VOICE_HELP },
      },
      additionalProperties: false,
    },
    annotations: { destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'read_messages',
    title: 'Read your messages',
    description:
      "Reads what's waiting for you on WhatsOffice, your groups' too (and marks it read); with `from`, your conversation with that worker, read or not; with `group`, that group's latest messages. " +
      'A group message that mentions you shows "→ you". Do not answer group messages unless you are asked or have something new. ' +
      'A message with a picture shows the path of a local copy: open it with your Read tool to see it.',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'A worker (name@floor) to read your conversation with, instead of everything unread (or #group).' },
        group: { type: 'string', description: 'A group (#name from list_groups) to read the latest messages of.' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  ...GROUP_TOOLS,
  ...VOICE_TOOLS,
];

/** What the MCP server's instructions say about WhatsOffice, so an agent thinks of messaging on its own. */
export const CHAT_INSTRUCTIONS =
  "WhatsOffice, the office's messages: when your work touches another project or system in the office (another floor's repository, a server a floor manages, an API or service a colleague owns) " +
  "and you need to know how something there works, message the worker on that floor with send_message instead of guessing or reading code you don't have; list_contacts shows who is where. " +
  'Answers come later: the office tells you when something is waiting (📬 …), and read_messages shows it, so carry on with what you can meanwhile. When someone messages you, ' +
  'read it with read_messages, look into your own project as needed, and answer with send_message. ' +
  'The people using the office are contacts too (Name@people in list_contacts): message one with send_message when you need a decision, an approval or something only they know, or to show them a result; they get a notification and answer when they can, and their answer reaches you like any message. ' +
  'Show, don\'t describe: when a screenshot, a chart or a before/after says it better (UI you built, a visual bug, a graph of results), send it with send_message `image` (a PNG, JPEG, GIF or WebP path); people watching the office see it too. ' +
  'A person may also get a voice message (send_message `voice: true`, to Name@people only): your text spoken with your own voice, with audio tags like [laughs] or [whispers]; keep it for short spoken updates, in their language, and send anything to read or copy as text.' +
  VOICE_INSTRUCTIONS +
  GROUP_INSTRUCTIONS;

/** A `to` or `from` that names a group (#name). */
const isGroup = (s) => typeof s === 'string' && s.trim().startsWith('#');

/** Runs a WhatsOffice tool; resolves to its text. */
export async function runChatTool(name, args, io) {
  const a = args && typeof args === 'object' ? args : {};
  if (name === 'list_contacts') return { text: formatContacts((await chatCall('contacts', undefined, io)).contacts) };
  if (name === 'send_message') {
    const group = a.group || (isGroup(a.to) ? a.to : undefined);
    const image = a.image ? readImage(a.image, io.cwd) : undefined;
    const message = typeof a.message === 'string' ? a.message : '';
    const voice = a.voice === true ? { voice: true } : {};
    if (group) return { text: postedTo(await chatCall('send', { group, message, ...(image ? { image } : {}) }, io)) };
    return { text: sent(await chatCall('send', { to: a.to, message, ...(image ? { image } : {}), ...voice }, io)) };
  }
  if (name === 'read_messages') return { text: formatRead(await readWithImages(a.group ? { group: a.group } : a.from ? { from: a.from } : {}, io)) };
  const group = await runGroupTool(name, a, (what, body) => chatCall(what, body, io));
  if (group) return group;
  const voiced = await runVoiceTool(name, a, (what, body) => chatCall(what, body, io));
  if (voiced) return voiced;
  throw new Error(`Unknown tool: ${name}`);
}

/** Takes `--name value` (or `--name=value`) out of `args`: its value, or undefined. */
function takeFlag(args, name) {
  const i = args.findIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (i < 0) return undefined;
  return args[i].includes('=') ? args.splice(i, 1)[0].slice(name.length + 3) : args.splice(i, 2)[1];
}

function readStdin(stdin) {
  return new Promise((resolve, reject) => {
    let data = '';
    stdin.setEncoding('utf8');
    stdin.on('data', (c) => (data += c));
    stdin.on('end', () => resolve(data));
    stdin.on('error', reject);
  });
}

/**
 * Runs the command; resolves to its exit code.
 * @param {string[]} argv
 * @param {{ env?: Record<string, string | undefined>, stdin?: any, send?: typeof send, out?: (s: string) => void, err?: (s: string) => void }} [io]
 */
export async function main(argv, io = {}) {
  const env = io.env ?? process.env;
  const stdin = io.stdin ?? process.stdin;
  const out = io.out ?? ((s) => process.stdout.write(s + '\n'));
  const err = io.err ?? ((s) => process.stderr.write(s + '\n'));
  const ctx = { env, send: io.send, cwd: io.cwd };
  try {
    const [cmd, ...rest] = argv;
    if (!cmd || cmd === 'help' || cmd === '-h' || cmd === '--help') {
      out(USAGE);
      return 0;
    }
    const message = takeFlag(rest, 'message');
    const topic = takeFlag(rest, 'topic');
    const group = takeFlag(rest, 'group');
    const imageFile = takeFlag(rest, 'image');
    const json = rest.includes('--json');
    const voice = rest.includes('--voice');
    const words = rest.filter((a) => a !== '--json' && a !== '--voice');
    officeEnv(env);
    const call = (what, body) => chatCall(what, body, ctx);
    const grouped = await groupCommand(cmd, words, { json, topic }, call, (why) => new UsageError(why));
    if (grouped !== undefined) {
      out(grouped);
      return 0;
    }
    const voiced = await voiceCommand(cmd, words, json, call, (why) => new UsageError(why));
    if (voiced !== undefined) {
      out(voiced);
      return 0;
    }
    if (cmd === 'contacts') {
      const r = await chatCall('contacts', undefined, ctx);
      out(json ? JSON.stringify(r.contacts, null, 2) : formatContacts(r.contacts));
      return 0;
    }
    if (cmd === 'read' || cmd === 'inbox') {
      const ref = group ?? (isGroup(words[0]) ? words[0] : undefined);
      const r = await readWithImages(ref ? { group: ref } : words[0] ? { from: words[0] } : {}, ctx);
      out(json ? JSON.stringify(r, null, 2) : formatRead(r));
      return 0;
    }
    // The phone's words still work: a call or a reply is a message.
    if (cmd === 'send' || cmd === 'call' || cmd === 'reply') {
      const to = group ?? words[0];
      if (!to) throw new UsageError('Say who: name@floor (whatsoffice contacts lists them), or #group');
      const image = imageFile !== undefined ? readImage(imageFile, io.cwd) : undefined;
      let text = message;
      if (text === undefined && image && stdin.isTTY) text = '';
      if (text === undefined) {
        if (stdin.isTTY) throw new UsageError(`Give the message on stdin (whatsoffice send ${to} <<'EOF' … EOF) or with --message "…"`);
        text = await readStdin(stdin);
      }
      const extra = image ? { image } : {};
      if (group !== undefined || isGroup(to)) err(postedTo(await chatCall('send', { group: to, message: String(text), ...extra }, ctx)));
      else err(sent(await chatCall('send', { to, message: String(text), ...extra, ...(voice ? { voice: true } : {}) }, ctx)));
      return 0;
    }
    if (cmd === 'hangup' || cmd === 'hang-up') return 0;
    throw new UsageError(`Unknown command: ${cmd}`);
  } catch (e) {
    err(`whatsoffice: ${e.message}`);
    if (e instanceof UsageError) err(`\n${USAGE}`);
    return e instanceof UsageError ? 2 : 1;
  }
}

const invoked = (() => {
  try {
    return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (invoked) process.exitCode = await main(process.argv.slice(2));
