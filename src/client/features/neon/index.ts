/**
 * The Neon HQ look, one of the building's themes (⚙️ → Holiday theme → ⚡ Neon HQ, see shared/theme.ts):
 * it dresses the office, not the people (no costumes: see decorTheme). It's built the first time it's
 * picked, and while it's up, each frame, once the sky has set the light (core/loop.ts's env tick), it fades
 * in or out where it belongs: on the office floors, not up on the roof or on another map.
 */
import './ui.css';
import type * as THREE from 'three';
import type { Ctx } from '../../core/context';
import { noOutline } from '../../core/outline';
import { store } from '../../state';
import { Neon } from './world';

export interface NeonDeps {
  /** The scene's lights (see core/scene.ts), which the sky has just set (see core/loop.ts updateSky). */
  lights: { sun: THREE.DirectionalLight; hemi: THREE.HemisphereLight; ambient: THREE.AmbientLight };
}

export function installNeon(ctx: Ctx, deps: NeonDeps) {
  let neon: Neon | null = null;
  let grade: HTMLElement | null = null;
  let lit = false;
  let graded = false;
  const picked = () => store.theme.active === 'neon';

  // Built the first time it's picked; its lights join the scene while it's picked, and leave once it's
  // faded out (see Neon.lights).
  const follow = () => {
    if (!picked()) return;
    if (!neon) {
      neon = new Neon();
      noOutline(neon.group);
      ctx.scene.add(neon.group);
      grade = document.createElement('div');
      grade.id = 'neon-grade';
      grade.setAttribute('aria-hidden', 'true');
      // Right over the 3D view, so the HUD and the windows after it in the page stay on top.
      ctx.canvas.after(grade);
    }
    if (!lit) ctx.scene.add(...neon.lights);
    lit = true;
  };
  store.on('theme', follow);
  follow();

  ctx.ticks.add('env', ({ t }) => {
    if (!neon || !lit) return;
    const on = Neon.shown(picked(), ctx.upTop(), ctx.inOffice());
    neon.update(t, on, { ...deps.lights, scene: ctx.scene });
    if (on !== graded) grade?.classList.toggle('on', (graded = on));
    if (!picked() && neon.fade === 0) {
      ctx.scene.remove(...neon.lights);
      lit = false;
    }
  });
}
