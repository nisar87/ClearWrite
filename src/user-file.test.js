import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createUserFile, loadProblem } from './user-file.js';

async function inFolder(run) {
  const folder = await mkdtemp(path.join(tmpdir(), 'clearwrite-file-'));
  try { await run(folder); } finally { await rm(folder, { recursive: true, force: true }); }
}

test('a missing file is a new one, and saving then loading gives the data back', () => inFolder(async (folder) => {
  const file = createUserFile(path.join(folder, 'new/data.json'));
  assert.deepEqual(await file.load(JSON.parse), { value: undefined, problem: '' });
  await Promise.all([file.save(() => '{"a":1}'), file.save(() => '{"a":2}')]);
  assert.deepEqual((await file.load(JSON.parse)).value, { a: 2 });
  await writeFile(path.join(folder, 'new/data.json.3066fe2d-c839-4806-9246-1f7a3e4de124.tmp'), '');
  await file.load(JSON.parse);
  assert.deepEqual(await readdir(path.join(folder, 'new')), ['data.json'], 'no temporary files stay behind');
}));

test('a damaged file is kept under another name before anything is saved', () => inFolder(async (folder) => {
  await writeFile(path.join(folder, 'data.json'), '{"words":["precious"');
  const file = createUserFile(path.join(folder, 'data.json'));
  assert.equal((await file.load(JSON.parse)).problem, 'damaged');
  await file.save(() => '{}');
  const kept = (await readdir(folder)).find((name) => name.includes('.damaged-'));
  assert.equal(await readFile(path.join(folder, kept), 'utf8'), '{"words":["precious"');
}));

test('a file that cannot be opened is never saved over', () => inFolder(async (folder) => {
  await mkdir(path.join(folder, 'data.json'));
  const file = createUserFile(path.join(folder, 'data.json'));
  assert.equal((await file.load(JSON.parse)).problem, 'unreadable');
  await assert.rejects(file.save(() => '{}'), /nothing was saved over it/);
  assert.match(loadProblem('The dictionary', 'unreadable'), /left unchanged/);
}));
