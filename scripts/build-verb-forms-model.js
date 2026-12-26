// Build-time only: makes assets/offline/verb-forms.json.gz, the small verb table the grammar rules
// use, from the pinned verb table of the grammar model (npm run model:fetch first) and the bundled
// word-frequency list. Format: { base: [third person, -ing, past, past participle] }.
import { readFile, writeFile } from 'node:fs/promises';
import { gunzipSync, gzipSync } from 'node:zlib';

const root = new URL('../assets/', import.meta.url);
const table = await readFile(new URL('models/gector-bert-en/verb-form-vocab.txt', root), 'utf8');
const { unigrams } = JSON.parse(gunzipSync(await readFile(new URL('offline/english.json.gz', root))));
const common = new Set(unigrams.map(([word]) => word));
const order = { VBZ: 0, VBG: 1, VBD: 2, VBN: 3 };
const forms = {};
for (const line of table.split('\n')) {
  const match = line.trim().match(/^([a-z]+)_([a-z]+):VB_(VBZ|VBG|VBD|VBN)$/);
  if (!match || !common.has(match[1])) continue;
  forms[match[1]] ??= [];
  // Where two spellings exist the first listed is kept; the worker checks it against the dialect.
  forms[match[1]][order[match[3]]] ??= match[2];
}
const complete = Object.fromEntries(Object.entries(forms).filter(([, list]) => [0, 1, 2, 3].every((index) => list[index])).sort(([a], [b]) => (a < b ? -1 : 1)));
await writeFile(new URL('offline/verb-forms.json.gz', root), gzipSync(JSON.stringify(complete), { level: 9 }));
console.log(`${Object.keys(complete).length} verbs`);
