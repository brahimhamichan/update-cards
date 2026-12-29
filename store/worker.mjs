// Card state store: cards save their drafts here and load them back, so answers survive a reload, a thread
// switch and T3's expanded preview (cards run in an opaque-origin sandbox with no localStorage of their own).
// Each live card gets a random key at render; anyone holding the key can read and write that card's state,
// so it carries drafts and answers, never secrets.

const KEY = /^[A-Za-z0-9_-]{22,64}$/;
const MAX_BYTES = 256 * 1024;
const KEEP_DAYS = 90;
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
  'Cache-Control': 'no-store',
};
const reply = (status, body = null, headers = {}) => new Response(body, { status, headers: { ...CORS, ...headers } });

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return reply(204);
    const match = /^\/v1\/state\/([^/]+)$/.exec(new URL(request.url).pathname);
    if (!match || !KEY.test(match[1])) return reply(404, 'Not found');
    const key = match[1];

    if (request.method === 'GET') {
      const row = await env.DB.prepare('SELECT body FROM state WHERE key = ?').bind(key).first();
      return row ? reply(200, row.body, { 'Content-Type': 'application/json' }) : reply(204);
    }
    if (request.method === 'POST') {
      // text/plain keeps it a simple CORS request (no preflight from the sandboxed card).
      const body = await request.text();
      if (body.length > MAX_BYTES) return reply(413, 'Too large');
      let at;
      try {
        at = Number(JSON.parse(body).at) || Date.now();
      } catch {
        return reply(400, 'Not JSON');
      }
      // Two open copies of a card (thread + expanded preview) may race: the newer save wins.
      await env.DB.prepare(
        'INSERT INTO state (key, body, at, updated) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(key) DO UPDATE SET body = excluded.body, at = excluded.at, updated = excluded.updated WHERE excluded.at >= state.at',
      ).bind(key, body, at, Date.now()).run();
      return reply(204);
    }
    return reply(405, 'Method not allowed');
  },

  async scheduled(_event, env) {
    await env.DB.prepare('DELETE FROM state WHERE updated < ?').bind(Date.now() - KEEP_DAYS * 864e5).run();
  },
};
