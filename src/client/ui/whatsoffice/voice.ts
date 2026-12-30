// 🎙️ A voice message's bubble (see server/voice/), in your inbox and in a worker's 💬 WhatsOffice tab:
// ▶/⏸, a bar to see and move where it's at, how long it is, and the transcript to show or hide, its
// audio tags ([laughs]) set apart. Its sound is the office's MP3; without one (no text-to-speech in the
// office, or no longer kept) the browser reads the text aloud, its tags left out, in the page's
// language. Only one plays at a time, and stopVoice() stops it.
import './voice.css';
import type { WoVoice } from '../../../shared/protocol';
import { stripVoiceTags, voiceParts } from '../../../shared/voice';
import { h } from '../dom';
import { L, locale } from '../../i18n';

/** About how fast a browser reads aloud, to guess how long a message without a sound is. */
const CHARS_PER_SECOND = 14;
let stopOthers: (() => void) | undefined;

const clock = (s: number) => (Number.isFinite(s) && s >= 0 ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '0:00');

/** Stops the voice message playing, if one is (its window closed, or the conversation changed). */
export function stopVoice() {
  stopOthers?.();
  stopOthers = undefined;
}

/** The transcript: the words, and the tags as small grey asides. */
function transcript(text: string): HTMLElement {
  return h('div.wo-voice-text.hidden', {}, ...voiceParts(text).map((p) => (p.tag ? h('span.wo-voice-tag', {}, p.text) : p.text)));
}

/** A voice message `voice` saying `text`; `src` is where its sound is served, if it has one. */
export function woVoice(voice: WoVoice, text: string, src?: string): HTMLElement {
  const btn = h('button.wo-voice-play', { type: 'button', 'aria-label': L.whatsoffice.play, title: L.whatsoffice.play }, '▶');
  const bar = h('input.wo-voice-bar', { type: 'range', min: 0, max: 1000, value: 0, step: 1, 'aria-label': L.whatsoffice.voiceMsg }) as HTMLInputElement;
  const time = h('span.wo-voice-time', {}, clock((voice.ms ?? (stripVoiceTags(text).length / CHARS_PER_SECOND) * 1000) / 1000));
  const words = transcript(text);
  const toggle = h('button.wo-voice-toggle', { type: 'button', 'aria-expanded': 'false' }, L.whatsoffice.transcript);
  const note = h('span.wo-voice-note.hidden');
  const el = h('div.wo-voice', {}, h('div.wo-voice-row', {}, h('span.wo-voice-mic', { 'aria-hidden': 'true' }, '🎙️'), btn, bar, time), h('div.wo-voice-foot', {}, toggle, note), words);
  toggle.addEventListener('click', () => {
    const open = words.classList.toggle('hidden') === false;
    toggle.textContent = open ? L.whatsoffice.hideTranscript : L.whatsoffice.transcript;
    toggle.setAttribute('aria-expanded', String(open));
  });
  const playing = (on: boolean) => {
    btn.textContent = on ? '⏸' : '▶';
    btn.setAttribute('aria-label', on ? L.whatsoffice.pause : L.whatsoffice.play);
    btn.title = on ? L.whatsoffice.pause : L.whatsoffice.play;
  };
  const say = (why?: string) => {
    note.textContent = why ?? '';
    note.classList.toggle('hidden', !why);
  };

  // The office's sound, while there is one.
  let audio: HTMLAudioElement | undefined;
  const useAudio = () => {
    if (audio || !src) return audio;
    audio = new Audio(src);
    audio.preload = 'metadata';
    audio.addEventListener('loadedmetadata', () => (time.textContent = clock(audio!.duration)));
    audio.addEventListener('timeupdate', () => {
      if (audio!.duration) bar.value = String(Math.round((audio!.currentTime / audio!.duration) * 1000));
      time.textContent = clock(audio!.paused && !audio!.currentTime ? audio!.duration : audio!.currentTime);
    });
    audio.addEventListener('play', () => playing(true));
    audio.addEventListener('pause', () => playing(false));
    audio.addEventListener('ended', () => ((bar.value = '0'), playing(false)));
    // Gone from the office: read it aloud instead, and say so.
    audio.addEventListener('error', () => {
      audio = undefined;
      src = undefined;
      say(L.whatsoffice.voiceGone);
      words.classList.remove('hidden');
    });
    return audio;
  };

  // The browser reading it aloud.
  let speaking = false;
  const spoken = stripVoiceTags(text);
  const speak = () => {
    const synth = window.speechSynthesis;
    if (!synth || !spoken) return void words.classList.remove('hidden');
    synth.cancel();
    const u = new SpeechSynthesisUtterance(spoken);
    u.lang = locale;
    const v = synth.getVoices().find((x) => x.lang.replace('_', '-').toLowerCase() === locale.toLowerCase()) ?? synth.getVoices().find((x) => x.lang.toLowerCase().startsWith(locale.slice(0, 2).toLowerCase()));
    if (v) u.voice = v;
    u.onboundary = (e) => (bar.value = String(Math.round((e.charIndex / spoken.length) * 1000)));
    u.onend = u.onerror = () => {
      speaking = false;
      bar.value = '0';
      playing(false);
    };
    speaking = true;
    playing(true);
    say(L.whatsoffice.readAloud);
    synth.speak(u);
  };

  const stop = () => {
    audio?.pause();
    if (speaking) window.speechSynthesis?.cancel();
  };
  btn.addEventListener('click', () => {
    const a = useAudio();
    if (a ? !a.paused : speaking) return stop();
    if (stopOthers !== stop) stopOthers?.();
    stopOthers = stop;
    if (a) void a.play().catch(() => say(L.whatsoffice.voiceGone));
    else speak();
  });
  bar.addEventListener('input', () => {
    const a = useAudio();
    if (a?.duration) a.currentTime = (Number(bar.value) / 1000) * a.duration;
  });
  if (voice.id === undefined) say(L.whatsoffice.readAloud);
  return el;
}
