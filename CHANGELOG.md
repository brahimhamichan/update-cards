# Changelog

Notable changes to update-cards are recorded here. Changes stay under **Unreleased** until a release is made; add a version and date only when that release is published.

## Unreleased

### Added

- `reply` rows: message drafts (`> ` quote lines in `context`) show as the message will read, with @mentions and #channels as chips; in rows that take an answer, **Edit** changes the draft, the edit is saved with the card's drafts and restored, and it is sent as `rows.<id>.draft` only when changed. Context also renders `**bold**`, and bullet lists show their bullets.
- `reply` rows: compact one-click icons for the row's open Signal card (`signal`), Slack message (`slack`) and T3 thread (`thread`); Signal and thread icons open through https open pages set in `config.json` `links`.
- Card state store (`store/`, a Cloudflare Worker + D1): live input cards save drafts and sent answers to it under a random per-card key and load them back on open and on focus, so answers survive reloads, thread switches and T3's expanded preview (T3 frames have no storage of their own). The newer copy wins. `render.mjs` reads the store URL from `UPDATE_CARDS_STATE_URL` or `~/.config/update-cards/config.json`, keeps each request's key in `~/.local/state/update-cards` (re-renders reuse it), and `--no-state` turns it off; `webhook.mjs recover` and `saved` read what a card saved.
- `reply` decision cards (any `you` row) always end with an **Other notes** box above Send all, for anything unrelated to the rows; sent as `values.note` (≤2000), can be sent on its own, and the webhook prompt tells the agent to act on it.
- Answers can't be lost: `render.mjs` refuses an input card whose T3 webhook prompt has no `{{body}}` or more than one (reads T3's local database, or `--prompt-file`); `scripts/webhook.mjs prompt` prints a correct prompt, `check` tests one, and `recover` reads answers from T3's delivery log.
- Cards resend a failed answer twice on their own, keep **Copy answers** after a successful send, and keep the last submission with the saved draft.
- `reply` card: required `status` shown first as a pill (🏁 Settle green, 🙋 Needs you orange, ⛔ Blocked red, ⏳/💬 blue).
- `reply` card: headline + 1-2 lines, then one "You" bar with a button, or one row per item (green done, orange needs you).
- `reply` card: `context` on rows that need the user and on the You bar (required there), opening on click, so the user never has to ask what an item is.
- `reply` card: item rows are always numbered (1, 2, 3…), so they match the numbered list in the text reply.
- `problem-solution` card: one line per problem (status dot, problem → solution, optional ask).
- Eleven card types and thirteen starter examples for decisions, forms, choices, status, explanations, and visual proof.
- Dependency-free Node.js renderer and CLI with config validation, escaped text, embedded images, and origin-scoped callback/video policies.
- Responsive light/dark layouts, keyboard interaction, and explicit preview and live response modes.
- Image galleries with navigation and zoom; video fullscreen with an in-frame fallback.
- Codex and Claude skill integration and a non-overwriting skill installer.
- Original branding, MIT licensing, contribution and security guidance, and manual release documentation.
