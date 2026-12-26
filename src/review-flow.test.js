import test from 'node:test';
import assert from 'node:assert/strict';
import { composeText } from './finding-edits.js';
import { carryFindings, isSafe, keepDecisions, mergeEarlier, safeFindings, surroundings, withoutUnfinishedWord } from './review-flow.js';

const find = (text, word, fix, extra = {}) => {
  const start = [...text.slice(0, text.indexOf(word))].length;
  const end = start + [...word].length;
  return { original: word, start, end, edits: [{ start, end, text: fix }], suggestions: [fix], choice: 0, confidence: 'high', kind: 'Spelling', ...extra };
};

test('fixes before and after an edit stay, at their new positions', () => {
  const before = '😀 Teh plan is good and the adress is new';
  const findings = [find(before, 'Teh', 'The'), find(before, 'adress', 'address')];
  const after = before.replace('good', 'very good');
  const carried = carryFindings(before, findings, after);
  assert.equal(carried.length, 2);
  assert.equal(composeText(after, carried), '😀 The plan is very good and the address is new');
});

test('a fix is dropped when its own word changes or grows, and kept when a space follows it', () => {
  const before = 'I saw teh';
  const findings = [find(before, 'teh', 'the')];
  assert.equal(carryFindings(before, findings, 'I saw tehy').length, 0);
  assert.equal(carryFindings(before, findings, 'I saw the').length, 0);
  assert.equal(carryFindings(before, findings, 'I saw teh ').length, 1);
  assert.equal(carryFindings('teh end', [find('teh end', 'teh', 'the')], 'xteh end').length, 0);
  assert.equal(carryFindings('teh end', [find('teh end', 'teh', 'the')], 'x teh end')[0].start, 2);
});

test('the word still being typed is not flagged, a finished one is', () => {
  const text = 'Teh meeting is sched';
  const findings = [find(text, 'Teh', 'The'), find(text, 'sched', 'shed')];
  const open = withoutUnfinishedWord(text, findings);
  assert.deepEqual(open.findings.map((finding) => finding.original), ['Teh']);
  assert.equal(open.withheld, 1);
  assert.equal(withoutUnfinishedWord(`${text} `, findings).withheld, 0);
  assert.equal(withoutUnfinishedWord(`${text}.`, findings).withheld, 0);
});

test('dismissed and chosen fixes survive a fuller result for the same text', () => {
  const text = 'Teh adress';
  const early = [{ ...find(text, 'Teh', 'The'), ignored: true, choice: -1 }, { ...find(text, 'adress', 'address'), userChoice: true }];
  const full = [find(text, 'Teh', 'The'), { ...find(text, 'adress', 'dress'), edits: [{ start: 4, end: 10, text: 'dress' }, { start: 4, end: 10, text: 'address' }], choice: 0 }];
  const merged = keepDecisions(early, full);
  assert.equal(merged[0].ignored, true);
  assert.equal(merged[1].choice, 1);
});

test('Fix all takes confident fixes and explicit choices only', () => {
  const text = 'Teh cat its here to';
  const findings = [find(text, 'Teh', 'The'), find(text, 'its', "it's", { confidence: 'review' }), { ...find(text, 'to', 'too'), confidence: 'review', userChoice: true }, { ...find(text, 'cat', 'bat'), ignored: true }];
  assert.deepEqual(findings.map(isSafe), [true, false, true, false]);
  assert.equal(composeText(text, safeFindings(findings)), 'The cat its here too');
});

test('surroundings are one line and cut at whole words', () => {
  const text = 'A fairly long opening sentence comes\nbefore teh word and quite a lot of text comes after it';
  const { lead, tail } = surroundings(text, find(text, 'teh', 'the'), 20);
  assert.equal(lead, '…comes before ');
  assert.equal(tail, ' word and quite a…');
});

test('a grammar fix is not trusted once the words around it changed', () => {
  const before = 'I has a cat. She walk home.';
  const findings = [find(before, 'has', 'have', { kind: 'Grammar' }), find(before, 'walk', 'walks', { kind: 'Grammar' })];
  assert.deepEqual(carryFindings(before, findings, 'He has a cat. She walk home.').map((finding) => finding.original), ['walk']);
  const far = 'I think that she walk home';
  const [kept] = carryFindings(far, [find(far, 'walk', 'walks', { kind: 'Grammar' })], 'We think that she walk home');
  assert.equal(kept.confidence, 'review');
  const [typing] = carryFindings('Now I has', [find('Now I has', 'has', 'have', { kind: 'Grammar' })], 'Now I has a');
  assert.equal(typing.confidence, 'review', 'writing on keeps the underline');
  const [own] = carryFindings(before, [findings[0]], 'I has a kat. She walk home.', { sameCheck: true });
  assert.equal(own.confidence, findings[0].confidence);
});

test('the quick first result keeps earlier grammar fixes it says nothing about', () => {
  const at = (start, end, text) => ({ start, end, edits: [{ start, end, text }], choice: 0 });
  const earlier = [at(2, 5, 'have'), at(20, 23, 'goes')];
  const quick = [at(6, 14, 'received'), at(20, 23, 'went')];
  assert.deepEqual(mergeEarlier(earlier, quick).map((finding) => finding.edits[0].text), ['have', 'received', 'went']);
  assert.deepEqual(mergeEarlier([], quick), quick);
});
