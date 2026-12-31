#!/usr/bin/env node
// Render card configs into one self-contained HTML document.
// The webhook URL is read from an environment variable or an untracked JSON file, never from argv.

import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { loadCard, renderCards, validateCard } from '../src/index.mjs';
import { linkTemplates, stateBase, stateUrlFor, writeIndex } from '../src/state.mjs';
import { promptProblem, readT3Task } from '../src/webhook.mjs';

const USAGE = `Usage:
  node scripts/render.mjs --config <card.json> [--config <more.json>] --output <file.html|->
                          [--request-id <id>] [--title <text>] [--strict] [--demo]
                          [--webhook-env [NAME] | --webhook-file <path.local.json>] [--prompt-file <file>] [--no-state]
  node scripts/render.mjs --check <card.json>...

Webhook (opt-in; omitted = preview mode that never sends):
  --webhook-env [NAME]   read the URL from env NAME (default UPDATE_CARDS_WEBHOOK_URL)
  --webhook-file PATH    read {"webhookUrl": "..."} from an untracked JSON file
The webhook task's prompt must carry the answer: exactly one {{body}}. The renderer reads it from T3's local
database (T3_STATE_DB, default ~/.t3/userdata/statev2.sqlite); where it can't, --prompt-file PATH must hold the
exact prompt given to schedule_task. Make one with: node scripts/webhook.mjs prompt --request-id <id> -c <card.json>
A request id is generated when a webhook is used without --request-id. The summary printed
on completion lists mode, requestId, and card ids (never the URL).
Live input cards save drafts and answers to the card state store (env UPDATE_CARDS_STATE_URL, or {"stateUrl"} in
~/.config/update-cards/config.json), so they survive reloads and T3's expanded preview. The key for each request id
is kept in ~/.local/state/update-cards; read what a card saved with: node scripts/webhook.mjs recover --request-id <id>.
--no-state turns it off for one render.
Cards that take answers need a webhook, or the user's answers go nowhere. --demo renders them
without one, for tests and examples only: Send then says "Demo only" and sends nothing.`;

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

// --webhook-env takes an optional value; normalize a bare flag before parseArgs.
const argv = process.argv.slice(2);
const envFlag = argv.indexOf('--webhook-env');
if (envFlag !== -1 && (argv[envFlag + 1] === undefined || argv[envFlag + 1].startsWith('--'))) argv.splice(envFlag + 1, 0, 'UPDATE_CARDS_WEBHOOK_URL');
if (argv.some((a) => a === '--webhook-url' || a.startsWith('--webhook-url='))) {
  fail('--webhook-url is not supported: command lines leak into shell history and process lists.\nExport UPDATE_CARDS_WEBHOOK_URL and pass --webhook-env, or use --webhook-file <path.local.json>.');
}

let args;
try {
  args = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      config: { type: 'string', short: 'c', multiple: true },
      output: { type: 'string', short: 'o' },
      'request-id': { type: 'string' },
      title: { type: 'string' },
      'webhook-env': { type: 'string' },
      'webhook-file': { type: 'string' },
      check: { type: 'boolean' },
      strict: { type: 'boolean' },
      demo: { type: 'boolean' },
      'no-state': { type: 'boolean' },
      'prompt-file': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
} catch (error) {
  fail(`${error.message}\n\n${USAGE}`);
}
const { values: opts, positionals } = args;
if (opts.help) {
  process.stdout.write(`${USAGE}\n`);
  process.exit(0);
}

const files = [...(opts.config ?? []), ...positionals];
if (!files.length) fail(USAGE);

if (opts.check) {
  let bad = 0;
  for (const file of files) {
    let errors;
    try {
      errors = validateCard(loadCard(file));
    } catch (error) {
      errors = [{ path: '', message: error.message }];
    }
    if (errors.length) bad++;
    process.stdout.write(errors.length ? `✗ ${file}\n${errors.map((e) => `    ${e.path || '(root)'}: ${e.message}`).join('\n')}\n` : `✓ ${file}\n`);
  }
  process.exit(bad ? 1 : 0);
}

if (!opts.output) fail(`--output is required.\n\n${USAGE}`);
if (opts['webhook-env'] && opts['webhook-file']) fail('Use either --webhook-env or --webhook-file, not both.');

let webhookUrl;
if (opts['webhook-env']) {
  webhookUrl = process.env[opts['webhook-env']];
  if (!webhookUrl) fail(`Environment variable ${opts['webhook-env']} is empty or unset.`);
} else if (opts['webhook-file']) {
  try {
    webhookUrl = JSON.parse(readFileSync(opts['webhook-file'], 'utf8')).webhookUrl;
  } catch (error) {
    fail(`Could not read webhook file: ${error.message}`);
  }
  if (typeof webhookUrl !== 'string' || !webhookUrl) fail('Webhook file must contain {"webhookUrl": "https://..."}.');
}

const requestId = opts['request-id'] ?? (webhookUrl ? `req_${randomBytes(9).toString('base64url')}` : undefined);

const base = webhookUrl && !opts['no-state'] ? stateBase() : null;
let stateUrl;
try {
  stateUrl = base ? stateUrlFor(requestId, base) : undefined;
} catch (error) {
  fail(error.message);
}

let result;
try {
  result = renderCards(files.map(loadCard), { webhookUrl, requestId, title: opts.title, stateUrl, links: linkTemplates() });
} catch (error) {
  fail(error.message);
}
const answerable = result.cards.filter((c) => c.interactive).map((c) => c.id);
if (answerable.length && !webhookUrl && !opts.demo) {
  fail(`Card(s) ${answerable.join(', ')} take answers but have no webhook, so the user's Send would go nowhere ("Demo only").\n` +
    'Provision one (SKILL.md step 3, references/webhook-lifecycle.md) and pass --webhook-file, or pass --demo for a test card.');
}
if (answerable.length && webhookUrl) {
  // A card whose webhook prompt can't carry the answer loses it after Send: refuse it here (12-11, 12-12).
  let prompt;
  if (opts['prompt-file']) {
    try {
      prompt = readFileSync(opts['prompt-file'], 'utf8');
    } catch (error) {
      fail(`Could not read --prompt-file: ${error.message}`);
    }
  } else {
    const task = await readT3Task(webhookUrl).catch(() => null);
    if (task && !task.enabled) fail('The webhook task is paused, so the answers would go nowhere. Re-enable it or provision a new one.');
    prompt = task?.prompt;
  }
  if (prompt === undefined) {
    fail("Can't read this webhook's prompt from T3 on this machine, so can't check it carries the answers.\n" +
      'Pass --prompt-file <file> with the exact prompt you gave schedule_task (make it with: node scripts/webhook.mjs prompt --request-id <id> -c <card.json>).');
  }
  const problem = promptProblem(prompt);
  if (problem) fail(`Refusing the card: ${problem}.\nRecreate the webhook with the prompt from: node scripts/webhook.mjs prompt --request-id ${requestId} ${files.map((f) => `-c ${f}`).join(' ')}`);
  // A thread inbox (agent-config `inbox prompt`) routes every request id, so it never names one.
  if (!prompt.includes(requestId) && !prompt.includes('inbox webhook')) result.warnings.push(`the webhook prompt doesn't name request id ${requestId}; pass the same --request-id you used in the prompt.`);
}
for (const warning of result.warnings) process.stderr.write(`warning: ${warning}\n`);
if (opts.strict && result.warnings.length) fail('Failing because of warnings (--strict).');

const saves = Boolean(stateUrl && result.html.includes('"state":{"url"'));
if (saves) writeIndex({ requestId, stateUrl, cards: result.cards.map((c) => c.id), output: opts.output === '-' ? null : opts.output, renderedAt: new Date().toISOString() });
const summary = { output: opts.output, saves, bytes: Buffer.byteLength(result.html), mode: result.mode, requestId: result.requestId, cards: result.cards, warnings: result.warnings };
if (opts.output === '-') {
  process.stdout.write(result.html);
  process.stderr.write(`${JSON.stringify(summary)}\n`);
} else {
  writeFileSync(opts.output, result.html);
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
}
