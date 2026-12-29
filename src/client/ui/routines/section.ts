// ⏰ Routines in a worker's ⚙️ settings (worker-config.ts): its routines, each with its schedule in
// words, when it runs next and how its last run went, and ⚡ Run now, ✏️ Edit, ⏸ Pause / ▶ Resume and
// 🗑 Delete; ＋ to add one (form.ts). Routines whose worker has gone show here too, with a warning, so
// they can be pointed at this worker or deleted. It asks the office for the floor's routines as it
// opens (the 3D office and the 2D view alike) and follows them while it's open.
import './routines.css';
import type { Net } from '../../net';
import type { RoutineView, WorkerInfo } from '../../../shared/protocol';
import { store } from '../../state';
import { h } from '../dom';
import { confirmDialog } from '../prompt';
import { L } from '../../i18n';
import { openRoutineForm } from './form';
import { lastWords, scheduleWords, when } from './words';

/** The ⏰ Routines section for worker `w`; `dispose` once its window closes. */
export function routinesSection(net: Net, w: WorkerInfo): { element: HTMLElement; dispose(): void } {
  const R = L.routines;
  const may = !store.me.guest;
  const list = h('div.rt-list');
  const add = h('button.btn.rt-add', { type: 'button' }, R.add);
  add.addEventListener('click', () => openRoutineForm(net, w));
  const element = h('section.rt-section', { 'aria-label': R.title }, h('h3', {}, R.title), h('p.setting-note', {}, may ? R.note : R.guest), list, may ? add : null);

  const button = (label: string, run: () => void, cls = '') => {
    const b = h(`button.btn.rt-btn${cls}`, { type: 'button' }, label);
    b.addEventListener('click', run);
    return b;
  };
  const card = (r: RoutineView) =>
    h(
      'div.rt-card',
      { class: r.enabled ? '' : 'off', 'data-id': r.id },
      h('div.rt-head', {}, h('strong', {}, r.name), h('span.rt-when', {}, scheduleWords(r.schedule, r.tz))),
      r.missing ? h('p.rt-warn', {}, R.missing(r.workerName)) : null,
      h('div.rt-meta', {}, r.enabled && r.nextRun ? R.next(when(r.nextRun)) : R.paused),
      h('div.rt-meta', {}, lastWords(r)),
      r.pendingSince ? h('div.rt-meta', {}, R.waitingNow) : null,
      h('div.rt-meta.rt-by', {}, R.by(r.createdBy)),
      may
        ? h(
            'div.rt-actions',
            {},
            button(R.runNow, () => net.send({ t: 'routine.run', id: r.id })),
            button(R.edit, () => openRoutineForm(net, w, r)),
            button(r.enabled ? R.pause : R.resume, () => net.send({ t: 'routine.set', id: r.id, enabled: !r.enabled })),
            button(R.remove, () => confirmDialog(R.removeQ(r.name), R.removeBody, R.remove, () => net.send({ t: 'routine.remove', id: r.id })), '.danger'),
          )
        : null,
    );
  const render = () => {
    const items = (store.routines?.items ?? []).filter((r) => r.workerId === w.id || r.missing);
    list.replaceChildren(...(items.length ? items.map(card) : [h('p.rt-none', {}, store.routines ? R.none : '…')]));
  };
  render();
  const off = store.on('routines', render);
  net.send({ t: 'routines.get' });
  return { element, dispose: off };
}
