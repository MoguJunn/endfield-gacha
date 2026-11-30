import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadBaselineSources } from './supabase-baseline-sources.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');
const outputPath = path.join(projectRoot, 'supabase', 'baseline', '000_complete_schema.sql');

function buildHeader(migrationFiles) {
  const generatedAt = new Date().toISOString();
  const firstMigration = migrationFiles[0] || 'N/A';
  const lastMigration = migrationFiles[migrationFiles.length - 1] || 'N/A';

  return [
    '-- ============================================',
    '-- 终末地抽卡分析器 - 自动生成基线 Schema',
    '--',
    '-- 说明:',
    '--   1. 此文件由 scripts/generate-supabase-baseline.mjs 自动生成',
    '--   2. 合并主站前向迁移，在主站 190 号迁移前加载锁文件固定的 open-lottery 建表迁移',
    '--   3. 不包含 supabase/manual/ 下的 destructive / rollback / data-backfill 脚本',
    `--   4. 生成时间: ${generatedAt}`,
    `--   5. 覆盖范围: ${firstMigration} -> ${lastMigration}`,
    '-- ============================================',
    '',
  ].join('\n');
}

async function main() {
  const sources = await loadBaselineSources();
  const header = buildHeader(sources.map(source => source.name));
  const output = `${header}\n${sources.map(source => source.block).join('\n\n')}\n\n`;
  await writeFile(outputPath, output, 'utf8');

  console.log(`Generated baseline from ${sources.length} migrations.`);
  console.log(`Output: ${outputPath}`);
}

main().catch((error) => {
  console.error('[generate-supabase-baseline] Failed:', error);
  process.exitCode = 1;
});
