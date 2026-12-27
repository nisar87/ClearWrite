import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyEdits, composeEdits } from './edit-compose.js';

const edit = (text, before, after, from = 0) => { const start = text.indexOf(before, from); return { start, end: start + before.length, text: after }; };

test('two stages of edits become one list with the same result', () => {
  const text = 'I recieve teh file yesterday and it were good.';
  const first = [edit(text, 'recieve', 'receive'), edit(text, 'teh', 'the')];
  const middle = applyEdits(text, first);
  const second = [edit(middle, 'receive', 'received'), edit(middle, 'were', 'was')];
  const composed = composeEdits(text, first, second);
  assert.equal(applyEdits(text, composed), applyEdits(middle, second));
  assert.deepEqual(composed.map((item) => [text.slice(item.start, item.end), item.text]), [['recieve', 'received'], ['teh', 'the'], ['were', 'was']]);
  assert.deepEqual(composed.map((item) => [item.first.length, item.second.length]), [[1, 1], [1, 0], [0, 1]]);
});

test('a later stage that undoes an earlier edit leaves nothing', () => {
  const text = 'an apple';
  assert.deepEqual(composeEdits(text, [{ start: 0, end: 2, text: 'a' }], [{ start: 0, end: 1, text: 'an' }]), []);
});

test('random edits always compose to the same text', () => {
  let seed = 11;
  const random = (limit) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % limit; };
  const edits = (text) => {
    const result = [];
    for (let at = random(4); at < text.length; at += 1 + random(6)) {
      const end = Math.min(text.length, at + random(3));
      result.push({ start: at, end, text: 'XYZ'.slice(0, end === at ? 1 + random(3) : random(4)) });
      at = end;
    }
    return result;
  };
  for (let round = 0; round < 500; round += 1) {
    const text = 'abcdefghijklmnopqrst'.slice(0, 5 + random(15));
    const first = edits(text);
    const middle = applyEdits(text, first);
    const second = edits(middle);
    assert.equal(applyEdits(text, composeEdits(text, first, second)), applyEdits(middle, second));
  }
});
