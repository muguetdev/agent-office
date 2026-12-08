import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { Neon, neonLight } from '../src/client/features/neon/world.js';
import { THEME_PICKS, activeTheme, decorTheme, isThemePick } from '../src/shared/theme.js';

/** Lights and a fog set the way world/sky.ts sets them each frame. */
function lights() {
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog('#bfe3ff', 20, 160);
  scene.background = new THREE.Color('#bfe3ff');
  const sun = new THREE.DirectionalLight('#fff1d6', 2.2);
  const hemi = new THREE.HemisphereLight('#fff5e6', '#c9a27a', 1.5);
  const ambient = new THREE.AmbientLight('#ffffff', 0.5);
  return { scene, sun, hemi, ambient };
}

test('Neon HQ is a pick, never the calendar’s, and dresses nobody up', () => {
  assert.deepEqual(THEME_PICKS, ['auto', 'halloween', 'christmas', 'hari-raya', 'neon', 'off']);
  assert.ok(isThemePick('neon'));
  assert.equal(activeTheme('neon', Date.UTC(2026, 9, 5), 0), 'neon');
  assert.equal(activeTheme('auto', Date.UTC(2026, 9, 5), 0), 'halloween');
  assert.equal(activeTheme('auto', Date.UTC(2026, 10, 5), 0), null);
  assert.equal(decorTheme('neon'), null);
  assert.equal(decorTheme('halloween'), 'halloween');
  assert.equal(decorTheme(null), null);
});

test('the neon dusk: none at fade 0, violet light, a dimmer sun and a purple haze at 1', () => {
  const off = lights();
  neonLight(0, off);
  assert.equal(off.hemi.color.getHexString(), new THREE.Color('#fff5e6').getHexString());
  assert.equal(off.sun.intensity, 2.2);
  assert.equal((off.scene.fog as THREE.Fog).color.getHexString(), new THREE.Color('#bfe3ff').getHexString());
  const on = lights();
  neonLight(1, on);
  assert.notEqual(on.hemi.color.getHexString(), new THREE.Color('#fff5e6').getHexString());
  assert.ok(on.sun.intensity < 1.5, `sun dimmed, got ${on.sun.intensity}`);
  assert.notEqual((on.scene.fog as THREE.Fog).color.getHexString(), new THREE.Color('#bfe3ff').getHexString());
});

test('the look shows only where it belongs, and fades in and out', () => {
  assert.equal(Neon.shown(true, false, true), true);
  assert.equal(Neon.shown(false, false, true), false, 'not picked');
  assert.equal(Neon.shown(true, true, true), false, 'not up on the roof');
  assert.equal(Neon.shown(true, false, false), false, 'not on another map');
  const neon = new Neon(false); // no canvas in node: no signs
  assert.equal(neon.group.visible, false);
  const l = lights();
  neon.update(0, true, l);
  assert.equal(neon.group.visible, true);
  assert.ok(neon.fade > 0 && neon.fade < 1, 'it fades in');
  for (let i = 0; i < 100; i++) neon.update(i / 60, true, lights());
  assert.equal(neon.fade, 1);
  assert.ok(neon.lights.every((x) => x.intensity > 0));
  neon.update(2, false, lights());
  assert.equal(neon.group.visible, false, 'the strips go at once');
  for (let i = 0; i < 100; i++) neon.update(3, false, lights());
  assert.equal(neon.fade, 0);
  assert.ok(neon.lights.every((x) => x.intensity === 0));
});
