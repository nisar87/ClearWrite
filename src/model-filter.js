// Decides, word by word, whether an edit proposed by a grammar model may be used, and whether it
// is safe enough for a one-click "Fix all". The models propose small edits with a probability;
// this file adds what a probability cannot promise: names, numbers, code, negation and word
// choice are the writer's, so an edit may correct a form but never swap in another meaning.
import { BE, MAY_REPEAT, MODALS, PREPOSITIONS } from './word-forms.js';

const list = (words) => new Set(words.split(' '));
const ARTICLES = list('a an the');
const DEMONSTRATIVES = list('this these that those');
const QUANTITIES = list('much many few little less fewer');
const PRONOUN_CASES = ['i me', 'he him', 'she her', 'they them', 'we us', 'who whom', 'it its', 'you your', 'they their', 'me my'].map(list);
const INSERTABLE = list('a an the to of for at on in with by is are was were am be been has have had do does did it');
const DELETABLE = list('a an the to of for at on in with by about more most is are was were am be been do does did will');
const NEGATIVE = list('no not never none nothing nobody neither nor nowhere cannot without');
const AUXILIARY = list("do does have has don't doesn't haven't hasn't");
const CONFUSABLE = [
  "their there they're theyre", "your you're youre", "its it's", "whose who's", 'to too two', 'then than', "were where we're wear", 'weather whether', 'accept except',
  'affect effect', 'affects effects', 'lose loose', 'quite quiet quit', 'here hear', 'by buy bye', 'no know now', 'knew new', 'hole whole', 'piece peace', 'right write', 'form from',
  'of off', 'advice advise', 'threw through', 'past passed', 'principal principle', 'brake break', 'weak week', 'meat meet', 'site sight cite', 'thing think', 'things thinks',
  'want went', 'live leave', 'costumer customer', 'of have', 'been being', 'say tell', 'said told', 'says tells', 'did made', 'do make', 'does makes', 'chose choose',
].map(list);
export const PROPER_WORDS = list('monday tuesday wednesday thursday friday saturday sunday january february april june july august september october november december english french german spanish arabic urdu hindi punjabi pashto bengali chinese japanese korean russian italian portuguese dutch greek persian swedish american british canadian australian indian pakistani european african asian mexican brazilian egyptian christmas easter ramadan eid');

const isNegative = (word) => NEGATIVE.has(word) || /n't$/.test(word);
const letters = (word) => word.replace(/[^\p{L}]/gu, '').toLowerCase();
const together = (groups, a, b) => groups.some((group) => group.has(a) && group.has(b));
const plain = (word) => word.trim().toLowerCase().replace(/’/g, "'");
const auxiliaryVerb = (word) => word.slice(0, 2);

// What an edit does, or '' when it is not a grammar correction we recognise.
export function editCategory(before, after, forms) {
  const a = plain(before);
  const b = plain(after);
  if (a === b) return 'case';
  if (!a) return ARTICLES.has(b) ? 'article' : /^[^\p{L}\p{N}]+$/u.test(b) ? 'punctuation' : 'missing-word';
  if (!b) return ARTICLES.has(a) ? 'article' : 'extra-word';
  if (letters(a) === letters(b)) return 'apostrophe';
  if (together(CONFUSABLE, a, b)) return 'confusion';
  if (ARTICLES.has(a) && ARTICLES.has(b)) return 'article';
  if ((BE.has(a) && BE.has(b)) || (AUXILIARY.has(a) && AUXILIARY.has(b) && auxiliaryVerb(a) === auxiliaryVerb(b))) return 'agreement';
  if (together(PRONOUN_CASES, a, b)) return 'pronoun';
  if (DEMONSTRATIVES.has(a) && DEMONSTRATIVES.has(b)) return 'number';
  if (QUANTITIES.has(a) && QUANTITIES.has(b)) return 'quantity';
  if (PREPOSITIONS.has(a) && PREPOSITIONS.has(b)) return 'preposition';
  if (MODALS.has(a) || MODALS.has(b)) return '';
  if (forms.sameVerb(a, b)) return forms.sameNoun(a, b) ? 'number' : 'verb-form';
  return forms.sameNoun(a, b) ? 'number' : '';
}

// Words that show a sentence is about the past, or that ask for the basic form of a verb.
const PAST_TIME = /^(?:yesterday|ago|last|earlier|previously|was|were|did|didn't|had|wasn't|weren't|when|while|before|after|(?:19|20)\d\d)$/;
const BASE_AFTER = /^(?:to|do|does|did|don't|doesn't|didn't|can|can't|cannot|could|couldn't|will|won't|would|wouldn't|shall|should|shouldn't|may|might|must|let|let's|make|help|not|please)$/;
const isPast = (word, forms) => /^(?:was|were|had|did)$/.test(word) || (Boolean(forms.fromPast(word)) && !forms.isBase(word));
const isPresent = (word, forms) => /^(?:am|is|are|has|have|do|does)$/.test(word) || forms.isBase(word) || Boolean(forms.fromThird(word));

// "I wanted" -> "I want" is another statement, not a correction. A change of tense needs a reason
// in the sentence: a helping verb that asks for the basic form, or a time in the past.
function unsupportedTense(a, b, words, index, forms) {
  const others = words.filter((_, at) => at !== index).map(plain);
  if (isPast(a, forms) && isPresent(b, forms)) return !words.slice(Math.max(0, index - 3), index).some((word) => BASE_AFTER.test(plain(word)));
  if (isPresent(a, forms) && isPast(b, forms)) {
    const participle = Boolean(forms.fromParticiple(b)) && words.slice(Math.max(0, index - 3), index).some((word) => BE.has(plain(word)) || /^(?:have|has|had|haven't|hasn't|hadn't|get|got|being)$/.test(plain(word)));
    return !participle && !others.some((word) => PAST_TIME.test(word) || isPast(word, forms));
  }
  return false;
}

// Which number the words before a noun ask for: 'many', 'one' or ''.
function numberAsked(earlier) {
  const near = earlier.slice(-3).map(plain);
  for (let at = near.length - 1; at >= 0; at -= 1) {
    if (/^(?:\d+|two|three|four|five|six|seven|eight|nine|ten|many|few|several|both|these|those|all|various|different|other|some|most|lots)$/.test(near[at]) && near[at] !== '1') return 'many';
    if (near[at] === 'of' && near[at - 1] === 'one') return 'many';
    if (near[at] === 'of' && at === near.length - 2 && plain(earlier.at(-4) || '') === 'one') return 'many';
    if (/^(?:one|each|every|an?|this|that|another|1)$/.test(near[at])) return 'one';
  }
  return '';
}

// `role` is 'precise' (trained on planted errors, very few false alarms) or 'broad' (trained on
// learner-like errors: finds missing and extra words, less careful).
export function acceptModelEdit({ words, index, before, after, prob, role, forms }) {
  const a = plain(before);
  const b = plain(after);
  if (/[\p{N}_@/\\]/u.test(before + after)) return false;
  if (before && !/^[\p{L}\p{M}]+(?:'\p{L}+)?$/u.test(before)) return false;
  const category = editCategory(before, after, forms);
  // Capitals are left to the rules, which know variables ("i"), commands ("git") and "van Gogh".
  if (category === 'case') return false;
  const previous = plain(words[index - 1] || '');
  const next = plain(words[index + 1] || '');
  if (next === '-' || previous === '-') return false;
  // "Lets users export data", "Adds a filter": a description without its subject.
  if (index === 0 && (forms.fromThird(a) || a === 'lets') && (forms.isBase(b) || b === 'let')) return false;
  if (words[index - 1] === 'i' && a === 'is') return false;
  // "So, too, have the others"
  if (a === 'too' && /^(?:,|so|me|you|him|her|us|them)$/.test(previous)) return false;
  if (a === 'used' && next === 'to') return false;
  // "will rain" -> "will rains": the basic form is right after a helping verb.
  if (forms.isBase(a) && !forms.isBase(b) && (forms.fromThird(b) || (forms.fromPast(b) && !forms.fromParticiple(b))) && words.slice(Math.max(0, index - 2), index).some((word) => MODALS.has(plain(word)) || /^(?:do|does|did|don't|doesn't|didn't)$/.test(plain(word)))) return false;
  // "If it gets worse then call me", "Prices were lower then."
  if (a === 'then' && b === 'than' && (!/\p{L}|\d/u.test(next) || !/(?:er|worse|more|less|other|later)$/.test(previous) || words.slice(0, index).some((word) => /^(?:if|when|once|unless|until|after|whenever|as|first)$/i.test(word)))) return false;
  // Acronyms, and capitalised words inside a sentence, are names.
  if (/^\p{Lu}{2,}$/u.test(before)) return false;
  if (before && index > 0 && /^\p{Lu}/u.test(before) && a !== 'i' && !/^[.!?:"“]$/u.test(words[index - 1])) return false;
  if (isNegative(a) !== isNegative(b) && category !== 'apostrophe' && category !== 'confusion') return false;
  if (!category) {
    // An unlisted small slip in the same word, only from the careful model.
    return role === 'precise' && prob >= 0.85 && letters(a)[0] === letters(b)[0] && Math.abs(a.length - b.length) <= 3;
  }
  if (!after && (previous === a || next === a) && (MAY_REPEAT.has(a) || a === 'will')) return false;
  // "We'll" -> "well" is another word; "question's" -> "questions" is a correction.
  if (category === 'apostrophe' && a.includes("'") && !b.includes("'") && !/'s$/.test(a)) return false;
  if (before && after && (category === 'verb-form' || category === 'agreement') && unsupportedTense(a, b, words, index, forms)) return false;
  // "think about" and "think of" are both right.
  if (/^(?:about of|of about)$/.test(`${a} ${b}`) && forms.isBase(plain(words[index - 1] || ''))) return false;
  // "a sad song" needs its article; "a sad songs" does not.
  if (!after && /^an?$/.test(a) && !words.slice(index + 1, index + 4).some((word) => /[^s]s$/i.test(word)) && prob < 0.97) return false;
  // A plural stays unless something before it asks for one thing ("a cars"): "the popups module".
  if (category === 'number' && forms.sameNoun(a, b) && /[^s]s$/.test(a) && a.length > b.length && !forms.sameVerb(a, b) && !words.slice(Math.max(0, index - 3), index).some((word) => /^(?:an?|one|each|every|this|that|another|much|less|little)$/.test(plain(word)))) return false;
  // Otherwise one or many is the writer's meaning, and "a happier life" never becomes "lives".
  if (category === 'number' && forms.sameNoun(a, b) && !forms.sameVerb(a, b)) {
    const asked = numberAsked(words.slice(0, index));
    if (b.length > a.length ? asked === 'one' || (!asked && prob < 0.9) : asked !== 'one' && !/^(?:much|less|little)$/.test(previous)) return false;
  }
  if (role === 'precise') return true;
  if (category === 'punctuation') return false;
  if (!after) {
    if (previous === a || next === a) return true;
    if (index === 0 || (BE.has(a) && forms.fromGerund(plain(words[index + 1] || '')))) return false;
    // "all of the files" and "outside of work" are fine as they are.
    if (a === 'of' && /^(?:all|both|half|inside|outside|off)$/.test(plain(words[index - 1] || ''))) return false;
    return DELETABLE.has(a) && prob >= (PREPOSITIONS.has(a) && a !== 'to' ? 0.85 : ARTICLES.has(a) ? 0.8 : BE.has(a) ? 0.85 : 0.7);
  }
  if (!before) return INSERTABLE.has(b) && prob >= (b === 'the' ? 0.8 : 0.7);
  if (category === 'article' && (a === 'the' || b === 'the')) return prob >= 0.85;
  if (category === 'number') return prob >= 0.7;
  // "are looking" -> "look" is a change of tense, not a correction.
  if (category === 'verb-form' && BE.has(plain(words[index - 1] || '')) && forms.fromGerund(a) && !forms.fromParticiple(b)) return false;
  return prob >= (category === 'preposition' ? 0.8 : 0.7);
}

const SAFE = list('article agreement apostrophe case quantity number verb-form');
// Nouns for a group or a mass of facts, singular or plural by variety of English and by meaning.
const GROUP = /\b(?:team|teams|government|committee|staff|family|company|police|data|media|public|audience|crew|board|band|club|council|group|majority|minority|couple|number|jury|army|class|crowd|department|parliament|management|press|faculty|ministry|union|party|orchestra|firm|navy|congregation|panel|squad|side|association|corporation|cabinet|opposition|enemy|generation|population|variety|range|rest|half|percent|pair|none|gang|choir|cast|agency|bank)\b/i;
const INSTITUTION = /^(?:hospital|university)$/i;

// Corrections that depend on the writer's English: '' = no matter, 'review' = the writer decides,
// 'drop' = right as it is in this dialect.
export function dialectVerdict({ sentence, start, end, before, after, dialect }) {
  const verb = /^(?:is|are|was|were|has|have|does|do|isn't|aren't|wasn't|weren't|hasn't|haven't|doesn't|don't|\p{L}+)$/iu;
  const a = plain(before);
  const b = plain(after);
  const other = dialect === 'american' ? 'review' : 'drop';
  const numberOnly = /^(?:is are|are is|was were|were was|has have|have has|does do|do does|isn't aren't|aren't isn't|wasn't weren't|weren't wasn't|hasn't haven't|haven't hasn't|doesn't don't|don't doesn't)$/.test(`${a} ${b}`) || (verb.test(a) && (`${a}s` === b || `${b}s` === a || `${a}es` === b || `${b}es` === a));
  if (numberOnly) {
    const earlier = sentence.slice(0, start).split(/[,;:]/).at(-1).trim().split(/\s+/).slice(-5);
    if (GROUP.test(earlier.join(' '))) return other;
    // "Arsenal have won", "England are batting": a team or company as people.
    if (/^\p{Lu}\p{Ll}/u.test(earlier.at(-1) || '') && !/^(?:He|She|It|This|That|There|Who|What|Everyone|Everybody|Nobody|Someone)$/.test(earlier.at(-1)) && /^(?:are|were|have|do|aren't|weren't|haven't|don't)$/.test(a)) return other;
    // "The government, which is led by ..., have argued"
    if (GROUP.test(sentence.slice(0, start))) return 'review';
  }
  const the = /(?:^|\s)the(?:\s|$)/;
  if (the.test(` ${b} `) && !the.test(` ${a} `)) {
    const noun = b.split(/\s+/).at(-1) === 'the' ? sentence.slice(end).trim().split(/[^\p{L}]/u)[0] : b.split(/\s+/).at(-1);
    if (INSTITUTION.test(noun)) return other;
  }
  return '';
}

// 'high' = safe for "Fix all". Anything that may depend on what the writer meant is 'review'.
// `previous`: the words before the edit, nearest last.
export function editConfidence({ before, after, prob, role, forms, previous = [], following = '' }) {
  const category = editCategory(before, after, forms);
  // Another tense is another statement.
  if (/^(?:am|is|are) (?:was|were)$|^(?:was|were) (?:am|is|are)$/.test(`${plain(before)} ${plain(after)}`)) return 'review';
  // Prepositions and "the" depend on what is meant ("good in French", "to change").
  if (category === 'preposition' || (category === 'article' && (plain(before) === 'the' || plain(after) === 'the'))) return 'review';
  // Only small function words may be added or removed in one click.
  if ((category === 'missing-word' && !INSERTABLE.has(plain(after))) || (category === 'extra-word' && !DELETABLE.has(plain(before)))) return 'review';
  if (category === 'quantity' && !/(?:[^s]s|people|children|men|women)$/.test(following)) return 'review';
  const near = previous.slice(-3).map(plain);
  const last = near.at(-1) || '';
  // "to buy" -> "to buying", "listen" -> "listening" need a word that asks for the "-ing" form.
  // "made a judge appoint" -> "appointed": another tense is another statement.
  if (category === 'verb-form' && forms.isBase(plain(before)) && isPast(plain(after), forms) && !near.some((word) => BE.has(word) || /^(?:have|has|had|haven't|hasn't|hadn't)$/.test(word))) return 'review';
  if (category === 'verb-form' && forms.fromGerund(plain(after)) && !(BE.has(last) && /^(?:i|you|he|she|it|we|they|not)$/.test(near.at(-2) || '')) && !(PREPOSITIONS.has(last) && last !== 'to')) return 'review';
  // One or many is the writer's meaning unless a word before the noun says which.
  if (category === 'number') {
    const longer = plain(after).length > plain(before).length;
    if (numberAsked(previous) !== (longer ? 'many' : 'one') || /^(?:all|other|some|most|different|various)$/.test(near.findLast((word) => /^(?:all|other|some|most|different|various)$/.test(word)) || '')) return 'review';
  }
  if (role === 'precise') return prob >= 0.9 && category ? 'high' : 'review';
  return prob >= 0.85 && SAFE.has(category) ? 'high' : 'review';
}
