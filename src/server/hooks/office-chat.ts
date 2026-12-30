// WhatsOffice, for the workers (see whatsoffice/ and bin/whatsoffice.js, the whatsoffice command and
// the MCP tools that call it): GET /office/chat/contacts lists who they may message, POST /send sends
// one a message, POST /read gives back what's waiting (or one conversation). The worker's own hook
// token says who's asking. /office/phone is the same for workers started when it was a phone call:
// call and reply send, and hanging up just says done. Groups: GET /groups lists the worker's, POST
// /group/create, /group/add and /group/leave change them, and send and read take a #group as `to` or
// `from` (or as `group`). A message may carry a picture (`image`: its bytes, base64, read by the
// whatsoffice command where the worker is; see whatsoffice/images.ts), and GET /image?id= gives one
// back to a worker that may read the message it came with. A message to a person may be a voice message
// (`voice: true`: its text spoken with the worker's voice, see voice/), never one to a worker or a group.
import type http from 'node:http';
import type { Ctx } from '../office/context.js';
import { str } from '../office/input.js';
import { readBody, send } from '../http/util.js';
import { whatsOfficeOf, woImagesOf } from '../whatsoffice/index.js';
import { imageHeaders, MAX_IMAGE_BYTES } from '../whatsoffice/images.js';
import type { WoImage } from '../../shared/protocol.js';
import { MAX_TEXT } from '../whatsoffice/store.js';
import { isGroupRef, MAX_MEMBERS } from '../whatsoffice/groups.js';
import { isPersonRef } from '../whatsoffice/people.js';
import { voiceOf } from '../voice/index.js';
import { chooseVoice, workerVoices } from '../voice/worker.js';

/** A list of addresses from the body (at most a group's worth and one, each a short string). */
const addresses = (v: unknown): string[] => (Array.isArray(v) ? v.slice(0, MAX_MEMBERS + 1).map((x) => str(x, 200)).filter(Boolean) : []);

export async function officeChat(ctx: Ctx, req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  const workerId = url.searchParams.get('worker') ?? '';
  const token = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
  const floor = ctx.workerFloor(workerId);
  const me = floor?.workers.authenticate(workerId, token);
  if (!floor || !me) return send(res, 401, { error: 'Send your own AGENT_OFFICE_WORKER_ID as ?worker= and AGENT_OFFICE_HOOK_TOKEN as the bearer token' });
  const wo = whatsOfficeOf(ctx);
  const self = { floor: floor.id, id: me.id };
  const legacy = url.pathname.startsWith('/office/phone');
  const action = url.pathname.slice(legacy ? '/office/phone'.length : '/office/chat'.length);
  if (req.method === 'GET' && (action === '/contacts' || action === '')) return send(res, 200, { contacts: wo.contacts(self) });
  if (req.method === 'GET' && action === '/groups') return send(res, 200, { groups: wo.groups.list(self) });
  if (req.method === 'GET' && action === '/image') {
    const img = wo.imageOf(self, str(url.searchParams.get('id'), 64));
    const bytes = img && woImagesOf(ctx).read(img);
    if (!img || !bytes) return send(res, 404, { error: 'No such image in your messages (or the office no longer keeps it)' });
    res.writeHead(200, imageHeaders(img));
    return void res.end(bytes);
  }
  if (req.method === 'GET' && action === '/voices') {
    const r = await workerVoices(voiceOf(ctx), floor.id, me.id);
    return send(res, r.status, r.body);
  }
  if (req.method !== 'POST') return send(res, 404, { error: 'Not found' });
  let b: { to?: unknown; message?: unknown; from?: unknown; call?: unknown; group?: unknown; name?: unknown; topic?: unknown; members?: unknown; image?: unknown; voice?: unknown } = {};
  try {
    const raw = await readBody(req, MAX_TEXT * 4 + 4096 + (action === '/send' ? Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 1024 : 0));
    b = raw ? JSON.parse(raw) : {};
  } catch {
    return send(res, 400, { error: 'Send JSON' });
  }
  const answer = (r: object | string) => (typeof r === 'string' ? send(res, 400, { error: r }) : send(res, 200, { ok: true, ...r }));
  const message = typeof b.message === 'string' ? b.message : '';
  const group = str(b.group, 64) || (isGroupRef(b.to) ? str(b.to, 64) : '') || (isGroupRef(b.from) ? str(b.from, 64) : '');
  if (action === '/voice') {
    const r = await chooseVoice(voiceOf(ctx), floor.id, me.id, str(b.voice, 64));
    return send(res, r.status, r.body);
  }
  if (action === '/send') {
    let image: WoImage | undefined;
    if (b.image !== undefined) {
      const data = (b.image as { data?: unknown } | null)?.data;
      if (typeof data !== 'string' || !data) return answer('Send the image as { data: base64 }');
      const kept = woImagesOf(ctx).save(floor.id, `${floor.id}:${me.id}`, Buffer.from(data, 'base64'));
      if (typeof kept === 'string') return answer(kept);
      image = kept;
    }
    if (b.voice === true) {
      const to = str(b.to, 200);
      if (group || !isPersonRef(to)) return answer('Voice messages go only to people (Name@people): workers and groups read, so send them text');
      const person = wo.people.find(self, to);
      if (typeof person === 'string') return answer(person);
      const spoken = await voiceOf(ctx).speak(floor.id, me.id, message);
      if (typeof spoken === 'string') return answer(spoken);
      const r = wo.send(self, to, message, image, spoken.voice);
      return answer(typeof r === 'string' ? r : { ...r, voice: !!spoken.voice, ...(spoken.note ? { note: spoken.note } : {}) });
    }
    return answer(group ? wo.groups.send(self, group, message, MAX_TEXT, image) : wo.send(self, str(b.to, 200), message, image));
  }
  if (action === '/read') {
    if (!group) return answer(wo.read(self, str(b.from, 200) || undefined));
    const r = wo.groups.read(self, group);
    return answer(typeof r === 'string' ? r : { conversations: r });
  }
  if (action === '/group/create') return answer(wo.groups.create(self, str(b.name, 64), typeof b.topic === 'string' ? b.topic.slice(0, 1000) : undefined, addresses(b.members)));
  if (action === '/group/add') return answer(wo.groups.add(self, group, addresses(b.members)));
  if (action === '/group/leave') return answer(wo.groups.leave(self, group));
  // The phone's calls, as messages: a call or a reply is a message to whoever it's with.
  if (legacy && action === '/call') {
    const r = wo.send(self, str(b.to, 200), message);
    return typeof r === 'string' ? answer(r) : answer({ id: r.thread, to: { name: r.to.name, floorName: r.to.floor } });
  }
  // A reply goes to whoever it last talked to; hanging up has nothing left to do.
  if (legacy && action === '/reply') {
    const latest = wo.conversationsOf(self)[0];
    if (!latest) return answer("You haven't talked to anyone yet: send_message (`whatsoffice send <name@floor>`)");
    const other = latest.members[latest.me === 0 ? 1 : 0];
    const r = wo.send(self, `${other.name}@${other.floor}`, message);
    return typeof r === 'string' ? answer(r) : answer({ id: r.thread, to: r.to.name });
  }
  if (legacy && action === '/hangup') return answer({ id: str(b.call, 32) || 'done' });
  return send(res, 404, { error: 'Not found' });
}
