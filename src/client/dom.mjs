// Browser runtime: wires card controls to the shared response logic in core.mjs.
// Works inside `sandbox="allow-scripts"`: no native form submission, no inline handlers, no console output.

const STATUS = {
  sending: 'Sending…',
  retrying: 'Couldn’t reach the agent. Trying again…',
  sent: (what) => `Submitted${what ? ` ${what}` : ''}. Watch the chat for confirmation.`,
  error: 'Couldn’t reach the agent. Nothing was confirmed — try again, or copy your answers into the chat.',
  demo: (what) => `Demo only${what ? ` · ${what}` : ''} — nothing was sent. Copy your answers into the chat.`,
  copied: 'Copied. Paste it into the chat if the agent doesn’t confirm.',
  copyManual: 'Copy the text below (⌘C / Ctrl+C) and paste it into the chat.',
};

const data = JSON.parse(document.getElementById('uc-data')?.textContent || '{}');
const endpoint = typeof data.endpoint === 'string' && data.endpoint ? data.endpoint : null;

// Drafts: every input is saved as it changes, so a card that is reloaded or re-mounted (scrolled away, thread switched,
// opened in T3's expanded preview) comes back filled in, and a sent card comes back sent. Cards run in an opaque-origin
// sandbox where localStorage throws, so live cards save to the card state store (data.state, a random per-card key) and
// load from it on open and whenever the frame gets focus again. Each card's draft carries `at`; the newer copy wins.
// The frame also posts its state to the host (hosts that keep it post it back on load).
const STATE_SAVE = 't3/notifications/state-changed';
const STATE_LOAD = 't3/notifications/state';
const framed = window.parent !== window;
const store = typeof data.state?.url === 'string' && /^https:\/\//.test(data.state.url) ? data.state.url : null;
const storage = (() => {
  try {
    const s = window.localStorage;
    s.getItem('uc');
    return s;
  } catch {
    return null;
  }
})();
const draftKey = `uc-draft:${data.requestId || document.title}`;
let drafts = {};
try {
  drafts = JSON.parse(storage?.getItem(draftKey) || '{}') || {};
} catch {}
let saveTimer;
let lastEdit = 0;
function saveDrafts() {
  lastEdit = Date.now();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const state = JSON.stringify(drafts);
    try {
      storage?.setItem(draftKey, state);
    } catch {}
    if (framed) window.parent.postMessage({ jsonrpc: '2.0', method: STATE_SAVE, params: { state } }, '*');
    // text/plain keeps it a simple request (no CORS preflight); keepalive lets it finish if the frame is torn down.
    if (store) fetch(store, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ v: 1, at: Date.now(), cards: drafts }), keepalive: true }).catch(() => {});
  }, 250);
}

/** Take every card draft that is newer than ours, and show it. */
function merge(incoming) {
  if (!incoming || typeof incoming !== 'object') return;
  for (const [id, draft] of Object.entries(incoming)) {
    if (!draft || typeof draft !== 'object' || (drafts[id] && (drafts[id].at || 0) > (draft.at || 0))) continue;
    drafts[id] = draft;
    const card = [...document.querySelectorAll('[data-uc-card]')].find((c) => c.dataset.ucCard === id);
    if (card) restore(card);
  }
}

let pulling = 0;
async function pull() {
  // Skip while the user is typing here: their save is about to land and is the newest copy anyway.
  if (!store || Date.now() - pulling < 2000 || Date.now() - lastEdit < 2000) return;
  pulling = Date.now();
  try {
    const res = await fetch(store, { cache: 'no-store' });
    if (res.status === 200) merge((await res.json())?.cards);
  } catch {}
}
window.addEventListener('focus', pull);
document.documentElement.addEventListener('pointerenter', pull);
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && pull());

function snapshot(card) {
  const form = card.querySelector('form');
  const fields = [...form.elements].filter((el) => el.name && el.type !== 'button' && el.type !== 'submit').map((el) => (el.type === 'radio' || el.type === 'checkbox' ? [el.name, el.value, el.checked] : [el.name, el.value]));
  const state = card.dataset.ucState === 'sent' ? 'sent' : undefined;
  // The last submission stays with the draft, so Copy answers still works after the card is reloaded.
  drafts[card.dataset.ucCard] = { at: Date.now(), fields, state, status: state && card.querySelector('[data-uc-status]')?.textContent, copy: card.ucCopy };
  saveDrafts();
}

function restore(card) {
  const draft = drafts[card.dataset.ucCard];
  const form = card.querySelector('form');
  if (!draft || !form || card.dataset.ucState === 'sending') return;
  for (const [name, value, checked] of draft.fields ?? []) {
    for (const el of form.elements) {
      if (el.name !== name) continue;
      if (el.type === 'radio' || el.type === 'checkbox') {
        if (el.value === value) el.checked = Boolean(checked);
      } else if (el.type !== 'file') el.value = value;
    }
  }
  if (typeof draft.copy === 'string') card.ucCopy = draft.copy;
  checkGroups(form);
  card.querySelectorAll('[data-uc-draft]').forEach(syncDraft);
  updateProgress(card);
  updateRows(card);
  if (draft.state === 'sent') setState(card, 'sent', draft.status);
}

window.addEventListener('message', (event) => {
  const d = event.data;
  if (event.source !== window.parent || d?.jsonrpc !== '2.0' || d.method !== STATE_LOAD || typeof d.params?.state !== 'string') return;
  try {
    merge(JSON.parse(d.params.state));
  } catch {}
});

const quote = (text) => (text ? `“${text}”` : '');

function describe(card, values, trigger) {
  if (trigger?.dataset.ucValue) return quote(trigger.dataset.ucLabel);
  if (typeof values.choice === 'string') {
    const input = card.querySelector(`input[name="choice"][value="${CSS.escape(values.choice)}"]`);
    return quote(input?.dataset.ucLabel);
  }
  if (card.dataset.ucType === 'checklist') return `${values.checked.length} of ${values.checked.length + values.unchecked.length} checked`;
  if (values.rows) {
    const all = Object.values(values.rows);
    const z = all.filter((r) => r.snoozed).length;
    return `${answeredRows(values) - z} of ${all.length} answered${z ? ` · ${z} snoozed` : ''}`;
  }
  return '';
}

function readControls(form) {
  return [...form.elements]
    .filter((el) => el.name && !el.disabled && el.type !== 'button' && el.type !== 'submit' && !(el.dataset.ucOriginal !== undefined && !draftEdited(el)))
    .map((el) => ({ name: el.name, kind: el.type, value: el.value, checked: el.checked, multi: el.dataset.ucMulti === 'true' }));
}

/** Enforce "at least N checked" groups (form checkbox groups, checklist minChecked) through native validity. */
function checkGroups(form) {
  for (const group of form.querySelectorAll('[data-uc-min]')) {
    const boxes = [...group.querySelectorAll('input[type="checkbox"]')];
    const min = Number(group.dataset.ucMin);
    const count = boxes.filter((b) => b.checked).length;
    boxes[0]?.setCustomValidity(count >= min ? '' : group.dataset.ucMinMessage || `Select at least ${min}.`);
  }
}

function setState(card, state, message) {
  card.dataset.ucState = state;
  const status = card.querySelector('[data-uc-status]');
  if (status) status.textContent = message || '';
  const locked = state === 'sending' || state === 'sent' || state === 'demo';
  // Reset and image-preview buttons stay usable after a reply. Fieldsets are skipped: disabling one would disable the
  // preview buttons inside it, and their inputs are listed (and disabled) individually anyway.
  for (const el of card.querySelector('form')?.elements ?? []) if (!el.matches('[data-uc-reset], [data-uc-copy], [data-uc-zoom], fieldset')) el.disabled = locked;
  card.querySelector('[data-uc-reset]')?.toggleAttribute('hidden', state !== 'demo');
  // Copy answers: after a failed send, a demo, and a sent card too, so an answer the webhook loses can be pasted.
  const copyable = (state === 'error' || state === 'demo' || state === 'sent') && Boolean(card.ucCopy);
  card.querySelector('[data-uc-copy]')?.toggleAttribute('hidden', !copyable);
  if (!copyable) card.querySelector('[data-uc-copy-text]')?.setAttribute('hidden', '');
}

/** The answers in words, one line per reply row (labels, not values), then the note. The raw payload follows them. */
function answerLines(card, values, what) {
  const rows = [...card.querySelectorAll('[data-uc-row]')];
  const lines = rows.map((row, i) => {
    const picked = [...row.querySelectorAll('.uc-rp-chip input:checked')].map((el) => el.dataset.ucLabel);
    const comment = row.querySelector('.uc-rp-comment')?.value.trim();
    const snoozed = row.querySelector('[data-uc-snooze]')?.checked;
    const answer = [snoozed ? 'Snoozed' : picked.join(', '), comment && `“${comment}”`].filter(Boolean).join(' — ');
    const edits = [...row.querySelectorAll('[data-uc-original]')].filter(draftEdited).map((el) => `\n   Edited draft:\n${el.value.trim().replace(/^/gm, '   > ')}`);
    return `${i + 1}. ${row.dataset.ucText}: ${answer || 'no answer'}${edits.join('')}`;
  });
  if (!rows.length && what) lines.push(`Answer: ${what}`);
  if (values.note) lines.push(`${rows.length ? 'Other notes' : 'Note'}: ${values.note}`);
  return lines;
}

/** Keep what the Copy button copies for this attempt. */
function prepareCopy(card, payload, values, what, reason) {
  card.ucCopy = handoffText({ title: card.querySelector('.uc-title')?.textContent.trim(), reason, lines: answerLines(card, values, what), payload });
}

/** execCommand fallback for frames where the async clipboard API is blocked. */
function legacyCopy(text) {
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
  document.body.append(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {}
  area.remove();
  return ok;
}

async function copyAnswers(card) {
  const text = card.ucCopy;
  if (!text) return;
  let ok = false;
  try {
    await navigator.clipboard.writeText(text);
    ok = true;
  } catch {
    ok = legacyCopy(text);
  }
  const status = card.querySelector('[data-uc-status]');
  if (ok) {
    card.querySelector('[data-uc-copy-text]')?.setAttribute('hidden', '');
    if (status) status.textContent = STATUS.copied;
    return;
  }
  // Clipboard blocked in this frame: show the text selected, so one keystroke copies it.
  let area = card.querySelector('[data-uc-copy-text]');
  if (!area) {
    area = document.createElement('textarea');
    area.className = 'uc-input uc-copy-text';
    area.dataset.ucCopyText = '';
    area.readOnly = true;
    area.rows = 6;
    area.setAttribute('aria-label', 'Your answers, to paste into the chat');
    card.querySelector('.uc-footer')?.after(area);
  }
  area.hidden = false;
  area.value = text;
  area.focus();
  area.select();
  area.scrollTop = 0; // start at the note for the agent
  if (status) status.textContent = STATUS.copyManual;
}

function showPayload(card, payload) {
  let details = card.querySelector('[data-uc-payload]');
  if (!details) {
    details = document.createElement('details');
    details.className = 'uc-payload';
    details.dataset.ucPayload = '';
    details.innerHTML = '<summary>Payload preview</summary><pre></pre>';
    card.querySelector('.uc-footer')?.after(details);
  }
  details.hidden = false;
  details.querySelector('pre').textContent = JSON.stringify(payload, null, 2);
}

async function respond(card, form, trigger) {
  if (card.dataset.ucState === 'sending' || card.dataset.ucState === 'sent') return;
  checkGroups(form);
  if (!form.reportValidity()) return;

  let values = collectValues(readControls(form));
  if (card.dataset.ucType === 'reply') {
    values = groupRows(values);
    if (!answeredRows(values) && !values.note) {
      setState(card, 'idle', 'Answer, comment on or snooze an item, or add a note, first.');
      return;
    }
  }
  if (trigger?.dataset.ucValue) values.answer = trigger.dataset.ucValue;
  if (card.dataset.ucType === 'checklist') {
    const all = [...form.querySelectorAll('input[name="checked"]')].map((el) => el.value);
    values.unchecked = all.filter((id) => !values.checked.includes(id));
  }
  card.querySelectorAll('[data-uc-chosen]').forEach((el) => el.removeAttribute('data-uc-chosen'));
  if (trigger?.dataset.ucValue) trigger.dataset.ucChosen = '';

  const next = () => {
    const attempt = Number(card.dataset.ucAttempt || 0) + 1;
    card.dataset.ucAttempt = String(attempt);
    return buildPayload({
      requestId: data.requestId,
      cardId: card.dataset.ucCard,
      type: card.dataset.ucType,
      action: trigger?.dataset.ucAction || 'submit',
      values,
      attempt,
    });
  };
  let payload = next();
  const what = describe(card, values, trigger);

  if (!endpoint) {
    prepareCopy(card, payload, values, what, 'it was a demo card with no link back to the agent');
    setState(card, 'demo', STATUS.demo(what));
    showPayload(card, payload);
    return;
  }
  setState(card, 'sending', STATUS.sending);
  // Resend on its own a couple of times (same requestId, attempt + 1; the agent keeps the first) before giving up.
  for (let i = 0; ; i++) {
    try {
      await sendPayload(endpoint, payload);
      prepareCopy(card, payload, values, what, '');
      setState(card, 'sent', STATUS.sent(what));
      snapshot(card);
      return;
    } catch {
      if (i >= RETRY_DELAYS_MS.length) break;
      setState(card, 'sending', STATUS.retrying);
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[i]));
      payload = next();
    }
  }
  prepareCopy(card, payload, values, what, 'the link back to the agent did not respond');
  setState(card, 'error', STATUS.error);
  snapshot(card);
  trigger?.focus(); // controls were disabled while sending; give keyboard users their place back
}

function wireCard(card) {
  const form = card.querySelector('form');
  if (!form) return;
  form.addEventListener('submit', (event) => event.preventDefault());
  form.addEventListener('click', (event) => {
    const next = event.target.closest('[data-uc-next]');
    if (next) return nextRow(card, next.closest('[data-uc-row]'));
    const edit = event.target.closest('[data-uc-draft-edit]');
    if (edit) return toggleDraft(edit.closest('[data-uc-draft]'));
    const undo = event.target.closest('[data-uc-draft-reset]');
    if (undo) {
      const box = undo.closest('[data-uc-draft]');
      const area = box.querySelector('[data-uc-original]');
      area.value = area.dataset.ucOriginal;
      syncDraft(box);
      updateRows(card);
      return snapshot(card);
    }
    const trigger = event.target.closest('[data-uc-action]');
    if (trigger && form.contains(trigger)) respond(card, form, trigger);
  });
  form.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing) return;
    const el = event.target;
    // Inside a reply row, ⌘/Ctrl+Enter (or Enter on a chip) moves to the next row; only "Send all" sends.
    const row = el.closest?.('[data-uc-row]');
    if (row && (event.metaKey || event.ctrlKey || el.matches('.uc-rp-chip input'))) {
      event.preventDefault();
      nextRow(card, row);
      return;
    }
    const isTextarea = el.tagName === 'TEXTAREA';
    if (isTextarea && !(event.metaKey || event.ctrlKey)) return; // plain Enter keeps the newline
    if (!isTextarea && (el.tagName !== 'INPUT' || ['checkbox', 'button', 'submit'].includes(el.type))) return;
    const primary = form.querySelector('[data-uc-primary]');
    if (!primary) return;
    event.preventDefault();
    respond(card, form, primary);
  });
  form.addEventListener('change', (event) => {
    const row = event.target.closest?.('[data-uc-row]');
    if (row && event.target.matches('[data-uc-snooze]') && event.target.checked) {
      row.querySelectorAll('.uc-rp-chip input:checked').forEach((el) => (el.checked = false));
      updateRows(card);
      nextRow(card, row);
    } else if (row && event.target.matches('.uc-rp-chip input') && event.target.checked) {
      const snooze = row.querySelector('[data-uc-snooze]');
      if (snooze) snooze.checked = false;
    }
    checkGroups(form);
    updateProgress(card);
    updateRows(card);
    snapshot(card);
  });
  form.addEventListener('input', (event) => {
    const box = event.target.closest?.('[data-uc-draft]');
    if (box) syncDraft(box);
    updateRows(card);
    snapshot(card);
  });
  // Reply chips: clicking a picked radio clears it, so a row can go back to "comment only".
  form.addEventListener('pointerdown', (event) => {
    const input = event.target.closest?.('.uc-rp-chip')?.querySelector('input[type="radio"]');
    if (input) input.dataset.ucWas = String(input.checked);
  });
  form.addEventListener('click', (event) => {
    const input = event.target;
    if (!input.matches?.('.uc-rp-chip input[type="radio"]') || input.dataset.ucWas !== 'true') return;
    input.checked = false;
    input.dataset.ucWas = 'false';
    updateRows(card);
    snapshot(card);
  });
  card.querySelector('[data-uc-copy]')?.addEventListener('click', () => copyAnswers(card));
  card.querySelector('[data-uc-reset]')?.addEventListener('click', () => {
    setState(card, 'idle', '');
    card.querySelector('[data-uc-payload]')?.setAttribute('hidden', '');
    card.querySelectorAll('[data-uc-chosen]').forEach((el) => el.removeAttribute('data-uc-chosen'));
  });
  if (!isMac) card.querySelectorAll('[data-uc-kbd]').forEach((el) => (el.textContent = 'Ctrl+↵'));
  updateProgress(card);
  updateRows(card);
  restore(card);
}

/** A draft differs from what the agent wrote (whitespace at the ends ignored). */
const draftEdited = (el) => el.value.trim() !== el.dataset.ucOriginal.trim();

/** Edit ⇄ Done: show the text box (sized to its text) or the message as it will read. */
function toggleDraft(box) {
  const area = box.querySelector('[data-uc-original]');
  const editing = area.hidden;
  area.hidden = !editing;
  box.querySelector('[data-uc-draft-view]').hidden = editing;
  const btn = box.querySelector('[data-uc-draft-edit]');
  btn.textContent = editing ? 'Done' : 'Edit';
  btn.setAttribute('aria-expanded', String(editing));
  box.toggleAttribute('data-editing', editing);
  if (editing) {
    area.style.height = 'auto';
    area.style.height = `${area.scrollHeight + 2}px`;
    area.focus({ preventScroll: true });
  } else syncDraft(box);
}

/** Redraw the message view from the text box, and show "Edited" + "Undo edits" when it differs from the original. */
function syncDraft(box) {
  const area = box.querySelector('[data-uc-original]');
  if (!area) return;
  box.querySelector('[data-uc-draft-view]').innerHTML = messageHtml(area.value);
  const edited = draftEdited(area);
  box.querySelector('[data-uc-edited]').hidden = !edited;
  box.querySelector('[data-uc-draft-reset]').hidden = !edited;
  box.toggleAttribute('data-edited', edited);
}

const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** Close this row and open the next unanswered row (wrapping to earlier ones); all answered: focus "Send all". */
function nextRow(card, row) {
  const rows = [...card.querySelectorAll('[data-uc-row]')];
  const i = rows.indexOf(row);
  const open = (r) => !r.hasAttribute('data-answered');
  const target = rows.slice(i + 1).find(open) ?? rows.slice(0, i).find(open);
  row.querySelector('details')?.removeAttribute('open');
  if (!target) {
    const send = card.querySelector('[data-uc-primary]');
    send?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    return send?.focus({ preventScroll: true });
  }
  const details = target.querySelector('details');
  if (details) details.open = true;
  target.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  (target.querySelector('.uc-rp-chip input:checked') ?? target.querySelector('.uc-rp-chip input, .uc-rp-comment'))?.focus({ preventScroll: true });
}

/** Reply rows: show the picked answer on the closed row, mark answered rows, and count them next to "Send all". */
function updateRows(card) {
  const rows = [...card.querySelectorAll('[data-uc-row]')];
  if (!rows.length) return;
  let answered = 0;
  let snoozed = 0;
  for (const row of rows) {
    const snooze = row.querySelector('[data-uc-snooze]')?.checked;
    const picked = [...row.querySelectorAll('.uc-rp-chip input:checked')].map((el) => el.dataset.ucLabel);
    const comment = row.querySelector('.uc-rp-comment')?.value.trim();
    const edited = [...row.querySelectorAll('[data-uc-original]')].some(draftEdited);
    const text = [snooze ? 'Snoozed' : picked.join(', '), comment && (snooze || picked.length ? '+ comment' : 'Commented'), edited && (snooze || picked.length || comment ? '+ edited draft' : 'Edited draft')].filter(Boolean).join(' ');
    row.toggleAttribute('data-snoozed', Boolean(snooze));
    if (snooze) snoozed++;
    const tag = row.querySelector('[data-uc-picked]');
    if (tag) {
      tag.textContent = text;
      tag.hidden = !text;
    }
    row.toggleAttribute('data-answered', Boolean(text));
    if (text && !snooze) answered++;
  }
  const count = card.querySelector('[data-uc-count]');
  if (count) count.textContent = `${answered} of ${rows.length} answered${snoozed ? ` · ${snoozed} snoozed` : ''}`;
}

/** Checklist meter: "n of N", segment fill, and a done state when everything is checked. */
function updateProgress(card) {
  const meter = card.querySelector('[data-uc-progress]');
  if (!meter) return;
  const boxes = [...card.querySelectorAll('input[name="checked"]')];
  const done = boxes.filter((b) => b.checked).length;
  meter.querySelector('[data-uc-progress-label]').textContent = done === boxes.length ? `All ${done} done` : `${done} of ${boxes.length} done`;
  meter.querySelectorAll('[data-uc-segment]').forEach((seg, i) => seg.toggleAttribute('data-on', i < done));
  card.dataset.ucComplete = String(done === boxes.length);
}

document.querySelectorAll('[data-uc-card]').forEach(wireCard);
// Load this card's saved state: the store for live cards, and the host for hosts that keep it (others ignore the ask).
pull();
if (framed) window.parent.postMessage({ jsonrpc: '2.0', method: 't3/notifications/state-request', params: {} }, '*');
