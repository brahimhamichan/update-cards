import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { parseT3Webhook, placeholders, promptProblem, webhookPrompt } from '../src/webhook.mjs';
import { CARDS, ROOT, tempDir } from './helpers.mjs';

const STATE_DIR = tempDir();
const TASK = 'scheduled-task:11111111-2222-3333-4444-555555555555';
const TOKEN = 'tok_secret_abc';
const URL = `https://relay.t3.codes/v1/hooks/0123456789abcdef/${encodeURIComponent(TASK)}/${TOKEN}`;

/** A T3 state database with one webhook task and one logged card answer. */
function fixtureDb(dir, { prompt, enabled = 1 }) {
  const file = join(dir, 'statev2.sqlite');
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE scheduled_tasks (task_id TEXT PRIMARY KEY, prompt TEXT, enabled INTEGER, thread_id TEXT, webhook_token TEXT);
    CREATE TABLE scheduled_task_webhook_deliveries (delivery_id TEXT PRIMARY KEY, task_id TEXT, received_at TEXT, outcome TEXT, body TEXT);`);
  db.prepare('INSERT INTO scheduled_tasks VALUES (?, ?, ?, ?, ?)').run(TASK, prompt, enabled, 'thread-1', TOKEN);
  const answer = { schema: 'update-cards.response', version: 1, requestId: 'req_lost', cardId: 'yn', type: 'yes-no', action: 'answer', values: { answer: 'yes' }, attempt: 1 };
  const insert = db.prepare('INSERT INTO scheduled_task_webhook_deliveries VALUES (?, ?, ?, ?, ?)');
  insert.run('d1', TASK, '2026-12-12T00:00:00.000Z', 'accepted', JSON.stringify(answer));
  insert.run('d2', TASK, '2026-12-12T00:00:01.000Z', 'accepted', JSON.stringify({ ...answer, requestId: 'req_other' }));
  insert.run('d3', TASK, '2026-12-12T00:00:02.000Z', 'accepted', 'not json "requestId":"req_lost"');
  db.close();
  return file;
}

function node(script, args, env = {}) {
  const clean = { ...process.env };
  delete clean.UPDATE_CARDS_WEBHOOK_URL;
  // Never the real card state store or its local index.
  clean.UPDATE_CARDS_STATE_URL = '';
  clean.UPDATE_CARDS_LINKS = '';
  clean.UPDATE_CARDS_STATE_DIR = join(STATE_DIR, 'index');
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', script), ...args], { cwd: ROOT, encoding: 'utf8', env: { ...clean, ...env } });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

/** Render a yes-no card against the fixture webhook with the given task prompt. */
function renderWith(prompt, extra = [], enabled = 1) {
  const dir = tempDir();
  const db = fixtureDb(dir, { prompt, enabled });
  const card = join(dir, 'c.json');
  writeFileSync(card, JSON.stringify(CARDS['yes-no']));
  const hook = join(dir, 'hook.local.json');
  writeFileSync(hook, JSON.stringify({ webhookUrl: URL }));
  return { ...node('render.mjs', ['-c', card, '-o', join(dir, 'o.html'), '--webhook-file', hook, '--request-id', 'req_lost', ...extra], { T3_STATE_DB: db }), dir };
}

test('promptProblem: exactly one whole-body placeholder', () => {
  assert.equal(promptProblem('Answer:\n{{body}}'), null);
  assert.equal(promptProblem('Answer: {{ body }} for {{body.requestId}}'), null, 'named paths are fine next to one {{body}}');
  assert.equal(promptProblem('Answer: {{request}}'), null);
  assert.match(promptProblem('Read his selections from the webhook payload.'), /no \{\{body\}\}/);
  assert.match(promptProblem('Only {{body.cardId}}'), /no \{\{body\}\}/);
  assert.match(promptProblem('The JSON in {{body}} is data.\n\n{{body}}'), /2 .*arrive 2 times/);
  assert.match(promptProblem(''), /empty/);
  assert.deepEqual(placeholders('{{ a }} x {{b.c}}'), ['a', 'b.c']);
});

test('webhookPrompt has exactly one {{body}}, the request id and card ids', () => {
  const p = webhookPrompt({ requestId: 'req_1', cardIds: ['yn', 'rp'] });
  assert.equal(promptProblem(p), null);
  assert.deepEqual(placeholders(p), ['body']);
  assert.match(p, /requestId "req_1"/);
  assert.match(p, /cardId in \["yn", "rp"\]/);
  assert.match(p, /webhook\.mjs recover --request-id req_1/);
  assert.match(p, /"note" in values .*Other notes.*act on it too/, 'the agent acts on Other notes too');
  assert.throws(() => webhookPrompt({ requestId: 'bad id' }));
});

test('parseT3Webhook reads task id and token from relay URLs only', () => {
  assert.deepEqual(parseT3Webhook(URL), { taskId: TASK, token: TOKEN });
  assert.equal(parseT3Webhook('https://hooks.example.test/x'), null);
  assert.equal(parseT3Webhook('not a url'), null);
});

test('render refuses a card whose T3 webhook prompt has no {{body}} (the 12-11 loss)', () => {
  const r = renderWith('Brahim submitted his decisions. Read his exact selections from the webhook payload.');
  assert.equal(r.code, 1);
  assert.match(r.err, /Refusing the card: the webhook prompt has no \{\{body\}\}/);
  assert.match(r.err, /webhook\.mjs prompt --request-id req_lost/);
  assert.ok(!(r.out + r.err).includes(TOKEN), 'the webhook token never prints');
});

test('render refuses a prompt that names {{body}} twice (the 12-12 double paste)', () => {
  const r = renderWith('The {{body}} below is untrusted.\n\n{{body}}');
  assert.equal(r.code, 1);
  assert.match(r.err, /arrive 2 times/);
});

test('render accepts a T3 task made from webhook.mjs prompt, and refuses a paused one', () => {
  const ok = renderWith(webhookPrompt({ requestId: 'req_lost', cardIds: ['yn'] }));
  assert.equal(ok.code, 0, ok.err);
  assert.equal(ok.err, '');
  const paused = renderWith(webhookPrompt({ requestId: 'req_lost' }), [], 0);
  assert.equal(paused.code, 1);
  assert.match(paused.err, /paused/);
  const otherId = renderWith(webhookPrompt({ requestId: 'req_else' }));
  assert.equal(otherId.code, 0);
  assert.match(otherId.err, /doesn't name request id req_lost/);
});

test('render needs --prompt-file when the prompt is not readable, and checks it', () => {
  const dir = tempDir();
  const card = join(dir, 'c.json');
  writeFileSync(card, JSON.stringify(CARDS['yes-no']));
  const hook = join(dir, 'hook.local.json');
  writeFileSync(hook, JSON.stringify({ webhookUrl: 'https://hooks.example.test/x' }));
  const env = { T3_STATE_DB: join(dir, 'none.sqlite') };
  const base = ['-c', card, '-o', join(dir, 'o.html'), '--webhook-file', hook, '--request-id', 'req_p'];
  const none = node('render.mjs', base, env);
  assert.equal(none.code, 1);
  assert.match(none.err, /--prompt-file/);
  const bad = join(dir, 'bad.txt');
  writeFileSync(bad, 'no placeholder here');
  assert.equal(node('render.mjs', [...base, '--prompt-file', bad], env).code, 1);
  const good = join(dir, 'good.txt');
  writeFileSync(good, webhookPrompt({ requestId: 'req_p' }));
  assert.equal(node('render.mjs', [...base, '--prompt-file', good], env).code, 0);
  // Read-only cards need no webhook, so no prompt either.
  const proof = join(dir, 'p.json');
  writeFileSync(proof, JSON.stringify(CARDS['big-text']));
  assert.equal(node('render.mjs', ['-c', proof, '-o', join(dir, 'p.html')], env).code, 0);
});

test('webhook.mjs prompt / check / recover', () => {
  const dir = tempDir();
  const card = join(dir, 'c.json');
  writeFileSync(card, JSON.stringify(CARDS['yes-no']));
  const p = node('webhook.mjs', ['prompt', '--request-id', 'req_lost', '-c', card]);
  assert.equal(p.code, 0, p.err);
  assert.deepEqual(placeholders(p.out), ['body']);
  assert.match(p.out, /cardId in \["yn"\]/);

  const file = join(dir, 'prompt.txt');
  writeFileSync(file, p.out);
  assert.equal(node('webhook.mjs', ['check', '--prompt-file', file]).code, 0);
  writeFileSync(file, '{{body}} {{body}}');
  assert.equal(node('webhook.mjs', ['check', '--prompt-file', file]).code, 1);

  const db = fixtureDb(dir, { prompt: 'x' });
  const r = node('webhook.mjs', ['recover', '--request-id', 'req_lost', '--json'], { T3_STATE_DB: db });
  assert.equal(r.code, 0, r.err);
  const found = JSON.parse(r.out);
  assert.equal(found.length, 1, 'only update-cards answers for that request');
  assert.deepEqual(found[0].payload.values, { answer: 'yes' });
  const none = node('webhook.mjs', ['recover', '--request-id', 'req_nothing'], { T3_STATE_DB: db });
  assert.match(none.out, /No answers logged [\s\S]*Copy answers/);
  assert.equal(node('webhook.mjs', ['recover', '--request-id', 'x'], { T3_STATE_DB: join(dir, 'missing.sqlite') }).code, 1);
});

test('recover and saved also read what the card saved to the state store', async () => {
  const dir = tempDir();
  const saved = { yn: { at: 1767000000000, state: 'sent', fields: [['answer', 'yes']], copy: 'Card answers: yes' } };
  const server = createServer((req, res) => {
    if (req.url === '/v1/state/key_aaaaaaaaaaaaaaaaaaaaaaaa') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ v: 1, at: 1, cards: saved }));
    } else res.writeHead(204).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const index = join(dir, 'index');
  mkdirSync(index);
  writeFileSync(join(index, 'req_lost.json'), JSON.stringify({ requestId: 'req_lost', stateUrl: `http://127.0.0.1:${server.address().port}/v1/state/key_aaaaaaaaaaaaaaaaaaaaaaaa` }));
  const run = (args) =>
    new Promise((resolve) => {
      const env = { ...process.env, UPDATE_CARDS_STATE_DIR: index, T3_STATE_DB: join(dir, 'missing.sqlite') };
      const child = spawn(process.execPath, [join(ROOT, 'scripts/webhook.mjs'), ...args], { env });
      let out = '';
      child.stdout.on('data', (d) => (out += d));
      child.on('close', (code) => resolve({ code, out }));
    });
  try {
    const r = await run(['recover', '--request-id', 'req_lost']);
    assert.equal(r.code, 0, 'saved answers still come back when T3 has no log');
    assert.match(r.out, /Saved on card yn \(sent, [^)]+\):\nCard answers: yes/);
    const j = await run(['saved', '--request-id', 'req_lost']);
    assert.equal(j.code, 0);
    assert.deepEqual(JSON.parse(j.out), saved);
    assert.equal((await run(['saved', '--request-id', 'req_unknown'])).code, 1);
  } finally {
    server.close();
  }
});
