// ⚙️ A worker's settings after it's hired: its provider, model and effort (and its ⏰ routines, see
// routines/section.ts). Saving starts it again on them, carrying on its conversation (see server/ws/handlers/configure.ts).
import './worker-config.css';
import { PROVIDER_META } from '../../shared/providers';
import type { Net } from '../net';
import { store } from '../state';
import { h, openModal } from './dom';
import { agentFields, resolvedProvider } from './provider';
import { L } from '../i18n';
import { machineRow } from './machines/toggle';
import { routinesSection } from './routines/section';
import { voicePicker } from './whatsoffice/voicepick';

export function openWorkerConfig(net: Net, workerId: string) {
  const w = store.workers.get(workerId);
  if (!w) return;
  const agent = w.kind === 'agent';
  // Its name: a random one when it was hired, anyone's to change.
  const name = h('input', { type: 'text', maxlength: 24, value: w.name, 'aria-label': L.configure.name, autocomplete: 'off', spellcheck: 'false' }) as HTMLInputElement;
  const nameRow = h('label.worker-name', {}, h('span', {}, L.configure.name), name);
  const was = { provider: w.provider ?? resolvedProvider(store.project?.defaultProvider, store.project), model: w.model, effort: w.effort };
  const fields = agentFields(store.project, `configure-${workerId}`, was);
  const note = h('p.setting-note', {}, L.configure.note);
  // 🖥️ A computer of its own, for whoever may give one (see machines/toggle.ts).
  const machine = machineRow(w);
  // ⏰ Its routines: prompts on a schedule (see routines/section.ts).
  const routines = routinesSection(net, w);
  // 🎙️ Its voice, for its voice messages to people (see whatsoffice/voicepick.ts).
  const voice = voicePicker(w);
  const close = h('button.btn.close', { type: 'button', 'aria-label': L.common.close }, '✕');
  const cancel = h('button.btn', { type: 'button' }, L.hints.cancel);
  const save = h('button.btn.primary', { type: 'submit' }, L.configure.save);
  const form = h(
    'form.modal.worker-config',
    { role: 'dialog', 'aria-label': L.configure.title(w.name), style: 'width:min(520px,100%)' },
    h('header', {}, h('h2', {}, `⚙️ ${L.configure.title(w.name)}`), close),
    h('div.body', {}, nameRow, ...(agent ? [fields.element, note] : []), machine?.element ?? null, voice?.element ?? null, routines.element),
    h('footer', {}, h('span.grow'), cancel, save),
  ) as HTMLFormElement;
  // Another provider can't carry on the conversation: say so before it's saved.
  const sync = () => (note.textContent = fields.value() !== was.provider ? L.configure.newProvider : PROVIDER_META[fields.value()].switchesModel ? L.configure.note : L.configure.newSession);
  sync();
  fields.element.addEventListener('change', sync);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (agent && !fields.valid()) return;
    const newName = name.value.trim();
    net.send({ t: 'worker.configure', workerId, ...(newName && newName !== w.name ? { name: newName } : {}), ...(agent ? { provider: fields.value(), model: fields.model(), effort: fields.effort() } : {}) });
    modal.close();
    // After: when it's busy, it asks whether now or once it's done.
    machine?.apply(net);
    voice?.apply();
  });
  const modal = openModal(form, { doing: L.configure.doing(w.name), onClose: () => (routines.dispose(), voice?.dispose()) });
  close.addEventListener('click', () => modal.close());
  setTimeout(() => (name.focus(), name.select()), 30);
  cancel.addEventListener('click', () => modal.close());
}
