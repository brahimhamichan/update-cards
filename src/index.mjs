// Public renderer API: card configs in, one self-contained HTML document out.

import { readFileSync, statSync } from 'node:fs';
import { dirname, extname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA_IMAGE, esc, hasScheme, jsonForScript, safeWebUrl } from './html.mjs';
import { cavemanWarnings } from './caveman.mjs';
import { assertValidCard, CARD_TYPES, INPUT_TYPES, isInteractive, validateCard } from './schema.mjs';
import { LIGHTBOX } from './templates/shared.mjs';
import * as appNameChoice from './templates/app-name-choice.mjs';
import * as bigText from './templates/big-text.mjs';
import * as bulletPoints from './templates/bullet-points.mjs';
import * as checklist from './templates/checklist.mjs';
import * as explanation from './templates/explanation.mjs';
import * as form from './templates/form.mjs';
import * as problemSolution from './templates/problem-solution.mjs';
import * as reply from './templates/reply.mjs';
import * as imageChoice from './templates/image-choice.mjs';
import * as screenshotProof from './templates/screenshot-proof.mjs';
import * as videoWalkthrough from './templates/video-walkthrough.mjs';
import * as yesNo from './templates/yes-no.mjs';

export { CARD_TYPES, INPUT_TYPES, isInteractive, validateCard, assertValidCard };
export { buildPayload, groupRows, RESPONSE_SCHEMA, RESPONSE_VERSION } from './client/core.mjs';

const SRC = dirname(fileURLToPath(import.meta.url));
const TEMPLATES = {
  'yes-no': yesNo,
  form,
  checklist,
  'bullet-points': bulletPoints,
  'problem-solution': problemSolution,
  reply,
  'big-text': bigText,
  explanation,
  'image-choice': imageChoice,
  'app-name-choice': appNameChoice,
  'video-walkthrough': videoWalkthrough,
  'screenshot-proof': screenshotProof,
};

const IMAGE_TYPES = { '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif' };
const VIDEO_TYPES = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.ogv': 'video/ogg' };
const MAX_IMAGE_BYTES = 350_000; // base64 adds ~33%; T3 caps documents at 512k characters
const AUDIO_TYPES = { '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.webm': 'audio/webm' };
const MAX_VIDEO_BYTES = 350_000; // same budget: only tiny clips are inlined; host longer videos over https
const MAX_HTML_CHARS = 512_000;
const REQUEST_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$/;

let cachedAssets;
function assets() {
  if (cachedAssets) return cachedAssets;
  const strip = (file) =>
    readFileSync(resolve(SRC, file), 'utf8')
      .replace(/^import .*$/gm, '')
      .replace(/^export (?=const|function|async function)/gm, '');
  cachedAssets = {
    // Light minification: drop comments and collapse whitespace (no string literals in the stylesheet rely on it).
    css: readFileSync(resolve(SRC, 'styles.css'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\s+/g, ' ')
      .replace(/\s*([{};,>])\s*/g, '$1')
      .trim(),
    js: `(() => {\n'use strict';\n${strip('client/core.mjs')}\n${strip('client/dom.mjs')}\n})();`,
    // Separate from the response runtime: read-only proof cards get media interaction only, never the callback code.
    mediaJs: `(() => {\n'use strict';\n${strip('client/media.mjs')}\n})();`,
  };
  return cachedAssets;
}

/**
 * Validate a webhook endpoint: https only (plain http allowed for localhost tests).
 * @param {string} value
 */
export function checkWebhookUrl(value) {
  let url;
  try {
    url = new URL(String(value).trim());
  } catch {
    throw new Error('Webhook URL is not a valid absolute URL.');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new Error('Webhook URL must use https.');
  if (url.username || url.password) throw new Error('Webhook URL must not contain credentials.');
  return url.href;
}

/**
 * Validate a card state store URL: https only, no credentials, query or hash (the path carries the card's key).
 * @param {string} value
 */
export function checkStateUrl(value) {
  let url;
  try {
    url = new URL(String(value).trim());
  } catch {
    throw new Error('State URL is not a valid absolute URL.');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error('State URL must be a plain https URL.');
  return url.href;
}

/** Every local-or-data image a card shows, as [label, src] pairs. */
function imageRefs(card) {
  if (card.type === 'image-choice') return card.options.map((o) => [o.id, o.src]);
  if (card.type === 'screenshot-proof') return card.shots.map((s, i) => [`shots[${i}]`, s.src]);
  if (card.type === 'reply')
    return (card.items ?? []).flatMap((it, i) => [
      ...(it.from ?? []).filter((f) => f.avatar).map((f, j) => [`items[${i}].from[${j}].avatar`, f.avatar]),
      ...(it.shots ?? []).map((s, j) => [`items[${i}].shots[${j}]`, s.src]),
      ...(it.media ?? []).flatMap((m, j) => [m.kind === 'image' && [`items[${i}].media[${j}]`, m.src], m.poster && [`items[${i}].media[${j}].poster`, m.poster]].filter(Boolean)),
    ]);
  if (card.type === 'video-walkthrough' && card.poster) return [['poster', card.poster]];
  return [];
}

/** Read a local file as a data URI, or return the reason it can't be inlined. */
function inlineFile(src, baseDir, types, maxBytes, kind) {
  const path = isAbsolute(src) ? src : resolve(baseDir, src);
  const type = types[extname(path).toLowerCase()];
  if (!type) return { reason: `unsupported ${kind} type "${extname(path) || '(none)'}"` };
  try {
    if (statSync(path).size > maxBytes) return { reason: `${kind} is larger than ${maxBytes / 1000} kB` };
    return { dataUri: `data:${type};base64,${readFileSync(path).toString('base64')}`, type };
  } catch {
    return { reason: `${kind} file not found or unreadable` };
  }
}

/** Inline every local image as a data URI. Missing or unsupported images become a visible placeholder plus a warning. */
function resolveImages(cards, baseDir, warnings) {
  const images = new Map();
  for (const card of cards) {
    for (const [label, src] of imageRefs(card)) {
      if (images.has(src)) continue;
      const fail = (reason) => {
        warnings.push(`${card.id}/${label}: ${reason}`);
        images.set(src, { missing: true });
      };
      if (src.startsWith('data:')) {
        if (DATA_IMAGE.test(src)) images.set(src, { dataUri: src });
        else fail('data URI is not a supported image type');
        continue;
      }
      if (hasScheme(src)) {
        fail('remote images are not embedded; download the file and reference the local path');
        continue;
      }
      const file = inlineFile(src, baseDir, IMAGE_TYPES, MAX_IMAGE_BYTES, 'image');
      if (file.dataUri) images.set(src, { dataUri: file.dataUri });
      else fail(file.reason);
    }
  }
  return images;
}

/** Every playable file a card shows, as [label, src, kind, mimeType] (walkthrough video, reply row video and audio). */
function playableRefs(card) {
  if (card.type === 'video-walkthrough') return [['src', card.src, 'video', card.mimeType]];
  if (card.type === 'reply') return (card.items ?? []).flatMap((it, i) => (it.media ?? []).filter((m) => m.kind !== 'image').map((m, j) => [`items[${i}].media[${j}]`, m.src, m.kind]));
  return [];
}

/**
 * Resolve videos and audio: http(s) URLs stay remote (their origin is allowed by media-src); small local files are inlined.
 * Returns the per-src map and the exact media-src sources the document needs.
 */
function resolveVideos(cards, baseDir, warnings) {
  const videos = new Map();
  const sources = new Set();
  for (const card of cards) {
    for (const [label, src, kind, mimeType] of playableRefs(card)) {
      if (videos.has(src)) continue;
      const types = kind === 'audio' ? AUDIO_TYPES : VIDEO_TYPES;
      const remote = hasScheme(src) && safeWebUrl(src);
      if (remote) {
        const ext = extname(new URL(remote).pathname).toLowerCase();
        videos.set(src, { url: remote, href: remote, type: mimeType ?? types[ext] });
        sources.add(new URL(remote).origin);
        continue;
      }
      const file = hasScheme(src) ? { reason: `only http(s) or local ${kind} files are supported` } : inlineFile(src, baseDir, types, MAX_VIDEO_BYTES, kind);
      if (file.dataUri) {
        videos.set(src, { url: file.dataUri, type: mimeType ?? file.type });
        sources.add('data:');
      } else {
        warnings.push(`${card.id}/${label}: ${file.reason}${/larger/.test(file.reason) ? '; host it and use an https URL' : ''}`);
        videos.set(src, { missing: true });
      }
    }
  }
  return { videos, mediaSrc: [...sources] };
}

/**
 * Render one or more cards into a standalone HTML document (inline CSS/JS/images; the only network asset a document
 * can load is a `video-walkthrough` video hosted over http(s)). Input cards get the response runtime (plus its data
 * block); cards with previewable images or a playable video get the separate media runtime (lightbox, full screen).
 *
 * @param {object | object[]} input card config or list of configs, rendered as one stack
 * @param {object} [options]
 * @param {string} [options.webhookUrl] callback endpoint; omit for an honest local preview that never sends
 * @param {string} [options.requestId] runtime id echoed in every payload; required with webhookUrl
 * @param {string} [options.stateUrl] card state store URL for this render (https, ends in its random key): live input
 *   cards save drafts there and load them back, so answers survive reloads and T3's expanded preview
 * @param {{ signal?: string, thread?: string }} [options.links] https open-page templates for reply row icons:
 *   `signal` with {id} (opens a Signal card in the Signal app), `thread` with {env} and {id} (opens a T3 thread)
 * @param {string} [options.baseDir] directory for relative image and video paths (default: cwd)
 * @param {string} [options.title] document <title>
 * @returns {{ html: string, mode: 'live' | 'preview', requestId: string, cards: { id: string, type: string, interactive: boolean }[], warnings: string[] }}
 */
export function renderCards(input, options = {}) {
  const cards = Array.isArray(input) ? input : [input];
  if (!cards.length) throw new Error('Nothing to render: provide at least one card config.');
  cards.forEach((card, i) => assertValidCard(card, cards.length > 1 ? `card #${i + 1} (${card?.id ?? 'no id'})` : `card "${card?.id ?? 'no id'}"`));
  const ids = cards.map((c) => c.id);
  const dupe = ids.find((id, i) => ids.indexOf(id) !== i);
  if (dupe) throw new Error(`Card ids must be unique within a document; "${dupe}" repeats.`);

  const endpoint = options.webhookUrl ? checkWebhookUrl(options.webhookUrl) : null;
  const requestId = options.requestId ?? (endpoint ? null : 'preview');
  if (!requestId) throw new Error('requestId is required when a webhookUrl is set, so callbacks can be matched and deduplicated.');
  if (!REQUEST_ID.test(requestId)) throw new Error('requestId must use letters, digits, and _ . : - (max 96).');

  const warnings = cards.flatMap(cavemanWarnings);
  const baseDir = options.baseDir ?? process.cwd();
  const { videos, mediaSrc } = resolveVideos(cards, baseDir, warnings);
  const ctx = { live: Boolean(endpoint), images: resolveImages(cards, baseDir, warnings), videos, links: options.links ?? {} };
  const body = cards.map((card) => TEMPLATES[card.type].render(card, ctx)).join('\n');
  const needsScript = cards.some(isInteractive);
  const stateUrl = endpoint && needsScript && options.stateUrl ? checkStateUrl(options.stateUrl) : null;
  // Markup markers contain `<`/`"`, which escaped config text can never produce.
  const hasGallery = body.includes('<button type="button" class="uc-view" data-uc-zoom');
  const needsMedia = hasGallery || body.includes('" data-uc-fullscreen>');
  const { css, js, mediaJs } = assets();
  // Defense in depth: no external fetches except the configured webhook origin and exact walkthrough video origins,
  // no form posts, no <base> hijack.
  const connect = endpoint && needsScript ? [...new Set([endpoint, stateUrl].filter(Boolean).map((u) => new URL(u).origin))].join(' ') : "'none'";
  const csp = `connect-src ${connect}; img-src data:; media-src ${mediaSrc.join(' ') || "'none'"}; form-action 'none'; base-uri 'none'; object-src 'none'`;
  const title = options.title ?? cards[0].title;

  const html = [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${esc(csp)}">`,
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="referrer" content="no-referrer">',
    `<title>${esc(title)}</title>`,
    `<style>\n${css}\n</style>`,
    '</head>',
    '<body>',
    `<main class="uc-stack">\n${body}\n</main>`,
    hasGallery && LIGHTBOX,
    needsScript && `<script type="application/json" id="uc-data">${jsonForScript({ v: 1, endpoint, requestId, ...(stateUrl && { state: { url: stateUrl } }) })}</script>`,
    needsScript && `<script>\n${js}\n</script>`,
    needsMedia && `<script>\n${mediaJs}\n</script>`,
    '</body>',
    '</html>',
    '',
  ]
    .filter(Boolean)
    .join('\n');

  if (html.length > MAX_HTML_CHARS) warnings.push(`document is ${html.length} characters; T3 html_render accepts at most ${MAX_HTML_CHARS}`);
  return {
    html,
    mode: endpoint ? 'live' : 'preview',
    requestId,
    cards: cards.map((c) => ({ id: c.id, type: c.type, interactive: isInteractive(c) })),
    warnings,
  };
}

/** Convenience for a single card. */
export const renderCard = (config, options) => renderCards([config], options);

/**
 * Read a JSON card config. Relative image and video paths are resolved against the config file's directory.
 * @param {string} file
 */
export function loadCard(file) {
  const path = resolve(file);
  let config;
  try {
    config = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`Could not read card config ${file}: ${error.message}`);
  }
  const localize = (holder, key) => {
    const src = holder?.[key];
    if (typeof src === 'string' && src && !hasScheme(src) && !isAbsolute(src)) holder[key] = resolve(dirname(path), src);
  };
  const list = (value) => (Array.isArray(value) ? value : []);
  if (config?.type === 'image-choice') list(config.options).forEach((o) => localize(o, 'src'));
  if (config?.type === 'screenshot-proof') list(config.shots).forEach((s) => localize(s, 'src'));
  if (config?.type === 'video-walkthrough') ['src', 'poster'].forEach((key) => localize(config, key));
  if (config?.type === 'reply')
    list(config.items).forEach((it) => {
      list(it?.shots).forEach((s) => localize(s, 'src'));
      list(it?.media).forEach((m) => ['src', 'poster'].forEach((key) => localize(m, key)));
    });
  return config;
}
