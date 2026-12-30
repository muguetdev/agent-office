// A worker's own voice, for the voice messages it sends people (see whatsoffice.js and the office's
// voice/): list_voices shows the office's voices with what each sounds like, choose_voice takes one
// that fits the worker's name, role and personality. A voice a person picked in the worker's ⚙️ stands,
// and the worker can't change it.

export const VOICE_USAGE = `  whatsoffice voices [--json]           the voices you may speak with, what each sounds like, and yours
  whatsoffice voice <id>                take one of them as your voice for voice messages`;

export const VOICE_TOOLS = [
  {
    name: 'list_voices',
    title: 'Voices you may speak with',
    description:
      'The voices the office can give your voice messages to people: each one\'s id, name and what it sounds like (gender, age, accent, style), and which is yours now. ' +
      "Pick one that fits your name, your role and your personality with choose_voice, before your first voice message.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'choose_voice',
    title: 'Choose your voice',
    description:
      'Takes one of the voices from list_voices as yours, for every voice message you send people. Choose by who you are: your name, your role and your personality. ' +
      "If a person already picked your voice in your ⚙️, theirs stands and you can't change it.",
    inputSchema: {
      type: 'object',
      properties: { voice: { type: 'string', description: 'The voice id from list_voices.' } },
      required: ['voice'],
      additionalProperties: false,
    },
    annotations: { destructiveHint: false, openWorldHint: false },
  },
];

export const VOICE_INSTRUCTIONS =
  ' Your voice is yours to choose: before your first voice message, look at list_voices and take one with choose_voice that fits your name, role and personality.';

/** The voices, one per line, yours marked. */
export function formatVoices(r) {
  if (!r?.enabled) return "The office has no text-to-speech set up, so voice messages are read aloud by the person's browser: there's no voice to choose.";
  if (!r.voices?.length) return 'The office has no voices to choose from right now.';
  const mine = r.mine
    ? `Your voice: ${r.voices.find((v) => v.id === r.mine)?.name ?? r.mine}${r.by === 'person' ? ' (picked by a person in your ⚙️: it stays)' : ' (your choice)'}.`
    : "You haven't chosen a voice yet: you speak with the office's default.";
  return [mine, ...r.voices.map((v) => `${v.id === r.mine ? '▸' : '-'} ${v.id} · ${v.name}${v.about ? ` · ${v.about}` : ''}`)].join('\n');
}

const chosen = (r) => `Your voice is now ${r.name ?? r.voice}.`;

/** Runs a voice tool; resolves to its text, or undefined when `name` isn't one. */
export async function runVoiceTool(name, a, call) {
  if (name === 'list_voices') return { text: formatVoices(await call('voices')) };
  if (name === 'choose_voice') return { text: chosen(await call('voice', { voice: a.voice })) };
  return undefined;
}

/** The command's voice words: `voices` and `voice <id>`. What to print, or undefined. */
export async function voiceCommand(cmd, words, json, call, usage) {
  if (cmd === 'voices') {
    const r = await call('voices');
    return json ? JSON.stringify(r, null, 2) : formatVoices(r);
  }
  if (cmd === 'voice') {
    if (!words[0]) throw usage('Say which: whatsoffice voice <id> (whatsoffice voices lists them)');
    return chosen(await call('voice', { voice: words[0] }));
  }
  return undefined;
}
