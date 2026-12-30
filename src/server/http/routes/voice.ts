// 🎙️ The workers' voice messages (see voice/), for people: a voice message's sound in your own inbox
// (GET /api/voice/inbox?id=&voice=) or in a worker's 💬 WhatsOffice tab (GET
// /api/voice/worker?floor=&worker=&thread=&voice=), each on the same terms as its conversation; and a
// worker's voice in its ⚙️: the account's voices and the one it has (GET /api/voice/voices?floor=&worker=),
// one's sample (GET /api/voice/preview?floor=&voice=) and picking one (POST /api/voice/pick { floor,
// worker, voice }), for whoever may go to its floor. Signed in and not a guest (the router), never
// with the API key in anything sent.
import type { Route } from '../router.js';
import { str } from '../../office/input.js';
import { floorFor, whoOf } from '../../office/access.js';
import { readBody, sameOrigin, send } from '../util.js';
import { floorParam } from './files.js';
import { personOf, whatsOfficeOf } from '../../whatsoffice/index.js';
import { voiceOf } from '../../voice/index.js';
import { sendAudio } from '../../voice/audio.js';

export const voiceRoutes = {
  voice: {
    prefix: '/api/voice/',
    auth: 'session',
    async handle(ctx, { req, res, url, path: p, session }) {
      if (session.guest) return send(res, 403, { error: 'Forbidden' });
      const q = (k: string) => str(url.searchParams.get(k), 64);
      const v = voiceOf(ctx);
      if (req.method === 'GET' && p === '/api/voice/inbox') {
        const person = personOf(ctx, session);
        const clip = person && whatsOfficeOf(ctx).people.personVoice(person, q('id'), q('voice'));
        const bytes = clip && v.clips.read(clip);
        if (!clip || !bytes) return send(res, 404, { error: 'No such voice message' });
        return sendAudio(req, res, bytes, clip.id!);
      }
      if (req.method === 'GET' && p === '/api/voice/worker') {
        const floor = floorParam(ctx, url, session);
        const worker = q('worker');
        if (!floor || !floor.workers.get(worker)) return send(res, 404, { error: 'No such worker' });
        const want = q('voice');
        const clip = want ? whatsOfficeOf(ctx).messagesOf({ floor: floor.id, id: worker }, q('thread'))?.messages.find((m) => m.voice?.id === want)?.voice : undefined;
        const bytes = clip && v.clips.read(clip);
        if (!clip || !bytes) return send(res, 404, { error: 'No such voice message' });
        return sendAudio(req, res, bytes, clip.id!);
      }
      if (req.method === 'GET' && p === '/api/voice/voices') {
        const floor = floorParam(ctx, url, session);
        const worker = q('worker');
        if (!floor || !floor.workers.get(worker)) return send(res, 404, { error: 'No such worker' });
        if (!v.tts.enabled) return send(res, 200, { enabled: false, voices: [] });
        const voices = (await v.tts.voices()).map(({ id, name, about, preview }) => ({ id, name, ...(about ? { about } : {}), ...(preview ? { preview: true } : {}) }));
        const def = await v.tts.voiceFor(undefined);
        return send(res, 200, { enabled: true, voices, picked: v.picked(floor.id, worker) ?? '', by: v.pickedBy(floor.id, worker) ?? '', default: def ?? '', left: v.left() });
      }
      if (req.method === 'GET' && p === '/api/voice/preview') {
        if (!floorParam(ctx, url, session)) return send(res, 404, { error: 'Not found' });
        const bytes = await v.tts.preview(q('voice'));
        if (!bytes) return send(res, 404, { error: 'No sample' });
        return sendAudio(req, res, bytes, 'preview', 'private, max-age=3600');
      }
      if (req.method === 'POST' && p === '/api/voice/pick') {
        if (!sameOrigin(req, ctx.cfg)) return send(res, 403, { error: 'Forbidden' });
        let b: { floor?: unknown; worker?: unknown; voice?: unknown };
        try {
          b = JSON.parse(await readBody(req, 4096)) ?? {};
        } catch {
          return send(res, 400, { error: 'bad' });
        }
        const floor = floorFor(ctx, session, str(b.floor, 64));
        const worker = str(b.worker, 32);
        if (!floor || !floor.workers.get(worker) || whoOf(session).guest) return send(res, 404, { error: 'No such worker' });
        const voice = str(b.voice, 64);
        if (voice && !(await v.tts.voices()).some((x) => x.id === voice)) return send(res, 400, { error: 'No such voice' });
        v.pick(floor.id, worker, voice);
        return send(res, 200, { ok: true, picked: voice });
      }
      return send(res, 404, { error: 'Not found' });
    },
  },
} satisfies Record<string, Route>;
