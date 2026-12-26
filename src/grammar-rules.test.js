import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { applyEdits } from './edit-compose.js';
import { ruleFindings } from './grammar-rules.js';
import { loadWordForms } from './word-forms.js';

const forms = await loadWordForms();
const fix = (text, options = {}) => applyEdits(text, ruleFindings(text, { forms, ...options }));

const FIXED = [
  ['We must of missed it.', 'We must have missed it.'],
  ['He dont like tea.', "He doesn't like tea."],
  ['Did you called them?', 'Did you call them?'],
  ['They are agree with us.', 'They agree with us.'],
  ['He is knowing the answer.', 'He knows the answer.'],
  ['We have lived here since five years.', 'We have lived here for five years.'],
  ['When it will rain, we stay inside.', 'When it rains, we stay inside.'],
  ['She enjoys to swim.', 'She enjoys swimming.'],
  ['I have seen him yesterday.', 'I saw him yesterday.'],
  ['My flat is more bigger than yours.', 'My flat is bigger than yours.'],
  ['Why you are late?', 'Why are you late?'],
  ['Do you know what is the price?', 'Do you know what the price is?'],
  ['Although it was cold, but we went out.', 'Although it was cold, we went out.'],
  ['They enjoyed the the food.', 'They enjoyed the food.'],
  ['We spoke on monday in english.', 'We spoke on Monday in English.'],
  ['It is cheap ,but good.', 'It is cheap, but good.'],
  ['He is interested on music.', 'He is interested in music.'],
  ['We need less cars here.', 'We need less cars here.', 'We need fewer cars here.'],
];
test('common mistakes are corrected', () => {
  for (const [text, ...expected] of FIXED) assert.ok(expected.includes(fix(text)), `${text} -> ${fix(text)}`);
});

test('correct sentences that look similar are left alone', () => {
  for (const text of [
    'He had had enough of that.', 'I know that that is true.', 'What did you mean by that?', 'She means to help.', 'We may march in May.',
    'I would of course help you.', 'If you will wait here, I will call them.', 'Make it work.', 'He made sure they don\'t leave.', 'He finished to applause.',
    'Your going rate is fair.', 'Its colour is blue.', 'I have been here since last year.', 'When it rains, it pours.', 'Very, very good work.', 'Who is it?',
  ]) assert.equal(fix(text), text);
});

test('protected ranges and continued lines are respected', () => {
  assert.equal(fix('Open the the file.', { protectedRanges: [{ start: 5, end: 12 }] }), 'Open the the file.');
  assert.equal(fix('milk and some bread', { opens: false }), 'milk and some bread');
  assert.equal(fix('milk and some bread'), 'Milk and some bread');
});

test('no rule is certain about a correct sentence', async () => {
  const { sentences, nonAmerican } = JSON.parse(await readFile(new URL('../benchmark/correct-sentences.json', import.meta.url), 'utf8'));
  for (const text of [...Object.values(sentences).flat(), ...nonAmerican]) {
    assert.deepEqual(ruleFindings(text, { forms }).filter((finding) => finding.confidence === 'high' && finding.kind !== 'Capitalization'), [], text);
  }
});

test('every rule finding has a short message and a confidence', () => {
  for (const [text] of FIXED) for (const finding of ruleFindings(text, { forms })) {
    assert.ok(finding.message.length > 10 && finding.message.length <= 130, finding.message);
    assert.match(finding.confidence, /^(?:high|review)$/);
  }
});
