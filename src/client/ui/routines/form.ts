// ⏰ Making or changing a routine (see section.ts): its name, what to tell the worker, and when (every
// day at a time, on the days picked; every N hours; or once a week), in a time zone that starts as this
// browser's. Saved as `routine.save`; the office checks it again (shared/routines.ts).
import type { Net } from '../../net';
import type { RoutineSchedule, RoutineView, WorkerInfo } from '../../../shared/protocol';
import { MAX_ROUTINE_NAME, MAX_ROUTINE_PROMPT, MAX_HOURS, MIN_HOURS, readRoutineInput } from '../../../shared/routines';
import { h, openModal } from '../dom';
import { L } from '../../i18n';
import { browserTz, weekOrder } from './words';

type Kind = RoutineSchedule['kind'];

/** Every time zone this browser knows, for the time zone box's suggestions. */
function zones(): string[] {
  try {
    return (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? [];
  } catch {
    return [];
  }
}

export function openRoutineForm(net: Net, w: WorkerInfo, was?: RoutineView) {
  const R = L.routines;
  const s = was?.schedule;
  const name = h('input', { type: 'text', maxlength: MAX_ROUTINE_NAME, value: was?.name ?? '', placeholder: R.namePh, autocomplete: 'off', 'aria-label': R.name }) as HTMLInputElement;
  const prompt = h('textarea', { rows: 5, maxlength: MAX_ROUTINE_PROMPT, placeholder: R.promptPh, 'aria-label': R.prompt }) as HTMLTextAreaElement;
  prompt.value = was?.prompt ?? '';

  // When: three kinds, each with its own fields under it.
  let kind: Kind = s?.kind ?? 'daily';
  const kinds: Record<Kind, HTMLButtonElement> = {
    daily: h('button.btn.rt-kind', { type: 'button', 'aria-pressed': 'false' }, R.daily),
    every: h('button.btn.rt-kind', { type: 'button', 'aria-pressed': 'false' }, R.every),
    weekly: h('button.btn.rt-kind', { type: 'button', 'aria-pressed': 'false' }, R.weekly),
  };
  const time = h('input.rt-time', { type: 'time', value: s && s.kind !== 'every' ? s.time : '09:00', required: true, 'aria-label': R.time }) as HTMLInputElement;
  const picked = new Set<number>(s?.kind === 'daily' && s.days ? s.days : [0, 1, 2, 3, 4, 5, 6]);
  const chip = (d: number) => {
    const b = h('button.rt-chip', { type: 'button', 'aria-pressed': String(picked.has(d)), title: R.weekdaysLong[d] }, R.weekdays[d]) as HTMLButtonElement;
    b.addEventListener('click', () => {
      if (picked.has(d)) picked.delete(d);
      else picked.add(d);
      b.setAttribute('aria-pressed', String(picked.has(d)));
    });
    return b;
  };
  const days = h('div.rt-chips', { role: 'group', 'aria-label': R.days }, ...weekOrder().map(chip));
  const hours = h('input.rt-hours', { type: 'number', min: MIN_HOURS, max: MAX_HOURS, step: 1, inputmode: 'numeric', value: s?.kind === 'every' ? s.hours : 6, 'aria-label': R.hours }) as HTMLInputElement;
  let day = s?.kind === 'weekly' ? s.day : 1;
  const dayChips = weekOrder().map((d) => {
    const b = h('button.rt-chip', { type: 'button', 'aria-pressed': String(d === day), title: R.weekdaysLong[d] }, R.weekdays[d]) as HTMLButtonElement;
    b.addEventListener('click', () => {
      day = d;
      for (const [i, c] of dayChips.entries()) c.setAttribute('aria-pressed', String(weekOrder()[i] === day));
    });
    return b;
  });
  const timeRow = h('label.rt-field', {}, h('span', {}, R.time), time);
  const daysRow = h('div.rt-field', {}, h('span', {}, R.days), days);
  const hoursRow = h('label.rt-field', {}, h('span', {}, R.hours), hours);
  const dayRow = h('div.rt-field', {}, h('span', {}, R.day), h('div.rt-chips', { role: 'radiogroup', 'aria-label': R.day }, ...dayChips));
  const list = `rt-zones-${Math.random().toString(36).slice(2, 8)}`;
  const tz = h('input', { type: 'text', value: was?.tz ?? browserTz(), list, autocomplete: 'off', spellcheck: 'false', 'aria-label': R.tz }) as HTMLInputElement;
  const zoneList = h('datalist', { id: list }, ...zones().map((z) => h('option', { value: z })));
  const show = () => {
    for (const [k, b] of Object.entries(kinds)) b.setAttribute('aria-pressed', String(k === kind));
    timeRow.hidden = kind === 'every';
    daysRow.hidden = kind !== 'daily';
    hoursRow.hidden = kind !== 'every';
    dayRow.hidden = kind !== 'weekly';
  };
  for (const [k, b] of Object.entries(kinds) as [Kind, HTMLButtonElement][]) b.addEventListener('click', () => ((kind = k), show()));
  show();

  const error = h('p.rt-error', { role: 'alert', hidden: true });
  const cancel = h('button.btn', { type: 'button' }, R.cancel);
  const save = h('button.btn.primary', { type: 'submit' }, R.save);
  const form = h(
    'form.modal.rt-form',
    { role: 'dialog', 'aria-label': was ? R.editTitle(was.name) : R.newTitle(w.name), style: 'width:min(560px,100%)' },
    h('header', {}, h('h2', {}, was ? R.editTitle(was.name) : R.newTitle(w.name))),
    h(
      'div.body',
      {},
      h('label', {}, R.name, name),
      h('label', {}, R.prompt, prompt),
      h('div.rt-field', {}, h('span', {}, R.when), h('div.rt-kinds', { role: 'radiogroup', 'aria-label': R.when }, kinds.daily, kinds.every, kinds.weekly)),
      timeRow,
      daysRow,
      hoursRow,
      dayRow,
      h('label.rt-field', {}, h('span', {}, R.tz), tz, zoneList),
      error,
    ),
    h('footer', {}, h('span.grow'), cancel, save),
  ) as HTMLFormElement;

  const schedule = (): unknown =>
    kind === 'every'
      ? { kind, hours: Number(hours.value) }
      : kind === 'weekly'
        ? { kind, day, time: time.value }
        : { kind, time: time.value, ...(picked.size < 7 ? { days: [...picked] } : {}) };
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const input = readRoutineInput({ name: name.value, prompt: prompt.value, schedule: schedule(), tz: tz.value.trim() }, browserTz());
    if (typeof input === 'string') {
      error.textContent = R.bad[input];
      error.hidden = false;
      return;
    }
    net.send({ t: 'routine.save', ...(was ? { id: was.id } : {}), workerId: w.id, ...input });
    modal.close();
  });
  const modal = openModal(form, { doing: was ? R.editTitle(was.name) : R.newTitle(w.name) });
  cancel.addEventListener('click', () => modal.close());
  setTimeout(() => (was ? prompt : name).focus(), 30);
}
