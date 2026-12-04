// PRC-1: emits src/dev-fixtures/spineCompare.ts, the REAL compare result_json (JSON.stringify(compare(...)), as the spine's
// read-service.ts sends it) for the Stores-tab edge cases, from the spine's own write path (writeExtracted) and its own
// compare(), against the spine's own test database (its tools/setup-testdb.sh).
// Needs a FigureCollecting/fc-aggregation checkout (with npm ci done) at the commit named in the fixture header, and a
// running spine test database as that repo's own tests use. The checkout is passed as SPINE_DIR (or the 2nd argument).
// Run:  SPINE_DIR=<fc-aggregation checkout> npx tsx scripts/gen-spine-compare.ts src/dev-fixtures/spineCompare.ts
// (run it from the spine checkout's directory if its psql harness reads its env from there; PGCONTAINER etc. as it documents).
import { writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const out = process.argv[2];
const spineDir = resolve(process.env.SPINE_DIR ?? process.argv[3] ?? '');
if (!out || !(process.env.SPINE_DIR ?? process.argv[3])) throw new Error('usage: SPINE_DIR=<fc-aggregation checkout> gen-spine-compare.ts <out.ts> [spine dir]');
const spine = (rel: string) => import(pathToFileURL(join(spineDir, 'src', rel)).href);
const { lift } = await spine('claim-lifter.js');
const { writeExtracted, writeLifted } = await spine('claim-writer.js');
const { PsqlSession } = await spine('psql-harness.js');
const { compare } = await spine('read/compare.js');
const { NO_GRANTS } = await spine('read/entitlement-redaction.js');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ExtractedData = any;

const listing = (site: string, itemId: string, extractedAt: string, fields: Record<string, unknown>): ExtractedData => ({
  source: { site, itemId, url: `https://${site}.example/${itemId}`, extractedAt, rulesetVersion: `${site}@1.1` },
  fields,
  warnings: [],
});
// checksum-valid JANs (the spine's own test JANs: compare-by-gtin.test.ts:31-32, compare.test.ts MIKU)
const JAN_B = '4570232588479';
const JAN_C = '4571245296405';
const T0 = '2026-11-20T00:00:00Z';
const NOW = '2026-11-20T01:00:00Z';

async function main() {
  const db = new PsqlSession();
  await db.query('SET session_replication_role = replica');
  await db.query('TRUNCATE source, attribute_def, term, product CASCADE');
  await db.query('SET session_replication_role = origin');
  const id = async (x: ExtractedData) => (await writeExtracted(db, x)).productId as string;
  const run = async (seed: { headId: string } | { gtin14: string }, now = NOW) => JSON.stringify(await compare(db, seed, now, NO_GRANTS));
  const cases: Record<string, { ids: Record<string, string>; json: Record<string, string> }> = {};

  // A: a head with an edition (orzgk: the edition is its own product, edition_of the head)
  {
    const head = await id(listing('orzgk', 'A-HEAD', T0, { name: 'Case A Figure', price: '24000', priceType: 'full', currency: 'JPY', stockStatus: 'in_stock' }));
    const ed = await id(listing('orzgk', 'A-ED', T0, { name: 'Case A Figure (Deluxe)', price: '31000', priceType: 'full', currency: 'JPY', stockStatus: 'in_stock', editionOf: 'A-HEAD', editionKey: 'Version=Deluxe', editionLabel: 'Deluxe' }));
    cases.headWithEdition = { ids: { head, edition: ed }, json: { byHead: await run({ headId: head }) } };
  }
  // B: the figure's head is itself an edition (E edition_of X), and its barcode also names X
  {
    const x = await id(listing('orzgk', 'B-X', T0, { name: 'Case B Figure', janCode: JAN_B, price: '9000', priceType: 'full', currency: 'JPY', stockStatus: 'in_stock' }));
    const e = await id(listing('orzgk', 'B-E', T0, { name: 'Case B Figure (Limited)', janCode: JAN_B, price: '5555', priceType: 'full', currency: 'JPY', stockStatus: 'in_stock', editionOf: 'B-X', editionKey: 'Version=Limited', editionLabel: 'Limited' }));
    cases.headIsEdition = { ids: { parent: x, edition: e }, json: { byHead: await run({ headId: e }), byGtin: await run({ gtin14: `0${JAN_B}` }) } };
  }
  // C: one JAN on a head and on its edition, and on the figure's own (unlinked) head at another store
  {
    const own = await id(listing('amiami', 'C-OWN', T0, { name: 'Case C Figure', janCode: JAN_C, price: '18800', availability: 'in stock' }));
    const x = await id(listing('orzgk', 'C-X', T0, { name: 'Case C Figure', janCode: JAN_C, price: '19000', priceType: 'full', currency: 'JPY', stockStatus: 'in_stock' }));
    const xe = await id(listing('orzgk', 'C-XE', T0, { name: 'Case C Figure (Limited)', janCode: JAN_C, price: '7777', priceType: 'full', currency: 'JPY', stockStatus: 'in_stock', editionOf: 'C-X', editionKey: 'Version=Limited', editionLabel: 'Limited' }));
    cases.janOnHeadAndEdition = { ids: { own, head: x, edition: xe }, json: { byHead: await run({ headId: own }), byGtin: await run({ gtin14: `0${JAN_C}` }) } };
  }
  // D: an early bird whose order window has ended (hlj orderDeadline -> ends_at / window_end; the only ends_at the lifter binds)
  {
    const d = await id(listing('hlj', 'D-EB', T0, { name: 'Case D Figure', price: '11000', earlyBirdPrice: '10000', currency: 'JPY', stockStatus: 'preorder', orderDeadline: '2026-11-10' }));
    cases.earlyBirdEnded = { ids: { head: d }, json: { byHead: await run({ headId: d }) } };
  }
  // D2: an orzgk early-bird tier (offer_type early_bird) whose window has ended. No ruleset binds ends_at on an early-bird
  // tier today, so the end is added to the lifted rows before the write: writeLifted is the spine's documented path for
  // "rulesets adding ... windows" (claim-writer.ts:293). Everything after the write is the spine's own read.
  {
    const x = listing('orzgk', 'D2-EB', T0, { name: 'Case D2 Figure', price: '12000', earlyBirdPrice: '11000', earlyBirdAvailable: true, priceType: 'full', currency: 'JPY', stockStatus: 'preorder' });
    const lifted = lift(x);
    for (const p of lifted.prices) if (p.offer_type === 'early_bird') p.ends_at = '2026-11-10T00:00:00Z';
    const d2 = (await writeLifted(db, x.source, lifted)).productId as string;
    cases.earlyBirdTierEnded = { ids: { head: d2 }, json: { byHead: await run({ headId: d2 }) } };
  }
  // E: a deposit-only offer, read long after it was last seen (stale)
  {
    const e = await id(listing('orzgk', 'E-DEP', '2026-06-01T00:00:00Z', { name: 'Case E Figure', price: 9999, priceType: 'full', depositPrice: 3000, fullPriceKnown: true, currency: 'JPY', stockStatus: 'in_stock' }));
    cases.depositOnlyStale = { ids: { head: e }, json: { byHead: await run({ headId: e }, NOW) } };
  }
  await db.close?.();

  const sha = execSync('git rev-parse HEAD', { cwd: spineDir }).toString().trim();
  const body = [
    '// GENERATED, do not edit by hand. The REAL compare result_json, as the spine sends it (read-service.ts: JSON.stringify(compare())),',
    `// produced by fc-aggregation ${sha} (origin/develop) against its own test database (tools/setup-testdb.sh), seeded through`,
    "// its own write path (writeExtracted; earlyBirdTierEnded: writeLifted with ends_at added to the early-bird row, as no ruleset",
    "// binds one on that tier today) and read with its own compare() for a caller with no grants (the app's case).",
    '// Generator: scripts/gen-spine-compare.ts (needs a FigureCollecting/fc-aggregation checkout at the commit above).',
    `// Read at ${NOW}; product ids are the spine's own, random per run.`,
    `export const SPINE_COMMIT = '${sha}';`,
    `export const SPINE_NOW = '${NOW}';`,
    `export const SPINE_JAN_B = '0${JAN_B}';`,
    `export const SPINE_JAN_C = '0${JAN_C}';`,
    `export const SPINE = ${JSON.stringify(cases, null, 2)} as const;`,
    '',
  ].join('\n');
  writeFileSync(out, body);
  console.log(`wrote ${out}`);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
