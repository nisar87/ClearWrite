// Runs the grammar taggers in their own thread, so a sentence being analysed never delays the
// spelling and rule results. Receives one sentence at a time and answers with its edits.
// Nothing is downloaded and no text is stored or logged here.
import { parentPort } from 'node:worker_threads';
import { access, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { correctWithTagger, createBytePair, createWordPiece, parseVerbForms } from './gector.js';
import { applyEdits, composeEdits } from './edit-compose.js';
import { acceptModelEdit, editConfidence } from './model-filter.js';
import { loadWordForms } from './word-forms.js';

const MANIFEST = 'grammar-model.json';
const MIN_PROBABILITY = 0.6;
const root = fileURLToPath(new URL('../assets/models/', import.meta.url));

function bestLabel(values, offset, size, isProbability) {
  let best = 0;
  let top = -Infinity;
  for (let index = 0; index < size; index += 1) if (values[offset + index] > top) { top = values[offset + index]; best = index; }
  if (isProbability) return [best, top];
  let total = 0;
  for (let index = 0; index < size; index += 1) total += Math.exp(values[offset + index] - top);
  return [best, 1 / total];
}

async function loadTagger(ort, model, verbTable) {
  const read = (file) => readFile(path.join(root, model.name, file), 'utf8');
  const pair = model.tokenizer === 'bytepair';
  let labels;
  let encoder;
  if (pair) {
    ({ labels } = JSON.parse(await read('labels.json')));
    encoder = createBytePair(JSON.parse(await read('tokenizer.json')));
  } else {
    const names = JSON.parse(await read('config.json')).id2label;
    labels = Object.keys(names).sort((a, b) => a - b).map((id) => names[id]);
    encoder = createWordPiece(await read('vocab.txt'));
  }
  const session = await ort.InferenceSession.create(path.join(root, model.name, 'model.int8.onnx'), {
    intraOpNumThreads: Math.max(1, Math.min(4, Math.floor(os.availableParallelism() / 2))),
    interOpNumThreads: 1,
    enableCpuMemArena: false,
    enableMemPattern: false,
  });
  const tag = async (words) => {
    const { input, first } = encoder.encode(words);
    const tensor = (values) => new ort.Tensor('int64', BigInt64Array.from(values, BigInt), [1, values.length]);
    const output = await session.run({ input_ids: tensor(input), attention_mask: tensor(input.map(() => 1)) });
    const scores = pair ? output.label_probs : output.logits_labels;
    const size = scores.dims[2];
    return first.map((position) => {
      const [best, prob] = bestLabel(scores.data, position * size, size, pair);
      return { label: labels[best] ?? '$KEEP', prob };
    });
  };
  return { role: model.role, tag, verbs: parseVerbForms(verbTable, labels) };
}

// Each model reads the sentence as the previous one left it.
async function correct(taggers, forms, sentence) {
  let edits = [];
  let current = sentence;
  for (const { role, tag, verbs } of taggers) {
    const found = await correctWithTagger(current, { tag, verbs, minProb: MIN_PROBABILITY, accept: (edit) => acceptModelEdit({ ...edit, role, forms }) });
    if (!found.length) continue;
    const stage = found.map((edit) => ({
      start: edit.start, end: edit.end, text: edit.after,
      confidence: editConfidence({ before: edit.before, after: edit.after, prob: edit.confidence, role, forms, previous: current.slice(0, edit.start).match(/[\p{L}\p{N}'’]+/gu)?.slice(-4) || [], following: current.slice(edit.end).match(/[\p{L}\p{N}'’]+/u)?.[0].toLowerCase() || '' }),
    }));
    edits = composeEdits(sentence, edits, stage).map(({ start, end, text, first, second }) => ({
      start, end, text, confidence: [...first, ...second].every((part) => part.confidence === 'high') ? 'high' : 'review',
    }));
    current = applyEdits(sentence, edits);
  }
  return edits;
}

const taggers = [];
let total = Infinity;
let forms;
parentPort.on('message', async ({ id, sentence }) => {
  // `complete` is false while a later model is still loading: the answer is usable, not final.
  const complete = taggers.length === total;
  let edits = [];
  let failed = false;
  try { edits = await correct([...taggers], forms, sentence); } catch { failed = true; /* This sentence keeps its other findings. */ }
  parentPort.postMessage({ id, edits, complete: complete && !failed });
});

try {
  const manifest = JSON.parse(await readFile(path.join(root, MANIFEST), 'utf8'));
  for (const model of manifest.models) {
    for (const file of [...Object.keys(model.files), ...Object.keys(model.derived || {})]) await access(path.join(root, model.name, file));
  }
  const imported = await import('onnxruntime-node');
  const ort = imported.InferenceSession ? imported : imported.default;
  const verbTable = await readFile(path.join(root, manifest.models[0].name, 'verb-form-vocab.txt'), 'utf8');
  forms = await loadWordForms();
  // The first model answers as soon as it is loaded; the second joins when it is ready. The first
  // run of each is slow (memory, kernels), so it happens before anyone is waiting.
  for (const model of manifest.models) {
    const tagger = await loadTagger(ort, model, verbTable);
    await correct([tagger], forms, 'This is a short warm-up sentence.');
    taggers.push(tagger);
    if (taggers.length === 1) parentPort.postMessage({ type: 'ready', name: manifest.name });
    // Let waiting sentences through before the next load.
    await new Promise((resolve) => setImmediate(resolve));
  }
  total = taggers.length;
  parentPort.postMessage({ type: 'complete' });
} catch (error) {
  const reason = String(error?.message || error).slice(0, 300);
  if (!taggers.length) parentPort.postMessage({ type: 'unavailable', error: reason });
  else {
    // Work with what did load: answers are final, and remembered, from now on.
    total = taggers.length;
    parentPort.postMessage({ type: 'complete', error: reason });
  }
}
