import { inline, join, link } from '../html.mjs';
import { paragraphs, shell } from './shared.mjs';

/** A line that opens to its context when there is one (native <details>: no script, keyboard and screen reader friendly). */
const expandable = (text, context, className) =>
  context
    ? `<details class="uc-rp-more"><summary class="uc-rp-sum">${text}</summary><div class="uc-rp-ctx">${paragraphs(context, 'uc-rp-p')}</div></details>`
    : text;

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
            expandable(`<span class="uc-rp-text">${inline(item.text)}${item.detail ? `<small>${inline(item.detail)}</small>` : ''}</span>`, item.context),
            link(item.href, item.linkLabel ?? 'Open', `uc-btn ${status === 'you' ? 'uc-btn-primary' : 'uc-btn-secondary'} uc-rp-btn`),
            '</li>',
          );
        })
        .join('')}</ol>`
    : '';
  const ask = card.ask
    ? join(
        '<div class="uc-rp-you">',
        `<div class="uc-rp-ask">${expandable(`<p><b>You:</b> ${inline(card.ask.text)}</p>`, card.ask.context)}</div>`,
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
