import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadBaselineSources } from './supabase-baseline-sources.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');
const baselinePath = path.join(projectRoot, 'supabase', 'baseline', '000_complete_schema.sql');

async function main() {
  const sources = await loadBaselineSources();
  const baseline = (await readFile(baselinePath, 'utf8')).replace(/\r\n?/g, '\n');
  const firstMigration = sources[0].name;
  const lastMigration = sources.at(-1).name;
  const expectedCoverageLine = `--   5. 覆盖范围: ${firstMigration} -> ${lastMigration}`;

  if (!baseline.includes(expectedCoverageLine)) {
    throw new Error(`Baseline coverage header mismatch. Expected: ${expectedCoverageLine}`);
  }

  let position = baseline.indexOf('-- >>> BEGIN MIGRATION:');
  for (const { name, block } of sources) {
    if (!baseline.startsWith(block, position)) throw new Error(`Baseline content or order differs at ${name}`);
    position += block.length;
    while (baseline[position] === '\n') position++;
  }
  if (position !== baseline.length) throw new Error('Unexpected SQL after the final migration.');

  console.log('[verify-supabase-baseline] OK');
  console.log(`- total migrations: ${sources.length}`);
  console.log(`- coverage: ${firstMigration} -> ${lastMigration}`);
  console.log(`- baseline: ${baselinePath}`);
}

main().catch((error) => {
  console.error('[verify-supabase-baseline] Failed:', error);
  process.exitCode = 1;
});
