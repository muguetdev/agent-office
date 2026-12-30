// Every HTTP route the office answers, in the order they're tried: a new route goes where it has to
// come in that order (see http/router.ts). The public ones are tried first, then the sign-in check,
// then the rest; the last one answers every path left with the client bundle, or a 404.
import type { Route } from '../router.js';
import { agentRoutes } from './agents.js';
import { authRoutes } from './auth.js';
import { codeRoutes } from './code.js';
import { codeReviewRoutes } from './code-review.js';
import { dbviewRoutes } from './dbview.js';
import { whatsOfficeRoutes } from './whatsoffice.js';
import { inboxRoutes } from './inbox.js';
import { voiceRoutes } from './voice.js';
import { serverFileRoutes } from './serverfile.js';
import { fileRoutes } from './files.js';
import { githubRoutes } from './github.js';
import { machineRoutes } from './machines.js';
import { pageRoutes } from './pages.js';
import { pushRoutes } from './push.js';
import { searchRoutes } from './search.js';
import { serviceRoutes } from './services.js';
import { youtubeRoutes } from './youtube.js';

export const routes: readonly Route[] = [
  // Anyone.
  authRoutes.login,
  authRoutes.loginOptions,
  authRoutes.join,
  authRoutes.claimable,
  authRoutes.claim,
  authRoutes.link,
  authRoutes.logout,
  authRoutes.bar,
  pageRoutes.health,
  pageRoutes.assets,
  pageRoutes.login,
  pageRoutes.bar,
  pageRoutes.claim,
  pageRoutes.join,
  pageRoutes.favicon,
  pageRoutes.manifest,
  pageRoutes.serviceWorker,
  pageRoutes.icons,
  // Signed in.
  authRoutes.whoami,
  agentRoutes.models,
  fileRoutes.image,
  fileRoutes.whiteboardFile,
  fileRoutes.termDrop,
  fileRoutes.changedFile,
  fileRoutes.docs,
  codeRoutes.code,
  codeReviewRoutes.review,
  searchRoutes.search,
  youtubeRoutes.search,
  youtubeRoutes.videos,
  serviceRoutes.forwards,
  githubRoutes.github,
  machineRoutes.desktop,
  dbviewRoutes.read,
  whatsOfficeRoutes.read,
  inboxRoutes.inbox,
  voiceRoutes.voice,
  serverFileRoutes.get,
  pushRoutes.key,
  pushRoutes.change,
  pageRoutes.office,
  pageRoutes.lite,
  pageRoutes.bundle,
];
