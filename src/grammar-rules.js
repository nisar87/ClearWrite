// Deterministic, high-precision grammar rules for common mistakes, many of them typical of people
// writing English as a second language. Each rule looks only at closed word classes and verb
// forms, never at particular sentences, and stays silent when a correct reading is likely.
// Findings: { start, end, text, kind, message, confidence } with UTF-16 offsets of the sentence.
//
// 'high' is only for rules whose pattern has no correct reading. Everything else is 'review': the
// worker raises it to 'high' only when the grammar models, reading the untouched sentence, propose
// the same correction. Correct sentences that once broke a rule are in benchmark/correct-sentences.json.
import { DETERMINERS, MAY_REPEAT, PREPOSITIONS } from './word-forms.js';
import { PROPER_WORDS } from './model-filter.js';
import { isKnownTerm } from './vocabulary.js';

const list = (words) => new Set(words.split(' '));
const SUBJECTS = list('i you he she it we they');
const THIRD = list('he she it');
const QUESTION_AUX = list("am is are was were do does did don't doesn't didn't have has had haven't hasn't can can't could couldn't will won't would wouldn't should shouldn't must");
const COUNTRIES = list('pakistan india bangladesh germany france spain italy england britain scotland ireland canada australia japan korea russia brazil mexico egypt morocco nigeria kenya iran iraq afghanistan dubai london paris berlin karachi lahore islamabad delhi mumbai');
const LANGUAGES = PROPER_WORDS;
const CONTRACTIONS = {
  dont: "don't", doesnt: "doesn't", didnt: "didn't", isnt: "isn't", arent: "aren't", wasnt: "wasn't", werent: "weren't", hasnt: "hasn't", havent: "haven't", hadnt: "hadn't",
  wouldnt: "wouldn't", couldnt: "couldn't", shouldnt: "shouldn't", mustnt: "mustn't", cant: "can't", wont: "won't", im: "I'm", ive: "I've", youre: "you're", youve: "you've", youll: "you'll",
  theyve: "they've", theyll: "they'll", weve: "we've", thats: "that's", whats: "what's", heres: "here's", theres: "there's", itll: "it'll", shes: "she's", hes: "he's",
};
const ADJECTIVES = list('able afraid angry available aware bad beautiful better big bored boring busy careful cheap clean clear cold comfortable complete confident confused correct dangerous dark different difficult dirty early easy empty excited expensive famous fast fine free fresh friendly full funny glad good great happy hard healthy heavy helpful high hot hungry ill important impossible interested interesting kind large late lazy long loud low lucky necessary nervous nice noisy old open poor popular possible quiet ready responsible rich right sad safe scared sick simple slow small smart soft sorry strong stupid sure surprised sweet tall thin tired ugly upset useful warm weak wet wide wonderful worried worse wrong young');
const SHORT_ADJECTIVES = { hot: 'hotter', cold: 'colder', big: 'bigger', small: 'smaller', tall: 'taller', short: 'shorter', long: 'longer', fast: 'faster', slow: 'slower', cheap: 'cheaper', old: 'older', young: 'younger', high: 'higher', low: 'lower', strong: 'stronger', weak: 'weaker', hard: 'harder', soft: 'softer', easy: 'easier', heavy: 'heavier', happy: 'happier', busy: 'busier', early: 'earlier', dark: 'darker', loud: 'louder', rich: 'richer', poor: 'poorer', warm: 'warmer', wide: 'wider', thin: 'thinner', clean: 'cleaner', nice: 'nicer', safe: 'safer', large: 'larger', smart: 'smarter', good: 'better', bad: 'worse' };
const COMPARATIVES = new Set(Object.values(SHORT_ADJECTIVES));
const STATIVE = list('know understand believe own belong prefer mean need');
const GERUND_AFTER = list('avoid enjoy finish suggest recommend dislike');
export const UNCOUNTABLE = list('advice information equipment furniture homework luggage baggage feedback software knowledge evidence');
// Plural forms that are never right; "evidences" is also a verb and "advices" a business term.
const NEVER_PLURAL = list('information equipment furniture homework luggage baggage feedback software knowledge');
const SUBJECT_NAMES = list('mathematics maths math english french arabic urdu physics chemistry biology cooking swimming writing reading speaking singing dancing drawing painting programming sports football cricket tennis');
// Everyday computing words that people split.
const COMPOUNDS = new Set(['user name', 'user names', 'web site', 'web sites', 'lap top', 'lap tops']);
// Doubled by accident, never on purpose. Other words repeat in correct sentences ("What it is is
// a mess", "He came in in a hurry", "gave her her keys", "many many thanks").
const NEVER_DOUBLED = list('the a an and of with my your our their this these i we they he she from or if because');
const LETS_VERBS = list('go see meet try start get do talk make take have check discuss keep call begin move wait eat find look say be hope continue work think plan finish');
const ILL_VERBS = list('be have go see call send let take get do check ask make come try give bring talk meet need write tell');
const NOT_NOUNS = list('hear meet see receive discuss speak learn collaborate attend explore get have');
const SENTENCE_STARTS = list('the i we it he she they this that these those but and please you my in if when what so also then there our your can do is are how thanks thank however for as at to on let no yes could would should');
const CLAUSE_BEFORE = list('because but so when that , think know if although though why says said then');
const PERSON = list("i you he she we they i'm you're he's she's we're they're");
const DAYS = 'monday|tuesday|wednesday|thursday|friday|saturday|sunday';
const MONTHS = 'january|february|march|april|may|june|july|august|september|october|november|december';
const TIME_UNIT = /^(?:years?|months?|weeks?|days?|hours?|minutes?|decades?)$/;
const COUNT = /^(?:\d+|two|three|four|five|six|seven|eight|nine|ten|many|several|few)$/;

const cap = (word) => word[0].toUpperCase() + word.slice(1);
const matchCase = (source, word) => (/^\p{Lu}/u.test(source) ? cap(word) : word);

function tokens(sentence) {
  return [...sentence.matchAll(/[\p{L}\p{N}_]+(?:['’][\p{L}]+)?|[^\s\p{L}\p{N}_]/gu)].map((match) => ({
    text: match[0], low: match[0].toLowerCase().replace(/’/g, "'"), start: match.index, end: match.index + match[0].length,
  }));
}

// `opens`: the sentence begins a sentence for sure (not a list item or a continued line).
export function ruleFindings(sentence, { forms, opens = true, protectedRanges = [] }) {
  const words = tokens(sentence);
  const found = [];
  const isSafe = (start, end) => !protectedRanges.some((range) => start < range.end && end > range.start);
  const add = (start, end, text, kind, message, confidence = 'high') => {
    if (sentence.slice(start, end) === text || !isSafe(start, end)) return;
    // The first rule that explains a place wins.
    if (found.some((other) => start < other.end && end > other.start) || (start === end && found.some((other) => other.start === start))) return;
    found.push({ start, end, text, kind, message, confidence, ...(kind === 'Pronoun' ? { kind: 'Grammar', whole: true } : {}) });
  };
  // Replaces words[from..to] (inclusive).
  const change = (from, to, text, kind, message, confidence) => add(words[from].start, words[to].end, matchCase(words[from].text, text), kind, message, confidence);
  const low = (index) => words[index]?.low ?? '';
  const isWord = (index) => /^[\p{L}]/u.test(words[index]?.text ?? '');
  const last = words.length - 1;
  const asks = low(last) === '?';
  const ends = (index) => index >= words.length || /^[.!?]$/.test(low(index));
  const singularNoun = (word) => word && !/s$/.test(word) && !/^(?:people|children|men|women)$/.test(word);
  const agree = (subject, base) => (THIRD.has(subject) ? forms.third(base) : base);
  // He, she or it as the subject right here: not "those who like it don't", "you and he don't".
  const isSubject = (index) => THIRD.has(low(index)) && (index === 0 || CLAUSE_BEFORE.has(low(index - 1)));
  const beFor = (subject) => (subject === 'i' ? 'am' : THIRD.has(subject) ? 'is' : 'are');

  // ---- questions ----
  if (asks) {
    const wh = low(0) === 'what' && low(1) === 'time' ? 2 : /^(?:why|how|where|what)$/.test(low(0)) || (low(0) === 'when' && (/^(?:will|did|can|do|does|should)$/.test(low(2)) || (/^(?:is|are)$/.test(low(2)) && forms.fromGerund(low(3))))) ? 1 : 0;
    // A second helping verb means the first words are a clause of their own: "What you see is ...?"
    const later = words.slice(wh + 2).some((item) => /^(?:is|are|was|were|do|does|did|can|will|would|could|should|'s|,)$/.test(item.low));
    if (wh && !later) {
      const first = low(wh);
      const next = low(wh + 1);
      const message = 'In a question, the helping verb comes before the subject.';
      if (SUBJECTS.has(first) && QUESTION_AUX.has(next) && !SUBJECTS.has(low(wh + 2))) {
        add(words[wh].start, words[wh + 1].end, `${next} ${words[wh].text}`, 'Grammar', message, 'review');
      } else if (SUBJECTS.has(first) && (forms.fromPast(next) || (forms.isBase(next) && first !== 'he' && first !== 'she' && first !== 'it') || forms.fromThird(next))) {
        const base = forms.isBase(next) && !THIRD.has(first) ? next : forms.fromPast(next) || forms.fromThird(next);
        const helper = forms.isBase(next) && !THIRD.has(first) ? 'do' : forms.fromPast(next) ? 'did' : 'does';
        if (base) add(words[wh].start, words[wh + 1].end, `${helper} ${words[wh].text} ${base}`, 'Grammar', message, 'review');
      } else if (DETERMINERS.has(first) && isWord(wh + 1) && singularNoun(next) && forms.fromThird(low(wh + 2)) && ends(wh + 3)) {
        change(wh, wh + 2, `does ${sentence.slice(words[wh].start, words[wh + 1].end)} ${forms.fromThird(low(wh + 2))}`, 'Grammar', message, 'review');
      }
    }
  }
  // "Do you know where is the station?" -> "where the station is"
  words.forEach((word, index) => {
    if (index < 2 || !/^(?:where|what|when|how|why)$/.test(word.low) || !/^(?:is|are|was|were)$/.test(low(index + 1))) return;
    const lead = words.slice(0, index).map((item) => item.low).join(' ');
    if (!/\b(?:know|knows|wonder|wondering|understand|remember|idea|tell (?:me|us|him|her|them)|show (?:me|us)|ask (?:him|her|them)|explain|sure)$/.test(lead)) return;
    let end = index + 2;
    if (SUBJECTS.has(low(end))) end += 1;
    else if (/^(?:the|my|your|his|her|its|our|their|this|that)$/.test(low(end))) {
      end += 1;
      while (end < words.length && isWord(end) && !PREPOSITIONS.has(low(end)) && end - index < 6) end += 1;
      if (end === index + 3) return;
    } else return;
    if (!ends(end) || /^(?:matter|problem|point|difference|catch|rush)$/.test(low(end - 1))) return;
    change(index + 1, end - 1, `${sentence.slice(words[index + 2].start, words[end - 1].end)} ${low(index + 1)}`, 'Grammar', 'Inside another sentence, a question keeps the normal word order.', 'review');
  });

  // ---- word by word ----
  words.forEach((word, index) => {
    const { low: w } = word;
    const next = low(index + 1);
    const after = low(index + 2);
    const previous = low(index - 1);

    // "What it is is ..." and "What they do do well" need such a word before them.
    const doubledVerb = /^(?:is|are|was|were|do|does|did|you)$/.test(w) && !words.slice(0, index).some((item) => /^(?:what|where|who|how|why|when|which|that|all|things?|ones?|problem|point|truth|fact|issue|as|it|they|we|he|she|i)$/.test(item.low));
    if (w === next && /^\p{L}+(?:'\p{L}+)?$/u.test(w) && (!MAY_REPEAT.has(w) || doubledVerb) && !(w === 'will' && (DETERMINERS.has(previous) || /'s$/.test(previous))) && /^\s+$/.test(sentence.slice(word.end, words[index + 1].start))
      && !(/^\p{Lu}/u.test(word.text) && /^\p{Lu}/u.test(words[index + 1].text) && w !== 'i')) {
      add(word.start, words[index + 1].end, word.text, 'Repetition', 'This word is written twice.', NEVER_DOUBLED.has(w) ? 'high' : 'review');
    }

    // Missing apostrophes, together with the agreement mistake that often comes along.
    if (Object.hasOwn(CONTRACTIONS, w)) {
      const plural = CONTRACTIONS[w];
      const wrongPerson = (w === 'dont' || w === 'havent') && (isSubject(index - 1) || /^(?:nobody|everyone|everybody|someone|somebody)$/.test(previous));
      const text = wrongPerson ? (w === 'dont' ? "doesn't" : "hasn't") : plural;
      // "as was his wont", "wont to complain", "religious cant", "Im Westen"
      const unsure = (/^(?:wont|cant)$/.test(w) && (next === 'to' || /^(?:his|her|its|their|my|our|the|of|is|was|are|were|and|a)$/.test(previous)))
        || (/^(?:hes|shes)$/.test(w) && /^(?:the|and|of)$/.test(previous)) || (w === 'im' && /^\p{Lu}/u.test(words[index + 1]?.text ?? '') && index === 0) || (w === 'hes' || w === 'shes' || w === 'wont' || w === 'cant') && !isWord(index + 1);
      if (!unsure) {
        add(word.start, word.end, text[0] === 'I' ? text : matchCase(word.text, text), wrongPerson ? 'Grammar' : 'Punctuation',
          wrongPerson ? `Use “${text}” with he, she or it.` : `“${text}” needs an apostrophe.`);
      }
    }
    if ((w === "don't" || w === "haven't") && isSubject(index - 1)) {
      const text = w === "don't" ? "doesn't" : "hasn't";
      change(index, index, text, 'Grammar', `Use “${text}” with he, she or it.`);
    }
    if (w === 'theyre') {
      const owns = (forms.fromPast(previous) || PREPOSITIONS.has(previous)) && isWord(index + 1) && !forms.fromGerund(next) && !ADJECTIVES.has(next) && !DETERMINERS.has(next) && next !== 'not';
      if (owns) change(index, index, 'their', 'Grammar', '“Their” shows that something belongs to them.', 'review');
      else change(index, index, "they're", 'Punctuation', '“They’re” (they are) needs an apostrophe.', forms.fromGerund(next) || DETERMINERS.has(next) || next === 'not' ? 'high' : 'review');
    }
    if (w === 'ill' && word.text === 'Ill' && index === 0 && ILL_VERBS.has(next)) add(word.start, word.end, "I'll", 'Punctuation', '“I’ll” (I will) needs an apostrophe.');
    if (w === 'lets' && index === 0 && LETS_VERBS.has(next)) add(word.start, word.end, "Let's", 'Punctuation', '“Let’s” (let us) needs an apostrophe.', 'review');

    // Capital letters.
    // A lone "i" may be a variable or a list number, so a verb has to follow, or a helper precede.
    const spoken = QUESTION_AUX.has(next) && next !== 'is' || forms.isBase(next) || (forms.fromPast(next) && !/^(?:[a-z]|set)$/.test(next)) || /^(?:also|just|really|never|always|still|only|already|usually|often|sometimes|may|might|shall|cannot|ever|actually|currently|recently|definitely|hardly|honestly|personally|too)$/.test(next)
      || (QUESTION_AUX.has(previous) && isWord(index + 1) && asks);
    if (/^i'(?:m|ve|ll|d)$/.test(word.text.replace(/’/g, "'")) || (word.text === 'i' && spoken && !/[=<>{}[\]]/.test(sentence) && !/^[.(/-]$/.test(previous))) {
      add(word.start, word.end, cap(word.text), 'Capitalization', 'The word “I” is always a capital letter.');
    }
    if (word.text === w && isSafe(word.start, word.end)) {
      const place = COUNTRIES.has(w) && !/^[-_./]$/.test(previous) && !/^[-_/]$/.test(next);
      const month = (w === 'march' || w === 'may') && /^(?:in|since|until)$/.test(previous) && (!isWord(index + 1) || /^(?:and|or|but|for|with|then|because|so)$/.test(next));
      const adjective = w === 'august' && /^(?:an|the|most|this|that|his|her|its|their|more|so|such|and)$/.test(previous);
      if ((LANGUAGES.has(w) && w !== 'march' && !adjective) || place || month) add(word.start, word.end, cap(w), 'Capitalization', 'Names of days, months, places and languages start with a capital letter.', month ? 'review' : 'high');
    }

    // Verb patterns.
    if (/^(?:could|should|would|must|might)$/.test(w) && next === 'of' && !DETERMINERS.has(previous) && forms.fromParticiple(/^(?:never|just|always|already|not|probably|at)$/.test(after) ? low(index + 3) : after)) change(index + 1, index + 1, 'have', 'Grammar', `Write “${w} have”; “of” only sounds similar.`);
    const did = /^(?:didn't|doesn't|don't)$/.test(w) ? index + 1 : /^(?:did|does|do)$/.test(w) && (next === 'not' || (SUBJECTS.has(next) && (asks || index === 0))) ? index + 2 : 0;
    if (did && isWord(did)) {
      const verb = low(did);
      // "Do you kids want ...?", "Don't left-click", "didn't used to"
      const other = verb === 'used' || low(did + 1) === '-' || (forms.fromThird(verb) && /^(?:you|we|they)$/.test(low(did - 1)));
      const base = forms.isBase(verb) || other ? '' : forms.fromPast(verb) || forms.fromThird(verb) || (verb === 'has' || verb === 'had' ? 'have' : '');
      if (base) change(did, did, base, 'Grammar', `After “${w}”, use the basic form of the verb.`);
    }
    if (SUBJECTS.has(w) && /^(?:am|is|are)$/.test(next) && after === 'agree') change(index + 1, index + 2, agree(w, 'agree'), 'Grammar', '“Agree” is already a verb, so it does not need “am” or “are”.');
    if (SUBJECTS.has(w) && !/^(?:am|is|are|was|were)$/.test(previous) && /^(?:am|is|are)$/.test(next)) {
      const gerund = low(after === 'not' ? index + 3 : index + 2);
      const base = forms.fromGerund(gerund);
      const at = after === 'not' ? index + 3 : index + 2;
      // "He is understanding and kind"; "It is knowing the rules that helps"
      const object = DETERMINERS.has(low(at + 1)) || /^(?:it|him|them|you|me|us|how|what|why|where|to|more)$/.test(low(at + 1));
      if (base && STATIVE.has(base) && w !== 'it' && object && !(base === 'mean' && low(at + 1) === 'to')) {
        change(index + 1, at, after === 'not' ? `${THIRD.has(w) ? "doesn't" : "don't"} ${base}` : agree(w, base), 'Grammar', `“${cap(base)}” describes a state, so it normally has no “-ing” form here.`, 'review');
      }
      if (gerund === 'having' && after !== 'not' && COUNT.test(low(index + 3)) && /^(?:brothers?|sisters?|sons?|daughters?|children|kids|cars?|houses?|degrees?|cats?|dogs?)$/.test(low(index + 4)) && (ends(index + 5) || /^(?:and|,)$/.test(low(index + 5)))) {
        change(index + 1, index + 2, agree(w, 'have'), 'Grammar', 'For things you own or relatives, use “have”, not “having”.', 'review');
      }
      if (base && after !== 'not') {
        const since = words.findIndex((item, at2) => at2 > index + 2 && item.low === 'since');
        // A time expression that ends the clause, not a reason ("since nobody replied").
        const time = low(since + 1);
        const span = /^(?:last|early|late|this)$/.test(time) && isWord(since + 2) ? 2 : 1;
        const isTime = span === 2 ? /^(?:night|week|month|year|summer|winter|spring|autumn|morning|\p{L}+day)$/u.test(low(since + 2)) : new RegExp(`^(?:\\d{4}|yesterday|childhood|morning|noon|midnight|birth|${DAYS}|${MONTHS})$`).test(time);
        const changed = words.slice(index + 2, since).some((item) => /^(?:better|worse|more|less|much|,|;|:)$/.test(item.low) || COMPARATIVES.has(item.low));
        if (since > 0 && since - index <= 8 && isTime && (ends(since + span + 1) || low(since + span + 1) === ',') && !changed && !/^(?:leave|go|come|start|arrive)$/.test(base)) {
          change(index + 1, index + 1, THIRD.has(w) ? 'has been' : 'have been', 'Grammar', 'For something that started in the past and still continues, use “has been” or “have been”.', 'review');
        }
      }
    }
    if (/^(?:have|has|worked|lived|been|working|living|waiting|waited|known|here|there)$/.test(w) || index > 1) {
      if (w === 'since' && (COUNT.test(next) || (next === 'a' && after === 'few')) && TIME_UNIT.test(next === 'a' ? low(index + 3) : after) && low(next === 'a' ? index + 4 : index + 3) !== 'ago'
        && (ends(next === 'a' ? index + 4 : index + 3) || /^(?:,|and|but)$/.test(low(next === 'a' ? index + 4 : index + 3)))) {
        change(index, index, 'for', 'Grammar', 'Use “for” with a length of time and “since” with a starting point.');
      }
    }
    // "I have finished it yesterday" -> "I finished it yesterday"
    if (SUBJECTS.has(w) && /^(?:have|has)$/.test(next)) {
      const base = forms.fromParticiple(after);
      const at = words.findIndex((item, position) => position > index + 2 && (item.low === 'yesterday' || (item.low === 'last' && /^(?:night|week|month|year)$/.test(low(position + 1)))));
      const middle = at < 0 ? [] : words.slice(index + 3, at);
      const done = at > 0 && (low(at) === 'yesterday' ? ends(at + 1) : ends(at + 2));
      if (base && done && middle.length <= 6 && !middle.some((item) => SUBJECTS.has(item.low) || /^(?:since|by|that|which|who|from|until|and|but|due|what|was|were|,)$/.test(item.low) || forms.fromPast(item.low) || forms.fromParticiple(item.low))) {
        change(index + 1, index + 2, forms.past(base), 'Grammar', 'With a finished time such as “yesterday”, use the simple past.', 'review');
      }
    }
    // Not "if": "If it will help, I can come" is right.
    if (/^(?:when|once|until)$/.test(w) && (index === 0 || (/^(?:until|once)$/.test(w))) && /^(?:he|she|it|we|they|i)$/.test(next) && after === 'will' && forms.isBase(low(index + 3))
      && (index > 0 || words.slice(index + 4).some((item) => item.low === ','))) {
      change(index + 2, index + 3, agree(next, low(index + 3)), 'Grammar', `After “${w}”, use the present form even when you mean the future.`, 'review');
    }
    if (w === 'when' && index > 1 && /^(?:he|she|it|we|they|i)$/.test(next) && after === 'will' && forms.isBase(low(index + 3))
      && words.slice(0, index).some((item, at) => item.low === 'will' && /^(?:call|phone|leave|start|begin|help|come|meet|pay|reply|go|visit|contact|join|send|return|celebrate|stop|move|eat|cook)$/.test(low(at + 1)))) {
      change(index + 2, index + 3, agree(next, low(index + 3)), 'Grammar', 'After “when”, use the present form even when you mean the future.', 'review');
    }
    const verb = [...GERUND_AFTER].find((base) => forms.sameVerb(base, w));
    // Not "What would you recommend to improve ...?" or "a finish to protect the wood".
    const active = SUBJECTS.has(previous) || /^(?:don't|doesn't|didn't|will|would|always|really|should|must|can|not|also|just|usually|never)$/.test(previous);
    if (verb && active && next === 'to' && forms.isBase(after) && !/^(?:be|do)$/.test(after) && !words.slice(0, index).some((item) => /^(?:what|which|who|that|whatever|anything|something|things?|everything|all|steps?|ways?)$/.test(item.low))) {
      change(index + 1, index + 2, forms.gerund(after), 'Grammar', `After “${verb}”, use the “-ing” form.`, 'review');
    }
    // Many verbs are also nouns: "look forward to help from you".
    if (w === 'forward' && next === 'to' && /^look/.test(previous) && forms.isBase(after)) {
      const certain = NOT_NOUNS.has(after) && isWord(index + 3);
      if (certain || /^(?:you|him|them|it|us)$/.test(low(index + 3))) change(index + 2, index + 2, forms.gerund(after), 'Grammar', 'After “look forward to”, use the “-ing” form.', certain ? 'high' : 'review');
    }
    if (w === 'suppose' && next === 'to' && /^(?:am|is|are|was|were|not|i'm|you're|he's|she's|it's|we're|they're|be)$/.test(previous)) change(index, index, 'supposed', 'Grammar', 'The phrase is “supposed to”.', previous === 'not' ? 'review' : 'high');
    if (w === 'use' && next === 'to') {
      const past = /^(?:am|are|was|were|get|got|getting|i'm|we're|they're|you're)$/.test(previous);
      if (past || previous === 'is' || (index === 1 && SUBJECTS.has(previous) && forms.isBase(after))) change(index, index, 'used', 'Grammar', 'The phrase is “used to”.', past ? 'high' : 'review');
    }
    if (w === 'find' && next === 'attach' && previous === 'please') change(index + 1, index + 1, 'attached', 'Grammar', 'The phrase is “please find attached”.');

    // Words that need another small word, or do not need one.
    // "What we discussed about pay is private"; "We discussed about ten topics"
    const gap = words.slice(0, index).some((item) => /^(?:what|which|that|who|whatever|anything|something|things?|everything|nothing|much|lot|little|topics?|points?|issues?)$/.test(item.low));
    if (/^discuss(?:ed|es|ing)?$/.test(w) && next === 'about' && !gap && (DETERMINERS.has(after) || /^(?:it|him|them|you|me|us|how|what|why|\p{L}{4,})$/u.test(after)) && !/^(?:half|twenty|thirty|forty|fifty|hundreds|thousands|every|three|four|five|seven|eight|nine|eleven|twelve)$/.test(after)) {
      add(word.end, words[index + 1].end, '', 'WordChoice', '“Discuss” already means “talk about”, so “about” is not needed.', after === 'a' ? 'review' : 'high');
    }
    if (/^enter(?:ed|s|ing)?$/.test(w) && next === 'into' && DETERMINERS.has(after) && /^(?:room|house|building|office|shop|kitchen|hall|car|classroom)$/.test(low(index + 3)) && (!isWord(index + 4) || /ly$/.test(low(index + 4)))) add(word.end, words[index + 1].end, '', 'WordChoice', 'You “enter” a place; “into” is not needed.');
    // "She reached to the top shelf" is right.
    if (/^reach(?:ed|es|ing)?$/.test(w) && next === 'to' && (after === 'home' || (DETERMINERS.has(after) && /^(?:office|airport|station|hotel|city|school|village|hospital|destination|venue)$/.test(low(index + 3))))) add(word.end, words[index + 1].end, '', 'WordChoice', 'You “reach” a place; “to” is not needed.', after === 'home' ? 'high' : 'review');
    if (/^(?:explain|explained|explains|apologize|apologized|apologise|apologised|reply|replied)$/.test(w) && /^(?:me|him|her|us|them)$/.test(next)) {
      const explaining = /^explain/.test(w);
      const content = DETERMINERS.has(after) || /^(?:how|what|why|where|when|it|about)$/.test(after);
      if (explaining ? content && !/^(?:the|all)$/.test(after) || (after === 'the' && low(index + 3) !== 'way') : next !== 'her' || !isWord(index + 2)) add(words[index + 1].start, words[index + 1].start, 'to ', 'Grammar', `Say “${w} to” a person.`, 'review');
    }
    if (w === 'said' && /^(?:me|him|us|them)$/.test(next) && (/^(?:that|how|what|about)$/.test(after) || (after === 'to' && next !== 'them')) && SUBJECTS.has(previous) && previous !== 'it') change(index, index, 'told', 'WordChoice', 'You “tell” somebody something; “say” is not followed by the person.');
    // Not "the long wait you mentioned", "waited them out" or "waiting his turn".
    const waits = w === 'waiting' ? /^(?:am|is|are|was|were|been|be|i'm|we're|they're|still|for|he's|she's)$/.test(previous) : /^(?:to|will|can|would|must|should|i|we|please|i'll|we'll|don't|didn't|have|has)$/.test(previous);
    if (/^(?:wait|waiting|waited)$/.test(w) && waits && after !== 'out') {
      if (/^(?:you|me|him|us|them)$/.test(next)) add(words[index + 1].start, words[index + 1].start, 'for ', 'Grammar', 'You wait “for” a person or a thing.', next === 'you' && isWord(index + 2) ? 'review' : 'high');
      else if (/^(?:your|my|their)$/.test(next) && isWord(index + 2) && !/^(?:turns?|chances?|moments?|times?|go)$/.test(after)) add(words[index + 1].start, words[index + 1].start, 'for ', 'Grammar', 'You wait “for” a person or a thing.', 'review');
    }
    // A person is good at French; a book is good in French.
    if (w === 'good' && next === 'in' && SUBJECT_NAMES.has(after) && words.slice(Math.max(0, index - 3), index).some((item) => PERSON.has(item.low)) && !/^(?:look|looks|sound|sounds|that|it)$/.test(previous)) change(index + 1, index + 1, 'at', 'Grammar', 'You are good “at” a skill or subject.', 'review');
    if (w === 'responsible' && next === 'of') change(index + 1, index + 1, 'for', 'Grammar', 'You are responsible “for” something.');
    if (/^depend(?:s|ed|ing)?$/.test(w) && next === 'of') change(index + 1, index + 1, 'on', 'Grammar', 'Something depends “on” something else.');
    if (w === 'interested' && /^(?:on|about)$/.test(next) && isWord(index + 2) && !/^(?:a|an|as|all|many|several|both|some|every|behalf)$/.test(after) && !/^(?:whole|day|side|other|contrary|one|way)$/.test(low(index + 3))) change(index + 1, index + 1, 'in', 'Grammar', 'You are interested “in” something.', 'review');
    if (w === 'afraid' && next === 'from' && !words.slice(index + 2, index + 6).some((item) => /^(?:start|beginning|first|day|days|age|childhood|birth|moment|outset|then|now|time|to)$/.test(item.low))) change(index + 1, index + 1, 'of', 'Grammar', 'You are afraid “of” something.', 'review');
    if (w === 'cope' && next === 'up' && after === 'with') add(word.end, words[index + 1].end, '', 'WordChoice', 'The phrase is “cope with”.');
    // Not "at Sunday lunch", "in Sunday school" or "Let's look at Monday".
    if (/^(?:in|at)$/.test(w) && new RegExp(`^(?:${DAYS})$`).test(next) && !isWord(index + 2) && !/^[-/]$/.test(after) && !/^(?:look|looks|looking|looked|arrive|arrived|start|starting|believe|only)$/.test(previous)) change(index, index, 'on', 'Grammar', 'Use “on” with a day.', 'review');
    if (w === 'in' && /^\d{1,2}$/.test(next) && new RegExp(`^(?:${MONTHS})$`).test(after) && !isWord(index + 3)) change(index, index, 'on', 'Grammar', 'Use “on” with a date.', 'review');

    // Not "made them to order".
    if (/^(?:make|makes|made|let|lets)$/.test(w) && /^(?:me|him|us)$/.test(next) && after === 'to' && forms.isBase(low(index + 3))) add(words[index + 1].end, words[index + 2].end, '', 'Grammar', `After “${w} someone”, the verb comes without “to”.`, 'review');

    if (w === 'could' && next === 'care' && after === 'less') change(index, index, "couldn't", 'WordChoice', '“Couldn’t care less” means you do not care at all.', 'review');

    // Describing and counting.
    if (w === 'everyday' && index > 1 && ends(index + 1) && !/^(?:the|an?|my|your|our|his|her|their|of|is|are|and|or|for|to|from|very|more|so|just|than|was|were|as|but|not|too|quite|[^\p{L}]*)$/u.test(previous)) change(index, index, 'every day', 'WordChoice', '“Every day” means each day; “everyday” means ordinary.', 'review');
    if (COMPOUNDS.has(`${w} ${next}`)) add(word.start, words[index + 1].end, matchCase(word.text, w + next), 'WordChoice', `“${cap(w + next)}” is usually written as one word.`, 'review');
    if (w === 'irregardless') change(index, index, 'regardless', 'WordChoice', 'The standard word is “regardless”.');
    if (w === 'less' && !/^(?:or|no|much|far|even|the|costs?|for|is|are)$/.test(previous) && /[^sui]s$/.test(next) && !/^(?:news|always|this|his|its|is|was|as|has|does|others|progress|dollars|euros|pounds|rupees|miles|metres|meters|kilometres|kilometers|years|months|weeks|days|hours|minutes|seconds|series|means|\p{L}*ics)$/u.test(next) && /^(?:than|and|or|in|at|for|from|with|this|now|\.|,|!|\?)$/.test(after)) {
      change(index, index, 'fewer', 'Grammar', 'Use “fewer” with things you can count.', 'review');
    }
    if (/^(?:advices|evidences)$/.test(w) && /^(?:some|any|many|much|few|lots|of|good|more)$/.test(previous)) change(index, index, w.slice(0, -1), 'Grammar', `“${cap(w.slice(0, -1))}” normally has no plural form.`, 'review');
    if (/s$/.test(w) && NEVER_PLURAL.has(w.slice(0, -1))) change(index, index, w.slice(0, -1), 'Grammar', `“${cap(w.slice(0, -1))}” has no plural form.`);
    if (w === 'more' && Object.hasOwn(SHORT_ADJECTIVES, next) && after === 'than' && /^(?:is|are|was|were|be|am|been|it's|he's|she's|looks|seems|feels|much|far|even|get|gets|got|getting|become|becomes|became)$/.test(previous) && (DETERMINERS.has(low(index + 3)) || SUBJECTS.has(low(index + 3)) || /^(?:me|him|her|us|them|yours|mine|ours|theirs|hers|before|yesterday|usual|expected|last|\p{Lu}.*)$/u.test(words[index + 3]?.text ?? ''))) change(index, index + 1, SHORT_ADJECTIVES[next], 'Grammar', `The comparative is “${SHORT_ADJECTIVES[next]}”.`, 'review');
    if (w === 'more' && COMPARATIVES.has(next) && next !== 'lower' && previous !== 'once' && (after === 'than' || ends(index + 2))) add(word.start, words[index + 1].end, matchCase(word.text, next), 'Grammar', `“${cap(next)}” already means “more”, so “more” is not needed.`);
    // Not "a knowledge of French" or "a software and services company".
    if (/^an?$/.test(w) && next !== 'knowledge' && UNCOUNTABLE.has(next) && (index + 2 > last || /^[.,;!?]$/.test(after) || PREPOSITIONS.has(after) || /^(?:that|which)$/.test(after))) change(index, index, 'some', 'Grammar', `“${cap(next)}” cannot be counted, so it does not take “${w}”.`, isWord(index + 2) ? 'review' : 'high');
    // "If it gets worse then call me": "then" is right after a condition or a verb of change.
    if (w === 'then' && isWord(index + 1) && next !== 'than' && !words.slice(0, index).some((item) => /^(?:if|when|once|unless|until|after|whenever|as|should)$/.test(item.low))) {
      const certain = previous === 'rather' || (/^(?:more|less|fewer)$/.test(previous) && COUNT.test(next)) || (previous === 'other' && /^(?:that|this|the)$/.test(next));
      const compared = (COMPARATIVES.has(previous) || /^(?:more|less|fewer|better|worse)$/.test(previous)) && words.slice(Math.max(0, index - 4), index - 1).some((item) => /^(?:is|are|was|were|be|it's|he's|she's|much|far|even|lot|looks|seems)$/.test(item.low))
        && (DETERMINERS.has(next) || /^(?:me|him|her|us|them|mine|yours|ours|theirs|expected|before|usual|last|ever)$/.test(next));
      if (certain || compared) change(index, index, 'than', 'Grammar', 'Use “than” to compare; “then” is about time.', certain ? 'high' : 'review');
    }
    const hyphen = after === '-';
    if (w === 'your' && !hyphen) {
      // "Your welcome email", "Your invited guests" and "your going away" are right.
      const certain = /^(?:the|not)$/.test(next) || (next === 'welcome' && index === 0 && !isWord(index + 2));
      const likely = (/^(?:going|welcome|invited)$/.test(next) && after === 'to' && forms.isBase(low(index + 3)))
        || (/^(?:right|late|early|wrong|sure)$/.test(next) && ends(index + 2) && (index === 0 || /^(?:if|that|think|know|because|sure|hope|when|say)$/.test(previous)));
      if (certain || likely) change(index, index, "you're", 'Grammar', '“You’re” means “you are”; “your” shows that something belongs to you.', certain ? 'high' : 'review');
    }
    if (w === 'its' && !hyphen) {
      // "its important role", "its very nature" and "its time to shine" are right.
      const certain = /^(?:an|the|not|been|raining|snowing)$/.test(next) || words[index + 1]?.text === 'a' || (next === 'too' && ADJECTIVES.has(after)) || (/^(?:ok|okay)$/.test(next) && !isWord(index + 2))
        || (/^(?:important|necessary|possible|impossible|difficult|easy|better|best|good|great|nice)$/.test(next) && after === 'to' && forms.isBase(low(index + 3)));
      const likely = (next === 'very' && ADJECTIVES.has(after) && !isWord(index + 3)) || (next === 'going' && after === 'to') || (next === 'getting' && ADJECTIVES.has(after)) || (next === 'time' && index === 0 && after === 'to');
      if (certain || likely) change(index, index, "it's", 'Grammar', '“It’s” means “it is” or “it has”; “its” shows that something belongs to it.', certain ? 'high' : 'review');
    }
  });

  // "Me and my manager reviewed ..." -> "My manager and I reviewed ..."
  if (low(0) === 'me' && low(1) === 'and') {
    const at = /^(?:my|our|his|her|the)$/.test(low(2)) ? 3 : /^\p{Lu}/u.test(words[2]?.text ?? '') ? 2 : 0;
    const verb = low(at + 1);
    if (at && isWord(at) && isWord(at + 2) && !ADJECTIVES.has(low(at)) && (forms.isBase(verb) || forms.fromPast(verb) || forms.fromThird(verb) || QUESTION_AUX.has(verb))) {
      add(words[0].start, words[at].end, `${cap(sentence.slice(words[2].start, words[at].end))} and I`, 'Pronoun', 'Before the verb, name the other person first and use “I”.', 'review');
    }
  }
  // ---- missing "be" ----
  if (SUBJECTS.has(low(0)) && ((forms.fromGerund(low(1)) && low(1) !== 'being' && !(low(0) === 'you' && asks) && (low(0) !== 'you' || low(1) === 'going')) || (/^(?:very|so|too|really)$/.test(low(1)) && ADJECTIVES.has(low(2))))) {
    add(words[0].end, words[0].end, ` ${beFor(low(0))}`, 'Grammar', `A verb is missing here: “${words[0].text} ${beFor(low(0))}”.`, 'review');
  }
  // ---- "Although ..., but ..." ----
  const joined = { although: 'but', though: 'but', because: 'so' }[low(0)];
  if (joined) {
    const comma = words.findIndex((item) => item.low === ',');
    if (comma > 2 && low(comma + 1) === joined && SUBJECTS.has(low(comma + 2)) && words.filter((item) => item.low === ',').length === 1) {
      add(words[comma].end, words[comma + 1].end, '', 'Grammar', `“${words[0].text}” already joins the two parts, so “${joined}” is not needed.`);
    }
  }

  // ---- spacing and the first capital ----
  // Values without spaces ("id,name,email") are data, not prose.
  const tight = [...sentence.matchAll(/(\p{L}{2,}|\d\p{L}+),(?=\p{L}{2,}|I\b)/gu)];
  if (tight.length === 1 && !/[{}=<>;]/.test(sentence) && words.length > 4) {
    const at = tight[0].index + tight[0][0].length;
    add(at, at, ' ', 'Punctuation', 'Put a space after this mark.');
  }
  // "today.The": an ordinary word that starts a sentence follows; "System.Text" is left alone.
  for (const match of sentence.matchAll(/(?<=^|\s)(\p{Ll}{2,}|\p{Lu}\p{Ll}{2,})([.!?])(\p{Lu}\p{Ll}*)(?=\s|$|')/gu)) {
    if (!SENTENCE_STARTS.has(match[3].toLowerCase()) || (match[2] === '.' && /^\p{Lu}/u.test(match[1]) && match.index > 0 && /^(?:Do|Is|In|To|At|No|Can|Let|As|For|On|If)$/.test(match[3]))) continue;
    const at = match.index + match[1].length + 1;
    add(at, at, ' ', 'Punctuation', 'Put a space after the end of a sentence.');
  }
  for (const match of sentence.matchAll(/([\p{L}\p{N})]+)([ \t]+)([,?!.])(?=\s*$|\s+\p{L}|\p{L}{2,})/gu)) {
    const [whole, before, gapText, mark] = match;
    // The mark itself is meant: "press ?", "Run git add .", "the , key".
    if (/^(?:the|a|an|use|press|type|key|with|and|or|add|cd|ls|run|character|symbol|enter|of|by)$/i.test(before) || /[{}=<>]/.test(sentence)) continue;
    const rest = sentence.slice(match.index + whole.length);
    const start = match.index + before.length;
    if (mark === ',') {
      if (/^\s*\p{L}/u.test(rest)) add(start, match.index + whole.length, /^\s/.test(rest) ? ',' : ', ', 'Punctuation', 'The comma goes right after the word.');
    } else if (/^\s*$/.test(rest) || /^\s+\p{Lu}/u.test(rest)) add(start, start + gapText.length + 1, mark, 'Punctuation', 'No space is needed before this mark.', mark === '.' ? 'review' : 'high');
  }
  const gaps = [...sentence.matchAll(/(?<=[\p{L},]) {2,3}(?=\p{L})/gu)];
  if (gaps.length === 1) add(gaps[0].index, gaps[0].index + gaps[0][0].length, ' ', 'Formatting', 'One space is enough here.', 'review');
  const first = words[0];
  if (opens && first && first.start === 0 && first.end >= 1 && /^\p{Ll}+(?:['’]\p{Ll}+)?$/u.test(first.text) && words.length > 2 && !isKnownTerm(first.text) && !(first.text.length === 1 && !/^[ai]$/.test(first.text)) && !(/^(?:de|van|von|al|la|le|el|bin|di|da)$/.test(first.text) && /^\p{Lu}/u.test(words[1].text)) && !/^[/_.@=(]/.test(sentence.slice(first.end))) {
    const same = found.find((item) => item.start === 0 && item.end > 0);
    if (same) same.text = same.text && cap(same.text);
    else add(0, first.end, cap(first.text), 'Capitalization', 'Start a sentence with a capital letter.');
  }
  return found.sort((a, b) => a.start - b.start || a.end - b.end);
}
