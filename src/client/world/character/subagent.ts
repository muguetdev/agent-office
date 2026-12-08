// A visitor's subagents (see features/visitors): small helpers standing round it while they run,
// each with what it's on over its head. Built like the Worker (a bean with a light), smaller and
// without the headset, so one never passes for a worker. Every figure shares the same geometry, so
// a crowd of them costs draw calls and a card each, and nothing more.
import * as THREE from 'three';
import type { VisitorSubagent } from '../../../shared/protocol';
import { L } from '../../i18n';
import { cardSprite, disposeSprite, mesh, textSprite, toon, toonUnique } from '../toon';

const COLORS = ['#ffadad', '#ffd6a5', '#fdffb6', '#caffbf', '#9bf6ff', '#a0c4ff', '#bdb2ff', '#ffc6ff'];

/** A colour of its own, picked from its id, so the same one keeps its colour. */
export function subagentColor(id: string): string {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) | 0;
  return COLORS[Math.abs(h) % COLORS.length];
}

/** Made once, the first time a subagent shows, and shared by all of them. */
let parts: { bean: THREE.BufferGeometry; eye: THREE.BufferGeometry; pupil: THREE.BufferGeometry; arm: THREE.BufferGeometry; leg: THREE.BufferGeometry; stalk: THREE.BufferGeometry; bulb: THREE.BufferGeometry; white: THREE.Material; ink: THREE.Material; light: THREE.Material } | undefined;
function shared() {
  if (!parts) {
    const light = toon('#ffd166');
    light.emissive = new THREE.Color('#ffd166').multiplyScalar(0.7);
    parts = {
      bean: new THREE.CapsuleGeometry(0.28, 0.3, 6, 12),
      eye: new THREE.SphereGeometry(0.09, 10, 8),
      pupil: new THREE.SphereGeometry(0.045, 8, 6),
      arm: new THREE.CapsuleGeometry(0.055, 0.16, 3, 6),
      leg: new THREE.CapsuleGeometry(0.06, 0.1, 3, 6),
      stalk: new THREE.CylinderGeometry(0.015, 0.015, 0.14, 5),
      bulb: new THREE.SphereGeometry(0.06, 8, 6),
      white: toon('#ffffff'),
      ink: toon('#1d1d1d'),
      light,
    };
  }
  return parts;
}

/** What a subagent's chip says it is. */
export function subagentKind(s: Pick<VisitorSubagent, 'type' | 'phase'>): string {
  if (s.type === 'workflow-subagent') return `🔀 ${s.phase ?? L.visitors.workflow}`.toUpperCase();
  if (s.type === 'Explore') return L.visitors.explore;
  if (s.type === 'Plan') return L.visitors.plan;
  if (s.type === 'general-purpose') return L.visitors.agent;
  return `🤖 ${s.type}`.toUpperCase();
}

export class SubagentFigure {
  readonly root = new THREE.Group();
  private body = new THREE.Group();
  private skin: THREE.Material;
  private tag: THREE.Sprite | null = null;
  private tagKey = '';
  private arms: THREE.Object3D[] = [];
  private eyes: THREE.Mesh[] = [];
  private phase = Math.random() * Math.PI * 2;
  private popT = 0;
  private blinkAt = 1 + Math.random() * 3;

  constructor(color: string) {
    const p = shared();
    const skin = (this.skin = toonUnique(color));
    this.root.add(this.body);
    // No shadows of their own: a crowd of little ones isn't worth redrawing the sun's shadow for.
    this.body.add(mesh(p.bean, skin, 0, 0.55, 0, false));
    for (const sx of [-1, 1]) {
      const eye = mesh(p.eye, p.white, sx * 0.11, 0.7, 0.23, false);
      eye.scale.z = 0.6;
      const pupil = mesh(p.pupil, p.ink, sx * 0.11, 0.7, 0.29, false);
      this.body.add(eye, pupil);
      this.eyes.push(eye, pupil);
      const arm = new THREE.Group();
      arm.position.set(sx * 0.3, 0.55, 0.05);
      arm.add(mesh(p.arm, skin, 0, -0.12, 0, false));
      this.body.add(arm);
      this.arms.push(arm);
      this.body.add(mesh(p.leg, skin, sx * 0.12, 0.2, 0.05, false));
    }
    // A short antenna with a working light: a subagent only exists while it works.
    this.body.add(mesh(p.stalk, p.ink, 0, 1.0, 0, false), mesh(p.bulb, p.light, 0, 1.1, 0, false));
    this.root.scale.setScalar(0.001);
  }

  /** What it's on, on a card over its head: its kind on the chip, what it was asked to do, and its latest tool call. */
  setLabel(kind: string, title: string, doing?: string) {
    const key = `${kind}|${title}|${doing ?? ''}`;
    if (key === this.tagKey) return;
    this.tagKey = key;
    if (this.tag) {
      this.root.remove(this.tag);
      disposeSprite(this.tag);
    }
    this.tag = cardSprite({ chip: { text: kind, bg: '#ffd166', color: '#2b2d42' }, title, body: doing, bg: '#fffaf3', maxWidth: 340 });
    this.tag.position.y = 1.3;
    this.root.add(this.tag);
  }

  /** Pops in, then bobs and waves its arms about as it works. */
  update(dt: number, t: number, size: number) {
    if (this.popT < 1) {
      this.popT = Math.min(1, this.popT + dt * 3);
      this.root.scale.setScalar(Math.max(0.001, size * (1 - Math.pow(1 - this.popT, 3))));
    }
    const p = t * 5 + this.phase;
    this.body.position.y = Math.abs(Math.sin(p)) * 0.06;
    this.body.rotation.z = Math.sin(p * 0.5) * 0.06;
    this.arms[0].rotation.x = -0.6 + Math.sin(p) * 0.5;
    this.arms[1].rotation.x = -0.6 - Math.sin(p) * 0.5;
    this.blinkAt -= dt;
    const shut = this.blinkAt < 0;
    for (const e of this.eyes) e.scale.y = shut ? 0.15 : 1;
    if (this.blinkAt < -0.12) this.blinkAt = 2 + Math.random() * 3;
  }

  dispose() {
    if (this.tag) disposeSprite(this.tag);
    this.skin.dispose();
  }
}

/**
 * Subagents standing together under `parent`, the i-th at `spot(i)` (x, z, and the way it faces),
 * kept in step with a list: new ones pop in, finished ones go, and past what's shown a sign says how
 * many more there are.
 */
export class SubagentCrowd {
  private figures = new Map<string, SubagentFigure>();
  private more: THREE.Sprite | null = null;
  private moreN = 0;

  constructor(
    readonly parent: THREE.Object3D,
    private spot: (i: number) => readonly [x: number, z: number, rotY: number],
    private size: number,
  ) {}

  sync(list: readonly VisitorSubagent[], more: number) {
    const ids = new Set(list.map((s) => s.id));
    for (const [id, f] of this.figures) {
      if (ids.has(id)) continue;
      f.root.removeFromParent();
      f.dispose();
      this.figures.delete(id);
    }
    list.forEach((s, i) => {
      let f = this.figures.get(s.id);
      if (!f) {
        f = new SubagentFigure(subagentColor(s.id));
        this.parent.add(f.root);
        this.figures.set(s.id, f);
      }
      const [x, z, rotY] = this.spot(i);
      f.root.position.set(x, 0, z);
      f.root.rotation.y = rotY;
      f.setLabel(subagentKind(s), s.title ?? s.type, s.activity);
    });
    if (more !== this.moreN) {
      this.moreN = more;
      if (this.more) {
        this.more.removeFromParent();
        disposeSprite(this.more);
        this.more = null;
      }
      if (more > 0) {
        this.more = textSprite(L.visitors.more(more), { bg: '#ffd166', size: 30 });
        const [x, z] = this.spot(list.length);
        this.more.position.set(x, 0.6, z);
        this.parent.add(this.more);
      }
    }
  }

  update(dt: number, t: number) {
    for (const f of this.figures.values()) f.update(dt, t, this.size);
  }

  dispose() {
    this.sync([], 0);
  }
}
