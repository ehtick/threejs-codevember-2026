import test from 'node:test';
import assert from 'node:assert/strict';
import { arcSegments, tolerance, EYE } from '../detail.js';
import { buildCathedral } from '../cathedral.js';

test('detail falls with height and never passes the count used up close', () => {
  assert.equal(tolerance(EYE), tolerance(EYE + .5));
  assert.ok(tolerance(30) > 20 * tolerance(EYE));
  for (const y of [0, 2, 14, 30, 42]) {
    const n = arcSegments(.4, Math.PI * 2, y, 24, 6);
    assert.ok(n >= 6 && n <= 24);
    // The chords' sag stays within the tolerance unless held at the minimum.
    const sag = .4 * (1 - Math.cos(Math.PI / n));
    assert.ok(n === 6 || n === 24 || sag <= tolerance(y), `y ${y}: ${n} segments sag ${sag}`);
  }
  assert.ok(arcSegments(.4, Math.PI * 2, 30, 24) < arcSegments(.4, Math.PI * 2, 2, 24));
});

test('the building stays within its triangle budget', () => {
  const { stone } = buildCathedral();
  const triangles = stone.reduce((sum, g) => sum + g.index.count / 3, 0);
  assert.ok(triangles < 850000, `${triangles} triangles`);
});
