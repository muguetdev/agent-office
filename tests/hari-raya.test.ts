import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { dressRayaWorker, rayaCloth, rayaStyle } from '../src/client/world/hari-raya/outfits.js';
import { activeTheme, decorTheme, isThemePick } from '../src/shared/theme.js';
import type { WorkerRig } from '../src/client/world/character/rig.js';

test('Hari Raya is a holiday picked by hand, never by the calendar', () => {
  assert.ok(isThemePick('hari-raya'));
  assert.equal(activeTheme('hari-raya', Date.UTC(2026, 5, 1), 0), 'hari-raya');
  for (let month = 0; month < 12; month++) assert.notEqual(activeTheme('auto', Date.UTC(2026, month, 15), 0), 'hari-raya');
  assert.equal(decorTheme('hari-raya'), 'hari-raya', 'everyone dresses up for it');
});

test('what someone wears for Hari Raya goes by their shirt, the same for everyone, # or not', () => {
  for (const color of ['#4aa3ff', '#ff8a5b', '#9bc53d', '#c3423f']) {
    assert.deepEqual(rayaStyle(color), rayaStyle(color.slice(1).toUpperCase()));
    assert.equal(rayaCloth(color), rayaStyle(color).cloth);
  }
  const looks = new Set(['#4aa3ff', '#ff8a5b', '#9bc53d', '#c3423f', '#b388eb', '#72ddf7'].map((c) => JSON.stringify(rayaStyle(c))));
  assert.ok(looks.size > 1, 'not everyone in the same clothes');
});

test('a worker dressed for Hari Raya wears its clothes, and a songkok with baju Melayu', () => {
  const body = new THREE.Group();
  const rig = { body, armL: new THREE.Group(), armR: new THREE.Group() } as unknown as WorkerRig;
  const melayu = ['#4aa3ff', '#ff8a5b', '#9bc53d', '#c3423f', '#b388eb'].find((c) => !rayaStyle(c).kurung)!;
  const worn: THREE.Object3D[] = [];
  dressRayaWorker(rig, melayu, (parent, o) => (parent.add(o), worn.push(o)));
  assert.ok(worn.length >= 5);
  assert.ok(body.children.some((o) => (o as THREE.Mesh).geometry instanceof THREE.CylinderGeometry && o.position.y > 0.9), 'a songkok on its head');
});
