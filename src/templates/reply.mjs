import { esc, ICONS, inline, inlineLinks, join, link, safeRowUrl, threadChip } from '../html.mjs';
import { isInteractive } from '../schema.mjs';
import { footer, shell, submitButton, viewButton } from './shared.mjs';

/** Context text: paragraphs split by blank lines; a paragraph whose lines all start with "- " becomes a list; [label](url) links. */
const richText = (text) =>
  String(text ?? '')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const lines = p.split('\n');
      return lines.every((l) => /^\s*[-•]\s+/.test(l))
        ? `<ul class="uc-rp-ul">${lines.map((l) => `<li>${inlineLinks(l.replace(/^\s*[-•]\s+/, ''))}</li>`).join('')}</ul>`
        : `<p class="uc-rp-p">${inlineLinks(p).replace(/\n/g, '<br>')}</p>`;
    })
    .join('');

/** A line that opens to its context when there is one (native <details>: no script, keyboard and screen reader friendly). */
const expandable = (text, body, group) =>
  body ? `<details class="uc-rp-more" name="${esc(group)}"><summary class="uc-rp-sum">${text}</summary><div class="uc-rp-ctx">${body}</div></details>` : text;

const missing = (kind) => `<span class="uc-missing">${ICONS[kind] ?? ICONS.image}<span>${kind === 'image' ? 'Screenshot' : kind === 'audio' ? 'Audio' : 'Video'} unavailable</span></span>`;

function imageFigure(src, alt, caption, ctx) {
  const image = ctx.images.get(src);
  const media = `<span class="uc-shot-media" data-uc-media${image?.dataUri ? '' : ' data-missing'}>${image?.dataUri ? `<img data-uc-img src="${esc(image.dataUri)}" alt="${esc(alt)}" decoding="async">` : ''}${missing('image')}</span>`;
  return `<figure class="uc-shot" data-uc-item>${image?.dataUri ? viewButton(alt, media) : media}${caption ? `<figcaption class="uc-caption"><span data-uc-caption>${inline(caption)}</span></figcaption>` : ''}</figure>`;
}

function playable(m, ctx) {
  const file = ctx.videos.get(m.src);
  const label = m.caption || m.alt || (m.kind === 'audio' ? 'Audio clip' : 'Video');
  const source = file?.url ? `<source src="${esc(file.url)}"${file.type ? ` type="${esc(file.type)}"` : ''}>` : '';
  const preload = file?.url?.startsWith('data:') ? 'metadata' : 'none'; // remote files load only on play
  const poster = m.poster && ctx.images.get(m.poster)?.dataUri;
  const el = !file?.url
    ? `<span class="uc-shot-media" data-missing>${missing(m.kind)}</span>`
    : m.kind === 'audio'
      ? `<audio class="uc-rp-audio" controls preload="${preload}" aria-label="${esc(label)}">${source}</audio>`
      : `<video class="uc-rp-video" controls playsinline preload="${preload}"${poster ? ` poster="${esc(poster)}"` : ''} aria-label="${esc(label)}">${source}</video>`;
  return `<figure class="uc-rp-play" data-kind="${m.kind}">${el}${m.caption ? `<figcaption class="uc-caption">${inline(m.caption)}</figcaption>` : ''}</figure>`;
}

/** Screenshots (legacy `shots`) and `media` (images, videos, audio) under a row's context. Images open the lightbox. */
function mediaHtml(item, ctx) {
  const all = [...(item.shots ?? []).map((s) => ({ kind: 'image', ...s })), ...(item.media ?? [])];
  if (!all.length) return '';
  const images = all.filter((m) => m.kind === 'image').map((m) => imageFigure(m.src, m.alt, m.caption, ctx));
  const players = all.filter((m) => m.kind !== 'image').map((m) => playable(m, ctx));
  return join(images.length ? `<div class="uc-rp-shots">${images.join('')}</div>` : '', players.length ? `<div class="uc-rp-players">${players.join('')}</div>` : '');
}

/** Small "what's inside" badges: one per media kind with its count. */
function badges(item) {
  const counts = { image: item.shots?.length ?? 0, video: 0, audio: 0 };
  (item.media ?? []).forEach((m) => counts[m.kind]++);
  const names = { image: 'image', video: 'video', audio: 'audio clip' };
  return Object.entries(counts)
    .filter(([, n]) => n)
    .map(([kind, n]) => `<span class="uc-rp-badge" title="${n} ${names[kind]}${n > 1 ? 's' : ''}">${ICONS[kind]}<span>${n}</span><span class="uc-sr"> ${names[kind]}${n > 1 ? 's' : ''}</span></span>`)
    .join('');
}

/** Answer controls for a row that needs the user: option chips (radio, or checkboxes when `multi`) and a comment box. */
function answerHtml(item, rowId, cardId, last) {
  const name = `row~${rowId}~choice`;
  const options = item.options?.length
    ? `<div class="uc-rp-opts" role="group" aria-label="Choose">${item.options
        .map(
          (o, i) =>
            `<label class="uc-rp-chip"><input type="${item.multi ? 'checkbox' : 'radio'}" id="${esc(`${cardId}~${rowId}~${i}`)}" name="${esc(name)}" value="${esc(o.value)}" data-uc-label="${esc(o.label)}" title="Click again to clear"${item.multi ? ' data-uc-multi="true"' : ''}><span>${esc(o.label)}</span>${o.recommended ? `<span class="uc-rp-pick" title="Recommended">${ICONS.star}<span class="uc-sr"> recommended</span></span>` : ''}</label>`,
        )
        .join('')}</div>`
    : '';
  const placeholder = item.placeholder ?? (item.options?.length ? 'Add a comment, or skip the options and type your own answer' : 'Your answer');
  return `<div class="uc-rp-answer">${options}<textarea class="uc-input uc-rp-comment" name="${esc(`row~${rowId}~comment`)}" rows="2" maxlength="2000" placeholder="${esc(placeholder)}" aria-label="Comment on ${esc(item.text)}"></textarea>${nextBar(rowId, last)}</div>`;
}

/** "Next" closes this row and opens the next one that needs the user; the last row's "Done" moves to "Send all". ⌘/Ctrl+Enter does the same. */
// "Snooze" skips the row for now: it goes back as `snoozed: true` and the agent asks again in its next batch.
const nextBar = (rowId, last) =>
  `<div class="uc-rp-nextbar"><label class="uc-rp-snooze" title="Not now: ask me again in the next batch"><input type="checkbox" name="${esc(`row~${rowId}~snooze`)}" value="1" data-uc-snooze>${ICONS.calendar}<span>Snooze</span></label><kbd class="uc-rp-kbd" data-uc-kbd>⌘↵</kbd><button type="button" class="uc-btn uc-btn-ghost uc-rp-next" data-uc-next>${last ? 'Done' : 'Next'}</button></div>`;

/** Sources under the context: PRs, docs, other threads. */
const linksHtml = (links = []) =>
  links.length
    ? `<p class="uc-rp-links">${links.map((l) => (l.href.startsWith('t3-thread:') ? threadChip(l.label) : `<a class="uc-link" href="${esc(safeRowUrl(l.href))}" target="_blank" rel="noopener noreferrer">${inline(l.label)}${ICONS.external}</a>`)).join('')}</p>`
    : '';

// Up to 3 overlapping photos; a person without one gets their initials.
const initials = (name) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
const hue = (name) => [...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
function people(from, ctx) {
  const faces = from.slice(0, 3).map((p) => {
    const src = p.avatar && ctx.images.get(p.avatar)?.dataUri;
    return src
      ? `<img class="uc-rp-face" src="${esc(src)}" alt="" width="28" height="28">`
      : `<span class="uc-rp-face" style="--h:${hue(p.name)}" aria-hidden="true">${esc(initials(p.name))}</span>`;
  });
  return `<span class="uc-rp-faces" data-n="${faces.length}" title="${esc(names(from))}">${faces.join('')}</span>`;
}
const names = (from) => (from.length > 2 ? `${from[0].name.split(' ')[0]}, ${from[1].name.split(' ')[0]} +${from.length - 2}` : from.map((p) => (from.length > 1 ? p.name.split(' ')[0] : p.name)).join(' & '));

const STATUS = { done: 'Done', you: 'Needs you', blocked: 'Blocked', info: 'Info' };

/**
 * The reply card: status, headline + 1-2 lines, then one "You" bar, or one numbered row per item.
 * Rows with status "you" take an answer (chips + comment) and one "Send all" button sends every answer at once.
 */
export function render(card, ctx) {
  const interactive = isInteractive(card);
  const lastYou = interactive ? card.items.findLastIndex((item) => item.status === 'you') : -1;
  const rows = card.items?.length
    ? `<ol class="uc-rp-list" role="list">${card.items
        .map((item, i) => {
          const status = item.status ?? 'done';
          const rowId = item.id ?? String(i + 1);
          const answerable = interactive && status === 'you';
          const icon = item.from?.length ? people(item.from, ctx) : item.icon ? `<span class="uc-rp-icon">${ICONS[item.icon]}</span>` : '';
          const who = item.from?.length ? `<span class="uc-rp-who">${esc(names(item.from))}${item.via ? ` <i>· ${esc(item.via)}</i>` : ''}</span>` : '';
          const picked = answerable ? '<span class="uc-rp-picked" data-uc-picked hidden></span>' : '';
          const summary = `<span class="uc-rp-text">${icon}<span class="uc-rp-line">${who}${inline(item.text)}${item.detail ? `<small>${inline(item.detail)}</small>` : ''}${picked}</span></span>${badges(item)}`;
          const body = join(richText(item.context), linksHtml(item.links), mediaHtml(item, ctx), answerable && answerHtml(item, rowId, card.id, i === lastYou));
          return join(
            `<li class="uc-rp-row" data-status="${status}"${answerable ? ` data-uc-row="${esc(rowId)}" data-uc-text="${esc(item.text)}"` : ''}>`,
            `<span class="uc-rp-num" title="${STATUS[status]}">${i + 1}<span class="uc-sr"> ${STATUS[status]}: </span></span>`,
            expandable(summary, body, `${card.id}-rows`),
            link(item.href, item.linkLabel ?? 'Open', 'uc-link uc-rp-link'),
            '</li>',
          );
        })
        .join('')}</ol>`
    : '';
  const ask = card.ask
    ? join(
        '<div class="uc-rp-you">',
        `<div class="uc-rp-ask">${expandable(`<p><b>You:</b> ${inline(card.ask.text)}</p>`, card.ask.context && richText(card.ask.context), `${card.id}-ask`)}</div>`,
        link(card.ask.href, card.ask.linkLabel ?? 'Open', `uc-btn ${interactive ? 'uc-btn-ghost' : 'uc-btn-primary'} uc-rp-btn`),
        '</div>',
      )
    : '';
  // The status comes first: "🏁 Settle" when done done, else the real status ("🙋 Needs you: …", "⛔ Blocked: …").
  const m = card.status.match(/^(.*?)\*\*(.+?)\*\*(.*)$/); // agents paste the markdown line: bold the label
  const label = m ? `${inline(m[1])}<b>${inline(m[2])}</b>${inline(m[3])}` : inline(card.status);
  const status = `<p class="uc-rp-status" data-kind="${statusKind(card.status)}">${label}</p>`;
  const send = interactive && footer(ctx, `<span class="uc-rp-count" data-uc-count aria-live="polite"></span>${submitButton(card.submitLabel ?? 'Send all')}`);
  // Decision cards always end with "Other notes", for anything unrelated to the rows (sent as `values.note`).
  const note = interactive && { label: 'Other notes', placeholder: 'Anything else, not about the items above', max: 2000 };
  return shell(card, ctx, rows + ask, { meta: false, top: status, interactive, footer: send || '', note });
}

const KINDS = [['settle', /^🏁|^settle\b/i], ['you', /^🙋|^needs you/i], ['blocked', /^⛔|^blocked/i], ['working', /^⏳|^working/i]];
function statusKind(text) {
  return KINDS.find(([, re]) => re.test(text.trim()))?.[0] ?? 'waiting';
}
