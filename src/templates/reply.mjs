import { inline, join, link } from '../html.mjs';
import { esc, ICONS } from '../html.mjs';
import { paragraphs, shell, viewButton } from './shared.mjs';

/** A line that opens to its context when there is one (native <details>: no script, keyboard and screen reader friendly). */
const expandable = (text, context, group, shots = '') =>
  context
    ? `<details class="uc-rp-more" name="${esc(group)}"><summary class="uc-rp-sum">${text}</summary><div class="uc-rp-ctx">${paragraphs(context, 'uc-rp-p')}${shots}</div></details>`
    : text;

/** Up to 3 screenshots under a row's context; each opens the card's lightbox. */
const shotsHtml = (shots = [], ctx) =>
  shots.length
    ? `<div class="uc-rp-shots">${shots
        .map((s) => {
          const image = ctx.images.get(s.src);
          const media = `<span class="uc-shot-media" data-uc-media${image?.dataUri ? '' : ' data-missing'}>${image?.dataUri ? `<img data-uc-img src="${esc(image.dataUri)}" alt="${esc(s.alt)}" decoding="async">` : ''}<span class="uc-missing">${ICONS.image}<span>Screenshot unavailable</span></span></span>`;
          return `<figure class="uc-shot" data-uc-item>${image?.dataUri ? viewButton(s.alt, media) : media}${s.caption ? `<figcaption class="uc-caption"><span data-uc-caption>${inline(s.caption)}</span></figcaption>` : ''}</figure>`;
        })
        .join('')}</div>`
    : '';

const STATUS = { done: 'Done', you: 'Needs you', blocked: 'Blocked', info: 'Info' };

/** The reply card: headline + 1-2 lines, then one "You" bar, or one numbered row per item when there are several. Read-only. */
export function render(card, ctx) {
  const rows = card.items?.length
    ? `<ol class="uc-rp-list" role="list">${card.items
        .map((item, i) => {
          const status = item.status ?? 'done';
          return join(
            `<li class="uc-rp-row" data-status="${status}">`,
            `<span class="uc-rp-num" title="${STATUS[status]}">${i + 1}<span class="uc-sr"> ${STATUS[status]}: </span></span>`,
            expandable(`<span class="uc-rp-text">${inline(item.text)}${item.detail ? `<small>${inline(item.detail)}</small>` : ''}</span>${item.shots?.length ? `<span class="uc-rp-badge" title="${item.shots.length} screenshot${item.shots.length > 1 ? 's' : ''}">${ICONS.image}<span>${item.shots.length}</span><span class="uc-sr"> screenshot${item.shots.length > 1 ? 's' : ''}</span></span>` : ''}`, item.context, `${card.id}-rows`, shotsHtml(item.shots, ctx)),
            link(item.href, item.linkLabel ?? 'Open', 'uc-link uc-rp-link'),
            '</li>',
          );
        })
        .join('')}</ol>`
    : '';
  const ask = card.ask
    ? join(
        '<div class="uc-rp-you">',
        `<div class="uc-rp-ask">${expandable(`<p><b>You:</b> ${inline(card.ask.text)}</p>`, card.ask.context, `${card.id}-ask`)}</div>`,
        link(card.ask.href, card.ask.linkLabel ?? 'Open', 'uc-btn uc-btn-primary uc-rp-btn'),
        '</div>',
      )
    : '';
  // The status comes first: "🏁 Settle" when done done, else the real status ("🙋 Needs you: …", "⛔ Blocked: …").
  const m = card.status.match(/^(.*?)\*\*(.+?)\*\*(.*)$/); // agents paste the markdown line: bold the label
  const label = m ? `${inline(m[1])}<b>${inline(m[2])}</b>${inline(m[3])}` : inline(card.status);
  const status = `<p class="uc-rp-status" data-kind="${statusKind(card.status)}">${label}</p>`;
  return shell(card, ctx, rows + ask, { meta: false, top: status });
}

const KINDS = [['settle', /^🏁|^settle\b/i], ['you', /^🙋|^needs you/i], ['blocked', /^⛔|^blocked/i], ['working', /^⏳|^working/i]];
function statusKind(text) {
  return KINDS.find(([, re]) => re.test(text.trim()))?.[0] ?? 'waiting';
}
