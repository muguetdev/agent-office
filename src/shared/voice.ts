// Voice messages' text (see server/voice/): a worker writes what it says with ElevenLabs v3's audio
// tags in it ([laughs], [whispers], [pause]), which shape how it's spoken but aren't words. Both sides
// take them out to show or read the text plainly: the push's body, and the browser that reads it
// aloud when the office has no text-to-speech.

/** An audio tag: a short [word or two] in square brackets. */
const TAG = /\[[^\][\n]{1,40}\]/g;

/** `text` without its audio tags, its spaces tidied. */
export const stripVoiceTags = (text: string): string =>
  text
    .replace(TAG, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/ ([,.!?;:])/g, '$1')
    .trim();

/** `text` in pieces: plain words, and the audio tags (`tag`), for a transcript that shows them apart. */
export function voiceParts(text: string): { text: string; tag?: true }[] {
  const out: { text: string; tag?: true }[] = [];
  let at = 0;
  for (const m of text.matchAll(TAG)) {
    if (m.index > at) out.push({ text: text.slice(at, m.index) });
    out.push({ text: m[0], tag: true });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}
