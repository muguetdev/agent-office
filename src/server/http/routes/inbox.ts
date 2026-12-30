// A person's 💬 WhatsOffice inbox (see whatsoffice/people.ts, and the client's features/inbox/): their
// conversations with workers (GET /api/inbox), the workers they may write to (/api/inbox/workers), one
// conversation, which marks it read (/api/inbox/thread?id=, or ?floor=&worker= for a worker they
// haven't talked to yet), a picture in one (/api/inbox/image?id=&image=), and writing (POST
// /api/inbox/send: { id or floor and worker, text, image?: base64 }). Signed in and not a guest (the
// router), as a person (an account, or the shared password while it works), and only with workers on
// floors that person may go to.
import type { Route } from '../router.js';
import { str } from '../../office/input.js';
import { readBody, sameOrigin, send } from '../util.js';
import { personOf, whatsOfficeOf, woImagesOf } from '../../whatsoffice/index.js';
import { imageHeaders, MAX_IMAGE_BYTES } from '../../whatsoffice/images.js';
import { MAX_TEXT } from '../../whatsoffice/store.js';
import type { WoImage } from '../../../shared/protocol.js';

const ref = (q: { id?: unknown; floor?: unknown; worker?: unknown }) => ({ id: str(q.id, 16) || undefined, floor: str(q.floor, 64) || undefined, worker: str(q.worker, 32) || undefined });

export const inboxRoutes = {
  inbox: {
    prefix: '/api/inbox',
    auth: 'session',
    async handle(ctx, { req, res, url, path: p, session }) {
      const person = personOf(ctx, session);
      if (!person) return send(res, 403, { error: 'Not a person in the office' });
      const people = whatsOfficeOf(ctx).people;
      const q = Object.fromEntries(url.searchParams);
      if (req.method === 'GET') {
        if (p === '/api/inbox') return send(res, 200, { me: { name: person.name }, conversations: people.conversationsOfPerson(person), unread: people.personUnread(person) });
        if (p === '/api/inbox/workers') return send(res, 200, { workers: people.workersForPerson(person) });
        if (p === '/api/inbox/thread') {
          const r = people.personThread(person, ref(q));
          return r ? send(res, 200, r) : send(res, 404, { error: 'nobody' });
        }
        if (p === '/api/inbox/image') {
          const img = people.personImage(person, str(q.id, 16), str(q.image, 64));
          const bytes = img && woImagesOf(ctx).read(img);
          if (!img || !bytes) return send(res, 404, { error: 'No such image' });
          res.writeHead(200, imageHeaders(img));
          return void res.end(bytes);
        }
      }
      if (req.method === 'POST' && p === '/api/inbox/send') {
        if (!sameOrigin(req, ctx.cfg)) return send(res, 403, { error: 'Forbidden' });
        let b: { id?: unknown; floor?: unknown; worker?: unknown; text?: unknown; image?: unknown };
        try {
          b = JSON.parse(await readBody(req, MAX_TEXT * 4 + Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 4096)) ?? {};
        } catch {
          return send(res, 400, { error: 'bad' });
        }
        // Who it's for first, so nothing's kept for a message that can't go.
        const target = people.personThread(person, ref(b), false);
        if (!target) return send(res, 404, { error: 'nobody' });
        let image: WoImage | undefined;
        if (typeof b.image === 'string' && b.image) {
          const kept = woImagesOf(ctx).save(target.worker.floor, `person:${person.key}`, Buffer.from(b.image, 'base64'));
          if (typeof kept === 'string') return send(res, 400, { error: 'image', detail: kept });
          image = kept;
        }
        const r = people.personSend(person, ref(b), typeof b.text === 'string' ? b.text : '', MAX_TEXT, image);
        return typeof r === 'string' ? send(res, r === 'nobody' ? 404 : 400, { error: r }) : send(res, 200, r);
      }
      return send(res, 404, { error: 'Not found' });
    },
  },
} satisfies Record<string, Route>;
