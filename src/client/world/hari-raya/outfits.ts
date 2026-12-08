// Hari Raya Aidilfitri clothes (⚙️ → Holiday theme → 🌙 Hari Raya Aidilfitri): baju Melayu with a samping
// round the hips and a songkok on the head, or a baju kurung, in one of four festive colours. Which,
// and in what colour, follows from the shirt colour someone already wears, so everyone looks the same
// to everyone and a worker's outfit stays put.
import * as THREE from 'three';
import type { PersonRig, WorkerRig } from '../character/rig';
import { mesh, toon } from '../toon';

const COLORS = ['#19764d', '#8d3f72', '#246a87', '#934235'] as const;
const GOLD = '#e5bd60';

/** The cloth's colour and whether it's a baju kurung (no songkok) for someone in a `color` shirt. */
export function rayaStyle(color: string): { cloth: string; kurung: boolean } {
  let index = 0;
  for (const ch of color.replace(/^#/, '').toLowerCase()) index += ch.charCodeAt(0);
  return { cloth: COLORS[index % COLORS.length], kurung: index % 2 === 1 };
}

/** The sleeves' colour, for your first-person hands (see world/hands.ts). */
export function rayaCloth(color: string): string {
  return rayaStyle(color).cloth;
}

function songkok(radius: number, height: number, y: number) {
  const cap = mesh(new THREE.CylinderGeometry(radius * 0.89, radius, height, 24), toon('#20202b'), 0, y, 0);
  cap.scale.z = 0.85;
  return cap;
}

/** The samping: a band of songket cloth round the hips, gold at its edges with a ring of gold motifs. */
function samping(radius: number, height: number, y: number) {
  const wrap = new THREE.Group();
  wrap.position.y = y;
  const gold = toon(GOLD);
  wrap.add(mesh(new THREE.CylinderGeometry(radius, radius * 0.93, height, 24), toon('#345247')));
  for (const edge of [-1, 1]) {
    const r = radius * (edge < 0 ? 0.95 : 1.01);
    wrap.add(mesh(new THREE.CylinderGeometry(r, r, 0.02, 24), gold, 0, edge * height * 0.43));
  }
  for (let i = 0; i < 12; i++) {
    const angle = (i * Math.PI) / 6;
    const motif = mesh(new THREE.BoxGeometry(0.026, 0.026, 0.008), gold, Math.sin(angle) * radius * 0.98, 0, Math.cos(angle) * radius * 0.98, false);
    motif.rotation.set(0, angle, Math.PI / 4);
    wrap.add(motif);
  }
  return wrap;
}

type Wear = (parent: THREE.Object3D, piece: THREE.Object3D) => void;

/** Dresses a Person (you, and everyone else) for Hari Raya, hanging each piece on with `wear`. */
export function dressRayaPerson(rig: PersonRig, color: string, wear: Wear) {
  const { cloth, kurung } = rayaStyle(color);
  const fabric = toon(cloth);
  const gold = toon(GOLD);
  wear(rig.torso, mesh(new THREE.CapsuleGeometry(0.273, 0.28, 6, 16), fabric));
  for (const arm of [rig.armL, rig.armR]) wear(arm, mesh(new THREE.CapsuleGeometry(0.09, 0.24, 4, 12), fabric, 0, -0.16));
  if (kurung) {
    wear(rig.torso, mesh(new THREE.CylinderGeometry(0.256, 0.299, 0.53, 24), fabric, 0, -0.23));
    wear(rig.torso, mesh(new THREE.CylinderGeometry(0.299, 0.305, 0.03, 24), gold, 0, -0.49));
    wear(rig.torso, mesh(new THREE.SphereGeometry(0.035, 10, 8), gold, 0, 0.13, 0.259));
  } else {
    wear(rig.head, songkok(0.246, 0.16, 0.3));
    wear(rig.torso, samping(0.292, 0.23, -0.26));
    for (const y of [0.08, 0.14, 0.2]) wear(rig.torso, mesh(new THREE.SphereGeometry(0.018, 8, 6), gold, 0, y, 0.266 - (y > 0.15 ? 0.01 : 0)));
    for (const leg of [rig.legL, rig.legR]) wear(leg, mesh(new THREE.CapsuleGeometry(0.106, 0.22, 4, 12), fabric, 0, -0.16));
  }
}

/** Dresses a little Worker at its desk for Hari Raya. */
export function dressRayaWorker(rig: WorkerRig, color: string, wear: Wear) {
  const { cloth, kurung } = rayaStyle(color);
  const fabric = toon(cloth);
  const gold = toon(GOLD);
  for (const arm of [rig.armL, rig.armR]) wear(arm, mesh(new THREE.CapsuleGeometry(0.064, 0.16, 4, 12), fabric, 0, -0.12));
  const profile = kurung
    ? [[0.247, 0.235], [0.267, 0.29], [0.289, 0.4], [0.294, 0.55], [0.285, 0.593]]
    : [[0.248, 0.27], [0.278, 0.35], [0.293, 0.43], [0.294, 0.55], [0.285, 0.593]];
  wear(rig.body, mesh(new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), 24), fabric));
  if (kurung) {
    wear(rig.body, mesh(new THREE.CylinderGeometry(0.259, 0.25, 0.022, 24), gold, 0, 0.25));
    wear(rig.body, mesh(new THREE.SphereGeometry(0.025, 9, 7), gold, 0, 0.54, 0.295));
  } else {
    wear(rig.body, songkok(0.191, 0.12, 0.954));
    wear(rig.body, samping(0.301, 0.12, 0.355));
    for (const y of [0.49, 0.545]) wear(rig.body, mesh(new THREE.SphereGeometry(0.014, 8, 6), gold, 0, y, 0.294));
  }
}
