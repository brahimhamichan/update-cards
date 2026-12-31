import { esc, ICONS, inline, inlineLinks, join, link, safeRowUrl, safeWebUrl, threadChip } from '../html.mjs';
import { messageHtml } from '../client/core.mjs';
import { isInteractive } from '../schema.mjs';
import { footer, shell, submitButton, viewButton } from './shared.mjs';

/**
 * Context text: paragraphs split by blank lines; a paragraph whose lines all start with "- " becomes a list; [label](url)
 * links and **bold**. A paragraph whose lines all start with ">" is a message draft: it shows as the message will read,
 * and in a row that takes an answer it can be edited (`row~<id>~draft`, sent only when changed). A "Draft:" or
 * "Draft (#channel):" paragraph right before it becomes the draft's label.
 */
function richText(text, editable) {
  const quoted = (p) => p?.split('\n').every((l) => /^\s*>/.test(l));
  // Quote paragraphs split by a real blank line are one draft: join them back with a quoted blank line.
  const paras = String(text ?? '')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .reduce((all, p) => (quoted(p) && quoted(all.at(-1)) ? [...all.slice(0, -1), `${all.at(-1)}\n>\n${p}`] : [...all, p]), []);
  let drafts = 0;
  return paras
    .map((p, i) => {
      const lines = p.split('\n');
      if (quoted(p)) {
        const label = /^draft\b[^\n]{0,60}:$/i.test(paras[i - 1] ?? '') ? paras[i - 1].slice(0, -1) : 'Draft';
        const body = lines.map((l) => l.replace(/^\s*> ?/, '')).join('\n');
        return draftHtml(body, label, editable && `row~${editable}~draft${drafts++ || ''}`);
      }
      if (/^draft\b[^\n]{0,60}:$/i.test(p) && quoted(paras[i + 1])) return '';
      return lines.every((l) => /^\s*[-•]\s+/.test(l))
        ? `<ul class="uc-rp-ul">${lines.map((l) => `<li>${inlineLinks(l.replace(/^\s*[-•]\s+/, ''))}</li>`).join('')}</ul>`
        : `<p class="uc-rp-p">${inlineLinks(p).replace(/\n/g, '<br>')}</p>`;
    })
    .join('');
}

/** A message draft: reads like the sent message; with a field name, Edit turns it into a text box that saves as you type. */
const draftHtml = (body, label, name) =>
  join(
    `<div class="uc-draft"${name ? ' data-uc-draft' : ''}>`,
    `<div class="uc-draft-head">${ICONS.chat}<span class="uc-draft-label">${inline(label)}</span>`,
    name && `<span class="uc-draft-edited" data-uc-edited hidden>Edited</span><button type="button" class="uc-draft-btn" data-uc-draft-reset hidden>Undo edits</button><button type="button" class="uc-draft-btn" data-uc-draft-edit aria-expanded="false">Edit</button>`,
    '</div>',
    `<div class="uc-draft-text" data-uc-draft-view>${messageHtml(body)}</div>`,
    name && `<textarea class="uc-input uc-draft-input" name="${esc(name)}" data-uc-original="${esc(body)}" rows="${Math.min(14, body.split('\n').length + 3)}" maxlength="4000" aria-label="${esc(label)}" hidden>${esc(body)}</textarea>`,
    '</div>',
  );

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

/**
 * Small one-click icons on the row, outside its toggle: the row's open Signal card (opens it in the Signal app), its
 * Slack message, its T3 thread. Signal and thread links go through https open pages set in the render options
 * (`links.signal`, `links.thread`, with {id} / {env} placeholders): T3 cards can only open http(s) links.
 */
function goLinks(item, ctx) {
  const go = (href, icon, title, kind) =>
    href
      ? `<a class="uc-rp-go" data-kind="${kind}" href="${esc(href)}" target="_blank" rel="noopener noreferrer" title="${esc(title)}">${icon}<span class="uc-sr">${esc(title)}</span></a>`
      : `<span class="uc-rp-go" data-kind="${kind}" data-off title="${esc(title)} (link not set up)">${icon}<span class="uc-sr">${esc(title)}</span></span>`;
  const fill = (template, values) => {
    if (!template) return null;
    const url = Object.entries(values).reduce((u, [k, v]) => u.replaceAll(`{${k}}`, encodeURIComponent(v)), template);
    return safeWebUrl(url);
  };
  const thread = item.thread && /^t3-thread:\/\/v2\/([^/]+)\/(.+)$/.exec(item.thread.trim());
  const icons = [
    item.signal && go(fill(ctx.links?.signal, { id: item.signal }), ICONS.signal, 'Open card in Signal', 'signal'),
    item.slack && go(safeWebUrl(item.slack), ICONS.slack, 'Open in Slack', 'slack'),
    thread && go(fill(ctx.links?.thread, { env: thread[1], id: decodeURIComponent(thread[2]) }), ICONS.thread, 'Open thread', 'thread'),
  ].filter(Boolean);
  return icons.length ? `<span class="uc-rp-gos">${icons.join('')}</span>` : '';
}

/** The row's trailing column: link icons, then its "Open" link. */
const end = (...parts) => (join(...parts) ? `<span class="uc-rp-end">${join(...parts)}</span>` : '');
/** Room the summary keeps free for that column (it sits over the row's top right, so the opened context gets the full width). */
const endWidth = (item) => [item.signal, item.slack, item.thread].filter(Boolean).length * 28 + (item.href ? Math.round((item.linkLabel ?? 'Open').length * 7 + 26) : 0);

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
          const body = join(richText(item.context, answerable && rowId), linksHtml(item.links), mediaHtml(item, ctx), answerable && answerHtml(item, rowId, card.id, i === lastYou));
          return join(
            `<li class="uc-rp-row" data-status="${status}"${endWidth(item) ? ` style="--uc-end:${endWidth(item)}px"` : ''}${answerable ? ` data-uc-row="${esc(rowId)}" data-uc-text="${esc(item.text)}"` : ''}>`,
            `<span class="uc-rp-num" title="${STATUS[status]}">${i + 1}<span class="uc-sr"> ${STATUS[status]}: </span></span>`,
            expandable(summary, body, `${card.id}-rows`),
            end(goLinks(item, ctx), link(item.href, item.linkLabel ?? 'Open', 'uc-link uc-rp-link')),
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
