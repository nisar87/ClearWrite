// Decoder for a GECToR-style grammar tagger: the model gives every word one small edit (keep,
// change the verb form, replace with a listed word, delete ...). Edits are applied and the
// sentence is read again until nothing changes. Every output word remembers which input word it
// came from, so the result is a list of exact, separately acceptable edits with a confidence.
const WORD = /[\p{L}\p{N}\p{M}_]+(?:'[\p{L}\p{N}\p{M}_]+)?|[^\s\p{L}\p{N}\p{M}_]/gu;
const MAX_WORDS = 160;

export function wordSpans(text) {
  const plain = String(text).replace(/[’‘]/g, "'");
  return [...plain.matchAll(WORD)].map((match) => ({ text: match[0], start: match.index, end: match.index + match[0].length }));
}

// ---- BERT WordPiece (cased) --------------------------------------------------------------------
export function createWordPiece(vocabText) {
  const ids = new Map(vocabText.split(/\r?\n/).filter(Boolean).map((token, index) => [token, index]));
  const unknown = ids.get('[UNK]');
  const cache = new Map();
  function pieces(word) {
    const known = cache.get(word);
    if (known) return known;
    const result = [];
    // BERT's own pre-tokeniser splits punctuation inside a word ("don't" -> don ' t).
    for (const part of word.normalize('NFC').match(/[\p{L}\p{N}\p{M}]+|[^\s\p{L}\p{N}\p{M}]/gu) || []) {
      const points = [...part];
      const found = [];
      let start = 0;
      while (start < points.length) {
        let end = points.length;
        let id;
        while (end > start) {
          id = ids.get((start ? '##' : '') + points.slice(start, end).join(''));
          if (id !== undefined) break;
          end -= 1;
        }
        if (id === undefined) { found.length = 0; found.push(unknown); break; }
        found.push(id);
        start = end;
      }
      result.push(...found);
    }
    if (!result.length) result.push(unknown);
    if (cache.size > 20000) cache.clear();
    cache.set(word, result);
    return result;
  }
  return {
    // Token ids for [CLS] words [SEP], and the position of each word's first piece.
    encode(words) {
      const input = [ids.get('[CLS]')];
      const first = [0];
      for (const word of words) { first.push(input.length); input.push(...pieces(word)); }
      input.push(ids.get('[SEP]'));
      return { input, first };
    },
  };
}

// ---- RoBERTa byte-level BPE --------------------------------------------------------------------
const BYTE_CHARS = (() => {
  const table = [];
  let extra = 0;
  for (let byte = 0; byte < 256; byte += 1) {
    const printable = (byte >= 33 && byte <= 126) || (byte >= 161 && byte <= 172) || byte >= 174;
    table.push(String.fromCharCode(printable ? byte : 256 + extra));
    if (!printable) extra += 1;
  }
  return table;
})();

export function createBytePair(tokenizer) {
  const vocabulary = new Map(Object.entries(tokenizer.model.vocab));
  const ranks = new Map(tokenizer.model.merges.map((pair, index) => [Array.isArray(pair) ? pair.join(' ') : pair, index]));
  const special = new Map(tokenizer.added_tokens.map(({ content, id }) => [content, id]));
  const cache = new Map();
  function pieces(word) {
    const known = cache.get(word);
    if (known) return known;
    const result = [];
    for (const part of ` ${word}`.match(/'(?:s|t|re|ve|m|ll|d)| ?\p{L}+| ?\p{N}+| ?[^\s\p{L}\p{N}]+/gu) || []) {
      let symbols = [...Buffer.from(part, 'utf8')].map((byte) => BYTE_CHARS[byte]);
      while (symbols.length > 1) {
        let best = Infinity;
        let at = -1;
        for (let index = 0; index + 1 < symbols.length; index += 1) {
          const rank = ranks.get(`${symbols[index]} ${symbols[index + 1]}`);
          if (rank < best) { best = rank; at = index; }
        }
        if (at < 0) break;
        symbols = [...symbols.slice(0, at), symbols[at] + symbols[at + 1], ...symbols.slice(at + 2)];
      }
      for (const symbol of symbols) result.push(vocabulary.get(symbol) ?? special.get('<unk>'));
    }
    if (!result.length) result.push(special.get('<unk>'));
    if (cache.size > 20000) cache.clear();
    cache.set(word, result);
    return result;
  }
  return {
    encode(words) {
      const input = [special.get('<s>'), special.get('$START')];
      const first = [1];
      for (const word of words) { first.push(input.length); input.push(...pieces(word)); }
      input.push(special.get('</s>'));
      return { input, first };
    },
  };
}

// The verb table lists "word_target:FROM_TO"; only the pairs the labels can ask for are kept.
export function parseVerbForms(content, labels) {
  const wanted = new Set(labels.filter((label) => label.startsWith('$TRANSFORM_VERB_')).map((label) => label.slice(16)));
  const forms = new Map();
  for (const line of content.split('\n')) {
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const tags = line.slice(colon + 1).trim();
    if (!wanted.has(tags)) continue;
    const words = line.slice(0, colon);
    const bar = words.indexOf('_');
    forms.set(`${words.slice(0, bar)}_${tags}`, words.slice(bar + 1));
  }
  return forms;
}

const cap = (word) => word.slice(0, 1).toUpperCase() + word.slice(1);

// The word a label produces, or null when the label does not apply. '' means "remove the word".
export function applyLabel(word, label, verbs) {
  if (label.startsWith('$REPLACE_')) return label.slice(9);
  if (label === '$DELETE') return '';
  if (label.startsWith('$TRANSFORM_SUF_')) {
    const body = label.slice(15);
    const bar = body.indexOf('_');
    const old = body.slice(0, bar);
    if (!word.endsWith(old)) return null;
    const stem = word.slice(0, word.length - old.length);
    return stem ? respell(word, stem + body.slice(bar + 1), old, body.slice(bar + 1)) : body.slice(bar + 1) || null;
  }
  if (label.startsWith('$TRANSFORM_VERB_')) {
    const tags = label.slice(16);
    const direct = verbs.get(`${word}_${tags}`);
    if (direct) return direct;
    const lower = verbs.get(`${word.toLowerCase()}_${tags}`);
    return lower ? (word[0] !== word[0].toLowerCase() ? cap(lower) : lower) : null;
  }
  if (label === '$TRANSFORM_CASE_CAPITAL') return cap(word.toLowerCase());
  if (label === '$TRANSFORM_CASE_LOWER') return word.toLowerCase();
  if (label === '$TRANSFORM_CASE_UPPER') return word.toUpperCase();
  if (label === '$TRANSFORM_AGREEMENT_PLURAL') return respell(word, `${word}s`, '', 's');
  if (label === '$TRANSFORM_AGREEMENT_SINGULAR') return word.slice(0, -1);
  return null;
}

// The model only knows "add -s"; English spells some of those endings differently.
function respell(word, result, old, next) {
  if (old !== '' || next !== 's') return result;
  if (/[^aeiou]y$/i.test(word)) return `${word.slice(0, -1)}ies`;
  if (/(?:s|x|z|ch|sh)$/i.test(word) && !/(?:stomach|epoch|monarch)$/i.test(word)) return `${word}es`;
  if (/[a-z]man$/i.test(word) && !/(?:human|german|roman|norman|shaman|talisman)$/i.test(word)) return `${word.slice(0, -3)}men`;
  return result;
}

// Corrects one sentence. `tag(words)` returns, for $START and each word, { label, prob, wrong }.
// Returns [{ start, end, before, after, confidence }] in UTF-16 offsets of `sentence`.
export async function correctWithTagger(sentence, { tag, verbs, accept = () => true, minProb = 0.6, passes = 4 }) {
  const source = wordSpans(sentence);
  if (!source.length || source.length > MAX_WORDS) return [];
  const virtualEnd = !/[.!?…]["')\]]*$/.test(sentence.replace(/[’”]/g, '"').trimEnd());
  let words = source.map((word, index) => ({ text: word.text, from: index, confidence: 1 }));
  const removed = new Map();
  for (let pass = 0; pass < passes; pass += 1) {
    const texts = words.map((word) => word.text);
    const tags = await tag(virtualEnd ? [...texts, '.'] : texts);
    let changed = false;
    const next = [];
    const append = (label, from, index, confidence) => {
      const text = label.slice(8);
      if (!label.startsWith('$APPEND_') || !accept({ words: texts, index, before: '', after: text, prob: confidence })) return;
      next.push({ text, from, inserted: true, confidence });
      changed = true;
    };
    if (tags[0].prob >= minProb) append(tags[0].label, -1, 0, tags[0].prob);
    words.forEach((word, index) => {
      const { label, prob } = tags[index + 1];
      if (label === '$KEEP' || prob < minProb) { next.push(word); return; }
      if (label.startsWith('$APPEND_')) { next.push(word); append(label, word.from, index + 1, prob); return; }
      const result = applyLabel(word.text, label, verbs);
      if (result === null || result === word.text || !accept({ words: texts, index, before: word.text, after: result, prob })) { next.push(word); return; }
      changed = true;
      const confidence = Math.min(word.confidence, prob);
      if (result === '') { if (!word.inserted) removed.set(word.from, confidence); return; }
      next.push({ ...word, text: result, confidence });
    });
    words = next;
    if (!changed) break;
  }
  return collectEdits(sentence, source, words, removed);
}

function collectEdits(sentence, source, words, removed) {
  const kept = new Map(words.filter((word) => !word.inserted).map((word) => [word.from, word]));
  const insertedAfter = new Map();
  for (const word of words.filter((item) => item.inserted)) {
    if (!insertedAfter.has(word.from)) insertedAfter.set(word.from, []);
    insertedAfter.get(word.from).push(word);
  }
  const edits = [];
  const addInsertion = (index) => {
    const added = insertedAfter.get(index);
    if (!added) return;
    const text = added.map((word) => word.text).join(' ');
    const confidence = Math.min(...added.map((word) => word.confidence));
    const punctuation = /^[.,;:!?]/.test(text);
    if (index < 0) edits.push({ start: source[0].start, end: source[0].start, before: '', after: `${text} `, confidence });
    else edits.push({ start: source[index].end, end: source[index].end, before: '', after: punctuation ? text : ` ${text}`, confidence });
  };
  addInsertion(-1);
  source.forEach((word, index) => {
    const result = kept.get(index);
    if (!result) {
      // Remove the word with one neighbouring space.
      let { start, end } = word;
      if (sentence[end] === ' ') end += 1;
      else if (sentence[start - 1] === ' ') start -= 1;
      edits.push({ start, end, before: sentence.slice(start, end), after: '', confidence: removed.get(index) ?? 0 });
    } else if (result.text !== word.text) {
      edits.push({ start: word.start, end: word.end, before: sentence.slice(word.start, word.end), after: result.text, confidence: result.confidence });
    }
    addInsertion(index);
  });
  return edits;
}
