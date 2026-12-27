// On-device grammar models: starts the model thread (grammar-model-worker.js), sends it one
// sentence at a time and remembers the answers. Optional: when the model files or the runtime are
// not installed it reports nothing and the spelling and rule results stand. Nothing is downloaded
// at runtime. The newest request goes first, so an outdated check never holds up the current one.
import { Worker } from 'node:worker_threads';

const MAX_SENTENCE_LENGTH = 400;
const CACHE_LIMIT = 800;

// Full stops that do not end a sentence: "e.g. this", "Dr. Khan", "No. 5".
const ABBREVIATION = /(?:^|[\s(])(?:e\.g|i\.e|etc|vs|mr|mrs|ms|dr|prof|st|no|approx|dept|inc|ltd|co|fig|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|a\.m|p\.m|[a-hj-z]|(?:\p{L}\.)+\p{L})\.$/iu;
const MAY_END = /(?:etc|[ap]\.m|\bno)\.$/i;

// Every sentence as { start, end, text, opens } in UTF-16 offsets, without surrounding space.
// `opens` is false for a line that merely continues or lists something, where a lower-case first
// letter is normal.
export function splitSentences(text) {
  const result = [];
  let start = 0;
  let opens = true;
  const push = (end) => {
    const raw = text.slice(start, end);
    const trimmed = raw.trim();
    if (trimmed) {
      const lead = raw.length - raw.trimStart().length;
      result.push({ start: start + lead, end: start + lead + trimmed.length, text: trimmed, opens });
    }
    start = end;
    return Boolean(trimmed);
  };
  for (const match of text.matchAll(/([.!?…]+["'”’)\]]*)(?=\s)|\r?\n/gu)) {
    const end = match.index + match[0].length;
    if (match[1]) {
      const upTo = text.slice(start, end);
      const after = text.slice(end).trimStart();
      if (match[1] === '.' && ABBREVIATION.test(upTo) && !(MAY_END.test(upTo) && /^\p{Lu}/u.test(after))) continue;
      // "Are you there?" she asked. / Well... maybe.
      if (/^(?:\.\.+|…)|["'”’)\]]$/u.test(match[1]) && /^\p{Ll}/u.test(after)) continue;
      // "Marion, Wis. in favour": probably an abbreviation we do not know.
      if (match[1] === '.' && /(?:^|[^\p{L}])\p{Lu}\p{L}{0,4}\.$/u.test(upTo) && /^\p{Ll}/u.test(after)) continue;
      // A mark on its own is being named: "Press the ? key".
      if (/\s/.test(text[match.index - 1] ?? '') && /^\p{Ll}/u.test(after)) continue;
      push(end);
      opens = true;
    } else if (push(end)) opens = false;
  }
  push(text.length);
  return result;
}

// Worth sending to the models: ordinary prose of a sensible length.
export function isModelSentence(sentence) {
  return sentence.length <= MAX_SENTENCE_LENGTH && (sentence.match(/\p{L}+/gu) || []).length >= 3;
}

let worker;
let ready;
let status;
const MAX_RESTARTS = 5;
let restarts = 0;
let running;
let waiting = [];
let nextId = 1;
const cache = new Map();

// `complete` on the answer is false when it was given without every model.
const finish = (job, edits, complete = false) => { for (const done of job.resolvers) done(Object.assign([...edits], { complete })); };

// Gives up on everything still waiting; the results without the model stand.
function release() {
  const jobs = running ? [running, ...waiting] : waiting;
  running = undefined;
  waiting = [];
  for (const job of jobs) finish(job, []);
}

function pump() {
  if (running || !status?.available) return;
  const stale = waiting.filter((job) => job.cancelled());
  waiting = waiting.filter((job) => !stale.includes(job));
  for (const job of stale) finish(job, []);
  if (!waiting.length) return;
  // Newest request first; inside one request, in reading order.
  const newest = Math.max(...waiting.map((job) => job.request));
  [running] = waiting.splice(waiting.findIndex((job) => job.request === newest), 1);
  running.id = nextId;
  nextId += 1;
  worker.postMessage({ id: running.id, sentence: running.sentence });
}

let allLoaded;
const loadedAll = new Promise((resolve) => { allLoaded = resolve; });
// Resolves when every model is loaded (used by measurements and tests).
export const grammarModelsComplete = () => { void warmGrammarModel().then((value) => { if (!value.available) allLoaded(); }); return loadedAll; };

export function warmGrammarModel() {
  ready ??= new Promise((resolve) => {
    const settle = (value) => { status = value; resolve(value); };
    worker = new Worker(new URL('./grammar-model-worker.js', import.meta.url));
    worker.on('message', (message) => {
      if (message.type === 'ready') { settle({ available: true, name: message.name }); pump(); return; }
      if (message.type === 'complete') { if (message.error) { status = { ...status, error: message.error }; ready = Promise.resolve(status); } allLoaded(); return; }
      if (message.type === 'unavailable') { settle({ available: false, error: message.error }); void worker.terminate(); release(); return; }
      if (message.id !== running?.id) return;
      const job = running;
      running = undefined;
      if (message.complete) cache.set(job.sentence, message.edits);
      while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
      finish(job, message.edits, message.complete);
      pump();
    });
    worker.on('error', () => {
      settle({ available: false, error: 'The grammar model stopped unexpectedly.' });
      release();
      if (restarts >= MAX_RESTARTS) return;
      // At once the first time, then after a growing wait, so a crash loop cannot load the PC.
      const wait = restarts ? 10_000 * 3 ** restarts : 0;
      restarts += 1;
      setTimeout(() => { ready = undefined; status = undefined; void warmGrammarModel(); }, wait).unref();
    });
  });
  return ready;
}

// Edits [{ start, end, text, confidence }] for one sentence (UTF-16 offsets).
export function sentenceEdits(sentence, { request = 0, cancelled = () => false } = {}) {
  const known = cache.get(sentence);
  if (known) { cache.delete(sentence); cache.set(sentence, known); return Promise.resolve(known); }
  if (status && !status.available) return Promise.resolve([]);
  return new Promise((resolve) => {
    const same = running?.sentence === sentence ? running : waiting.find((job) => job.sentence === sentence);
    if (same) {
      const earlier = same.cancelled;
      same.cancelled = () => earlier() && cancelled();
      same.request = Math.max(same.request, request);
      same.resolvers.push(resolve);
      return;
    }
    waiting.push({ sentence, request, cancelled, resolvers: [resolve] });
    void warmGrammarModel().then(pump);
  });
}
