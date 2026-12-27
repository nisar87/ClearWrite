import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isKnownTerm, isLikelyName } from './vocabulary.js';

test('technical words and their ordinary endings are known', () => {
  for (const word of ['webhook', 'Webhooks', 'refactored', 'nginx', 'backend’s']) assert.ok(isKnownTerm(word), word);
  for (const word of ['recieve', 'webhoook', 'tomorow']) assert.ok(!isKnownTerm(word), word);
});

test('an unknown capitalised word is a name unless a common word is a small slip away', () => {
  const commonness = (word) => ({ receive: 9e7, tomorrow: 2e7, usual: 1e7 })[word] || 0;
  assert.equal(isLikelyName('Recieve', ['receive', 'relieve'], commonness), false);
  assert.equal(isLikelyName('Tomorow', ['tomorrow'], commonness), false);
  assert.equal(isLikelyName('Yusuf', ['usual'], commonness), true);
  assert.equal(isLikelyName('Zyntrix', [], commonness), true);
  assert.equal(isLikelyName('recieve', [], commonness), false, 'lower-case words are not names');
});
