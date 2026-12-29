// Card state store. Deploy from this folder: CLOUDFLARE_ACCOUNT_ID=<account> npx cf deploy
// Schema: schema.sql (run once with `cf d1 query <db id> --sql "$(cat schema.sql)"`).
import { bindings, defineConfig, triggers } from "@cloudflare/config";

export default defineConfig({
  accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
  worker: {
    name: "update-cards-state",
    entrypoint: "worker.mjs",
    compatibilityDate: "2026-12-01",
    workersDev: true,
    env: { DB: bindings.d1({ id: "f3a974b6-4cb9-4031-9128-b0b024c9419d", name: "update-cards-state" }) },
    observability: { enabled: true },
    triggers: [triggers.scheduled({ schedule: "17 4 * * *" })],
  },
});
