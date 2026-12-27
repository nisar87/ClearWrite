import test from 'node:test';
import assert from 'node:assert/strict';
import { badgePlacement, cardPlacement, listPlacement } from './inline-popups.js';

const area = { x: 0, y: 0, width: 1920, height: 1040 };

test('the widget sits inside the bottom-right corner of a multi-line field', () => {
  assert.deepEqual(badgePlacement({ x: 100, y: 100, width: 600, height: 300 }, area, 30), { x: 664, y: 364, width: 30, height: 30 });
});

test('the widget sits beside a single-line field and stays on screen', () => {
  assert.deepEqual(badgePlacement({ x: 100, y: 100, width: 400, height: 28 }, area, 30), { x: 504, y: 99, width: 30, height: 30 });
  assert.equal(badgePlacement({ x: 1600, y: 10, width: 320, height: 28 }, area, 30).x, 1890);
});

test('the card opens below the word, or above it near the bottom of the screen', () => {
  assert.deepEqual(cardPlacement([200, 300, 60, 18], area, 300, 150), { x: 200, y: 324, width: 300, height: 150 });
  assert.equal(cardPlacement([200, 1000, 60, 18], area, 300, 150).y, 844);
  assert.equal(cardPlacement([1800, 300, 60, 18], area, 300, 150).x, 1620);
});

const badge = (x, y) => ({ x, y, width: 30, height: 30 });

test('the list opens above the widget, right-aligned to it', () => {
  assert.deepEqual(listPlacement(badge(1000, 700), area, 360, 440), { x: 670, y: 256, width: 360, height: 440 });
});

test('the list opens below the widget when there is no room above', () => {
  assert.deepEqual(listPlacement(badge(1000, 100), area, 360, 440), { x: 670, y: 134, width: 360, height: 440 });
});

test('the list stays inside the work area at every edge', () => {
  const small = { x: 0, y: 40, width: 800, height: 500 };
  for (const x of [-20, 0, 385, 770, 900]) {
    for (const y of [0, 40, 200, 300, 510, 700]) {
      const place = listPlacement(badge(x, y), small, 360, 440);
      assert.ok(place.x >= 0 && place.x + place.width <= 800, `x ${x},${y}: ${JSON.stringify(place)}`);
      assert.ok(place.y >= 40 && place.y + place.height <= 540, `y ${x},${y}: ${JSON.stringify(place)}`);
    }
  }
  assert.deepEqual(listPlacement(badge(300, 200), { x: 0, y: 0, width: 320, height: 400 }, 360, 440), { x: 0, y: 0, width: 320, height: 400 });
});

test('the list works on a monitor left of and above the main one', () => {
  const left = { x: -1920, y: -200, width: 1920, height: 1040 };
  assert.deepEqual(listPlacement(badge(-100, 600), left, 360, 440), { x: -430, y: 156, width: 360, height: 440 });
  assert.deepEqual(listPlacement(badge(-1910, -150), left, 360, 440), { x: -1920, y: -116, width: 360, height: 440 });
});
