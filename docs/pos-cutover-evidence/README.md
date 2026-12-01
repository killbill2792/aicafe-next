# Legacy SQL cutover evidence — DO NOT APPLY

Exact #618 SQL files and the existing retirement rehearsal are retained only as developer provenance, not installed migrations or runtime fixtures. Source commit 86a853d6b3299d589b8075176e50b64040b61e9b. The fee writer still writes daily_rollups and the payment view includes retained estimates, contrary to the new source-only goal. Reconcile the source contract and replace these dependencies before executing retirement. No production SQL has been run.

- `lib/pos/toast/paymentArchive.server.ts` — `524af5aaabae9e9865597489c59aadc5649260c4`
- `lib/pos/toast/restaurantInfo.ts` — `5c8a60baf61e634397fd740547c2ef8158ae74ff`
- `lib/pos/toast/configArchive.server.ts` — `18590028d006013407d5b338a5b95e8759726ea4`
- `lib/pos/toast/readOperations.ts` — `6071485b781286c5c2c0ac59c4b7e43a4ea27fb9`
- `lib/pos/toast/webhookSignature.ts` — `2e67404b38d0a09d85bf10bf3ec2839dabd55cbd`
- `lib/pos/toast/webhookSignature.test.ts` — `3019facd02efc6532787ad591e5aac1be54c57f8`
- `supabase/migrations/20261201083000_pos_source_completion_without_screen_rollup.sql` — `14f4412ac11e93cc4acdd584e94a65e548a64471`
- `supabase/migrations/20261201083001_toast_payment_source_reconciliation.sql` — `9e4280d23b4ee668bbbde5903cc91c99a3b302b6`
- `scripts/db/next-public-retirement.fixture.sql` — `6ef7435b074262544ed262b2843588d96f450f72`
