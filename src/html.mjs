// Escaping and small markup helpers. Every piece of config text goes through these.

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** Escape text for HTML element content or quoted attribute values. */
export const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ESCAPES[c]);

/** Escaped text where `backtick spans` become <code>. No other markup is interpreted. */
export const inline = (value) =>
  String(value ?? '')
    .split(/`([^`\n]+)`/)
    .map((part, i) => (i % 2 ? `<code>${esc(part)}</code>` : esc(part)))
    .join('');

const SAFE_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

/** Links reply rows may carry: http(s), mailto, and T3 thread links (t3-thread://…). */
export const safeRowUrl = (value) => safeUrl(value) ?? (typeof value === 'string' && /^t3-thread:\/\/[\w./%:-]+$/i.test(value.trim()) ? value.trim() : null);

/**
 * T3 cards can only open http(s) links (the host drops other schemes), so a thread link shows as a labelled chip;
 * the agent repeats it in the text reply, where T3 makes it clickable.
 */
export const threadChip = (label) =>
  `<span class="uc-rp-thread" title="Thread link: open it from the reply below the card">${inline(label)}</span>`;

/** inline() plus **bold**. */
const bold = (value) =>
  String(value ?? '')
    .split(/\*\*([^*\n]+)\*\*/)
    .map((part, i) => (i % 2 ? `<b>${inline(part)}</b>` : inline(part)))
    .join('');

/** Like inline(), plus **bold** and markdown links [label](url) with safe URLs; unsafe links stay as plain text. */
export const inlineLinks = (value) =>
  String(value ?? '')
    .split(/(\[[^\]\n]{1,200}\]\([^)\s]{1,2048}\))/)
    .map((part, i) => {
      const m = i % 2 ? /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part) : null;
      const href = m && safeRowUrl(m[2]);
      if (href?.startsWith('t3-thread:')) return threadChip(m[1]);
      return href ? `<a class="uc-link uc-rp-a" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${inline(m[1])}</a>` : bold(part);
    })
    .join('');

/** Returns a normalized absolute http(s)/mailto URL, or null for anything else (javascript:, data:, relative…). */
export function safeUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    return SAFE_PROTOCOLS.has(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

/** Returns a normalized absolute http(s) URL without credentials, or null. Used for media and proof links. */
export function safeWebUrl(value) {
  const href = safeUrl(value);
  if (!href) return null;
  const url = new URL(href);
  return url.protocol !== 'mailto:' && !url.username && !url.password ? href : null;
}

/** True for `scheme:` values (URLs, data URIs); false for local paths, including Windows drive paths. */
export const hasScheme = (value) => /^[a-z][a-z0-9+.-]*:/i.test(value) && !/^[a-z]:[\\/]/i.test(value);

/** Image data URIs the renderer accepts as-is. */
export const DATA_IMAGE = /^data:image\/(svg\+xml|png|jpeg|gif|webp|avif)(;[a-z0-9=-]+)*(;base64)?,/i;

/** Serialize data for a <script type="application/json"> block without allowing tag breakout. */
export const jsonForScript = (data) =>
  JSON.stringify(data).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

/** Join truthy markup fragments. */
export const join = (...parts) => parts.flat(Infinity).filter((p) => p !== false && p != null && p !== '').join('');

/** External link with safe URL; returns '' when the URL is unsafe. */
export function link(href, label, className = 'uc-link') {
  const url = safeUrl(href);
  if (!url) return '';
  return `<a class="${className}" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${inline(label)}${ICONS.external}</a>`;
}

const svg = (body, size = 16) =>
  `<svg class="uc-icon" width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;

export const ICONS = {
  check: svg('<path d="M3.5 8.5l3 3 6-7"/>'),
  x: svg('<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>'),
  arrow: svg('<path d="M3 8h10M9 4l4 4-4 4"/>'),
  external: svg('<path d="M6 3.5H3.5v9h9V10M9 3.5h3.5V7M12.5 3.5L7 9"/>', 12),
  dot: svg('<circle cx="8" cy="8" r="2.5" fill="currentColor" stroke="none"/>'),
  progress: svg('<circle cx="8" cy="8" r="5"/><path d="M8 3a5 5 0 010 10z" fill="currentColor" stroke="none"/>'),
  alert: svg('<path d="M8 4.5v4.25M8 11.25v.25"/><circle cx="8" cy="8" r="6"/>'),
  play: svg('<path d="M5.5 3.75v8.5L12.25 8z" fill="currentColor" stroke="none"/>', 20),
  image: svg('<rect x="2.5" y="3" width="11" height="10" rx="1.5"/><circle cx="6" cy="6.5" r="1.2"/><path d="M13.5 10.5l-3.5-3-6.5 5.5"/>', 20),
  star: svg('<path d="M8 2.75l1.6 3.3 3.65.5-2.65 2.55.65 3.6L8 11l-3.25 1.7.65-3.6L2.75 6.55l3.65-.5z" fill="currentColor" stroke="none"/>', 12),
  up: svg('<path d="M4 10l4-4 4 4"/>', 14),
  expand: svg('<path d="M9.5 2.75h3.75V6.5M6.5 13.25H2.75V9.5M13.25 2.75L9 7M2.75 13.25L7 9"/>', 14),
  fullscreen: svg('<path d="M2.75 6V2.75H6M10 2.75h3.25V6M13.25 10v3.25H10M6 13.25H2.75V10"/>', 14),
  zoom: svg('<circle cx="7" cy="7" r="4.25"/><path d="M10.25 10.25l3.25 3.25M5 7h4M7 5v4"/>', 14),
  prev: svg('<path d="M10 3.5L5.5 8l4.5 4.5"/>', 20),
  next: svg('<path d="M6 3.5L10.5 8 6 12.5"/>', 20),
  down: svg('<path d="M4 6l4 4 4-4"/>', 14),
  // Row link icons: Signal (radio waves), Slack (its mark, in its colors), a T3 thread.
  signal: svg('<circle cx="8" cy="8" r="1.4" fill="currentColor" stroke="none"/><path d="M5.4 5.4a3.7 3.7 0 000 5.2M10.6 5.4a3.7 3.7 0 010 5.2M3.5 3.5a6.4 6.4 0 000 9M12.5 3.5a6.4 6.4 0 010 9"/>', 14),
  slack: '<svg class="uc-icon" width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="#E01E5A" d="M5.04 15.17a2.53 2.53 0 1 1-2.52-2.53h2.52zm1.27 0a2.53 2.53 0 0 1 5.05 0v6.31a2.53 2.53 0 1 1-5.05 0z"/><path fill="#36C5F0" d="M8.83 5.04a2.53 2.53 0 1 1 2.53-2.52v2.52zm0 1.27a2.53 2.53 0 0 1 0 5.05H2.52a2.53 2.53 0 0 1 0-5.05z"/><path fill="#2EB67D" d="M18.96 8.83a2.53 2.53 0 1 1 2.52 2.53h-2.52zm-1.27 0a2.53 2.53 0 0 1-5.05 0V2.52a2.53 2.53 0 1 1 5.05 0z"/><path fill="#ECB22E" d="M15.17 18.96a2.53 2.53 0 1 1-2.53 2.52v-2.52zm0-1.27a2.53 2.53 0 0 1 0-5.05h6.31a2.53 2.53 0 0 1 0 5.05z"/></svg>',
  thread: svg('<path d="M2.5 4a1.5 1.5 0 011.5-1.5h8A1.5 1.5 0 0113.5 4v5.5A1.5 1.5 0 0112 11H6.5l-3 2.5V11H4A1.5 1.5 0 012.5 9.5z"/><path d="M5.5 6h5M5.5 8.25h3"/>', 14),
  // Row icons (reply items `icon`), stroke style to match.
  video: svg('<rect x="2" y="4" width="8.5" height="8" rx="1.5"/><path d="M10.5 7l3.5-2v6l-3.5-2"/>'),
  audio: svg('<path d="M3 6.5v3M5.5 4.5v7M8 2.5v11M10.5 5v6M13 7v2"/>'),
  doc: svg('<path d="M4 2.5h5l3 3v8H4z"/><path d="M9 2.5v3h3M6 9h4M6 11h3"/>'),
  money: svg('<circle cx="8" cy="8" r="5.75"/><path d="M10 6.1c-.4-.7-1.1-1-2-1-1.1 0-2 .6-2 1.45C6 8.6 10 7.4 10 9.45c0 .85-.9 1.45-2 1.45-.95 0-1.7-.35-2.05-1M8 4.25v7.5"/>'),
  user: svg('<circle cx="8" cy="5.5" r="2.75"/><path d="M2.75 13.5c.6-2.4 2.7-4 5.25-4s4.65 1.6 5.25 4"/>'),
  calendar: svg('<rect x="2.5" y="3.5" width="11" height="10" rx="1.5"/><path d="M2.5 6.75h11M5.5 2v3M10.5 2v3"/>'),
  chart: svg('<path d="M2.5 13.5h11M4.5 11V8M7.5 11V4.5M10.5 11V6.5"/>'),
  mail: svg('<rect x="2" y="3.5" width="12" height="9" rx="1.5"/><path d="M2.5 4.5L8 8.75l5.5-4.25"/>'),
  chat: svg('<path d="M2.5 4a1.5 1.5 0 011.5-1.5h8A1.5 1.5 0 0113.5 4v5.5A1.5 1.5 0 0112 11H6.5l-3 2.5V11H4A1.5 1.5 0 012.5 9.5z"/>'),
  code: svg('<path d="M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5"/>'),
  link: svg('<path d="M6.75 9.25a2.5 2.5 0 003.5 0l2-2a2.5 2.5 0 00-3.5-3.5l-.75.75M9.25 6.75a2.5 2.5 0 00-3.5 0l-2 2a2.5 2.5 0 003.5 3.5l.75-.75"/>'),
  rocket: svg('<path d="M9.5 2.5c2 0 4 1.5 4 4-1 2.5-3 4.5-5.5 5.5L6 9.5C7 7 7 3.5 9.5 2.5z"/><path d="M6 9.5L3.5 9 5 7M6.5 12l.5 2.5L9 13M4.5 11.5l-2 2"/>'),
  bug: svg('<rect x="5" y="5" width="6" height="8" rx="3"/><path d="M6 5a2 2 0 014 0M2.5 8.5H5M11 8.5h2.5M3 5.5l2 1.5M13 5.5l-2 1.5M3 12.5l2-1.5M13 12.5l-2-1.5"/>'),
  settings: svg('<circle cx="8" cy="8" r="2"/><path d="M8 1.75v2M8 12.25v2M14.25 8h-2M3.75 8h-2M12.4 3.6L11 5M5 11l-1.4 1.4M12.4 12.4L11 11M5 5L3.6 3.6"/>'),
};
