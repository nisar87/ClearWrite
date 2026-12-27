// Downloads the on-device grammar models listed in assets/models/grammar-model.json into
// assets/models/<name>/, pinned to a revision and verified by SHA-256. Run at build time
// (npm run model:fetch); the app never downloads anything at runtime.
// A "derived" file is made here from a pinned download: the published float weights are verified,
// converted to int8 (scripts/quantize-onnx-model.js) and the result is verified against its own
// pinned SHA-256. The large float file is not kept.
// With --record, uses the latest revisions and prints the hashes to pin (no verification).
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { quantizeOnnxModel } from './quantize-onnx-model.js';

const root = fileURLToPath(new URL('../assets/models/', import.meta.url));
const manifest = JSON.parse(await readFile(path.join(root, 'grammar-model.json'), 'utf8'));
const record = process.argv.includes('--record');
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function installed(file, expected) {
  try { return sha256(await readFile(file)) === expected; } catch { return false; }
}

async function download(repo, revision, file, expected) {
  let failure;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(`https://huggingface.co/${repo}/resolve/${revision}/${file}`);
      if (!response.ok) throw new Error(`Download failed (${response.status}): ${file}`);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (!record && sha256(bytes) !== expected) throw new Error(`Checksum mismatch for ${file}`);
      return bytes;
    } catch (error) { failure = error; }
  }
  throw failure;
}

// Written under a temporary name first, so an interrupted run never leaves half a model behind.
async function save(destination, bytes) {
  await mkdir(path.dirname(destination), { recursive: true });
  await writeFile(`${destination}.part`, bytes);
  await rename(`${destination}.part`, destination);
}

for (const model of manifest.models) {
  let { revision } = model;
  if (record) revision = (await (await fetch(`https://huggingface.co/api/models/${model.repo}`)).json()).sha;
  if (!revision) throw new Error(`${model.name} has no pinned revision; run with --record and pin it.`);
  const target = path.join(root, model.name);
  const recorded = { files: {}, derived: {} };
  for (const [file, expected] of Object.entries(model.files)) {
    const destination = path.join(target, file);
    if (!record && await installed(destination, expected)) continue;
    const bytes = await download(model.repo, revision, file, expected);
    recorded.files[file] = sha256(bytes);
    await save(destination, bytes);
  }
  for (const [file, { source, sourceSha256, sha256: expected }] of Object.entries(model.derived || {})) {
    const destination = path.join(target, file);
    if (!record && await installed(destination, expected)) continue;
    console.log(`Preparing ${model.name}/${file} (one large download)...`);
    const original = await download(model.repo, revision, source, sourceSha256);
    const bytes = quantizeOnnxModel(original);
    if (!record && sha256(bytes) !== expected) throw new Error(`Checksum mismatch for the converted ${file}`);
    recorded.derived[file] = { source, sourceSha256: sha256(original), sha256: sha256(bytes) };
    await save(destination, bytes);
  }
  if (record) console.log(JSON.stringify({ name: model.name, revision, ...recorded }, null, 2));
  else console.log(`Grammar model ready: ${model.name} @ ${revision.slice(0, 12)}`);
}
// Models used by earlier versions must not end up in a package.
if (!record) for (const name of manifest.retired || []) await rm(path.join(root, name), { recursive: true, force: true });
