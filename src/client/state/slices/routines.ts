import type { RoutineView } from '../../../shared/protocol';
import type { Slice } from '../store';

declare module '../store' {
  interface Store {
    /**
     * The ⏰ routines on the floor you're on (see server/routines/), once a worker's ⚙️ settings asked
     * for them (`routines.get`), kept up to date while you're on the floor; null until then. `tz` is the office's.
     */
    routines: { floor: string; items: RoutineView[]; tz: string } | null;
  }
  interface Topics {
    routines: true;
  }
}

export const routines: Slice = {
  init(s) {
    s.routines = null;
  },
  on: {
    routines(s, m) {
      // One sent as you left the floor isn't this floor's.
      if (m.floor !== s.floor) return;
      s.routines = { floor: m.floor, items: m.items, tz: m.tz };
      return ['routines'];
    },
  },
  enter(s) {
    s.routines = null;
    return ['routines'];
  },
};
