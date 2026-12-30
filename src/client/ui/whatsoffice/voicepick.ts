// 🎙️ Voz in a worker's ⚙️ settings (worker-config.ts): which of the office's ElevenLabs voices it
// speaks its voice messages to people with (see server/voice/), with ▶ to hear a voice's sample, or
// a note on how to turn text-to-speech on when the office has none. It asks the office as it opens,
// and saving the settings saves the voice too, when it changed. Not for guests, and not for a shell.
import './voice.css';
import type { WorkerInfo } from '../../../shared/protocol';
import { store } from '../../state';
import { h, toast } from '../dom';
import { L } from '../../i18n';

interface Voices {
  enabled: boolean;
  voices: { id: string; name: string; about?: string; preview?: true }[];
  picked?: string;
  default?: string;
  /** Who picked it: a person here, or the worker itself. */
  by?: string;
}

/** The 🎙️ Voz row for worker `w`, or null when it has none to pick; `apply` saves a change; `dispose` once its window closes. */
export function voicePicker(w: WorkerInfo): { element: HTMLElement; apply(): void; dispose(): void } | null {
  if (w.kind !== 'agent' || store.me.guest || !store.floor) return null;
  const floor = store.floor;
  const t = L.whatsoffice;
  const select = h('select.wo-voice-select', { 'aria-label': t.voiceTitle, disabled: true }, h('option', { value: '' }, t.voiceLoading)) as HTMLSelectElement;
  const listen = h('button.btn', { type: 'button', disabled: true }, t.voiceListen) as HTMLButtonElement;
  const note = h('p.setting-note', {}, t.voiceNote);
  const element = h('section.wo-voice-pick', { 'aria-label': t.voiceTitle }, h('h3', {}, t.voiceTitle), h('div.wo-voice-pick-row', {}, select, listen), note);
  let was = '';
  let sample: HTMLAudioElement | undefined;
  const stop = () => {
    sample?.pause();
    sample = undefined;
    listen.textContent = t.voiceListen;
  };

  void (async () => {
    let r: Voices | undefined;
    try {
      const res = await fetch(`/api/voice/voices?${new URLSearchParams({ floor, worker: w.id })}`, { credentials: 'same-origin', cache: 'no-store' });
      r = res.ok ? ((await res.json()) as Voices) : undefined;
    } catch {
      r = undefined;
    }
    if (!r || !r.enabled) {
      select.replaceChildren(h('option', { value: '' }, t.voiceDefault('')));
      note.textContent = r ? t.voiceOff : t.voiceNone;
      return;
    }
    if (!r.voices.length) {
      select.replaceChildren(h('option', { value: '' }, t.voiceDefault('')));
      note.textContent = t.voiceNone;
      return;
    }
    const def = r.voices.find((v) => v.id === r.default);
    select.replaceChildren(
      h('option', { value: '' }, t.voiceDefault(def?.name ?? '')),
      ...r.voices.map((v) => h('option', { value: v.id, title: v.about ?? '' }, v.about ? `${v.name} · ${v.about}` : v.name)),
    );
    was = r.voices.some((v) => v.id === r.picked) ? (r.picked ?? '') : '';
    select.value = was;
    note.textContent = !was ? t.voiceWorkerChooses : r.by === 'worker' ? t.voiceByWorker(w.name) : t.voiceNote;
    select.disabled = false;
    listen.disabled = false;
    const sync = () => {
      const id = select.value || r.default || '';
      listen.disabled = !r.voices.find((v) => v.id === id)?.preview;
    };
    sync();
    select.addEventListener('change', () => (stop(), sync()));
    listen.addEventListener('click', () => {
      if (sample) return stop();
      const id = select.value || r.default || '';
      sample = new Audio(`/api/voice/preview?${new URLSearchParams({ floor, voice: id })}`);
      sample.addEventListener('ended', stop);
      listen.textContent = t.voiceStop;
      void sample.play().catch(() => (stop(), toast(t.voicePreviewFailed, 'warn')));
    });
  })();

  return {
    element,
    dispose: stop,
    apply() {
      stop();
      if (select.disabled || select.value === was) return;
      void fetch('/api/voice/pick', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ floor, worker: w.id, voice: select.value }) })
        .then((r) => (r.ok ? undefined : toast(t.voiceSaveFailed, 'warn')))
        .catch(() => toast(t.voiceSaveFailed, 'warn'));
    },
  };
}
