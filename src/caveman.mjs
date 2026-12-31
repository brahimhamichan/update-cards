// Caveman check: every card reads like the reply card (plain words, result first, short lines).
// Returns render warnings; the renderer reports them and `--strict` fails on them.

const words = (s) => String(s ?? '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').split(/\s+/).filter(Boolean).length;
const sentences = (s) => String(s ?? '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').split(/(?<=[.!?])\s+|\n+/).map((x) => x.replace(/^\s*[-•]\s+/, '').trim()).filter(Boolean);

const LIMITS = { title: 10, body: 40, rowText: 12, detail: 8, ask: 15, sentence: 25, context: 160 };

export function cavemanWarnings(card) {
  const out = [];
  const warn = (where, msg) => out.push(`${card.id}/${where}: ${msg} (caveman: plain words, short lines)`);
  if (words(card.title) > LIMITS.title) warn('title', `${words(card.title)} words, max ${LIMITS.title}`);
  if (words(card.body) > LIMITS.body) warn('body', `${words(card.body)} words, max ${LIMITS.body}`);
  if (card.ask?.text && words(card.ask.text) > LIMITS.ask) warn('ask', `${words(card.ask.text)} words, max ${LIMITS.ask}`);
  (card.items ?? []).forEach((item, i) => {
    const at = `items[${i}]`;
    if (typeof item?.text === 'string' && words(item.text) > LIMITS.rowText) warn(`${at}.text`, `${words(item.text)} words, max ${LIMITS.rowText}`);
    if (typeof item?.detail === 'string' && words(item.detail) > LIMITS.detail) warn(`${at}.detail`, `${words(item.detail)} words, max ${LIMITS.detail}`);
    if (typeof item?.context !== 'string') return;
    const prose = item.context.split('\n').filter((l) => !/^\s*>/.test(l)).join('\n'); // quoted drafts don't count
    if (words(prose) > LIMITS.context) warn(`${at}.context`, `${words(item.context)} words, max ${LIMITS.context}; use bullets`);
    const long = sentences(prose).filter((s) => words(s) > LIMITS.sentence).length;
    if (long) warn(`${at}.context`, `${long} line(s) over ${LIMITS.sentence} words`);
  });
  return out;
}
