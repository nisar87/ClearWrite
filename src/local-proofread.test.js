import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { configureLocalProofreader, proofreadLocally, stopLocalProofreader } from './local-proofread.js';
import { selectSpellingCandidate } from './spelling-selection.js';

after(() => stopLocalProofreader());

test('on-device English proofreading returns a safe correction without a provider', async () => {
  const review = await proofreadLocally('This is a example.');
  assert.equal(review.supported, true);
  assert.equal(review.correctedText, 'This is an example.');
  assert.equal(review.findings.length, 1);
  assert.match(review.findings[0].message, /article/i);
  assert.equal(review.findings[0].appliedLocally, true);

  const unicodeReview = await proofreadLocally('😀 This is a example.');
  assert.equal(unicodeReview.correctedText, '😀 This is an example.');

  configureLocalProofreader({ dialect: 'indian', words: [] });
  const dialectReview = await proofreadLocally('I like the colour of the centre.');
  assert.deepEqual(dialectReview.findings, []);
});

test('the English dialect setting changes which spellings are flagged', async () => {
  configureLocalProofreader({ dialect: 'american', words: [] });
  const american = await proofreadLocally('I like the colour of the centre.');
  assert.ok(american.findings.some((finding) => finding.original === 'centre' && finding.kind === 'Spelling'));
  configureLocalProofreader({ dialect: 'british', words: [] });
  const british = await proofreadLocally('I like the colour of the centre.');
  assert.deepEqual(british.findings, []);
});

test('personal dictionary words stop being flagged and come back when removed', async () => {
  configureLocalProofreader({ dialect: 'american', words: [] });
  // Lower case: an unknown capitalised word inside a sentence is taken for a name.
  const sentence = 'Please send the zyntrix report to Nisar today.';
  const before = await proofreadLocally(sentence);
  const flagged = before.findings.filter((finding) => finding.kind === 'Spelling').map((finding) => finding.original);
  assert.ok(flagged.includes('zyntrix'));
  configureLocalProofreader({ words: ['zyntrix', 'Nisar'] });
  const added = await proofreadLocally(sentence);
  assert.deepEqual(added.findings.filter((finding) => finding.kind === 'Spelling'), []);
  assert.equal(added.correctedText, sentence, 'added words are not changed');
  configureLocalProofreader({ words: ['Nisar'] });
  const removed = await proofreadLocally(sentence);
  assert.ok(removed.findings.some((finding) => finding.original === 'zyntrix'));
  configureLocalProofreader({ words: [] });
});

test('local findings keep the suggestion reviewable rather than silently applying ambiguous fixes', async () => {
  configureLocalProofreader({ dialect: 'american', words: [] });
  const review = await proofreadLocally('Their going to the store tomorow.');
  assert.ok(review.findings.length >= 1);
  for (const finding of review.findings) {
    assert.equal(typeof finding.kind, 'string');
    if (finding.kind !== 'Spelling' && finding.suggestions.length !== 1) assert.equal(finding.appliedLocally, false);
  }
});

test('offline spelling fixes clear typos in the reported sentence', async () => {
  const review = await proofreadLocally('Ok then it is the time to throughly check and impelment the changes');
  assert.equal(review.correctedText, 'Ok then it is the time to thoroughly check and implement the changes');
  for (const word of ['throughly', 'impelment']) {
    const finding = review.findings.find((item) => item.original === word);
    assert.equal(finding.appliedLocally, true);
  }
});

test('candidate selection uses generic typo costs, not word lists or candidate order', () => {
  const choose = (word, candidates, tail = '') => selectSpellingCandidate({ text: word + tail, start: 0, end: word.length, candidates });
  assert.equal(choose('impelment', ['impediment', 'implement', 'impalement']), 1);
  assert.equal(choose('throughly', ['through', 'toughly', 'thoroughly'], ' check the report'), 2);
  assert.equal(choose('throughly', ['through', 'toughly', 'thoroughly']), 2);
  assert.equal(choose('carefuly', ['careful', 'carefully']), 1);
  assert.equal(choose('carefuly', ['careful', 'carefully'], ' check the report'), 1);
  assert.equal(choose('carefuly', ['careful', 'carefully'], '. Check the report'), 1);
  assert.equal(choose('eror', ['err', 'error', "e'er"]), 1);
  assert.equal(choose('completly', ['complexly', 'complete', 'completely']), 2);
  assert.equal(choose('quet', ['quest', 'quiet', 'quit']), -1);
  assert.equal(choose('spall', ['spill', 'spell']), -1);
  assert.equal(choose('Nisar', ['Nisan', 'Nizar']), -1);
  assert.equal(choose('user_name', ['username', 'user name']), -1);
  assert.equal(choose('teh', ['the', 'ten']), 0);
  assert.equal(choose('zzzzz', ['apple', 'orange']), -1);
  assert.equal(choose('spall', ['spill the', 'spell it']), -1);
});

test('short English phrases are checked instead of rejected before spelling detection', async () => {
  for (const text of ['how grammerly works ?', 'there is eror']) {
    const review = await proofreadLocally(text);
    assert.equal(review.supported, true, text);
    assert.ok(review.findings.some((finding) => finding.kind === 'Spelling'), text);
  }
  const error = await proofreadLocally('there is eror');
  assert.ok(error.correctedText.includes('error'));
  const complete = await proofreadLocally('i think the offline version is not completly working');
  assert.equal(complete.correctedText, 'I think the offline version is not completely working');
});

test('uncertain isolated input and non-English phrases are not silently corrected', async () => {
  for (const text of ['eror', 'completly', 'mujhe kal office jana hai', 'bonjour tout le monde']) {
    const review = await proofreadLocally(text);
    assert.equal(review.supported, false, text);
    assert.equal(review.findings.length, 0, text);
    assert.ok(review.reason);
  }
});

test('candidate selection uses code-point offsets after emoji', () => {
  assert.equal(selectSpellingCandidate({ text: '😀 impelment the changes', start: 2, end: 11, candidates: ['implement', 'impediment'] }), 0);
});

test('on-device checker declines uncertain Roman Urdu instead of guessing', async () => {
  const review = await proofreadLocally('mujhe kal office jana hai');
  assert.equal(review.supported, false);
  assert.equal(review.findings.length, 0);
  assert.match(review.reason, /uncertain/i);
});

test('frequency candidates and adjacent-word context distinguish quite from quiet', async () => {
  for (const [input, expected] of [
    ['I am not quet sure what to do.', 'I am not quite sure what to do.'],
    ['Please be quet in the library.', 'Please be quiet in the library.'],
    ['I am quet certain', 'I am quite certain'],
  ]) {
    const result = await proofreadLocally(input);
    assert.equal(result.correctedText, expected);
    const finding = result.findings.find((item) => item.original === 'quet');
    assert.equal(finding.appliedLocally, true);
  }
});

test('sentence-initial spelling preserves capitalisation and middle names remain review-only', async () => {
  const result = await proofreadLocally('Recieve the package at reception.');
  assert.equal(result.correctedText, 'Receive the package at reception.');
  const name = await proofreadLocally('Please send the Zyntrix report to Nisar today.');
  assert.ok(name.correctedText.includes('Zyntrix'));
  assert.ok(name.correctedText.includes('Nisar'));
});

test('offline checks protect URLs, email, paths, code, identifiers and acronyms', async () => {
  for (const text of [
    'Please visit https://example.com/quet?value=completly today.',
    'Please contact quet@example.com today.',
    'Please open E:\\Projects\\quet\\config.json today.',
    'Please check user_name and getUserProfile today.',
    'The API returns JSON over HTTPS.',
    'Please check `completly quet` today.',
  ]) {
    const result = await proofreadLocally(text);
    assert.equal(result.correctedText, text, text);
  }
});

test('context correction after emoji keeps offsets and surrounding text intact', async () => {
  const text = '😀 Please send the mesage today.';
  const result = await proofreadLocally(text);
  assert.equal(result.correctedText, '😀 Please send the message today.');
  const finding = result.findings.find((item) => item.original === 'mesage');
  assert.ok(finding);
  assert.equal([...text].slice(finding.start, finding.end).join(''), 'mesage');
});

test('each local finding carries exact edits so it can be accepted on its own', async () => {
  configureLocalProofreader({ dialect: 'american', words: [] });
  const { composeText, chooseOption } = await import('./finding-edits.js');
  const text = 'This is a example. Please send the mesage tomorow.';
  const review = await proofreadLocally(text);
  assert.equal(review.correctedText, composeText(text, review.findings), 'the proposed text is built from the chosen edits');
  for (const finding of review.findings) {
    assert.ok(Array.isArray(finding.edits) && finding.edits.length === finding.suggestions.length);
    assert.equal(finding.choice, finding.appliedLocally ? 0 : -1);
    for (const edit of finding.edits) assert.ok(edit.start >= 0 && edit.end <= [...text].length && edit.start <= edit.end);
  }
  const article = review.findings.findIndex((finding) => finding.original === 'a');
  assert.ok(article >= 0);
  const onlyArticleIgnored = chooseOption(review.findings, article, 'ignore');
  const result = composeText(text, onlyArticleIgnored);
  assert.ok(result.startsWith('This is a example.'), 'ignoring one finding keeps that text');
  const other = onlyArticleIgnored.find((finding, index) => index !== article && finding.choice >= 0);
  assert.ok(other, 'at least one other fix is proposed');
  assert.ok(result.includes(other.edits[0].text), 'other accepted fixes still apply');
});

test('a dropped apostrophe is offered as the contraction', async () => {
  configureLocalProofreader({ dialect: 'american', words: [] });
  const review = await proofreadLocally('I dont think we should wait.');
  const finding = review.findings.find((item) => item.original === 'dont');
  assert.ok(finding, 'the typo is flagged');
  assert.equal(finding.suggestions[0], "don't", `offered: ${finding.suggestions.join(', ')}`);
  assert.equal(review.correctedText, "I don't think we should wait.");
});

test('the on-device grammar model adds context fixes Harper misses, when its files are installed', async (t) => {
  const { access } = await import('node:fs/promises');
  try { await access(new URL('../assets/models/deepquill-gector/model.int8.onnx', import.meta.url)); }
  catch { t.skip('grammar model not fetched (npm run model:fetch)'); return; }
  configureLocalProofreader({ dialect: 'american', words: [] });
  const { localGrammarModelStatus } = await import('./local-proofread.js');
  const status = await localGrammarModelStatus();
  assert.equal(status.available, true, `model did not load: ${status.error}`);
  // Measured on the benchmark: Harper misses "to large"; the filtered model fixes it.
  const review = await proofreadLocally('The file is to large to send.');
  const finding = review.findings.find((item) => item.source === 'model');
  assert.ok(finding, JSON.stringify(review.findings));
  assert.equal(finding.original, 'to');
  assert.equal(finding.suggestions[0], 'too');
  assert.equal(review.correctedText, 'The file is too large to send.');
  const contributions = [];
  for (const sentence of ['The report are ready for review.', 'The results was surprising.', 'We is ready to start.', 'The documents is on the shared drive.']) {
    const result = await proofreadLocally(sentence);
    contributions.push(...result.findings.filter((item) => item.source === 'model').map((item) => `${item.original}->${item.suggestions[0]}`));
  }
  console.log(`model contributions: ${contributions.join(', ') || 'none'}`);
  const clean = await proofreadLocally('Her presentation covered pricing, onboarding and support.');
  assert.deepEqual(clean.findings, [], 'correct text is left alone');
});

test('every finding has a confidence, a short message and edits that compose to the corrected text', async () => {
  configureLocalProofreader({ dialect: 'american', words: [] });
  const text = 'she dont know the adress. He go to office every day, and I recieve teh files.';
  const review = await proofreadLocally(text);
  assert.ok(review.findings.length >= 5);
  for (const finding of review.findings) {
    assert.match(finding.confidence, /^(?:high|review)$/);
    assert.ok(finding.message && finding.message.length <= 130);
    assert.equal(finding.edits.length, finding.suggestions.length);
    assert.equal(finding.choice, finding.appliedLocally ? 0 : -1);
    if (!finding.appliedLocally) assert.equal(finding.confidence, 'review');
  }
  const spans = review.findings.map((finding) => finding.edits[0]);
  for (let index = 1; index < spans.length; index += 1) assert.ok(spans[index].start >= spans[index - 1].end);
});

test('names in ordinary sentences are not flagged', async () => {
  for (const text of ['Please ask Farhan and Oluwaseun about the invoice.', 'Anjali will meet Zbigniew at the station.']) {
    const review = await proofreadLocally(text);
    assert.deepEqual(review.findings, [], text);
  }
});

test('spelling and rule findings arrive before the grammar models, once', async () => {
  const partials = [];
  const review = await proofreadLocally('She have recieved all of the new documents.', { onPartial: (result) => partials.push(result) });
  assert.equal(partials.length, 1);
  assert.equal(partials[0].partial, true);
  assert.ok(partials[0].findings.some((finding) => finding.original === 'recieved'));
  assert.equal(review.partial, undefined);
  assert.equal(review.correctedText, 'She has received all of the new documents.');
});

test('a cancelled check rejects, and the next one is answered', async () => {
  const early = new AbortController();
  early.abort();
  await assert.rejects(proofreadLocally('This is one sentence.', { signal: early.signal }), { name: 'AbortError' });
  const controller = new AbortController();
  const old = proofreadLocally('The old draft have a mistake in it. '.repeat(40), { signal: controller.signal });
  const current = proofreadLocally('The new draft have a mistake in it.');
  controller.abort();
  await assert.rejects(old, { name: 'AbortError' });
  assert.equal((await current).correctedText, 'The new draft has a mistake in it.');
});

test('a newer request does not wait behind an older long one', async () => {
  const order = [];
  const long = Array.from({ length: 30 }, (_, index) => `The team have finished task ${index} before the meeting.`).join(' ');
  const slow = proofreadLocally(long).then(() => order.push('long'));
  const quick = proofreadLocally('The short note have a mistake.').then(() => order.push('short'));
  await Promise.all([slow, quick]);
  assert.deepEqual(order, ['short', 'long']);
});

test('a word still being typed is not reported', async () => {
  const review = await proofreadLocally('We will finish this tomorr');
  assert.deepEqual(review.findings.filter((finding) => finding.kind === 'Spelling'), []);
});

test('an unmistakable typo is safe for Fix all, an ambiguous one is not', async () => {
  configureLocalProofreader({ dialect: 'american', words: [] });
  for (const [typo, word, sentence] of [['teh', 'the', 'We saw teh report.'], ['taht', 'that', 'I know taht she left.'], ['adn', 'and', 'We had tea adn coffee.'], ['wich', 'which', 'Tell me wich color you want.'], ['becuase', 'because', 'We left becuase it was late.']]) {
    const review = await proofreadLocally(sentence);
    const finding = review.findings.find((item) => item.original === typo);
    assert.equal(finding?.suggestions[0], word);
    assert.equal(finding.confidence, 'high', typo);
  }
  const unsure = await proofreadLocally('This is a definat answer.');
  assert.equal(unsure.findings.find((item) => item.original === 'definat').confidence, 'review');
});

test('regular plurals of known words are accepted, wrong plurals are not', async () => {
  for (const text of ['The popups are ready.', 'Please review the popups module today.', 'The gazebos need new webhooks.']) assert.deepEqual((await proofreadLocally(text)).findings, [], text);
  for (const [text, word] of [['We have two childs.', 'childs'], ['She gave me the informations.', 'informations']]) {
    assert.ok((await proofreadLocally(text)).findings.some((item) => item.original.includes(word)), text);
  }
});

test('the same text always gives the same result', async () => {
  const text = 'I recieve teh adress yesterday. She have two new informations.';
  const first = await proofreadLocally(text);
  configureLocalProofreader({ dialect: 'british', words: [] });
  configureLocalProofreader({ dialect: 'american', words: [] });
  for (let round = 0; round < 5; round += 1) assert.deepEqual(await proofreadLocally(text), first);
});

test('correct sentences are never changed by "Fix all"', async () => {
  const { readFile } = await import('node:fs/promises');
  const { composeText } = await import('./finding-edits.js');
  const { sentences, nonAmerican } = JSON.parse(await readFile(new URL('../benchmark/correct-sentences.json', import.meta.url), 'utf8'));
  for (const [dialect, texts] of [['british', nonAmerican], ['american', Object.values(sentences).flat()]]) {
    configureLocalProofreader({ dialect, words: [] });
    for (const text of texts) {
      const { findings } = await proofreadLocally(text);
      assert.equal(composeText(text, findings.filter((finding) => finding.confidence === 'high')), text);
    }
  }
});

test('an answer without every model says so', async () => {
  const partials = [];
  const review = await proofreadLocally('The new plans was ready before lunch.', { onPartial: (result) => partials.push(result) });
  assert.equal(partials[0].complete, false);
  assert.notEqual(review.complete, false);
});

test('well-known misspellings get their one correction, except the writer\'s own words', async () => {
  configureLocalProofreader({ dialect: 'american', words: [] });
  const fix = async (text) => { const { findings, correctedText } = await proofreadLocally(text); return [correctedText, findings.map((finding) => finding.confidence)]; };
  assert.deepEqual(await fix('Wait untill he comes.'), ['Wait until he comes.', ['high']]);
  assert.deepEqual(await fix('Thier calender looks wierd.'), ['Their calendar looks weird.', ['high', 'high', 'high']]);
  assert.deepEqual((await proofreadLocally('We had lunch with Mr. Jist today.')).findings.filter((finding) => finding.suggestions[0] === 'Gist'), []);
  assert.equal((await proofreadLocally('El responsable profesional.')).supported, false, 'Spanish stays unchecked');
  configureLocalProofreader({ dialect: 'american', words: ['untill'] });
  assert.deepEqual((await proofreadLocally('Wait untill he comes.')).findings, []);
  configureLocalProofreader({ dialect: 'american', words: [] });
});

test('the misspelling list holds only misspellings, each with a correctly spelled answer', async () => {
  const { commonMisspellings } = await import('./common-misspellings.js');
  configureLocalProofreader({ dialect: 'american', words: [] });
  const pairs = commonMisspellings();
  assert.ok(pairs.length > 250);
  assert.equal(new Set(pairs.map(([wrong]) => wrong)).size, pairs.length);
  const answers = pairs.map(([, right]) => right);
  for (let at = 0; at < answers.length; at += 40) {
    const { findings } = await proofreadLocally(`The words are ${answers.slice(at, at + 40).join(', ')}.`);
    assert.deepEqual(findings.filter((finding) => finding.kind === 'Spelling' && !finding.original.includes('apologise')).map((finding) => finding.original), []);
  }
});
