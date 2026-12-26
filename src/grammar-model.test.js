import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isModelSentence, splitSentences } from './grammar-model.js';
import { acceptModelEdit, dialectVerdict, editCategory, editConfidence } from './model-filter.js';
import { loadWordForms } from './word-forms.js';

const forms = await loadWordForms();
const accept = (sentence, index, before, after, { prob = 0.95, role = 'broad' } = {}) => acceptModelEdit({ words: sentence.split(' '), index, before, after, prob, role, forms });

test('sentences are found with exact offsets, and pieces that are not prose are skipped', () => {
  const text = '😀 The report are ready. OK!\nThe results was surprising.';
  const found = splitSentences(text);
  assert.deepEqual(found.map((item) => item.text), ['😀 The report are ready.', 'OK!', 'The results was surprising.']);
  for (const { start, end, text: sentence } of found) assert.equal(text.slice(start, end), sentence);
  assert.deepEqual(found.map((item) => isModelSentence(item.text)), [true, false, true]);
});

test('abbreviations, initials and quoted questions do not end a sentence', () => {
  for (const text of ['The U.S. office is closed.', 'Ask Dr. Khan about it.', 'Bring a tool, e.g. a hammer.', '"Are you there?" she asked.']) assert.equal(splitSentences(text).length, 1, text);
  assert.equal(splitSentences('It opens at 9 a.m. The office is small.').length, 2);
});

test('a line that continues a list does not count as the start of a sentence', () => {
  assert.deepEqual(splitSentences('Things to buy:\nmilk and bread').map((item) => item.opens), [true, false]);
});

test('the model filter accepts corrections of form', () => {
  assert.equal(accept('The report are ready .', 2, 'are', 'is'), true);
  assert.equal(accept('He is engineer .', 2, '', 'an'), true);
  assert.equal(accept('We discussed about the plan .', 2, 'about', ''), true);
  assert.equal(accept('She gave me many book .', 4, 'book', 'books'), true);
});

test('the model filter protects names, numbers, code, negation and meaning', () => {
  assert.equal(accept('We met Priya today .', 2, 'Priya', 'Prayer', { role: 'precise' }), false, 'name');
  assert.equal(accept('It costs 15 dollars .', 2, '15', '50', { role: 'precise' }), false, 'number');
  assert.equal(accept('Check user_name now .', 1, 'user_name', 'username', { role: 'precise' }), false, 'code');
  assert.equal(accept('We can not go .', 2, 'not', ''), false, 'negation');
  assert.equal(accept('We do go .', 1, 'do', "don't"), false, 'negation');
  assert.equal(accept('The plan is good .', 3, 'good', 'bad'), false, 'another word');
  assert.equal(accept('You should go .', 1, 'should', 'must'), false, 'another modal');
  assert.equal(accept('We met the Team today .', 3, 'Team', 'team'), false, 'capital');
});

test('unsure model edits are refused, and only plain corrections are safe for Fix all', () => {
  assert.equal(accept('We discussed about the plan .', 2, 'about', '', { prob: 0.5 }), false);
  assert.equal(editCategory('their', 'there', forms), 'confusion');
  assert.equal(editConfidence({ before: 'are', after: 'is', prob: 0.95, role: 'broad', forms }), 'high');
  assert.equal(editConfidence({ before: 'are', after: 'is', prob: 0.7, role: 'broad', forms }), 'review');
  assert.equal(editConfidence({ before: 'is', after: 'was', prob: 0.99, role: 'precise', forms }), 'review', 'another tense is another statement');
});

test('group nouns and "in hospital" follow the dialect', () => {
  const verdict = (sentence, before, after, dialect) => { const start = sentence.indexOf(before); return dialectVerdict({ sentence, start, end: start + before.length, before, after, dialect }); };
  for (const [sentence, before, after] of [['The committee have not decided.', 'have', 'has'], ['The data were collected.', 'were', 'was'], ['She is back from hospital.', 'hospital', 'the hospital']]) {
    assert.equal(verdict(sentence, before, after, 'british'), 'drop', sentence);
    assert.equal(verdict(sentence, before, after, 'american'), 'review', sentence);
  }
  assert.equal(verdict('The report are ready.', 'are', 'is', 'british'), '');
});

test('the filter leaves conditions, repeated words and descriptions alone', () => {
  assert.equal(accept('If it gets worse then call me .', 4, 'then', 'than', { role: 'precise' }), false);
  assert.equal(accept('He came in in a hurry .', 3, 'in', '', { role: 'precise' }), false);
  assert.equal(accept('Lets users export data .', 0, 'Lets', 'Let', { role: 'precise' }), false);
  assert.equal(accept('This is better then that .', 3, 'then', 'than', { role: 'precise' }), true);
});
