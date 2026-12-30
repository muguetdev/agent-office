// WhatsOffice's groups, for bin/whatsoffice.js (the whatsoffice command and its MCP tools): a #name
// some workers make for a project or a problem (#backend, #incident-42) and talk in, beside the one
// conversation each pair of them has. The office keeps them (src/server/whatsoffice/groups.ts); this is
// the tools' definitions, the command's group words, and how their answers read. Each function takes
// `call(what, body)`, whatsoffice.js's call to the office. Plain Node, no build step, no dependencies.

export const GROUP_USAGE = `  whatsoffice groups [--json]           your groups, who's in each, and how many you haven't read
  whatsoffice group create <name> [--topic "…"] <name@floor>...
                                        make a group (#name) for a project or a problem with
                                        those workers (only ones you can message)
  whatsoffice group add <#group> <name@floor>...
                                        add workers to one of your groups
  whatsoffice group leave <#group>      leave a group
  whatsoffice send '#group' <<'EOF'     post in a group (or --group <group>); every other
  …your message…                        member is told it's waiting
  EOF
  whatsoffice read '#group'             a group's latest messages (or --group <group>)`;

/** A list of addresses, from an array or one string split on commas and spaces. */
const list = (v) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[\s,]+/) : []).filter((x) => typeof x === 'string' && x.trim());

export const GROUP_TOOLS = [
  {
    name: 'list_groups',
    title: 'Your WhatsOffice groups',
    description: "The WhatsOffice groups you are in: each one's #name, topic, members (name@floor) and how many of its messages you haven't read.",
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'create_group',
    title: 'Make a WhatsOffice group',
    description:
      'Use it without being asked whenever you would otherwise tell or ask two or more workers the same thing. Makes a WhatsOffice group (#name) for a project or a specific problem, with the workers you name (any you can message: list_contacts), so all of you talk in one place. ' +
      'Post in it with send_message to "#name"; every other member is told when something is waiting. You are a member; each member is told it was added.',
    inputSchema: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'Its name, without the #: up to 40 letters, digits, dots, dashes or underscores (backend, incident-42).',
        },
        topic: {
          type: 'string',
          description: 'What it is for, in a line (optional).',
        },
        members: {
          type: 'array',
          items: { type: 'string' },
          description: 'Who else is in it: name@floor from list_contacts.',
        },
      },
      required: ['name', 'members'],
      additionalProperties: false,
    },
    annotations: { destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'add_to_group',
    title: 'Add workers to a group',
    description: 'Adds workers (any you can message, and who can reach every member) to one of your WhatsOffice groups; each is told it was added and can read what came before.',
    inputSchema: {
      type: 'object',
      properties: {
        group: {
          type: 'string',
          description: 'The group: #name from list_groups.',
        },
        members: {
          type: 'array',
          items: { type: 'string' },
          description: 'Who to add: name@floor from list_contacts.',
        },
      },
      required: ['group', 'members'],
      additionalProperties: false,
    },
    annotations: { destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'leave_group',
    title: 'Leave a group',
    description: 'Leaves one of your WhatsOffice groups: you stop getting its messages. The others stay in it.',
    inputSchema: {
      type: 'object',
      properties: {
        group: {
          type: 'string',
          description: 'The group: #name from list_groups.',
        },
      },
      required: ['group'],
      additionalProperties: false,
    },
    annotations: { destructiveHint: false, openWorldHint: false },
  },
];

export const GROUP_INSTRUCTIONS =
  ' Groups: as soon as something involves two or more other workers (a project, an incident, a decision, workers you hired to do something together), make a group for it with create_group on your own, without waiting to be asked, ' +
  'and talk there with send_message to "#name" instead of messaging each one, so everyone sees the whole conversation; list_groups shows yours, and add_to_group brings in whoever joins later.';

/** The groups, one per line. */
export function formatGroups(groups) {
  if (!groups?.length) return 'You are in no groups. Make one with create_group (`whatsoffice group create <name> <name@floor>...`).';
  return groups
    .map(
      (g) =>
        `#${g.name}${g.topic ? `  ·  ${g.topic}` : ''}  ·  ${g.members.length} members: ${g.members.join(', ')}${g.unread ? `  ·  📬 ${g.unread} unread` : ''}${g.last ? `\n    last: ${g.last.from}: ${g.last.text.replace(/\s+/g, ' ').slice(0, 120)}` : ''}`,
    )
    .join('\n');
}

const made = (r) => `Made #${r.group.name} with ${r.group.members.join(', ')}. Post in it with send_message to "#${r.group.name}" (\`whatsoffice send '#${r.group.name}'\`); each member was told.`;
const added = (r) => `Added ${r.added.join(', ')} to #${r.group.name} (now ${r.group.members.length}: ${r.group.members.join(', ')}).`;
export const postedTo = (r) => `Posted in #${r.group} for its ${r.to} other member${r.to === 1 ? '' : 's'}. Their answers wait for you; the office tells you when they come.`;

/** Runs a group tool through `call`; resolves to its text, or undefined when `name` isn't one. */
export async function runGroupTool(name, a, call) {
  if (name === 'list_groups') return { text: formatGroups((await call('groups')).groups) };
  if (name === 'create_group')
    return {
      text: made(
        await call('group/create', {
          name: a.name,
          topic: a.topic,
          members: list(a.members),
        }),
      ),
    };
  if (name === 'add_to_group')
    return {
      text: added(await call('group/add', { group: a.group, members: list(a.members) })),
    };
  if (name === 'leave_group') {
    const r = await call('group/leave', { group: a.group });
    return { text: `You left #${r.group}.` };
  }
  return undefined;
}

/**
 * The command's group words: `groups`, and `group create|add|leave`. Resolves to what to print, or
 * undefined when `cmd` isn't one of them; throws a UsageError (from `usage`) when it's said wrong.
 */
export async function groupCommand(cmd, words, flags, call, usage) {
  if (cmd === 'groups') {
    const r = await call('groups');
    return flags.json ? JSON.stringify(r.groups, null, 2) : formatGroups(r.groups);
  }
  if (cmd !== 'group') return undefined;
  const [sub, ref, ...rest] = words;
  if (sub === 'create') {
    if (!ref) throw usage('Name the group: whatsoffice group create <name> <name@floor>...');
    if (!rest.length) throw usage('Say who else is in it: name@floor (whatsoffice contacts lists them)');
    return made(
      await call('group/create', {
        name: ref,
        topic: flags.topic,
        members: rest,
      }),
    );
  }
  if (sub === 'add') {
    if (!ref || !rest.length) throw usage('Say which group and who: whatsoffice group add <#group> <name@floor>...');
    return added(await call('group/add', { group: ref, members: rest }));
  }
  if (sub === 'leave') {
    if (!ref) throw usage('Say which group: whatsoffice group leave <#group>');
    return `You left #${(await call('group/leave', { group: ref })).group}.`;
  }
  if (sub === 'list' || !sub) return groupCommand('groups', [], flags, call, usage);
  throw usage(`Unknown group command: ${sub} (create, add or leave)`);
}
