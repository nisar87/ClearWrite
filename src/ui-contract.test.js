import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (file) => readFileSync(new URL(`../public/${file}`, import.meta.url), 'utf8');
const idsIn = (html) => new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]));
const idsUsed = (script) => new Set([...script.matchAll(/\$\(\s*['`]([a-z0-9-]+)['`]\s*\)/g)].map((match) => match[1]));

for (const [page, script] of [['index.html', 'app.js'], ['assistant.html', 'assistant.js'], ['card.html', 'card.js']]) {
  test(`every element ${script} looks up exists in ${page}`, () => {
    const present = idsIn(read(page));
    const missing = [...idsUsed(read(script))].filter((id) => !present.has(id));
    assert.deepEqual(missing, []);
  });
}

test('every page loads the shared design tokens before its own styles', () => {
  for (const page of ['index.html', 'assistant.html', 'badge.html', 'card.html']) {
    const html = read(page);
    const tokens = html.indexOf('tokens.css');
    assert.ok(tokens > 0, `${page} does not load tokens.css`);
    assert.ok([...html.matchAll(/href="\.?\/?([a-z-]+\.css)"/g)].every((match) => match[1] === 'tokens.css' || html.indexOf(match[1]) > tokens), `${page} loads a stylesheet before tokens.css`);
  }
});

test('no page uses inline scripts, inline styles or outside content', () => {
  for (const page of ['index.html', 'assistant.html', 'badge.html', 'card.html', 'underlines.html']) {
    const html = read(page);
    assert.match(html, /Content-Security-Policy" content="default-src 'self'; style-src 'self'; script-src 'self';/, page);
    assert.doesNotMatch(html, /\sstyle="|<style|\son[a-z]+="|<script(?![^>]*\ssrc=)|unsafe-inline/, page);
    assert.doesNotMatch(html, /(?:src|href)="(?:https?:)?\/\//, page);
  }
});

test('the popups build their content without parsing HTML', () => {
  for (const script of ['card.js', 'badge.js', 'underlines.js']) {
    assert.doesNotMatch(read(script), /innerHTML|outerHTML|insertAdjacentHTML|document\.write/, script);
  }
});

test('every action the popups send exists in the preload bridge', () => {
  const preload = readFileSync(new URL('./preload.cjs', import.meta.url), 'utf8');
  const offered = new Set([...preload.matchAll(/^\s+(\w+): \(/gm)].map((match) => match[1]));
  for (const script of ['card.js', 'badge.js', 'underlines.js']) {
    const source = read(script);
    const used = [...source.matchAll(/(?:call|send)\([^'\n]*'(\w+)'/g), ...source.matchAll(/'(card[A-Z]\w+)'/g), ...source.matchAll(/api\??\.(\w+)\(/g)].map((match) => match[1]);
    assert.ok(used.length >= 3, script);
    assert.deepEqual([...new Set(used)].filter((name) => !offered.has(name)), [], script);
  }
});

test('every icon the popup uses is defined', () => {
  const html = read('card.html');
  const defined = new Set([...html.matchAll(/<symbol id="([^"]+)"/g)].map((match) => match[1]));
  const used = [...html.matchAll(/<use href="#([^"]+)"/g), ...read('card.js').matchAll(/'#?(i-[a-z-]+)'/g)].map((match) => match[1]);
  assert.deepEqual(used.filter((id) => !defined.has(id)), []);
});

test('every icon the main window uses is defined', () => {
  const html = read('index.html');
  const defined = new Set([...html.matchAll(/<symbol id="([^"]+)"/g)].map((match) => match[1]));
  const used = [...html.matchAll(/<use href="#([^"]+)"/g), ...read('app.js').matchAll(/'#(i-[a-z-]+)'/g)].map((match) => match[1]);
  assert.deepEqual(used.filter((id) => !defined.has(id)), []);
});

test('every settings tab has a panel', () => {
  const html = read('index.html');
  const tabs = [...html.matchAll(/data-tab="([^"]+)"/g)].map((match) => match[1]);
  const panels = [...html.matchAll(/data-panel="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(tabs, panels);
});

test('every About link names an address the main process allows', () => {
  const main = readFileSync(new URL('./main.js', import.meta.url), 'utf8');
  const block = main.slice(main.indexOf('const ABOUT_LINKS = {'), main.indexOf('};', main.indexOf('const ABOUT_LINKS = {')));
  const allowed = new Set([...block.matchAll(/^\s+'?([a-z-]+)'?: 'https:\/\/[^']+',$/gm)].map((match) => match[1]));
  const used = [...read('index.html').matchAll(/data-link="([^"]+)"/g)].map((match) => match[1]);
  assert.ok(used.length >= 10);
  assert.deepEqual(used.filter((name) => !allowed.has(name)), []);
  for (const url of block.matchAll(/'(https:\/\/[^']+)'/g)) assert.match(url[1], /^https:\/\/(nisarworks\.com\/|github\.com\/nisar87(\/|$))/);
});
