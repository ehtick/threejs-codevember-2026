import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCathedral } from '../cathedral.js';
import { MeshBuilder } from '../geometry.js';

const square = [[0, 0], [1, 0], [1, 1], [0, 1]];

test('every vertex of the building carries an exterior flag', () => {
  const parts = buildCathedral();
  for (const geometry of [...parts.stone, parts.floor, parts.planks, parts.panels, parts.glass]) {
    assert.equal(geometry.userData.exterior.length, geometry.attributes.position.count);
  }
  const outside = parts.stone.reduce((sum, geometry) => sum + geometry.userData.exterior.reduce((a, b) => a + b, 0), 0);
  assert.ok(outside > 0, 'the outer faces of the walls are exterior');
});

test('a slab marks only the parts it is told are exterior', () => {
  const b = new MeshBuilder();
  b.slab(square, [], [0, 1, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1], .2, ['front']);
  const g = b.geometry(), normal = g.attributes.normal, flags = g.userData.exterior;
  for (let i = 0; i < normal.count; i++) assert.equal(flags[i], normal.getZ(i) > .5 ? 1 : 0);
});

test('whatever stands on the floor has an exterior underside, and only there', () => {
  const b = new MeshBuilder();
  b.prism(square, 0, 1);
  b.box(2, 0, 0, 3, .45, 1);
  b.slab(square, [], [4, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1], .45);
  b.box(6, .5, 0, 7, 1, 1);
  const g = b.geometry(), position = g.attributes.position, normal = g.attributes.normal, flags = g.userData.exterior;
  for (let i = 0; i < normal.count; i++) assert.equal(flags[i], normal.getY(i) < -.5 && position.getY(i) < .01 ? 1 : 0);
  assert.ok(flags.some((flag, i) => flag && position.getX(i) >= 4), 'the slab lying on the floor');
});

test('everything built inside outside() is exterior, and nothing after it', () => {
  const b = new MeshBuilder();
  b.outside(() => b.slab(square, [], [0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1], .2));
  const inside = b.count;
  b.box(0, 1, 0, 1, 2, 1);
  const flags = b.geometry().userData.exterior;
  assert.ok(flags.subarray(0, inside).every(flag => flag === 1));
  assert.ok(flags.subarray(inside).every(flag => flag === 0));
});
