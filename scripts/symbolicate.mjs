#!/usr/bin/env node
// LGMOB-2: an error report's frames back to source positions.
// Usage: node scripts/symbolicate.mjs <maps dir> '<report_frames JSON>'
//   <maps dir>  the CI artifact sourcemaps-<build_id> of the report's build_id, unzipped (flat: <chunk>.js.map)
//   frames      the report_frames log value: a JSON list of {"asset","line","col"} (col is 1-based, as browsers give)
// Prints one line per frame: asset:line:col -> source:line:col (name), or "no map".
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { SourceMapConsumer } from 'source-map';

const [dir, framesJson] = process.argv.slice(2);
if (!dir || !framesJson) {
  console.error("usage: symbolicate.mjs <maps dir> '<report_frames JSON>'");
  process.exit(2);
}

const consumers = new Map();
async function consumerFor(asset) {
  const file = path.join(dir, `${path.basename(asset)}.map`);
  if (!consumers.has(file)) consumers.set(file, existsSync(file) ? await new SourceMapConsumer(JSON.parse(readFileSync(file, 'utf8'))) : null);
  return consumers.get(file);
}

for (const { asset, line, col } of JSON.parse(framesJson)) {
  const consumer = await consumerFor(asset);
  const at = `${asset}:${line}:${col}`;
  if (consumer === null) {
    console.log(`${at} -> no map`);
    continue;
  }
  // source-map columns are 0-based; a stack's are 1-based
  const o = consumer.originalPositionFor({ line, column: col - 1 });
  console.log(o.source === null ? `${at} -> no mapping` : `${at} -> ${o.source}:${o.line}:${o.column + 1}${o.name ? ` (${o.name})` : ''}`);
}
for (const c of consumers.values()) c?.destroy?.();
