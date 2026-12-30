// A worker's 💬 WhatsOffice tab (see whatsoffice/): its conversations (GET /api/whatsoffice?floor=&worker=)
// and its groups, and one of them (GET /api/whatsoffice/thread?floor=&worker=&id=, or /group for a
// group). Signed in, not a guest (the router), on a floor the session may go to, a worker there; a
// group only when the session may go to every member's floor, and only its messages from floors the
// session may go to. Looking doesn't mark anything read. A message's picture is
// GET /api/whatsoffice/image?floor=&worker=&thread= (or &group=)&image=, on the same terms as its conversation.
import type { Route } from '../router.js';
import { str } from '../../office/input.js';
import { floorParam } from './files.js';
import { send } from '../util.js';
import { whatsOfficeOf, woImagesOf } from '../../whatsoffice/index.js';
import { imageHeaders } from '../../whatsoffice/images.js';
import { mayEnter, whoOf } from '../../office/access.js';

export const whatsOfficeRoutes = {
  read: {
    method: 'GET',
    prefix: '/api/whatsoffice',
    auth: 'session',
    handle(ctx, { res, url, path: p, session }) {
      const floor = floorParam(ctx, url, session);
      const workerId = str(url.searchParams.get('worker'), 32);
      if (!floor || !floor.workers.get(workerId)) return send(res, 404, { error: 'No such worker' });
      const wo = whatsOfficeOf(ctx);
      const me = { floor: floor.id, id: workerId };
      const who = whoOf(session);
      const see = (f: string) => mayEnter(ctx.accounts, who, f);
      if (p === '/api/whatsoffice') return send(res, 200, { conversations: wo.conversationsOf(me), groups: wo.groups.ofPeople(me, see) });
      if (p === '/api/whatsoffice/group') {
        const r = wo.groups.threadOf(me, str(url.searchParams.get('id'), 16), see);
        return r ? send(res, 200, r) : send(res, 404, { error: 'No such group' });
      }
      if (p === '/api/whatsoffice/image') {
        const want = str(url.searchParams.get('image'), 64);
        const group = str(url.searchParams.get('group'), 16);
        const messages = group ? wo.groups.threadOf(me, group, see)?.messages : wo.messagesOf(me, str(url.searchParams.get('thread'), 16))?.messages;
        const img = want ? messages?.find((m) => m.image?.id === want)?.image : undefined;
        const bytes = img && woImagesOf(ctx).read(img);
        if (!img || !bytes) return send(res, 404, { error: 'No such image' });
        res.writeHead(200, imageHeaders(img));
        return void res.end(bytes);
      }
      if (p === '/api/whatsoffice/thread') {
        const r = wo.messagesOf(me, str(url.searchParams.get('id'), 16));
        return r ? send(res, 200, r) : send(res, 404, { error: 'No such conversation' });
      }
      return send(res, 404, { error: 'Not found' });
    },
  },
} satisfies Record<string, Route>;
