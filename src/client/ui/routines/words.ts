// ⏰ A routine in words, for the ⏰ Routines section and its form: its schedule ("Every day at 09:00",
// "Mon, Wed, Fri at 08:30 (America/Sao_Paulo)"), when it runs next and how its last run went, each time
// in this browser's own clock.
import type { RoutineSchedule, RoutineView } from '../../../shared/protocol';
import { L, locale } from '../../i18n';

/** This browser's time zone, what a routine made here runs by. */
export const browserTz = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
};

/** The days of the week in the order this language's calendar starts (Monday first, as in Brazil and Korea; Sunday in English). */
export const weekOrder = (): number[] => (locale === 'en' ? [0, 1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5, 6, 0]);

/** The schedule, in words; the time zone said too when it isn't this browser's. */
export function scheduleWords(s: RoutineSchedule, tz: string): string {
  const R = L.routines;
  const text =
    s.kind === 'every'
      ? R.everyHours(s.hours)
      : s.kind === 'weekly'
        ? R.weeklyAt(R.weekdaysLong[s.day], s.time)
        : s.days?.length
          ? R.daysAt(
              weekOrder()
                .filter((d) => s.days!.includes(d))
                .map((d) => R.weekdays[d])
                .join(', '),
              s.time,
            )
          : R.dailyAt(s.time);
  return s.kind !== 'every' && tz !== browserTz() ? `${text} (${tz})` : text;
}

const fmt = () => new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** A moment, in this browser's clock. */
export const when = (t: number): string => fmt().format(new Date(t));

/** How its last run went, or that it hasn't run. */
export function lastWords(r: RoutineView): string {
  const R = L.routines;
  const run = r.lastRun;
  if (!run) return R.neverRan;
  const how = run.outcome === 'ok' ? R.ok : run.outcome === 'error' ? R.error(run.detail ?? '') : R.why[run.why ?? 'missed'];
  return R.last(when(run.at), how);
}
