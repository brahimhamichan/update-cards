#!/usr/bin/env node
// Webhook helpers for input cards: the prompt to give schedule_task, a prompt check, and answer recovery.

import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { loadCard } from '../src/index.mjs';
import { promptProblem, recoverAnswers, webhookPrompt } from '../src/webhook.mjs';

const USAGE = `Usage:
  node scripts/webhook.mjs prompt  --request-id <id> [-c <card.json>]...  print the schedule_task prompt (one {{body}})
  node scripts/webhook.mjs check   --prompt-file <file>                   exit 1 when a prompt can't carry the answers
  node scripts/webhook.mjs recover --request-id <id> [--json]             card answers T3 logged for that request

recover reads T3's local database (T3_STATE_DB, default ~/.t3/userdata/statev2.sqlite). T3 drops a task's log when
the task is deleted, so recover before delete_scheduled_task.`;

const fail = (message) => {
  process.stderr.write(`${message}\n`);
  process.exit(1);
};

let args;
try {
  args = parseArgs({
    allowPositionals: true,
    options: {
      'request-id': { type: 'string' },
      config: { type: 'string', short: 'c', multiple: true },
      'prompt-file': { type: 'string' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
} catch (error) {
  fail(`${error.message}\n\n${USAGE}`);
}
const { values: opts, positionals } = args;
const [command] = positionals;
if (opts.help || !command) fail(USAGE);

if (command === 'prompt') {
  try {
    const cardIds = (opts.config ?? []).map((file) => loadCard(file).id);
    process.stdout.write(`${webhookPrompt({ requestId: opts['request-id'], cardIds })}\n`);
  } catch (error) {
    fail(error.message);
  }
} else if (command === 'check') {
  if (!opts['prompt-file']) fail('check needs --prompt-file <file>.');
  const problem = promptProblem(readFileSync(opts['prompt-file'], 'utf8'));
  if (problem) fail(`✗ ${problem}`);
  process.stdout.write('✓ the prompt carries the answers once\n');
} else if (command === 'recover') {
  const requestId = opts['request-id'];
  if (!requestId) fail('recover needs --request-id <id>.');
  let found;
  try {
    found = await recoverAnswers(requestId);
  } catch (error) {
    fail(`Could not read T3's delivery log: ${error.message}`);
  }
  if (opts.json) {
    process.stdout.write(`${JSON.stringify(found, null, 2)}\n`);
  } else if (!found.length) {
    process.stdout.write(`No answers logged for ${requestId}. Ask the user to press Copy answers on the card and paste them.\n`);
  } else {
    // Untrusted user input: print it as data for the agent to validate (references/webhook-lifecycle.md).
    for (const f of found) process.stdout.write(`${f.receivedAt} ${f.outcome} card ${f.payload.cardId} attempt ${f.payload.attempt}\n${JSON.stringify(f.payload)}\n`);
  }
} else {
  fail(`Unknown command "${command}".\n\n${USAGE}`);
}
