// One short, friendly sentence for each kind of correction, for the suggestion card.
import { editCategory } from './model-filter.js';

const HOMOPHONES = {
  "you're": '“You’re” means “you are”.', your: '“Your” shows that something belongs to you.',
  "it's": '“It’s” means “it is” or “it has”.', its: '“Its” shows that something belongs to it.',
  "they're": '“They’re” means “they are”.', their: '“Their” shows that something belongs to them.', there: '“There” is a place, or starts “there is” and “there are”.',
  too: '“Too” means “also” or “more than enough”.', to: 'Use “to” before a place, a person or a verb.', than: 'Use “than” to compare; “then” is about time.', then: '“Then” is about time; “than” compares.',
  whether: '“Whether” introduces a choice; “weather” is rain or sunshine.', lose: '“Lose” means to no longer have; “loose” means not tight.', affect: '“Affect” is the verb: to change something.', effect: '“Effect” is the noun: the result.',
  accept: '“Accept” means to say yes; “except” means “but not”.', quiet: '“Quiet” means without noise.', quite: '“Quite” means “rather”.', "who's": '“Who’s” means “who is”.', whose: '“Whose” asks who something belongs to.',
  hear: 'You “hear” with your ears; “here” is a place.', buy: '“Buy” means to pay for something.', were: '“Were” is the past of “are”; “where” asks about a place.', where: '“Where” asks about a place.', have: 'Write “have” here; “of” only sounds similar.', whole: '“Whole” means complete.',
};
const AGREEMENT = {
  has: 'Use “has” with he, she, it or one thing.', have: 'Use “have” with I, you, we, they or several things.', is: 'Use “is” with one person or thing.', are: 'Use “are” with you, we, they or several things.',
  was: 'Use “was” with I or with one person or thing.', were: 'Use “were” with you, we, they or several things.', does: 'Use “does” with he, she, it or one thing.', do: 'Use “do” with I, you, we, they or several things.',
  "doesn't": 'Use “doesn’t” with he, she, it or one thing.', "don't": 'Use “don’t” with I, you, we, they or several things.',
};
const plain = (value) => value.trim().toLowerCase().replace(/’/g, "'");

export function grammarFinding(before, after, forms) {
  const a = plain(before);
  const b = plain(after);
  const category = editCategory(before, after, forms);
  switch (category) {
    case 'case': return { kind: 'Capitalization', message: b === 'i' ? 'The word “I” is always a capital letter.' : 'This word starts with a capital letter here.' };
    case 'article':
      if (!a) return { kind: 'Grammar', message: b === 'the' ? 'This noun needs “the” in front of it.' : `A single thing needs “${b}” in front of it.` };
      if (!b) return { kind: 'Grammar', message: `No “${a}” is needed here.` };
      if (b === 'an' && a === 'a') return { kind: 'Grammar', message: 'Use the article “an” before a vowel sound.' };
      if (b === 'a' && a === 'an') return { kind: 'Grammar', message: 'Use the article “a” before a consonant sound.' };
      return { kind: 'Grammar', message: `“${b}” is the usual article here.` };
    case 'missing-word': return { kind: 'Grammar', message: `The word “${b}” is missing here.` };
    case 'extra-word': return { kind: 'Grammar', message: `The word “${a}” is not needed here.` };
    case 'punctuation': return { kind: 'Punctuation', message: 'A punctuation mark is missing here.' };
    case 'apostrophe': return { kind: 'Punctuation', message: b.includes("'") ? `“${after.trim()}” needs an apostrophe.` : 'No apostrophe is needed here.' };
    case 'confusion': return { kind: 'WordChoice', message: HOMOPHONES[b] || `“${after.trim()}” is the word that fits here; “${before.trim()}” is easy to confuse with it.` };
    case 'agreement': return { kind: 'Grammar', message: AGREEMENT[b] || `“${after.trim()}” fits the subject and time of this sentence.` };
    case 'pronoun': return { kind: 'Grammar', message: `Use “${after.trim()}” in this position.` };
    case 'quantity': return { kind: 'Grammar', message: /many|few/.test(b) ? `Use “${b}” with things you can count.` : `Use “${b}” with things you cannot count.` };
    case 'preposition': return { kind: 'Grammar', message: `“${after.trim()}” is the usual word here.` };
    case 'number': return { kind: 'Grammar', message: b.length > a.length ? `“${after.trim()}” is the form that fits here.` : `Use “${after.trim()}” without the plural ending here.` };
    case 'verb-form': return { kind: 'Grammar', message: `“${after.trim()}” is the right form of the verb here.` };
    default: return { kind: 'Grammar', message: `“${after.trim()}” fits this sentence better.` };
  }
}

// Harper's own messages are kept unless they are long or technical.
const HARPER = {
  Spelling: (after) => (after ? `Did you mean “${after}”?` : 'This word is not in the dictionary.'),
  Repetition: () => 'This word is written twice.',
};
export function harperMessage(kind, message, before, after) {
  if (kind === 'Spelling') return HARPER.Spelling(after);
  if (/^an?$/i.test(before) && /^an?$/i.test(after)) return `Use the article “${after.toLowerCase()}” before a ${after.toLowerCase() === 'an' ? 'vowel' : 'consonant'} sound.`;
  const words = before.trim().toLowerCase().split(/\s+/);
  if (words.length === 2 && words[0] === words[1]) return HARPER.Repetition();
  const first = String(message || '').replace(/`([^`]*)`/g, '“$1”').split(/(?<=[.!?])\s/)[0].trim();
  return first && first.length <= 110 ? first : after ? `“${after.trim()}” is better here.` : 'This can be left out.';
}
