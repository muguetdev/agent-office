/**
 * Hari Raya Aidilfitri, one of the building's holidays (⚙️ → Holiday theme → 🌙 Hari Raya Aidilfitri,
 * picked by hand: it moves with the Islamic calendar, so the calendar pick doesn't put it up). Everyone's
 * clothes are the characters' own (world/hari-raya/outfits.ts); this hangs the elevator lobby's
 * decorations (world/hari-raya/decorations.ts) in with the other holidays', which come and go with the
 * office as they do (not up on the roof, nor on another map).
 */
import type { Ctx } from '../../core/context';
import { noOutline } from '../../core/outline';
import { decorTheme } from '../../../shared/theme';
import { store } from '../../state';
import type { Holiday } from '../../world/holiday';
import { rayaLobby } from '../../world/hari-raya/decorations';

export function installHariRaya(_ctx: Ctx, deps: { holiday: Holiday }) {
  const lobby = rayaLobby();
  noOutline(lobby);
  deps.holiday.group.add(lobby);
  const dress = () => void (lobby.visible = decorTheme(store.theme.active) === 'hari-raya');
  store.on('theme', dress);
  dress();
}
