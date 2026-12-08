// The Neon HQ look (⚙️ → Holiday theme → ⚡ Neon HQ): magenta and cyan light strips along the ceiling and
// the floor's edge, lasers across the ceiling, hologram signs on the back wall and a dark grid over the
// floor, and a purple dusk painted over the sky's light each frame.
import * as THREE from 'three';
import { FLOOR, WALL_HEIGHT } from '../../../shared/layout';
import { textPlane } from '../../world/toon';

const MAGENTA = '#ff2a6d';
const CYAN = '#05d9e8';
const NEON_HEMI = new THREE.Color('#3a1d6e'); // violet sky light
const NEON_AMBIENT = new THREE.Color('#241238');
const NEON_SUN = new THREE.Color('#c56bff');
const NEON_FOG = new THREE.Color('#2a0f3d'); // purple fog and background

/** The lights the sky sets each frame (see Stage in core/scene.ts). */
export interface NeonLights {
  sun: THREE.DirectionalLight;
  hemi: THREE.HemisphereLight;
  ambient: THREE.AmbientLight;
  scene: THREE.Scene;
}

/**
 * Paints the neon dusk over what the sky just set: 0 leaves it exactly as it was, 1 is full neon. The sky
 * sets all of these again each frame (world/sky.ts), so tinting after it never builds up, and fades out cleanly.
 */
export function neonLight(fade: number, { sun, hemi, ambient, scene }: NeonLights): void {
  if (fade <= 0) return;
  hemi.color.lerp(NEON_HEMI, fade * 0.6);
  ambient.color.lerp(NEON_AMBIENT, fade * 0.5);
  sun.color.lerp(NEON_SUN, fade * 0.6);
  sun.intensity *= 1 - 0.5 * fade;
  hemi.intensity *= 1 - 0.3 * fade;
  ambient.intensity *= 1 - 0.2 * fade;
  if (scene.fog instanceof THREE.Fog) scene.fog.color.lerp(NEON_FOG, fade * 0.75);
  if (scene.background instanceof THREE.Color) scene.background.lerp(NEON_FOG, fade * 0.7);
}

export class Neon {
  /** The strips, grid and signs: shown while it's on (see update), so only in the office and not up on the roof. */
  readonly group = new THREE.Group();
  /**
   * Its two glows. They're only in the scene while the look is picked (see index.ts): a light coming or
   * going has every material's shader made again, so they're not toggled as you go up to the roof.
   */
  readonly lights: THREE.PointLight[];
  /** The strips, whose glow breathes in update(). */
  private readonly pulse: THREE.MeshBasicMaterial[] = [];
  /** How far in it is, 0 to 1: it fades in and out. */
  fade = 0;

  /** `withSigns` false skips the canvas-drawn signs: model tests run without a DOM. */
  constructor(withSigns = true) {
    this.group.visible = false;
    const w = FLOOR.maxX - FLOOR.minX;
    const d = FLOOR.maxZ - FLOOR.minZ;
    const midX = (FLOOR.minX + FLOOR.maxX) / 2;
    const midZ = (FLOOR.minZ + FLOOR.maxZ) / 2;
    for (const y of [WALL_HEIGHT - 0.5, 0.04]) {
      const color = y > 1 ? MAGENTA : CYAN;
      this.strip(w - 1, 0.08, 0.08, color, midX, y, FLOOR.maxZ - 0.3);
      this.strip(w - 1, 0.08, 0.08, color, midX, y, FLOOR.minZ + 0.3);
      this.strip(0.08, 0.08, d - 1, color, FLOOR.maxX - 0.3, y, midZ);
      this.strip(0.08, 0.08, d - 1, color, FLOOR.minX + 0.3, y, midZ);
    }
    // Lasers across the ceiling too, so the hall reads from the elevator doors.
    for (const z of [-6, 0, 6]) this.strip(w - 1, 0.08, 0.08, MAGENTA, midX, WALL_HEIGHT - 0.5, z);

    // A dark grid just over the floor, so it reads wet without a renderer overhaul.
    const grid = new THREE.GridHelper(w, w * 2, MAGENTA, '#3d1660');
    grid.position.set(midX, 0.015, midZ);
    grid.scale.z = d / w;
    for (const m of Array.isArray(grid.material) ? grid.material : [grid.material]) {
      m.transparent = true;
      m.opacity = 0.3;
      m.depthWrite = false;
    }
    this.group.add(grid);

    if (withSigns) {
      // On the far wall above the windows, facing back down the hall so they're read coming in.
      const panel = new THREE.MeshBasicMaterial({ color: '#1b0733', transparent: true, opacity: 0.45, depthWrite: false });
      for (const [text, x] of [['COMPLIANCE', -11], ['AGENTS', -5.5], ['IT', 0]] as const) {
        const z = FLOOR.maxZ - 0.15;
        const sign = textPlane(text, { color: CYAN, size: 120 });
        const { width, height } = sign.geometry.parameters;
        const backing = new THREE.Mesh(new THREE.PlaneGeometry(width + 0.6, height + 0.4), panel);
        backing.position.set(x, 5.4, z);
        sign.position.set(x, 5.4, z - 0.02);
        backing.rotation.y = sign.rotation.y = Math.PI;
        this.group.add(backing, sign);
      }
    }

    // Two unshadowed lights: the glow, not more shadows to draw.
    const pink = new THREE.PointLight(MAGENTA, 0, 30, 2);
    pink.position.set(-9, 5, midZ);
    pink.userData.full = 12;
    const blue = new THREE.PointLight(CYAN, 0, 30, 2);
    blue.position.set(9, 5, midZ);
    blue.userData.full = 8;
    this.lights = [pink, blue];
  }

  /** Whether the look (and its dusk over the view) belongs here: picked, in the office, not on the roof. */
  static shown(picked: boolean, upTop: boolean, inOffice: boolean): boolean {
    return picked && !upTop && inOffice;
  }

  /** A frame: fades toward `on`, tints the lights the sky just set, and lets the strips breathe. */
  update(t: number, on: boolean, lights: NeonLights): void {
    this.fade = on ? Math.min(1, this.fade + 0.02) : Math.max(0, this.fade - 0.02);
    this.group.visible = on;
    neonLight(this.fade, lights);
    for (const l of this.lights) l.intensity = (l.userData.full as number) * this.fade;
    if (this.fade > 0) this.pulse.forEach((m, i) => (m.opacity = 0.65 + 0.3 * Math.sin(t * 2 + i)));
  }

  private strip(w: number, h: number, d: number, color: string, x: number, y: number, z: number): void {
    const m = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false });
    this.pulse.push(m);
    const strip = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
    strip.position.set(x, y, z);
    this.group.add(strip);
  }
}
