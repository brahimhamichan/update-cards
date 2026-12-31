import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkWebhookUrl, renderCard, renderCards, validateCard } from '../src/index.mjs';
import { esc, inline, jsonForScript, safeUrl } from '../src/html.mjs';
import { CARDS, ENDPOINT, EXAMPLES, LIVE, TINY_SVG, count, dataBlock, imageChoice, readJson, scriptTags, tempDir, writeImages } from './helpers.mjs';
import { loadCard } from '../src/index.mjs';

const INTERACTIVE = ['yes-no', 'form', 'checklist', 'app-name-choice'];
const READONLY = ['problem-solution', 'reply', 'bullet-points', 'big-text', 'explanation-steps', 'explanation-flow', 'explanation-comparison'];
const PROOF = ['video-walkthrough', 'screenshot-proof'];
const scripts = (html) => [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
const externalRef = (html) => html.match(/\b(?:src|href)\s*=\s*["']https?:[^"']*/gi) ?? [];

test('every card type renders; examples render without warnings', () => {
  for (const [name, card] of Object.entries(CARDS)) assert.ok(renderCard(card).html.startsWith('<!doctype html>'), name);
  for (const file of EXAMPLES) {
    const r = renderCards(loadCard(file));
    assert.deepEqual(r.warnings, [], file);
  }
});

const READONLY_REPLY = { ...CARDS.reply, items: CARDS.reply.items.map((it) => ({ ...it, status: it.status === 'you' ? 'info' : it.status })) };

test('script count: read-only none, input cards exactly one data block + one runtime', () => {
  for (const name of READONLY) assert.equal(scriptTags(renderCard(name === 'reply' ? READONLY_REPLY : CARDS[name]).html), 0, name);
  assert.equal(scriptTags(renderCard(CARDS.reply).html), 2, 'a reply with a row that needs the user takes answers');
  assert.equal(renderCard(CARDS.reply).cards[0].interactive, true);
  const mixed = renderCards([CARDS['bullet-points'], CARDS['yes-no'], CARDS.form]).html;
  assert.equal(scriptTags(mixed), 2);
  assert.equal(count(mixed, 'id="uc-data"'), 1);
  for (const name of INTERACTIVE) assert.equal(scriptTags(renderCard(CARDS[name]).html), 2, name);
  const r = renderCard(CARDS['bullet-points']);
  assert.equal(r.cards[0].interactive, false);
});

test('proof cards get only the media runtime: no data block, no endpoint, no network code', () => {
  for (const name of PROOF) {
    const { html } = renderCard(CARDS[name], LIVE);
    const [media] = scripts(html);
    assert.equal(scriptTags(html), 1, name);
    assert.ok(!html.includes('id="uc-data"') && !html.includes(ENDPOINT), name);
    assert.ok(!/\bfetch\(|XMLHttpRequest|sendBeacon|WebSocket|buildPayload|uc-data/.test(media), `${name}: media runtime must not touch the network or callbacks`);
    assert.match(html, /connect-src &#39;none&#39;/, 'no webhook origin for read-only cards');
  }
  // image-choice: data block + response runtime + media runtime, each once; the lightbox is one shared dialog.
  const dir = tempDir();
  const { svg, png } = writeImages(dir);
  const { html } = renderCards([imageChoice([svg, png]), CARDS['screenshot-proof'], CARDS['video-walkthrough']], LIVE);
  assert.equal(scriptTags(html), 3);
  assert.equal(count(html, 'id="uc-data"'), 1);
  assert.equal(count(html, '<dialog class="uc-lightbox"'), 1);
  assert.ok(scripts(html)[2].includes('data-uc-lightbox') && !scripts(html)[2].includes('sendPayload'));
});

test('image-choice: previews are buttons outside the pick labels; missing images are not buttons', () => {
  const dir = tempDir();
  const { svg, png } = writeImages(dir);
  const { html } = renderCard({ ...imageChoice([svg, png, '/nonexistent/gone.svg']), options: [
    { id: 'a', src: svg, alt: 'Alpha logo', caption: 'Alpha' },
    { id: 'b', src: png, alt: 'Beta logo' },
    { id: 'c', src: '/nonexistent/gone.svg', alt: 'Gone logo', caption: 'Gone' },
  ] });
  for (const label of html.match(/<label class="uc-tile-pick"[\s\S]*?<\/label>/g)) assert.ok(!/<button|<img/.test(label), label);
  assert.equal(count(html, 'class="uc-tile-pick"'), 3, 'every option keeps an explicit pick label');
  assert.equal(count(html, 'class="uc-view" data-uc-zoom'), 2);
  assert.match(html, /aria-label="View larger: Alpha logo"/);
  assert.match(html, /<label class="uc-tile-pick" for="ic~opt~1"><input type="radio"[^>]*><span class="uc-radio" aria-hidden="true"><\/span><span class="uc-tile-caption" data-uc-caption><span aria-hidden="true">Select<\/span><span class="uc-sr">Beta logo<\/span>/);
});

test('hostile strings never appear raw and add no tags', () => {
  const hostile = ['<script>alert(1)</script>', '"><img src=x onerror=1>', "'><svg onload=1>", '</script><script>1</script>'];
  for (const h of hostile) {
    const cards = [
      { ...CARDS['yes-no'], title: h, body: h, eyebrow: h, ...(h.length <= 24 && { yesLabel: h, noLabel: h }), noteLabel: h, notePlaceholder: h },
      { ...CARDS.form, id: 'f2', fields: [
        { id: 'a', type: 'text', label: h, help: h, placeholder: h, default: h },
        { id: 'b', type: 'textarea', label: h, default: h },
        { id: 'c', type: 'select', label: h, options: [{ value: h, label: h }, { value: 'z', label: h }], default: h },
        { id: 'd', type: 'checkbox', label: h, options: [{ value: h, label: h }, { value: 'z', label: h }], default: [h] },
      ] },
      { ...CARDS.checklist, id: 'c2', items: [{ id: 'a', label: h, detail: h, href: 'https://ok.test/?q=' + encodeURIComponent(h), linkLabel: h }] },
      { ...CARDS['app-name-choice'], id: 'n2', options: [{ id: 'a', name: h, tagline: h, rationale: h }, { id: 'b', name: h }] },
      { ...CARDS['bullet-points'], id: 'b2', footer: h, items: [{ text: h, detail: h }] },
      { ...CARDS['big-text'], id: 'bt2', label: h, supporting: h, cta: { label: h, href: 'https://ok.test/' } },
      { ...CARDS['explanation-steps'], id: 'x2', steps: [{ title: h, detail: h, more: h }, { title: h }], reveal: { label: h, body: h } },
      { ...CARDS['explanation-comparison'], id: 'x3', columns: [{ title: h, summary: h, points: [h] }, { title: h, points: [{ text: h }] }] },
      imageChoice(['/nonexistent/x.svg', '/nonexistent/y.svg'], 'i2'),
      { ...CARDS['video-walkthrough'], id: 'v2', caption: h, linkLabel: h.slice(0, 40), chapters: [{ time: '0:01', label: h }], facts: [{ label: h.slice(0, 24), value: h }] },
      { ...CARDS['screenshot-proof'], id: 's2', shots: CARDS['screenshot-proof'].shots.map((s) => ({ ...s, alt: h, caption: h, label: h.slice(0, 24), linkLabel: h.slice(0, 40) })) },
    ];
    cards[8].options.forEach((o) => Object.assign(o, { alt: h, caption: h }));
    const { html } = renderCards(cards, LIVE);
    assert.ok(!html.includes(h), `raw hostile string in output: ${h}`);
    const tags = html.replace(/"[^"]*"/g, '""'); // escaped text may sit inside quoted attribute values; check real attributes only
    assert.ok(!/<img[^>]*onerror/i.test(tags) && !html.includes('<svg onload'));
    assert.equal(scriptTags(html), 3, 'only data block + response runtime + media runtime');
  }
});

test('html helpers: escaping, code spans, safeUrl, jsonForScript', () => {
  assert.equal(esc(`<>&"'`), '&lt;&gt;&amp;&quot;&#39;');
  assert.equal(inline('use `a<b` now <b>'), 'use <code>a&lt;b</code> now &lt;b&gt;');
  assert.match(renderCard({ ...CARDS['yes-no'], body: 'run `npm test`' }).html, /<code>npm test<\/code>/);
  assert.equal(safeUrl('javascript:alert(1)'), null);
  assert.equal(safeUrl('/rel'), null);
  assert.equal(safeUrl('https://a.test'), 'https://a.test/');
  const json = jsonForScript({ a: '</script><!-- &  ', b: '>' });
  assert.ok(!/[<>]/.test(json) && !json.includes(' '));
  assert.deepEqual(JSON.parse(json), { a: '</script><!-- &  ', b: '>' });
});

test('requestId pattern is enforced', () => {
  for (const requestId of ['', ' x', 'a b', '<x>', '-x', 'x'.repeat(97), 'a"b']) {
    assert.throws(() => renderCard(CARDS['yes-no'], { webhookUrl: ENDPOINT, requestId }), /requestId/, JSON.stringify(requestId));
  }
  assert.doesNotThrow(() => renderCard(CARDS['yes-no'], { webhookUrl: ENDPOINT, requestId: 'req_a.b:c-1' }));
});

test('output is self-contained and leaks no absolute paths', () => {
  const dir = tempDir();
  const { svg, png } = writeImages(dir);
  const cfg = [
    imageChoice([svg, png]),
    { ...CARDS.checklist, items: [{ id: 'a', label: 'A', href: 'https://allowed.test/doc' }] },
  ];
  const { html, warnings } = renderCards(cfg, LIVE);
  assert.deepEqual(warnings, []);
  assert.ok(!html.includes(dir) && !html.includes('/home/') && !html.includes('/tmp/'));
  assert.equal(count(html, 'src="data:image/svg+xml;base64,'), 1);
  assert.equal(count(html, 'src="data:image/png;base64,'), 1);
  assert.ok(!html.includes('<link') && !/<script[^>]*\ssrc=/i.test(html));
  assert.deepEqual(externalRef(html), ['href="https://allowed.test/doc']);
  const noLinks = renderCards([CARDS['yes-no'], imageChoice([svg, png])], LIVE).html;
  assert.deepEqual(externalRef(noLinks), []);
  assert.ok(noLinks.includes(btoa(TINY_SVG)));
});

test('relative image paths resolve against baseDir and loadCard', () => {
  const dir = tempDir();
  writeImages(dir);
  assert.equal(renderCard(imageChoice(['a.svg', 'b.png']), { baseDir: dir }).warnings.length, 0);
  const file = join(dir, 'card.json');
  writeFileSync(file, JSON.stringify(imageChoice(['a.svg', 'b.png'])));
  const r = renderCards(loadCard(file));
  assert.deepEqual(r.warnings, []);
  assert.ok(!r.html.includes(dir));
});

test('missing, remote, oversized and unsupported images warn with a visible placeholder', () => {
  const dir = tempDir();
  const { svg } = writeImages(dir);
  const big = join(dir, 'big.png');
  writeFileSync(big, Buffer.alloc(400_000));
  writeFileSync(join(dir, 'x.bmp'), 'x');
  const r = renderCard(imageChoice([svg, join(dir, 'gone.svg'), 'https://cdn.test/a.png', big, join(dir, 'x.bmp'), 'data:text/html,hi']));
  assert.equal(r.warnings.length, 5);
  assert.match(r.warnings.join('\n'), /not found/);
  assert.match(r.warnings.join('\n'), /remote/);
  assert.match(r.warnings.join('\n'), /larger/);
  assert.equal(count(r.html, 'data-uc-media data-missing'), 5);
  assert.ok(!r.html.includes('cdn.test') && !r.html.includes('text/html,hi') && !r.html.includes(dir));
  assert.equal(count(r.html, '<img data-uc-img'), 1);
  assert.equal(count(r.html, 'class="uc-view" data-uc-zoom'), 1, 'only the image that exists is a preview button');
});

test('preview mode: no endpoint, connect-src none', () => {
  const r = renderCard(CARDS['yes-no']);
  assert.equal(r.mode, 'preview');
  assert.equal(dataBlock(r.html).endpoint, null);
  assert.match(r.html, /connect-src &#39;none&#39;/);
  assert.ok(!r.html.includes('hooks.example.test'));
});

test('live mode embeds the endpoint and scopes CSP to its origin', () => {
  const r = renderCard(CARDS['yes-no'], { webhookUrl: 'https://hooks.example.test/x?k=1', requestId: 'req_1' });
  assert.equal(r.mode, 'live');
  assert.deepEqual(dataBlock(r.html), { v: 1, endpoint: 'https://hooks.example.test/x?k=1', requestId: 'req_1' });
  assert.match(r.html, /connect-src https:\/\/hooks\.example\.test;/);
  assert.match(r.html, /form-action &#39;none&#39;/);
});

test('live mode requires requestId; preview gets a default', () => {
  assert.throws(() => renderCard(CARDS['yes-no'], { webhookUrl: ENDPOINT }), /requestId is required/);
  assert.equal(renderCard(CARDS['yes-no']).requestId, 'preview');
});

test('webhook URL validation', () => {
  for (const bad of ['http://hooks.example.test/x', 'https://user:pw@hooks.example.test/x', 'ftp://x.test', 'not a url', 'javascript:alert(1)']) {
    assert.throws(() => checkWebhookUrl(bad), /Webhook URL/, bad);
    assert.throws(() => renderCard(CARDS['yes-no'], { webhookUrl: bad, requestId: 'r' }), /Webhook URL/, bad);
  }
  for (const ok of ['http://localhost:8787/x', 'http://127.0.0.1/x', 'https://a.test/x']) assert.doesNotThrow(() => checkWebhookUrl(ok), ok);
});

test('duplicate card ids and empty input are rejected; invalid cards name the card', () => {
  assert.throws(() => renderCards([CARDS['yes-no'], { ...CARDS['big-text'], id: 'yn' }]), /unique.*"yn"/);
  assert.throws(() => renderCards([]), /at least one/);
  assert.throws(() => renderCards([CARDS['yes-no'], { ...CARDS.form, fields: [] }]), /card #2 \(fm\)[\s\S]*fields/);
});

test('oversized documents produce a size warning', () => {
  const r = renderCard({ ...CARDS['yes-no'] }, {});
  assert.ok(r.html.length < 512_000);
  const dir = tempDir();
  const files = [];
  for (let i = 0; i < 3; i++) { const f = join(dir, `i${i}.png`); writeFileSync(f, Buffer.alloc(300_000)); files.push(f); }
  const big = renderCard(imageChoice(files));
  assert.match(big.warnings.join('\n'), /characters; T3 html_render accepts at most/);
});

test('examples round-trip through JSON data without mutation', () => {
  for (const file of EXAMPLES) {
    const config = readJson(file);
    const copy = structuredClone(config);
    renderCard(config, { baseDir: tempDir() });
    assert.deepEqual(config, copy, file);
  }
});

test('generated DOM ids stay unique even when card and field ids look alike', () => {
  const field = (id) => ({ id, type: 'text', label: id });
  const { html } = renderCards([
    { type: 'form', id: 'a', title: 'A', allowNote: true, fields: [field('b-c'), field('title'), field('item-0')] },
    { type: 'form', id: 'a-b', title: 'B', fields: [field('c')] },
    { type: 'checklist', id: 'a-title', title: 'C', items: [{ id: 'x', label: 'X' }] },
  ]);
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, `duplicate ids: ${ids.filter((id, i) => ids.indexOf(id) !== i)}`);
});

test('video-walkthrough: native player, nothing autoplays or preloads, exact media-src origin', () => {
  const dir = tempDir();
  const { svg } = writeImages(dir);
  const { html, warnings } = renderCard({ ...CARDS['video-walkthrough'], poster: svg }, {});
  assert.deepEqual(warnings, []);
  const video = html.match(/<video[^>]*>/)[0];
  assert.match(video, /\scontrols\s/);
  assert.match(video, /preload="none"/);
  assert.match(video, /poster="data:image\/svg\+xml;base64,/);
  assert.ok(!/autoplay|muted|loop/.test(video), video);
  assert.match(html, /<source src="https:\/\/media\.example\.test\/clips\/demo\.mp4" type="video\/mp4">/);
  assert.match(html, /media-src https:\/\/media\.example\.test;/);
  assert.match(html, /<time class="uc-chapter-time">1:05<\/time>/);
  assert.match(html, /<a class="uc-link" href="https:\/\/media\.example\.test\/clips\/demo\.mp4"[^>]*>Open video/);
  assert.match(html, /<dt>Viewport<\/dt><dd>1144px<\/dd>/);
  assert.equal(scriptTags(html), 1, 'media runtime only');
  assert.equal(count(html, '<video controls'), 1);
  assert.match(html, /<div class="uc-theater" data-uc-theater popover="manual"><div class="uc-player"[^>]*><video/);
  assert.match(html, /<button type="button" class="uc-btn uc-btn-secondary uc-btn-sm" data-uc-fullscreen>/);
  assert.match(html, /data-uc-theater-close>/);
  assert.ok(!html.includes(dir));
  // Two videos on different origins → both origins, nothing broader.
  const two = renderCards([CARDS['video-walkthrough'], { ...CARDS['video-walkthrough'], id: 'v2', src: 'https://cdn.other.test/a.webm', href: 'https://example.test/pr/1' }]).html;
  assert.match(two, /media-src https:\/\/media\.example\.test https:\/\/cdn\.other\.test;/);
  assert.match(two, /type="video\/webm"/);
  assert.match(two, /href="https:\/\/example\.test\/pr\/1"/);
});

test('media-src defaults to none; small local videos inline as data:, large or missing ones show a fallback', () => {
  assert.match(renderCard(CARDS['screenshot-proof']).html, /media-src &#39;none&#39;;/);
  const dir = tempDir();
  writeFileSync(join(dir, 'clip.mp4'), Buffer.alloc(2_000));
  writeFileSync(join(dir, 'big.mp4'), Buffer.alloc(400_000));
  const local = renderCard({ ...CARDS['video-walkthrough'], src: 'clip.mp4' }, { baseDir: dir });
  assert.deepEqual(local.warnings, []);
  assert.match(local.html, /<source src="data:video\/mp4;base64,/);
  assert.match(local.html, /media-src data:;/);
  assert.ok(!local.html.includes('Open video'), 'inlined video has no link unless href is given');
  for (const src of ['big.mp4', 'gone.mp4', 'clip.mkv']) {
    const r = renderCard({ ...CARDS['video-walkthrough'], src }, { baseDir: dir });
    assert.equal(r.warnings.length, 1, src);
    assert.ok(!r.html.includes('<video') && !r.html.includes('data-uc-fullscreen'), src);
    assert.equal(scriptTags(r.html), 0, 'nothing to play, no media runtime');
    assert.match(r.html, /class="uc-player" data-aspect="16:9" data-missing>/);
    assert.match(r.html, /Video unavailable/);
    assert.match(r.html, /media-src &#39;none&#39;;/);
  }
  const noPoster = renderCard({ ...CARDS['video-walkthrough'], poster: join(dir, 'gone.png') });
  assert.match(noPoster.warnings[0], /vw\/poster: image file not found/);
  assert.match(noPoster.html, /Poster image unavailable/);
  assert.ok(!/<video[^>]*poster=/.test(noPoster.html));
});

test('screenshot-proof: inlined figures, before/after labels, original links, missing fallback', () => {
  const dir = tempDir();
  const { svg, png } = writeImages(dir);
  const r = renderCard({ ...CARDS['screenshot-proof'], shots: [{ src: svg, alt: 'A' }, { src: png, alt: 'B', caption: 'After fix', href: 'https://example.test/full.png' }] });
  assert.deepEqual(r.warnings, []);
  assert.equal(count(r.html, '<figure class="uc-shot" data-uc-item>'), 2);
  assert.match(r.html, /data-layout="before-after"/);
  assert.match(r.html, /uc-shot-label" data-uc-shot-label>Before<[\s\S]*uc-shot-label" data-uc-shot-label>After</);
  assert.match(r.html, /<button type="button" class="uc-view" data-uc-zoom aria-haspopup="dialog" aria-label="View larger: B"><span class="uc-shot-media" data-uc-media><img data-uc-img src="data:image\/png;base64,[^"]+" alt="B"/);
  assert.equal(count(r.html, '<dialog class="uc-lightbox"'), 1);
  assert.match(r.html, /href="https:\/\/example\.test\/full\.png"[^>]*>Open original/);
  assert.ok(!r.html.includes(dir));
  assert.throws(() => renderCard({ ...CARDS['screenshot-proof'], shots: [{ src: 'https://cdn.test/x.png', alt: 'R' }, { src: svg, alt: 'S' }] }), /local image path/);
});

test('proof cards resolve relative assets via loadCard and baseDir', () => {
  const dir = tempDir();
  writeImages(dir);
  writeFileSync(join(dir, 'clip.webm'), Buffer.alloc(1_000));
  const proof = { ...CARDS['screenshot-proof'], shots: [{ src: 'a.svg', alt: 'A' }, { src: 'b.png', alt: 'B' }] };
  const video = { ...CARDS['video-walkthrough'], src: 'clip.webm', poster: 'a.svg' };
  for (const [name, card] of [['proof.json', proof], ['video.json', video]]) writeFileSync(join(dir, name), JSON.stringify(card));
  const loaded = renderCards([loadCard(join(dir, 'proof.json')), loadCard(join(dir, 'video.json'))], { baseDir: '/nonexistent' });
  assert.deepEqual(loaded.warnings, []);
  assert.match(loaded.html, /<source src="data:video\/webm;base64,/);
  assert.ok(!loaded.html.includes(dir));
  assert.deepEqual(renderCards([proof, video], { baseDir: dir }).warnings, []);
  const missing = renderCard({ ...proof, layout: 'gallery', shots: [{ src: 'gone.png', alt: 'Gone' }] }, { baseDir: dir });
  assert.match(missing.warnings[0], /sp\/shots\[0\]: image file not found/);
  assert.match(missing.html, /<span class="uc-shot-media" data-uc-media data-missing>/);
  assert.ok(!missing.html.includes('class="uc-view"') && !missing.html.includes('<dialog'), 'missing shots are not buttons');
  assert.equal(scriptTags(missing.html), 0);
  assert.match(missing.html, /Screenshot unavailable/);
});

test('problem-solution: escapes text, one row per item, status dot, ask, defaults to proposed', () => {
  const { html } = renderCard(CARDS['problem-solution']);
  assert.ok(html.includes('Lost &lt;b&gt;sales&lt;/b&gt;') && html.includes('<code>CAPI</code>'));
  assert.equal(count(html, '<li class="uc-ps"'), 2);
  assert.ok(html.includes('<b>You:</b> Approve') && html.includes('title="Needs you"'));
  const single = renderCard({ ...CARDS['problem-solution'], items: [{ problem: 'P', solution: 'S' }] }).html;
  assert.ok(single.includes('data-status="proposed"') && !single.includes('class="uc-ps-ask"'));
});

test('reply: headline without eyebrow, rows with status and buttons, You bar only when asked', () => {
  const { html } = renderCard(CARDS.reply);
  assert.ok(html.includes('Done &lt;b&gt;now&lt;/b&gt;') && html.includes('<code>tts</code>'));
  assert.ok(!html.includes('class="uc-meta"'), 'no eyebrow row');
  assert.equal(count(html, '<li class="uc-rp-row"'), 2);
  assert.deepEqual([...html.matchAll(/class="uc-rp-num"[^>]*>(\d+)</g)].map((m) => m[1]), ['1', '2'], 'rows are numbered');
  assert.ok(html.includes('data-status="done"') && html.includes('data-status="you"'));
  assert.ok(html.includes('<b>You:</b> Merge it') && html.includes('href="https://example.com/pr"'));
  assert.ok(html.indexOf('class="uc-rp-status"') < html.indexOf('class="uc-title"'), 'status shows first');
  assert.ok(html.includes('data-kind="you"') && html.includes('<b>Needs you:</b> merge it'));
  const bare = renderCard({ type: 'reply', id: 'r2', title: 'All done', status: '🏁 **Settle**' }).html;
  assert.ok(bare.includes('data-kind="settle"'));
  assert.ok(renderCard({ type: 'reply', id: 'r3', title: 'x', status: '⛔ Blocked: disk' }).html.includes('data-kind="blocked"'));
  assert.ok(!bare.includes('class="uc-rp-you"') && !bare.includes('class="uc-rp-list"'));
});

test('reply: rows that need the user (and the You bar) open to their context', () => {
  const { html } = renderCard(CARDS.reply);
  assert.equal(count(html, '<details class="uc-rp-more"'), 2, 'the you row and the ask expand; the done row does not');
  assert.ok(html.includes('<p class="uc-rp-p">Why it is asked.</p><p class="uc-rp-p">What <code>yes</code> does.</p>'));
  assert.ok(html.includes('The unstuck PR adds voiceovers.'));
  const card = (extra) => ({ type: 'reply', id: 'r9', title: 'x', status: '🙋 **Needs you:** x', ...extra });
  assert.throws(() => renderCard(card({ items: [{ text: 'A', status: 'you' }] })), /items\[0\]\.context/);
  assert.throws(() => renderCard(card({ ask: { text: 'A' } })), /ask\.context/);
  assert.ok(!renderCard(card({ items: [{ text: 'A', status: 'done' }, { text: 'B', status: 'info' }] })).html.includes('<details class="uc-rp-more"'), 'done rows need no context');
});

test('reply: rows open one at a time and can show screenshots', () => {
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  const card = { type: 'reply', id: 'r8', title: 'x', status: '🙋 **Needs you:** x', items: [
    { text: 'A', status: 'you', context: 'Why.', shots: [{ src: png, alt: 'Shot A', caption: 'Cap' }] },
    { text: 'B', status: 'you', context: 'Why.' },
  ] };
  const { html } = renderCard(card);
  assert.equal(count(html, 'name="r8-rows"'), 2, 'rows share one details group so only one is open');
  assert.ok(html.includes('class="uc-rp-shots"') && html.includes('data-uc-zoom') && html.includes('data-uc-lightbox'), 'screenshots open the lightbox');
  assert.throws(() => renderCard({ ...card, items: [{ ...card.items[0], shots: [{ src: png }] }] }), /alt/);
});

test('reply: rows that need the user take answers (chips, multi, comment) and one Send all', () => {
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  const card = { type: 'reply', id: 'r7', title: 'x', status: '🙋 **Needs you:** x', items: [
    { id: 'voice', icon: 'audio', text: 'Pick', status: 'you', context: 'Why.\n\n- one\n- two', options: [{ value: 'a', label: 'A', recommended: true }, { value: 'b', label: 'B' }] },
    { text: 'Shortlist', status: 'you', context: 'Why.', options: [{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }], multi: true, media: [{ kind: 'image', src: png, alt: 'Logo' }] },
    { text: 'Free text', status: 'you', context: 'Type.', placeholder: 'Your idea' },
    { text: 'Shipped', icon: 'check' },
  ] };
  const { html, cards } = renderCard(card, LIVE);
  assert.equal(cards[0].interactive, true);
  assert.equal(count(html, 'data-uc-row='), 3, 'only rows that need the user take answers');
  assert.ok(html.includes('type="radio" id="r7~voice~0" name="row~voice~choice" value="a"'));
  assert.ok(html.includes('type="checkbox" id="r7~2~0" name="row~2~choice" value="x"'), 'rows without an id use their number; multi gives checkboxes');
  assert.equal(count(html, 'class="uc-input uc-rp-comment"'), 3, 'every answerable row has a comment box');
  assert.ok(html.includes('placeholder="Your idea"') && html.includes('<ul class="uc-rp-ul"><li>one</li><li>two</li></ul>'));
  assert.ok(html.includes('class="uc-rp-icon"') && html.includes('data-uc-count') && html.includes('>Send all</button>'));
  assert.equal(count(html, 'name="note"'), 1, 'decision cards always end with one Other notes box');
  assert.ok(/<textarea class="uc-input" id="r7~note" name="note" rows="2" maxlength="2000" placeholder="Anything else, not about the items above">/.test(html));
  assert.ok(html.indexOf('name="note"') > html.lastIndexOf('data-uc-row=') && html.indexOf('name="note"') < html.indexOf('>Send all</button>'), 'below every row, above Send all');
  assert.ok(!renderCard({ ...card, items: [{ text: 'Shipped' }] }).html.includes('name="note"'), 'read-only reply cards have no notes box');
  const v = validateCard;
  assert.match(JSON.stringify(v({ ...card, items: [{ text: 'A', status: 'done', options: card.items[0].options }] })), /only for rows with status/);
  assert.match(JSON.stringify(v({ ...card, items: [{ text: 'A', status: 'you', context: 'c', multi: true }] })), /needs options/);
  assert.match(JSON.stringify(v({ ...card, items: [{ text: 'A', status: 'you', context: 'c', icon: '🔥' }] })), /icon/);
  assert.match(JSON.stringify(v({ ...card, items: [{ text: 'A', status: 'you', context: 'c', media: [{ kind: 'audio', src: 'ftp://x/a.mp3' }] }] })), /http/);
});

test('reply: row audio and video inline small local files and allow remote origins in media-src only', () => {
  const dir = tempDir();
  writeFileSync(join(dir, 'a.mp3'), Buffer.alloc(64));
  const card = { type: 'reply', id: 'r6', title: 'x', status: '🏁 **Settle**', items: [
    { text: 'Voice', status: 'info', context: 'c', media: [{ kind: 'audio', src: join(dir, 'a.mp3'), caption: 'A' }, { kind: 'video', src: 'https://cdn.example.com/cut.mp4' }] },
  ] };
  const { html, warnings, cards } = renderCard(card);
  assert.deepEqual(warnings, []);
  assert.equal(cards[0].interactive, false);
  assert.ok(html.includes('<audio class="uc-rp-audio" controls preload="metadata"') && html.includes('src="data:audio/mpeg;base64,'));
  assert.ok(html.includes('preload="none"') && html.includes('src="https://cdn.example.com/cut.mp4"'), 'remote video loads only on play');
  assert.match(html, /media-src data: https:\/\/cdn\.example\.com/);
});

test('reply: context links ([label](url)) and row links allow http(s), mailto and t3-thread only', () => {
  const card = { type: 'reply', id: 'r5', title: 'x', status: '🙋 **Needs you:** x', items: [
    { text: 'A', status: 'you', context: 'See [the PR](https://github.com/o/r/pull/9), [other thread](t3-thread://v2/env/thread-1) and [bad](javascript:alert(1)).', links: [{ label: 'Docs', href: 'https://example.com/docs' }, { label: 'Thread', href: 't3-thread://v2/env/thread-2' }] },
  ] };
  const { html } = renderCard(card);
  assert.ok(html.includes('<a class="uc-link uc-rp-a" href="https://github.com/o/r/pull/9"'));
  assert.ok(!html.includes('href="t3-thread:'), 'T3 cards cannot open thread links, so they render as chips');
  assert.equal(count(html, 'class="uc-rp-thread"'), 2);
  assert.ok(!html.includes('href="javascript:') && html.includes('[bad](javascript:alert(1))'));
  assert.ok(html.includes('class="uc-rp-links"'));
  assert.match(JSON.stringify(validateCard({ ...card, items: [{ ...card.items[0], links: [{ label: 'x', href: 'javascript:alert(1)' }] }] })), /t3-thread/);
});

test('caveman check warns on long titles, rows and context lines', async () => {
  const { cavemanWarnings } = await import('../src/caveman.mjs');
  const long = Array(30).fill('word').join(' ');
  const w = cavemanWarnings({ id: 'c', title: long, items: [{ text: long, context: `- short line\n- ${long}` }] });
  assert.equal(w.length, 3);
  assert.match(w[0], /c\/title: 30 words, max 10/);
  assert.match(w[2], /items\[0\]\.context: 1 line\(s\) over 25 words/);
  assert.deepEqual(cavemanWarnings({ id: 'ok', title: 'Ship it?', items: [{ text: 'Pick a voice', context: '- A: calm\n- B: bright\n\nPick: A.' }] }), []);
});

test('reply rows: Signal, Slack and thread icons open https links; without templates they show but do not link', () => {
  const card = {
    type: 'reply', id: 'go', title: 'T', status: '🙋 **Needs you:** x',
    items: [{ id: 'a', text: 'A', status: 'info', signal: 'card-1', slack: 'https://acme.slack.com/archives/C1/p1', thread: 't3-thread://v2/env-1/mcp:th%201' }],
  };
  const links = { signal: 'https://open.example.test/s/{id}', thread: 'https://open.example.test/t/{env}/{id}' };
  const { html } = renderCards([card], { links });
  assert.match(html, /<a class="uc-rp-go" data-kind="signal" href="https:\/\/open\.example\.test\/s\/card-1"/);
  assert.match(html, /<a class="uc-rp-go" data-kind="slack" href="https:\/\/acme\.slack\.com\/archives\/C1\/p1"/);
  assert.match(html, /<a class="uc-rp-go" data-kind="thread" href="https:\/\/open\.example\.test\/t\/env-1\/mcp%3Ath%201"/);
  const bare = renderCards([card]).html;
  assert.match(bare, /<span class="uc-rp-go" data-kind="signal" data-off/);
  assert.match(bare, /<span class="uc-rp-go" data-kind="thread" data-off/);
  for (const bad of [{ signal: 'bad id!' }, { thread: 'https://x.test' }, { slack: 'javascript:alert(1)' }]) assert.ok(validateCard({ ...card, items: [{ ...card.items[0], ...bad }] }).length, JSON.stringify(bad));
});

test('reply context: **bold**, visible bullets, and a quoted draft with its label; drafts only editable in answer rows', () => {
  const context = 'Why.\n\n- **Yes:** go\n\nDraft (#ch):\n\n> hi @Sam\n\n> second';
  const html = renderCards([{ type: 'reply', id: 'b', title: 'T', status: 'x', items: [{ id: 'r', text: 'R', status: 'info', context }] }]).html;
  assert.match(html, /<li><b>Yes:<\/b> go<\/li>/);
  assert.match(html, /<span class="uc-draft-label">Draft \(#ch\)<\/span>/);
  assert.match(html, /<p>hi <span class="uc-draft-tag">@Sam<\/span><\/p><p>second<\/p>/, 'quote paragraphs split by a blank line stay one draft');
  assert.doesNotMatch(html, /Draft \(#ch\):<\/p>|data-uc-draft-edit/);
});
