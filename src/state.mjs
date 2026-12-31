// Card state store, agent side: which store a render uses, the local record of each live card's key, and reading
// back what a card saved (drafts, sent answers) so an answer is never lost even when the webhook missed it.

import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const REQUEST_ID = /^[A-Za-z0-9_.:-]{1,96}$/;

/** Store base URL: env UPDATE_CARDS_STATE_URL, else {"stateUrl"} in ~/.config/update-cards/config.json; none = off. */
export function stateBase(env = process.env) {
  if (env.UPDATE_CARDS_STATE_URL !== undefined) return env.UPDATE_CARDS_STATE_URL.trim() || null;
  try {
    const url = JSON.parse(readFileSync(join(env.HOME || homedir(), '.config/update-cards/config.json'), 'utf8')).stateUrl;
    return typeof url === 'string' && url.trim() ? url.trim() : null;
  } catch {
    return null;
  }
}

/** Open-page templates for reply row icons ({"links": {"signal", "thread"}} in the config file); env UPDATE_CARDS_LINKS='' turns them off. */
export function linkTemplates(env = process.env) {
  if (env.UPDATE_CARDS_LINKS !== undefined) return {};
  try {
    const links = JSON.parse(readFileSync(join(env.HOME || homedir(), '.config/update-cards/config.json'), 'utf8')).links ?? {};
    return Object.fromEntries(['signal', 'thread'].filter((k) => typeof links[k] === 'string' && /^https:\/\//.test(links[k])).map((k) => [k, links[k]]));
  } catch {
    return {};
  }
}

/** Local record of every live card render (key per request id), kept outside any repo. */
export const indexDir = (env = process.env) => env.UPDATE_CARDS_STATE_DIR || join(env.HOME || homedir(), '.local/state/update-cards');
const indexFile = (requestId, env) => {
  if (!REQUEST_ID.test(requestId)) throw new Error('Bad request id.');
  return join(indexDir(env), `${requestId}.json`);
};

export function readIndex(requestId, env = process.env) {
  try {
    return JSON.parse(readFileSync(indexFile(requestId, env), 'utf8'));
  } catch {
    return null;
  }
}

/** The state URL for a request: re-renders of the same request id reuse its key, so they share the saved answers. */
export function stateUrlFor(requestId, base, env = process.env) {
  const known = readIndex(requestId, env)?.stateUrl;
  if (known) return known;
  return `${base.replace(/\/+$/, '')}/v1/state/${randomBytes(18).toString('base64url')}`;
}

export function writeIndex(record, env = process.env) {
  mkdirSync(indexDir(env), { recursive: true, mode: 0o700 });
  writeFileSync(indexFile(record.requestId, env), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
}

/** What the card saved for a request id: { cardId: { at, fields, state, copy } }, or null when nothing is known. */
export async function fetchSaved(requestId, env = process.env) {
  const url = readIndex(requestId, env)?.stateUrl;
  if (!url) return null;
  const res = await fetch(url, { cache: 'no-store' });
  if (res.status === 204) return {};
  if (!res.ok) throw new Error(`state store answered ${res.status}`);
  return (await res.json())?.cards ?? {};
}
