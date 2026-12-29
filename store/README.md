# Card state store

Cloudflare Worker + D1 that keeps each live card's drafts and sent answers, so they survive reloads and T3's expanded
preview. `GET /v1/state/<key>` returns the saved JSON (204 when none); `POST /v1/state/<key>` saves it (newer `at`
wins, 256 kB max). Rows unchanged for 90 days are deleted daily.

Deploy: `npm install && CLOUDFLARE_ACCOUNT_ID=<account> npx cf deploy`. Schema: `schema.sql`, run once with
`cf d1 query <database id> --sql "$(cat schema.sql)"`.
