import { inline, join, link } from '../html.mjs';
import { shell } from './shared.mjs';

const STATUS = { done: 'Done', you: 'Needs you', blocked: 'Blocked', info: 'Info' };

/** The reply card: headline + 1-2 lines, then one "You" bar, or one row per item when there are several. Read-only. */
export function render(card, ctx) {
  const rows = card.items?.length
    ? `<ul class="uc-rp-list" role="list">${card.items
        .map((item) => {
          const status = item.status ?? 'done';
          return join(
            `<li class="uc-rp-row" data-status="${status}">`,
            `<span class="uc-rp-dot" title="${STATUS[status]}"><span class="uc-sr">${STATUS[status]}: </span></span>`,
            `<span class="uc-rp-text">${inline(item.text)}${item.detail ? `<small>${inline(item.detail)}</small>` : ''}</span>`,
            link(item.href, item.linkLabel ?? 'Open', `uc-btn ${status === 'you' ? 'uc-btn-primary' : 'uc-btn-secondary'} uc-rp-btn`),
            '</li>',
          );
        })
        .join('')}</ul>`
    : '';
  const ask = card.ask
    ? join(
        '<div class="uc-rp-you">',
        `<p><b>You:</b> ${inline(card.ask.text)}</p>`,
        link(card.ask.href, card.ask.linkLabel ?? 'Open', 'uc-btn uc-btn-primary uc-rp-btn'),
        '</div>',
      )
    : '';
  // Settle status comes first: "yes" means done done, anything else says what's left.
  const done = /^yes\b/i.test(card.settle ?? '');
  const settle = card.settle
    ? `<p class="uc-rp-settle" data-done="${done}">🏁 <b>Settle:</b> ${inline(card.settle)}</p>`
    : '';
  return shell(card, ctx, rows + ask, { meta: false, top: settle });
}
