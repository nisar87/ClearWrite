// English word knowledge shared by the grammar rules and the model filter: verb forms (from the
// bundled table), number of common nouns, and small closed word classes.
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';

const list = (words) => new Set(words.split(' '));

export const BE = list("am is are was were be been being isn't aren't wasn't weren't");
export const PREPOSITIONS = list('in on at for of to with from by about into onto since during until till than as over under between through against toward towards within');
export const MODALS = list("can could will would shall should may might must can't cannot couldn't won't wouldn't shouldn't mustn't");
export const DETERMINERS = list('a an the this these that those my your his her its our their some any no every each');

// Words that can rightly stand twice in a row.
export const MAY_REPEAT = list('that had very so no bye ha ho many really blah knock far long is in it on do did does her was are were be have has can now there well one two three please never yes ok okay again night go all day more much at up out over by for you what who as well too hear wait stop run old new big how why not');

const IRREGULAR_NOUNS = { child: 'children', man: 'men', woman: 'women', person: 'people', foot: 'feet', tooth: 'teeth', mouse: 'mice', goose: 'geese', life: 'lives', wife: 'wives', knife: 'knives', leaf: 'leaves', half: 'halves', shelf: 'shelves', loaf: 'loaves', thief: 'thieves', crisis: 'crises', analysis: 'analyses', criterion: 'criteria', phenomenon: 'phenomena' };

export function createWordForms(table) {
  // "have" and "do" are not in the table.
  const verbs = { ...table, have: ['has', 'having', 'had', 'had'], do: ['does', 'doing', 'did', 'done'] };
  const bases = new Map();
  for (const [base, forms] of Object.entries(verbs)) {
    for (const form of [base, ...forms]) {
      if (!bases.has(form)) bases.set(form, new Set());
      bases.get(form).add(base);
    }
  }
  const from = (word, position) => [...(bases.get(word) || [])].find((base) => verbs[base][position] === word);
  const singularOf = (word) => {
    for (const [one, many] of Object.entries(IRREGULAR_NOUNS)) if (many === word) return one;
    if (/ies$/.test(word)) return `${word.slice(0, -3)}y`;
    if (/(?:s|x|z|ch|sh)es$/.test(word)) return word.slice(0, -2);
    return /[^s]s$/.test(word) ? word.slice(0, -1) : '';
  };
  const has = (word) => Object.hasOwn(verbs, word);
  return {
    isBase: has,
    third: (base) => (has(base) ? verbs[base][0] : undefined),
    gerund: (base) => (has(base) ? verbs[base][1] : undefined),
    past: (base) => (has(base) ? verbs[base][2] : undefined),
    // The base of a word that is that form of a verb, or undefined.
    fromThird: (word) => from(word, 0),
    fromGerund: (word) => from(word, 1),
    fromPast: (word) => from(word, 2),
    fromParticiple: (word) => from(word, 3),
    sameVerb: (a, b) => [...(bases.get(a) || [])].some((base) => bases.get(b)?.has(base)),
    hasIrregularPlural: (word) => Object.hasOwn(IRREGULAR_NOUNS, word),
    sameNoun: (a, b) => a !== b && (singularOf(a) === b || singularOf(b) === a),
  };
}

let loading;
export function loadWordForms() {
  loading ??= readFile(new URL('../assets/offline/verb-forms.json.gz', import.meta.url)).then((bytes) => createWordForms(JSON.parse(gunzipSync(bytes))));
  return loading;
}
