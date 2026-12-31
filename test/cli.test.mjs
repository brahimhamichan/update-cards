import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { CARDS, ENDPOINT, ROOT, dataBlock, tempDir } from './helpers.mjs';

const URL_SECRET = 'https://hooks.example.test/secret-path-123';
// A prompt that carries the answer once, for webhooks the renderer can't look up in T3.
const PROMPT_DIR = tempDir();
const STATE_DIR = tempDir();
const GOOD_PROMPT = join(PROMPT_DIR, 'prompt.txt');
writeFileSync(GOOD_PROMPT, 'update-cards response for request req_mine.\n\n{{body}}\n');
function run(args, env = {}) {
  const clean = { ...process.env, T3_STATE_DB: join(PROMPT_DIR, 'no-t3.sqlite') };
  delete clean.UPDATE_CARDS_WEBHOOK_URL;
  // Never the real card state store or its local index.
  clean.UPDATE_CARDS_STATE_URL = '';
  clean.UPDATE_CARDS_LINKS = '';
  clean.UPDATE_CARDS_STATE_DIR = join(STATE_DIR, 'index');
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts/render.mjs'), ...args], { cwd: ROOT, encoding: 'utf8', env: { ...clean, ...env } });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
const writeCard = (dir, name, card) => (writeFileSync(join(dir, name), JSON.stringify(card)), join(dir, name));

test('--check exit codes', () => {
  const dir = tempDir();
  const good = writeCard(dir, 'good.json', CARDS['yes-no']);
  const bad = writeCard(dir, 'bad.json', { ...CARDS['yes-no'], bogus: 1 });
  assert.equal(run(['--check', good]).code, 0);
  const r = run(['--check', good, bad]);
  assert.equal(r.code, 1);
  assert.match(r.out, /bogus/);
  assert.equal(run(['--check', join(dir, 'missing.json')]).code, 1);
  assert.equal(run(['--check', 'examples/yes-no.json']).code, 0);
});

test('--webhook-url is refused', () => {
  const dir = tempDir();
  const card = writeCard(dir, 'c.json', CARDS['yes-no']);
  for (const args of [['--webhook-url', URL_SECRET], [`--webhook-url=${URL_SECRET}`]]) {
    const r = run(['-c', card, '-o', join(dir, 'o.html'), ...args]);
    assert.notEqual(r.code, 0);
    assert.ok(!(r.out + r.err).includes('secret-path-123'));
  }
});

test('preview render writes a file and reports mode', () => {
  const dir = tempDir();
  const card = writeCard(dir, 'c.json', CARDS['yes-no']);
  const out = join(dir, 'o.html');
  const refused = run(['-c', card, '-o', out]);
  assert.notEqual(refused.code, 0);
  assert.match(refused.err, /no webhook/);
  const r = run(['-c', card, '-o', out, '--demo']);
  assert.equal(r.code, 0, r.err);
  const summary = JSON.parse(r.out);
  assert.equal(summary.mode, 'preview');
  assert.equal(dataBlock(readFileSync(out, 'utf8')).endpoint, null);
});

test('--webhook-env reads the env var and never prints the URL', () => {
  const dir = tempDir();
  const card = writeCard(dir, 'c.json', CARDS['yes-no']);
  const out = join(dir, 'o.html');
  const r = run(['-c', card, '-o', out, '--webhook-env', '--prompt-file', GOOD_PROMPT], { UPDATE_CARDS_WEBHOOK_URL: URL_SECRET });
  assert.equal(r.code, 0, r.err);
  const summary = JSON.parse(r.out);
  assert.equal(summary.mode, 'live');
  assert.match(summary.requestId, /^req_[A-Za-z0-9_-]+$/);
  assert.ok(!(r.out + r.err).includes('secret-path-123') && !(r.out + r.err).includes('hooks.example.test'));
  const data = dataBlock(readFileSync(out, 'utf8'));
  assert.equal(data.endpoint, URL_SECRET);
  assert.equal(data.requestId, summary.requestId);
});

test('--webhook-env NAME, --request-id, and unset env failure', () => {
  const dir = tempDir();
  const card = writeCard(dir, 'c.json', CARDS['yes-no']);
  const out = join(dir, 'o.html');
  const ok = run(['-c', card, '-o', out, '--webhook-env', 'MY_HOOK', '--request-id', 'req_mine', '--prompt-file', GOOD_PROMPT], { MY_HOOK: ENDPOINT });
  assert.equal(ok.code, 0, ok.err);
  assert.equal(JSON.parse(ok.out).requestId, 'req_mine');
  const bad = run(['-c', card, '-o', out, '--webhook-env']);
  assert.notEqual(bad.code, 0);
  assert.match(bad.err, /UPDATE_CARDS_WEBHOOK_URL/);
});

test('--webhook-file works and never prints the URL', () => {
  const dir = tempDir();
  const card = writeCard(dir, 'c.json', CARDS['yes-no']);
  const hook = join(dir, 'hook.local.json');
  writeFileSync(hook, JSON.stringify({ webhookUrl: URL_SECRET }));
  const out = join(dir, 'o.html');
  const r = run(['-c', card, '-o', out, '--webhook-file', hook, '--prompt-file', GOOD_PROMPT]);
  assert.equal(r.code, 0, r.err);
  assert.ok(!(r.out + r.err).includes('secret-path-123'));
  assert.equal(dataBlock(readFileSync(out, 'utf8')).endpoint, URL_SECRET);
  writeFileSync(hook, '{}');
  assert.notEqual(run(['-c', card, '-o', out, '--webhook-file', hook]).code, 0);
});

test('multiple configs, --output - and --strict', () => {
  const dir = tempDir();
  const a = writeCard(dir, 'a.json', CARDS['yes-no']);
  const b = writeCard(dir, 'b.json', CARDS['big-text']);
  const r = run(['-c', a, '-c', b, '-o', '-', '--demo']);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.startsWith('<!doctype html>'));
  assert.deepEqual(JSON.parse(r.err.trim().split('\n').pop()).cards.map((c) => c.id), ['yn', 'bt']);
  const img = writeCard(dir, 'i.json', { type: 'image-choice', id: 'i', title: 'T', options: [{ id: 'a', src: 'missing.svg', alt: 'A' }, { id: 'b', src: 'missing2.svg', alt: 'B' }] });
  assert.equal(run(['-c', img, '-o', join(dir, 'o.html'), '--demo']).code, 0);
  assert.notEqual(run(['-c', img, '-o', join(dir, 'o.html'), '--demo', '--strict']).code, 0);
});

test('invalid config fails with path-specific error and no output', () => {
  const dir = tempDir();
  const bad = writeCard(dir, 'bad.json', { ...CARDS.checklist, minChecked: 9 });
  const out = join(dir, 'o.html');
  const r = run(['-c', bad, '-o', out]);
  assert.notEqual(r.code, 0);
  assert.match(r.err, /minChecked/);
  assert.throws(() => readFileSync(out));
});

test('live cards save to the card state store; the key is kept per request id and reused', () => {
  const dir = tempDir();
  const card = writeCard(dir, 'c.json', CARDS['yes-no']);
  const index = join(dir, 'index');
  const env = { UPDATE_CARDS_WEBHOOK_URL: URL_SECRET, UPDATE_CARDS_STATE_URL: 'https://store.example.test/', UPDATE_CARDS_STATE_DIR: index };
  const render = (out, extra = []) => run(['-c', card, '-o', join(dir, out), '--webhook-env', '--request-id', 'req_mine', '--prompt-file', GOOD_PROMPT, ...extra], env);
  const r = render('a.html');
  assert.equal(r.code, 0, r.err);
  assert.equal(JSON.parse(r.out).saves, true);
  const html = readFileSync(join(dir, 'a.html'), 'utf8');
  const { state } = dataBlock(html);
  assert.match(state.url, /^https:\/\/store\.example\.test\/v1\/state\/[A-Za-z0-9_-]{24}$/);
  assert.match(html, /connect-src https:\/\/hooks\.example\.test https:\/\/store\.example\.test;/);
  const record = JSON.parse(readFileSync(join(index, 'req_mine.json'), 'utf8'));
  assert.equal(record.stateUrl, state.url);
  assert.deepEqual(record.cards, ['yn']);
  assert.equal(render('b.html').code, 0);
  assert.equal(dataBlock(readFileSync(join(dir, 'b.html'), 'utf8')).state.url, state.url, 'same request id, same saved answers');
  assert.equal(render('c.html', ['--no-state']).code, 0);
  assert.equal(dataBlock(readFileSync(join(dir, 'c.html'), 'utf8')).state, undefined);
  // Preview cards (no webhook) never save.
  const p = run(['-c', card, '-o', join(dir, 'p.html'), '--demo'], { UPDATE_CARDS_STATE_URL: 'https://store.example.test', UPDATE_CARDS_STATE_DIR: join(dir, 'none') });
  assert.equal(p.code, 0, p.err);
  assert.equal(dataBlock(readFileSync(join(dir, 'p.html'), 'utf8')).state, undefined);
  assert.ok(!existsSync(join(dir, 'none')));
});
