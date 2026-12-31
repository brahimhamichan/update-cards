// Real-browser test of the inlined runtime using a headless Chromium shell (no dependencies, no servers).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { before, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { renderCards } from '../src/index.mjs';
import { CARDS, ENDPOINT, LIVE, imageChoice, tempDir, writeImages } from './helpers.mjs';

function findChrome() {
  if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  const base = join(homedir(), '.cache/ms-playwright');
  if (!existsSync(base)) return null;
  const dirs = readdirSync(base).filter((d) => d.startsWith('chromium_headless_shell-')).sort((a, b) => parseInt(b.split('-')[1]) - parseInt(a.split('-')[1]));
  for (const d of dirs) {
    const bin = join(base, d, 'chrome-headless-shell-linux64/chrome-headless-shell');
    if (existsSync(bin)) return bin;
  }
  return null;
}
const CHROME = findChrome();
const dir = tempDir('uc-browser-');
let n = 0;

/**
 * Render cards, append a harness after the runtime, run it in Chromium, and return the JSON the harness wrote.
 * `script` runs in the page with helpers: fetchCalls, consoleCalls, results, sleep, $, $$, card(id), press(el, key).
 */
function runPage(cards, options, script) {
  const { html } = renderCards(cards, options);
  const harness = `<script>(async () => {
  const fetchCalls = [], consoleCalls = [], results = {};
  window.__fetchMode = 'ok';
  window.fetch = (url, opts) => { fetchCalls.push({ url, opts }); return window.__fetchMode === 'ok' ? Promise.resolve({}) : Promise.reject(new TypeError('boom')); };
  for (const k of ['log', 'info', 'warn', 'error', 'debug']) console[k] = (...a) => consoleCalls.push(a.map(String).join(' '));
  const sleep = (ms = 30) => new Promise((r) => setTimeout(r, ms));
  const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const card = (id) => $('[data-uc-card="' + id + '"]');
  const press = (el, key, init = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
  const body = (i = 0) => JSON.parse(fetchCalls[i].opts.body);
  try {
    ${script}
    results.consoleCalls = consoleCalls;
  } catch (e) { results.harnessError = String(e && e.stack || e); }
  const pre = document.createElement('pre'); pre.id = 'results'; pre.textContent = JSON.stringify(results);
  document.body.appendChild(pre);
})();</script>`;
  const file = join(dir, `page-${n++}.html`);
  writeFileSync(file, html.replace('</body>', () => `${harness}</body>`));
  const dom = execFileSync(CHROME, ['--headless', '--disable-gpu', '--no-sandbox', '--virtual-time-budget=60000', '--dump-dom', pathToFileURL(resolve(file)).href], { encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'ignore'] });
  const match = dom.match(/<pre id="results">([\s\S]*?)<\/pre>/);
  assert.ok(match, 'harness did not produce results');
  const text = match[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const results = JSON.parse(text);
  assert.equal(results.harnessError, undefined, results.harnessError);
  return results;
}

describe('runtime in headless Chromium', { skip: CHROME ? false : 'no headless chromium' }, () => {
  before(() => assert.ok(CHROME));

  test('yes-no: one POST, sent state, locked controls, duplicate click ignored', () => {
    const r = runPage([CARDS['yes-no']], LIVE, `
      const c = card('yn');
      results.initial = c.dataset.ucState;
      $('[data-uc-value="yes"]', c).click();
      await sleep();
      results.state = c.dataset.ucState;
      results.disabled = $$('button[data-uc-action]', c).map((b) => b.disabled);
      results.calls1 = fetchCalls.length;
      $('[data-uc-value="no"]', c).click();
      $('[data-uc-value="yes"]', c).click();
      await sleep();
      results.calls2 = fetchCalls.length;
      results.first = { url: fetchCalls[0].url, opts: { ...fetchCalls[0].opts, signal: !!fetchCalls[0].opts.signal }, body: body() };
    `);
    assert.equal(r.initial, 'idle');
    assert.equal(r.state, 'sent');
    assert.deepEqual(r.disabled, [true, true]);
    assert.equal(r.calls1, 1);
    assert.equal(r.calls2, 1, 'later clicks send nothing');
    assert.equal(r.first.url, ENDPOINT);
    assert.equal(r.first.opts.method, 'POST');
    assert.equal(r.first.opts.mode, 'no-cors');
    assert.equal(r.first.opts.credentials, 'omit');
    assert.equal(r.first.opts.signal, true);
    const b = r.first.body;
    assert.deepEqual({ ...b, submittedAt: undefined }, { schema: 'update-cards.response', version: 1, requestId: 'req_test', cardId: 'yn', type: 'yes-no', action: 'answer', values: { answer: 'yes' }, attempt: 1, submittedAt: undefined });
    assert.ok(!Number.isNaN(Date.parse(b.submittedAt)));
  });

  test('yes-no with a note sends the trimmed note', () => {
    const r = runPage([CARDS['yes-no']], LIVE, `
      const c = card('yn');
      $('textarea[name="note"]', c).value = '  careful  ';
      $('[data-uc-value="no"]', c).click();
      await sleep();
      results.values = body().values;
    `);
    assert.deepEqual(r.values, { note: 'careful', answer: 'no' });
  });

  test('form: required blocks send; filled sends typed values; Enter rules', () => {
    const r = runPage([CARDS.form], LIVE, `
      const c = card('fm');
      const submit = () => $('[data-uc-primary]', c).click();
      submit();
      await sleep();
      results.blockedCalls = fetchCalls.length;
      results.blockedState = c.dataset.ucState;
      const name = $('input[name="name"]', c);
      name.value = '  Ada ';
      $('textarea[name="bio"]', c).value = 'line1\\nline2';
      press($('textarea[name="bio"]', c), 'Enter');
      await sleep();
      results.afterTextareaEnter = fetchCalls.length;
      $('select[name="size"]', c).value = 's';
      $('input[name="color"][value="b"]', c).checked = true;
      $('input[name="tags"][value="b"]', c).checked = true;
      $('input[name="agree"]', c).checked = true;
      press(name, 'Enter');
      await sleep();
      results.afterTextEnter = fetchCalls.length;
      results.state = c.dataset.ucState;
      results.values = body().values;
      results.action = body().action;
    `);
    assert.equal(r.blockedCalls, 0);
    assert.equal(r.blockedState, 'idle');
    assert.equal(r.afterTextareaEnter, 0, 'Enter in a textarea only adds a newline');
    assert.equal(r.afterTextEnter, 1);
    assert.equal(r.state, 'sent');
    assert.equal(r.action, 'submit');
    assert.deepEqual(r.values, { name: 'Ada', bio: 'line1\nline2', size: 's', color: 'b', tags: ['a', 'b'], agree: true });
  });

  test('form: unchecked defaults give empty array / null / false', () => {
    const r = runPage([CARDS.form], LIVE, `
      const c = card('fm');
      $('input[name="name"]', c).value = 'x';
      $$('input[name="tags"]', c).forEach((b) => (b.checked = false));
      $('[data-uc-primary]', c).click();
      await sleep();
      results.values = body().values;
    `);
    assert.deepEqual(r.values, { name: 'x', bio: 'hi', size: 'l', color: null, tags: [], agree: false });
  });

  test('checklist sends checked and unchecked ids and updates progress', () => {
    const r = runPage([CARDS.checklist], LIVE, `
      const c = card('cl');
      results.before = $('[data-uc-progress-label]', c).textContent;
      $('input[value="b"]', c).click();
      results.after = $('[data-uc-progress-label]', c).textContent;
      $('input[value="a"]', c).click();
      $('[data-uc-primary]', c).click();
      await sleep();
      results.values = body().values;
    `);
    assert.equal(r.before, '1 of 2 done');
    assert.equal(r.after, 'All 2 done');
    assert.deepEqual(r.values, { checked: ['b'], unchecked: ['a'] });
  });

  test('checklist minChecked blocks send until satisfied', () => {
    const cl = { ...CARDS.checklist, minChecked: 2 };
    const r = runPage([cl], LIVE, `
      const c = card('cl');
      $('input[value="a"]', c).click();
      $('[data-uc-primary]', c).click();
      await sleep();
      results.blocked = fetchCalls.length;
      $('input[value="a"]', c).click();
      $('input[value="b"]', c).click();
      $('[data-uc-primary]', c).click();
      await sleep();
      results.sent = fetchCalls.length;
    `);
    assert.equal(r.blocked, 0);
    assert.equal(r.sent, 1);
  });

  test('image-choice and app-name-choice send { choice }; choice is required', () => {
    const { svg, png } = writeImages(dir);
    const r = runPage([imageChoice([svg, png]), CARDS['app-name-choice']], LIVE, `
      const ic = card('ic'), an = card('an');
      $('[data-uc-primary]', ic).click();
      await sleep();
      results.blocked = fetchCalls.length;
      $('input[value="o1"]', ic).click();
      $('[data-uc-primary]', ic).click();
      $('input[value="two"]', an).click();
      press($('input[value="two"]', an), 'Enter');
      await sleep();
      results.bodies = fetchCalls.map((_, i) => ({ id: body(i).cardId, type: body(i).type, values: body(i).values }));
      results.states = [ic.dataset.ucState, an.dataset.ucState];
    `);
    assert.equal(r.blocked, 0);
    assert.deepEqual(r.bodies, [
      { id: 'ic', type: 'image-choice', values: { choice: 'o1' } },
      { id: 'an', type: 'app-name-choice', values: { choice: 'two' } },
    ]);
    assert.deepEqual(r.states, ['sent', 'sent']);
  });

  test('failed send retries on its own, then shows error and re-enables controls; a manual retry is the next attempt', () => {
    const r = runPage([CARDS['yes-no']], LIVE, `
      const c = card('yn');
      window.__fetchMode = 'fail';
      $('[data-uc-value="yes"]', c).click();
      await sleep(100);
      results.midState = c.dataset.ucState;
      results.midStatus = $('[data-uc-status]', c).textContent;
      await sleep(6000);
      results.state = c.dataset.ucState;
      results.disabled = $$('button[data-uc-action]', c).map((b) => b.disabled);
      results.status = $('[data-uc-status]', c).textContent;
      window.__fetchMode = 'ok';
      $('[data-uc-value="yes"]', c).click();
      await sleep();
      results.state2 = c.dataset.ucState;
      results.attempts = fetchCalls.map((_, i) => body(i).attempt);
    `);
    assert.equal(r.midState, 'sending', 'a failed send retries on its own first');
    assert.match(r.midStatus, /Trying again/);
    assert.equal(r.state, 'error');
    assert.deepEqual(r.disabled, [false, false]);
    assert.match(r.status, /Nothing was confirmed/);
    assert.equal(r.state2, 'sent');
    assert.deepEqual(r.attempts, [1, 2, 3, 4], 'three automatic tries, then the manual one');
  });

  test('a send that fails once is resent on its own and lands', () => {
    const r = runPage([CARDS['yes-no']], LIVE, `
      const c = card('yn');
      window.__fetchMode = 'fail';
      $('[data-uc-value="no"]', c).click();
      await sleep(100);
      window.__fetchMode = 'ok';
      await sleep(2000);
      results.state = c.dataset.ucState;
      results.bodies = fetchCalls.map((_, i) => [body(i).attempt, body(i).values.answer, body(i).requestId]);
    `);
    assert.equal(r.state, 'sent');
    assert.deepEqual(r.bodies, [[1, 'no', 'req_test'], [2, 'no', 'req_test']]);
  });

  test('failed send: Copy answers appears, copies a note for the agent, the answers in words and the raw payload', () => {
    const card = { type: 'reply', id: 'cp', title: 'Two calls', status: '🙋 **Needs you:** x', items: [
      { id: 'voice', text: 'Pick a voice', status: 'you', context: 'c', options: [{ value: 'a', label: 'Calm' }, { value: 'b', label: 'Bright' }] },
      { id: 'idea', text: 'Any idea', status: 'you', context: 'c' },
    ] };
    const r = runPage([card], LIVE, `
      const c = card('cp');
      const copy = $('[data-uc-copy]', c);
      results.hiddenAtStart = copy.hidden;
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { results.clip = t; } } });
      window.__fetchMode = 'fail';
      const pick = $('input[name="row~voice~choice"][value="b"]', c); pick.checked = true; pick.dispatchEvent(new Event('change', { bubbles: true }));
      $('textarea[name="row~voice~comment"]', c).value = 'louder';
      $('[data-uc-primary]', c).click();
      await sleep(6000);
      results.state = c.dataset.ucState;
      results.copyVisible = !copy.hidden;
      results.copyEnabled = !copy.disabled;
      copy.click();
      await sleep();
      results.status = $('[data-uc-status]', c).textContent;
      results.failClip = results.clip;
      window.__fetchMode = 'ok';
      $('[data-uc-primary]', c).click();
      await sleep();
      results.visibleAfterSent = !copy.hidden && !copy.disabled;
      copy.click();
      await sleep();
      results.sentClip = results.clip;
    `);
    assert.equal(r.hiddenAtStart, true);
    assert.equal(r.state, 'error');
    assert.equal(r.copyVisible, true);
    assert.equal(r.copyEnabled, true);
    assert.match(r.failClip, /^\[Card answers, copied by hand: the card couldn't send them \(.+\)\. Agent: .*fix what stopped the card/);
    assert.match(r.failClip, /\nTwo calls\n1\. Pick a voice: Bright — “louder”\n2\. Any idea: no answer\n/);
    const raw = JSON.parse(r.failClip.split('\nRaw: ')[1]);
    assert.deepEqual(raw.values, { rows: { voice: { choice: 'b', comment: 'louder' }, idea: {} } });
    assert.match(r.status, /^Copied\. Paste it into the chat/);
    assert.equal(r.visibleAfterSent, true, 'a sent card keeps Copy answers');
    assert.match(r.sentClip, /^\[Card answers, copied by hand: the card sent them too\. Agent: if the webhook already brought them, this is the same answer/);
    assert.equal(JSON.parse(r.sentClip.split('\nRaw: ')[1]).attempt, 4);
  });

  test('copy with the clipboard blocked shows the answers selected in a text box', () => {
    const r = runPage([CARDS['yes-no']], LIVE, `
      const c = card('yn');
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => Promise.reject(new Error('blocked')) } });
      document.execCommand = () => false;
      window.__fetchMode = 'fail';
      $('[data-uc-value="yes"]', c).click();
      await sleep(6000);
      $('[data-uc-copy]', c).click();
      await sleep();
      const area = $('[data-uc-copy-text]', c);
      results.visible = area && !area.hidden;
      results.text = area?.value;
      results.selected = area && area.selectionEnd - area.selectionStart === area.value.length;
      results.status = $('[data-uc-status]', c).textContent;
    `);
    assert.equal(r.visible, true);
    assert.match(r.text, /^\[Card answers, copied by hand/);
    assert.match(r.text, /Answer: “Yes”/);
    assert.equal(r.selected, true);
    assert.match(r.status, /paste it into the chat/);
  });

  test('preview mode never fetches: demo state, payload preview, reset', () => {
    const r = runPage([CARDS['yes-no']], {}, `
      const c = card('yn');
      $('[data-uc-value="yes"]', c).click();
      await sleep();
      results.state = c.dataset.ucState;
      results.calls = fetchCalls.length;
      const pre = $('[data-uc-payload] pre', c);
      results.payload = pre && JSON.parse(pre.textContent);
      const reset = $('[data-uc-reset]', c);
      results.resetVisible = !reset.hidden;
      results.disabled = $$('button[data-uc-action]', c).map((b) => b.disabled);
      reset.click();
      await sleep();
      results.state2 = c.dataset.ucState;
      results.disabled2 = $$('button[data-uc-action]', c).map((b) => b.disabled);
      results.payloadHidden = $('[data-uc-payload]', c).hidden;
    `);
    assert.equal(r.state, 'demo');
    assert.equal(r.calls, 0);
    assert.equal(r.payload.values.answer, 'yes');
    assert.equal(r.payload.requestId, 'preview');
    assert.equal(r.resetVisible, true);
    assert.deepEqual(r.disabled, [true, true]);
    assert.equal(r.state2, 'idle');
    assert.deepEqual(r.disabled2, [false, false]);
    assert.equal(r.payloadHidden, true);
  });

  test('form field named "checked" submits (no checklist-only assumptions)', () => {
    const form = { type: 'form', id: 'fx', title: 'F', fields: [{ id: 'checked', type: 'checkbox', label: 'Pick', required: true, options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] }] };
    const r = runPage([form], LIVE, `
      const c = card('fx');
      $('input[value="b"]', c).click();
      $('[data-uc-primary]', c).click();
      await sleep();
      results.state = c.dataset.ucState;
      results.values = fetchCalls.length ? body().values : null;
    `);
    assert.equal(r.state, 'sent');
    assert.deepEqual(r.values, { checked: ['b'] });
  });

  test('missing image is marked in the browser; endpoint never reaches console', () => {
    const r = runPage([imageChoice(['/nonexistent/a.svg', '/nonexistent/b.svg']), CARDS['yes-no']], LIVE, `
      await sleep(100);
      results.missing = $$('[data-uc-media][data-missing]').length;
      window.__fetchMode = 'fail';
      $('[data-uc-value="yes"]', card('yn')).click();
      await sleep(6000);
    `);
    assert.equal(r.missing, 2);
    assert.ok(!JSON.stringify(r.consoleCalls).includes('hooks.example.test'), 'endpoint leaked to console');
  });
  test('proof cards: screenshots decode, missing ones show a fallback, the video waits for the user', () => {
    const shots = [CARDS['screenshot-proof'].shots[0], { src: '/nonexistent/gone.png', alt: 'Gone' }];
    const r = runPage([CARDS['video-walkthrough'], { ...CARDS['screenshot-proof'], layout: 'gallery', shots }], {}, `
      await sleep(100);
      const v = $('video');
      results.video = { paused: v.paused, autoplay: v.autoplay, preload: v.preload, controls: v.controls, readyState: v.readyState };
      results.decoded = $$('.uc-shot img').map((img) => img.complete && img.naturalWidth > 0);
      results.fallback = getComputedStyle($('.uc-shot-media[data-missing] .uc-missing')).display;
      results.scripts = $$('script').length;
      results.dataBlock = !!$('#uc-data');
      results.buttons = $$('.uc-shot [data-uc-zoom]').length;
    `);
    assert.deepEqual(r.video, { paused: true, autoplay: false, preload: 'none', controls: true, readyState: 0 });
    assert.deepEqual(r.decoded, [true]);
    assert.equal(r.fallback, 'flex');
    assert.equal(r.scripts, 2, 'the test harness plus the media runtime; no response runtime');
    assert.equal(r.dataBlock, false);
    assert.equal(r.buttons, 1, 'the missing screenshot is not a preview button');
  });

  test('lightbox: per-card gallery, navigation, zoom, close paths, focus restore; previews never pick or send', () => {
    const { svg, png } = writeImages(dir);
    const shots = { ...CARDS['screenshot-proof'], layout: 'gallery', shots: [{ src: png, alt: 'Shot A', label: 'Desktop', caption: 'Wide `view`', href: 'https://example.test/a.png' }, { src: svg, alt: 'Shot B' }] };
    const r = runPage([imageChoice([svg, png, svg]), shots], LIVE, `
      const ic = card('ic'), box = $('[data-uc-lightbox]'), stage = $('[data-uc-lb-stage]'), view = $('[data-uc-lb-img]');
      const ctl = (n) => $('[data-uc-lb="' + n + '"]');
      const state = () => ({ open: box.open, count: $('[data-uc-lb-count]').textContent, caption: $('[data-uc-lb-caption]').textContent, alt: view.alt, prev: ctl('prev').disabled, next: ctl('next').disabled });
      const thumbs = $$('[data-uc-zoom]', ic);
      results.kinds = thumbs.map((b) => b.tagName + ':' + b.type + ':' + !!b.closest('label'));
      thumbs[1].click();
      await sleep();
      results.opened = { ...state(), src: view.src === $('img', thumbs[1]).src, title: $('[data-uc-lb-title]').textContent, focus: document.activeElement === ctl('close') };
      press(box, 'ArrowRight');
      results.right = state();
      ctl('prev').click(); ctl('prev').click();
      results.start = state();
      ctl('zoom').click();
      await sleep();
      results.zoom = { mode: stage.dataset.zoom, pressed: ctl('zoom').getAttribute('aria-pressed'), wider: view.getBoundingClientRect().width > stage.clientWidth * 0.9 };
      view.click();
      results.unzoom = stage.dataset.zoom;
      press(box, 'Escape');
      await sleep();
      results.escape = { open: box.open, focus: document.activeElement === thumbs[1]};
      thumbs[0].click(); stage.click(); await sleep();
      results.backdrop = { open: box.open, focus: document.activeElement === thumbs[0] };
      thumbs[2].click(); ctl('close').click(); await sleep();
      results.closeBtn = { open: box.open, focus: document.activeElement === thumbs[2] };
      results.untouched = { checked: $$('input[name="choice"]:checked', ic).length, calls: fetchCalls.length, state: ic.dataset.ucState };
      // Second card: its own gallery, label + caption, original link.
      const shotThumbs = $$('[data-uc-zoom]', card('sp') || $$('.uc-card')[1]);
      shotThumbs[0].click();
      results.shot = { ...state(), original: $('[data-uc-lb-original]').href, originalHidden: $('[data-uc-lb-original]').hidden };
      box.close();
      // Explicit pick still works and sends exactly once; previews stay usable after sending.
      $('label[for="ic~opt~2"]', ic).click();
      $('[data-uc-primary]', ic).click();
      await sleep();
      results.sent = { calls: fetchCalls.length, values: body().values, state: ic.dataset.ucState, thumbsEnabled: thumbs.every((b) => !b.disabled) };
      thumbs[0].click();
      results.afterSend = { open: box.open, radiosDisabled: $$('input[name="choice"]', ic).every((i) => i.disabled) };
      box.close();
    `);
    assert.deepEqual(r.kinds, ['BUTTON:button:false', 'BUTTON:button:false', 'BUTTON:button:false']);
    assert.deepEqual(r.opened, { open: true, count: '2 / 3', caption: 'Cap 1', alt: 'Option 1', prev: false, next: false, src: true, title: 'Pick', focus: true });
    assert.equal(r.right.count, '3 / 3');
    assert.equal(r.right.next, true, 'next disabled at the end');
    assert.equal(r.start.count, '1 / 3');
    assert.equal(r.start.prev, true);
    assert.deepEqual(r.zoom, { mode: 'actual', pressed: 'true', wider: true });
    assert.equal(r.unzoom, 'fit');
    assert.deepEqual(r.escape, { open: false, focus: true });
    assert.deepEqual(r.backdrop, { open: false, focus: true });
    assert.deepEqual(r.closeBtn, { open: false, focus: true });
    assert.deepEqual(r.untouched, { checked: 0, calls: 0, state: 'idle' }, 'previewing never selects or sends');
    assert.equal(r.shot.count, '1 / 2', 'gallery is scoped to the clicked card');
    assert.equal(r.shot.caption, 'Desktop · Wide view');
    assert.equal(r.shot.original, 'https://example.test/a.png');
    assert.equal(r.shot.originalHidden, false);
    assert.deepEqual(r.sent, { calls: 1, values: { choice: 'o2' }, state: 'sent', thumbsEnabled: true });
    assert.deepEqual(r.afterSend, { open: true, radiosDisabled: true }, 'previews stay usable after sending; choices stay locked');
  });

  test('lightbox full screen: requested on the viewer when allowed, honest in-frame note when blocked', () => {
    const { svg } = writeImages(dir);
    const r = runPage([{ ...CARDS['screenshot-proof'], layout: 'gallery', shots: [{ src: svg, alt: 'A' }] }], {}, `
      const box = $('[data-uc-lightbox]'), note = $('[data-uc-lb-note]');
      const calls = [];
      Element.prototype.requestFullscreen = function () { calls.push(this.dataset.ucLbFrame !== undefined); return Promise.resolve(); };
      $('[data-uc-zoom]').click();
      $('[data-uc-lb="fullscreen"]').click();
      await sleep();
      results.allowed = { calls, note: note.textContent, nav: $('[data-uc-lb="next"]').hidden };
      Object.defineProperty(Document.prototype, 'fullscreenEnabled', { get: () => false, configurable: true });
      $('[data-uc-lb="fullscreen"]').click();
      await sleep();
      results.blocked = { calls: calls.length, note: note.textContent, open: box.open };
    `);
    assert.deepEqual(r.allowed, { calls: [true], note: '', nav: true });
    assert.equal(r.blocked.calls, 1, 'no request when the frame forbids full screen');
    assert.match(r.blocked.note, /isn’t allowed where this card is shown/);
    assert.equal(r.blocked.open, true);
  });

  test('video full screen: native request on the same element; blocked → in-frame player with Escape, close, focus restore', () => {
    const r = runPage([CARDS['video-walkthrough']], {}, `
      const video = $('video'), button = $('[data-uc-fullscreen]'), theater = $('[data-uc-theater]');
      const moved = [];
      new MutationObserver((list) => list.forEach((m) => [...m.removedNodes].forEach((n) => n.nodeType === 1 && moved.push(n.nodeName)))).observe(document.body, { childList: true, subtree: true });
      const calls = [];
      let mode = 'ok';
      HTMLVideoElement.prototype.requestFullscreen = function () { calls.push(this === video); return mode === 'ok' ? Promise.resolve() : Promise.reject(new TypeError('Permissions check failed')); };
      button.click();
      await sleep();
      results.native = { calls: [...calls], theater: theater.matches(':popover-open') };
      mode = 'deny';
      button.click();
      await sleep();
      results.denied = {
        calls: calls.length, open: theater.matches(':popover-open'), role: theater.getAttribute('role'), modal: theater.getAttribute('aria-modal'),
        note: $('[data-uc-theater-note]').textContent, focus: document.activeElement === $('[data-uc-theater-close]'),
        buttonInert: !!button.closest('[inert]'), videoInert: !!video.closest('[inert]'), link: $('.uc-theater-bar a').href,
        height: Math.round(theater.getBoundingClientRect().height) >= Math.min(innerHeight, 320),
      };
      press($('[data-uc-theater-close]'), 'Escape');
      await sleep();
      results.closed = { open: theater.matches(':popover-open'), focus: document.activeElement === button, inert: $$('[inert]').length, role: theater.getAttribute('role') };
      Object.defineProperty(Document.prototype, 'fullscreenEnabled', { get: () => false, configurable: true });
      button.click();
      await sleep();
      results.blocked = { calls: calls.length, open: theater.matches(':popover-open') };
      $('[data-uc-theater-close]').click();
      await sleep();
      results.final = { open: theater.matches(':popover-open'), focus: document.activeElement === button, videos: $$('video').length, same: $('video') === video, connected: video.isConnected, paused: video.paused, autoplay: video.autoplay, moved };
    `);
    assert.deepEqual(r.native, { calls: [true], theater: false });
    assert.equal(r.denied.calls, 2);
    assert.equal(r.denied.open, true);
    assert.equal(r.denied.role, 'dialog');
    assert.equal(r.denied.modal, 'true');
    assert.match(r.denied.note, /Full screen isn’t allowed/);
    assert.equal(r.denied.focus, true);
    assert.equal(r.denied.buttonInert, true, 'the rest of the page is inert while expanded');
    assert.equal(r.denied.videoInert, false);
    assert.equal(r.denied.link, 'https://media.example.test/clips/demo.mp4');
    assert.equal(r.denied.height, true);
    assert.deepEqual(r.closed, { open: false, focus: true, inert: 0, role: null });
    assert.deepEqual(r.blocked, { calls: 2, open: true }, 'a forbidding frame skips the request and expands in-frame');
    assert.deepEqual(r.final, { open: false, focus: true, videos: 1, same: true, connected: true, paused: true, autoplay: false, moved: [] });
  });

  test('reply: chips and comments fold into rows; Send all needs one answer; picked shows on the closed row', () => {
    const card = { type: 'reply', id: 'rq', title: 'x', status: '🙋 **Needs you:** x', items: [
      { id: 'voice', text: 'Pick', status: 'you', context: 'c', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] },
      { id: 'logos', text: 'Shortlist', status: 'you', context: 'c', options: [{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }], multi: true },
      { id: 'idea', text: 'Idea', status: 'you', context: 'c' },
    ] };
    const r = runPage([card], LIVE, `
      const c = card('rq');
      $('[data-uc-primary]', c).click();
      await sleep();
      results.emptyCalls = fetchCalls.length;
      results.emptyStatus = $('[data-uc-status]', c).textContent;
      const pick = $('input[name="row~voice~choice"][value="b"]', c); pick.checked = true; pick.dispatchEvent(new Event('change', { bubbles: true }));
      const box = $('input[name="row~logos~choice"][value="y"]', c); box.checked = true; box.dispatchEvent(new Event('change', { bubbles: true }));
      const t = $('textarea[name="row~voice~comment"]', c); t.value = ' louder '; t.dispatchEvent(new Event('input', { bubbles: true }));
      const a = $('input[name="row~voice~choice"][value="a"]', c);
      a.click();
      results.afterPick = a.checked;
      a.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      a.click();
      results.afterSecondClick = a.checked;
      results.voiceTag = $('[data-uc-row="voice"] [data-uc-picked]', c).textContent;
      pick.checked = true; pick.dispatchEvent(new Event('change', { bubbles: true }));
      results.picked = $('[data-uc-row="voice"] [data-uc-picked]', c).textContent;
      results.count = $('[data-uc-count]', c).textContent;
      $('[data-uc-primary]', c).click();
      await sleep();
      results.values = body().values;
      results.type = body().type;
      results.state = c.dataset.ucState;
      results.status = $('[data-uc-status]', c).textContent;
    `);
    assert.equal(r.emptyCalls, 0);
    assert.match(r.emptyStatus, /add a note/);
    assert.equal(r.afterPick, true);
    assert.equal(r.afterSecondClick, false, 'clicking a picked chip again clears it');
    assert.equal(r.voiceTag, 'Commented', 'cleared choice keeps the comment');
    assert.equal(r.picked, 'B + comment');
    assert.equal(r.count, '2 of 3 answered');
    assert.equal(r.type, 'reply');
    assert.deepEqual(r.values, { rows: { voice: { choice: 'b', comment: 'louder' }, logos: { choice: ['y'] }, idea: {} } });
    assert.equal(r.state, 'sent');
    assert.match(r.status, /2 of 3 answered/);
  });
  test('reply: Other notes alone can send; sent as values.note, empty notes dropped; Copy answers lists them', () => {
    const card = { type: 'reply', id: 'on', title: 'x', status: '🙋 **Needs you:** x', items: [
      { id: 'a', text: 'Pick', status: 'you', context: 'c', options: [{ value: 'y', label: 'Yes' }, { value: 'n', label: 'No' }] },
    ] };
    const r = runPage([card], LIVE, `
      const c = card('on');
      const note = $('textarea[name="note"]', c);
      results.last = c.querySelector('form').lastElementChild.previousElementSibling === note.closest('.uc-note');
      results.label = $('label[for="on~note"]', c).textContent;
      note.value = '   '; note.dispatchEvent(new Event('input', { bubbles: true }));
      $('[data-uc-primary]', c).click();
      await sleep();
      results.blankCalls = fetchCalls.length;
      note.value = ' Also renew the domain '; note.dispatchEvent(new Event('input', { bubbles: true }));
      $('[data-uc-primary]', c).click();
      await sleep();
      results.values = body().values;
      results.copy = c.ucCopy;
    `);
    assert.equal(r.last, true, 'notes sit at the very bottom, right above the footer with Send all');
    assert.match(r.label, /^Other notes/);
    assert.equal(r.blankCalls, 0, 'a blank note is not an answer');
    assert.deepEqual(r.values, { rows: { a: {} }, note: 'Also renew the domain' });
    assert.match(r.copy, /Other notes: Also renew the domain/);
  });

  test('reply: Next and Cmd/Ctrl+Enter move to the next row without sending; last row focuses Send all', () => {
    const card = { type: 'reply', id: 'rn', title: 'x', status: '🙋 **Needs you:** x', items: [
      { id: 'a', text: 'A', status: 'you', context: 'c', options: [{ value: '1', label: 'One' }, { value: '2', label: 'Two' }] },
      { id: 'b', text: 'B', status: 'done', context: 'info' },
      { id: 'c', text: 'C', status: 'you', context: 'c' },
    ] };
    const r = runPage([card], LIVE, `
      const c = card('rn');
      const open = () => $$('[data-uc-row]', c).filter((row) => $('details', row).open).map((row) => row.dataset.ucRow);
      results.labels = $$('[data-uc-next]', c).map((b) => b.textContent);
      $('[data-uc-row="a"] details', c).open = true;
      $('[data-uc-row="a"] [data-uc-next]', c).click();
      results.afterNext = open();
      results.focusC = document.activeElement?.name;
      const t = $('textarea[name="row~c~comment"]', c); t.value = 'hi'; t.dispatchEvent(new Event('input', { bubbles: true }));
      press(t, 'Enter', { metaKey: true });
      results.afterCmd = open();
      results.focusWrap = document.activeElement?.name;
      press(document.activeElement, 'Enter', { ctrlKey: true });
      results.focusSend = document.activeElement?.hasAttribute('data-uc-primary');
      await sleep();
      results.calls = fetchCalls.length;
    `);
    assert.deepEqual(r.labels, ['Next', 'Done']);
    assert.deepEqual(r.afterNext, ['c'], 'Next skips rows that need nothing and opens the next answerable row');
    assert.equal(r.focusC, 'row~c~comment');
    assert.deepEqual(r.afterCmd, ['a'], 'last row wraps back to an unanswered row');
    assert.equal(r.focusWrap, 'row~a~choice');
    assert.equal(r.focusSend, true, 'nothing left: focus moves to Send all');
    assert.equal(r.calls, 0, 'Cmd/Ctrl+Enter in a row never sends');
  });
  test('reply: inputs are saved as drafts and restored from the host; a sent card comes back sent', () => {
    const card = { type: 'reply', id: 'rd', title: 'x', status: '🙋 **Needs you:** x', items: [
      { id: 'a', text: 'A', status: 'you', context: 'c', options: [{ value: '1', label: 'One' }, { value: '2', label: 'Two' }] },
      { id: 'b', text: 'B', status: 'you', context: 'c' },
    ] };
    const r = runPage([card], LIVE, `
      const c = card('rd');
      const key = Object.keys(localStorage).find((k) => k.startsWith('uc-draft:'));
      const pick = $('input[name="row~a~choice"][value="2"]', c); pick.checked = true; pick.dispatchEvent(new Event('change', { bubbles: true }));
      const t = $('textarea[name="row~b~comment"]', c); t.value = 'draft text'; t.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(400);
      const k = Object.keys(localStorage).find((k) => k.startsWith('uc-draft:'));
      const saved = localStorage.getItem(k);
      results.saved = JSON.parse(saved).rd.fields.length > 0;
      pick.checked = false; t.value = '';
      window.postMessage({ jsonrpc: '2.0', method: 't3/notifications/state', params: { state: saved } }, '*');
      await sleep();
      results.restoredPick = pick.checked;
      results.restoredText = t.value;
      results.tag = $('[data-uc-row="b"] [data-uc-picked]', c).textContent;
      $('[data-uc-primary]', c).click();
      await sleep(400);
      const sent = localStorage.getItem(k);
      c.dataset.ucState = 'idle';
      c.ucCopy = undefined;
      $('[data-uc-copy]', c).hidden = true;
      window.postMessage({ jsonrpc: '2.0', method: 't3/notifications/state', params: { state: sent } }, '*');
      await sleep();
      results.state = c.dataset.ucState;
      results.locked = t.disabled;
      results.calls = fetchCalls.length;
      results.copyRestored = !$('[data-uc-copy]', c).hidden && /^\\[Card answers, copied by hand/.test(c.ucCopy || '');
    `);
    assert.equal(r.copyRestored, true, 'the last submission comes back with the draft, so Copy answers still works');
    assert.equal(r.saved, true);
    assert.equal(r.restoredPick, true);
    assert.equal(r.restoredText, 'draft text');
    assert.equal(r.tag, 'Commented');
    assert.equal(r.state, 'sent', 'a sent card is restored as sent');
    assert.equal(r.locked, true);
    assert.equal(r.calls, 1);
  });

  test('reply: Snooze clears the pick, moves on, counts apart and sends snoozed: true', () => {
    const card = { type: 'reply', id: 'snz', title: 'x', status: '🙋 **Needs you:** x', items: [
      { id: 'a', text: 'A', status: 'you', context: 'c', options: [{ value: '1', label: 'One' }, { value: '2', label: 'Two' }] },
      { id: 'b', text: 'B', status: 'you', context: 'c' },
    ] };
    const r = runPage([card], LIVE, `
      const c = card('snz');
      $('[data-uc-row="a"] details', c).open = true;
      const pick = $('input[name="row~a~choice"][value="1"]', c); pick.checked = true; pick.dispatchEvent(new Event('change', { bubbles: true }));
      const snooze = $('input[name="row~a~snooze"]', c); snooze.checked = true; snooze.dispatchEvent(new Event('change', { bubbles: true }));
      results.pickCleared = !pick.checked;
      results.open = $$('[data-uc-row]', c).filter((row) => $('details', row).open).map((row) => row.dataset.ucRow);
      results.tag = $('[data-uc-row="a"] [data-uc-picked]', c).textContent;
      const t = $('textarea[name="row~b~comment"]', c); t.value = 'ok'; t.dispatchEvent(new Event('input', { bubbles: true }));
      results.count = $('[data-uc-count]', c).textContent;
      $('[data-uc-primary]', c).click();
      await sleep();
      results.values = body().values;
      results.status = $('[data-uc-status]', c).textContent;
    `);
    assert.equal(r.pickCleared, true);
    assert.deepEqual(r.open, ['b']);
    assert.equal(r.tag, 'Snoozed');
    assert.equal(r.count, '1 of 2 answered · 1 snoozed');
    assert.deepEqual(r.values, { rows: { a: { snoozed: true }, b: { comment: 'ok' } } });
    assert.match(r.status, /1 of 2 answered · 1 snoozed/);
  });
  test('live cards save drafts to the card state store and take newer copies from it on focus', () => {
    const STORE = 'https://store.example.test/v1/state/key_aaaaaaaaaaaaaaaaaaaaaaaa';
    const card = { type: 'reply', id: 'rd', title: 'T', status: '🙋 **Needs you:** x', items: [{ id: 'b', text: 'B', status: 'you', context: 'c' }] };
    const r = runPage([card], { ...LIVE, stateUrl: STORE }, `
      let remote = null;
      const saves = [];
      window.fetch = (url, opts = {}) => {
        if (url !== '${STORE}') { fetchCalls.push({ url, opts }); return Promise.resolve({}); }
        if (opts.method === 'POST') { saves.push(JSON.parse(opts.body)); return Promise.resolve({ status: 204 }); }
        return Promise.resolve(remote ? { status: 200, json: async () => remote } : { status: 204 });
      };
      const c = card('rd');
      const t = $('textarea[name="row~b~comment"]', c);
      t.value = 'typed here'; t.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(400);
      results.saved = saves.at(-1);
      await sleep(2100);
      remote = { v: 1, at: 1, cards: { rd: { at: 1, fields: [['row~b~comment', 'older copy']] } } };
      window.dispatchEvent(new Event('focus'));
      await sleep(100);
      results.afterOlder = t.value;
      await sleep(2100);
      remote = { v: 1, at: Date.now() + 5000, cards: { rd: { at: Date.now() + 5000, fields: [['row~b~comment', 'typed in the expanded view']] } } };
      window.dispatchEvent(new Event('focus'));
      await sleep(100);
      results.afterNewer = t.value;
      results.tag = $('[data-uc-row="b"] [data-uc-picked]', c).textContent;
    `);
    assert.equal(r.saved.v, 1);
    assert.deepEqual(r.saved.cards.rd.fields.find((f) => f[0] === 'row~b~comment'), ['row~b~comment', 'typed here']);
    assert.equal(r.afterOlder, 'typed here', 'an older saved copy never overwrites newer typing');
    assert.equal(r.afterNewer, 'typed in the expanded view');
    assert.equal(r.tag, 'Commented');
  });

  test('reply: message drafts read like the message, Edit changes them, edits are saved, restored and sent', () => {
    const STORE = 'https://store.example.test/v1/state/key_bbbbbbbbbbbbbbbbbbbbbbbb';
    const context = 'Why.\n\nDraft (#mkt-funnels):\n\n> @Harsh Talwar first **line**\n>\n> second <b>not html</b>';
    const card = { type: 'reply', id: 'dr', title: 'T', status: '🙋 **Needs you:** x', items: [{ id: 'p', text: 'Post it?', status: 'you', context, options: [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }] }] };
    const r = runPage([card], { ...LIVE, stateUrl: STORE }, `
      const saves = [];
      window.fetch = (url, opts = {}) => {
        if (url === '${STORE}') { if (opts.method === 'POST') saves.push(JSON.parse(opts.body)); return Promise.resolve({ status: 204 }); }
        fetchCalls.push({ url, opts }); return Promise.resolve({});
      };
      const c = card('dr');
      const box = $('[data-uc-draft]', c), area = $('textarea[name="row~p~draft"]', c);
      results.label = $('.uc-draft-label', box).textContent;
      results.view = $('[data-uc-draft-view]', box).innerHTML;
      results.hidden = area.hidden;
      $('[data-uc-draft-edit]', box).click();
      results.editing = !area.hidden && $('[data-uc-draft-view]', box).hidden;
      area.value = '@Harsh Talwar shorter version'; area.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(400);
      results.saved = saves.at(-1).cards.dr.fields.find((f) => f[0] === 'row~p~draft');
      results.edited = !$('[data-uc-edited]', box).hidden;
      results.tag = $('[data-uc-picked]', c).textContent;
      $('[data-uc-draft-edit]', box).click();
      results.viewAfter = $('[data-uc-draft-view]', box).textContent;
      $('input[value="yes"]', c).click();
      $('[data-uc-primary]', c).click();
      await sleep();
      results.values = body().values;
    `);
    assert.equal(r.label, 'Draft (#mkt-funnels)');
    assert.match(r.view, /<span class="uc-draft-tag">@Harsh Talwar<\/span> first <b>line<\/b><\/p><p>second &lt;b&gt;not html&lt;\/b&gt;<\/p>/);
    assert.equal(r.hidden, true);
    assert.equal(r.editing, true);
    assert.deepEqual(r.saved, ['row~p~draft', '@Harsh Talwar shorter version']);
    assert.equal(r.edited, true);
    assert.equal(r.tag, 'Edited draft');
    assert.equal(r.viewAfter, '@Harsh Talwar shorter version');
    assert.deepEqual(r.values.rows, { p: { choice: 'yes', draft: '@Harsh Talwar shorter version' } });
  });

  test('reply: an unedited draft is not sent, and a saved edit comes back on reload', () => {
    const card = { type: 'reply', id: 'dr', title: 'T', status: '🙋 **Needs you:** x', items: [{ id: 'p', text: 'Post it?', status: 'you', context: '> hello team', options: [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }] }] };
    const sent = runPage([card], LIVE, `
      const c = card('dr');
      $('input[value="yes"]', c).click();
      $('[data-uc-primary]', c).click();
      await sleep();
      results.values = body().values;
    `);
    assert.deepEqual(sent.values.rows, { p: { choice: 'yes' } });
    const back = runPage([card], LIVE, `
      window.postMessage({ jsonrpc: '2.0', method: 't3/notifications/state', params: { state: JSON.stringify({ dr: { at: 1, fields: [['row~p~draft', 'hello team, edited']] } }) } }, '*');
      await sleep(50);
      const c = card('dr');
      results.view = $('[data-uc-draft-view]', c).textContent;
      results.edited = !$('[data-uc-edited]', c).hidden;
    `);
    assert.equal(back.view, 'hello team, edited');
    assert.equal(back.edited, true);
  });
});
