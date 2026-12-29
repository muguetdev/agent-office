// Wire protocol between browser and server. Every WebSocket frame is one JSON object.
//
// Each part of the office keeps its state types and its messages in ./protocol/<domain>.ts; this
// file puts them back together, so everything is still imported from here, and makes the two
// unions every frame is one of.

import type { AccountsClientMsg, AccountsServerMsg, SignInsClientMsg, TeamClientMsg } from './protocol/accounts.js';
import type { ChangesClientMsg, ChangesServerMsg } from './protocol/changes.js';
import type { CodeClientMsg, CodeServerMsg } from './protocol/code.js';
import type { DiscussionClientMsg } from './protocol/discussions.js';
import type { FloorClientMsg, FloorServerMsg, PlanClientMsg } from './protocol/floors.js';
import type { MachinesClientMsg, MachinesServerMsg } from './protocol/machines.js';
import type { RoutinesClientMsg, RoutinesServerMsg } from './protocol/routines.js';
import type { GitHubClientMsg, GitHubServerMsg } from './protocol/github.js';
import type { MeetingClientMsg, MeetingServerMsg } from './protocol/meetings.js';
import type { PresenceClientMsg, PresenceServerMsg } from './protocol/presence.js';
import type { QueueClientMsg, QueueServerMsg } from './protocol/queue.js';
import type { RooftopClientMsg, RooftopServerMsg } from './protocol/rooftop.js';
import type { ServersClientMsg, ServersServerMsg } from './protocol/servers.js';
import type { SettingsClientMsg, SettingsServerMsg } from './protocol/settings.js';
import type { BallClientMsg, CabinetClientMsg, CarClientMsg, DecorClientMsg, DogClientMsg, JukeboxClientMsg, ToysServerMsg, WhiteboardClientMsg } from './protocol/toys.js';
import type { TranscriptClientMsg, TranscriptServerMsg } from './protocol/transcript.js';
import type { UsageClientMsg, UsageServerMsg } from './protocol/usage.js';
import type { VisitorsServerMsg } from './protocol/visitors.js';
import type { WhipClientMsg, WhipServerMsg } from './protocol/whip.js';
import type { WorkerClientMsg, WorkerServerMsg } from './protocol/workers.js';

export * from './protocol/accounts.js';
export * from './protocol/agents.js';
export * from './protocol/changes.js';
export * from './protocol/code.js';
export * from './protocol/discussions.js';
export * from './protocol/floors.js';
export * from './protocol/github.js';
export * from './protocol/machines.js';
export * from './protocol/whatsoffice.js';
export * from './protocol/meetings.js';
export * from './protocol/presence.js';
export * from './protocol/queue.js';
export * from './protocol/rooftop.js';
export * from './protocol/routines.js';
export * from './protocol/servers.js';
export * from './protocol/settings.js';
export * from './protocol/toys.js';
export * from './protocol/transcript.js';
export * from './protocol/usage.js';
export * from './protocol/visitors.js';
export * from './protocol/whip.js';
export * from './protocol/workers.js';

export type ClientMsg =
  | PresenceClientMsg
  | RooftopClientMsg
  | WorkerClientMsg
  | TranscriptClientMsg
  | GitHubClientMsg
  | QueueClientMsg
  | MeetingClientMsg
  | FloorClientMsg
  | PlanClientMsg
  | ChangesClientMsg
  | TeamClientMsg
  | AccountsClientMsg
  | SignInsClientMsg
  | SettingsClientMsg
  | UsageClientMsg
  | DecorClientMsg
  | JukeboxClientMsg
  | CabinetClientMsg
  | WhiteboardClientMsg
  | BallClientMsg
  | CarClientMsg
  | DogClientMsg
  | ServersClientMsg
  | DiscussionClientMsg
  | WhipClientMsg
  | MachinesClientMsg
  | RoutinesClientMsg
  | CodeClientMsg;

export type ServerMsg =
  | PresenceServerMsg
  | RooftopServerMsg
  | WorkerServerMsg
  | TranscriptServerMsg
  | GitHubServerMsg
  | QueueServerMsg
  | MeetingServerMsg
  | FloorServerMsg
  | ChangesServerMsg
  | AccountsServerMsg
  | SettingsServerMsg
  | UsageServerMsg
  | ToysServerMsg
  | ServersServerMsg
  | WhipServerMsg
  | MachinesServerMsg
  | RoutinesServerMsg
  | CodeServerMsg
  | VisitorsServerMsg;
