import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const firstLotteryExtension = 'active/190_add_lottery_draw_revisions.sql';

async function listSqlFiles(directory, prefix) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const filename = path.join(directory, entry.name);
    const name = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) files.push(...await listSqlFiles(filename, name));
    else if (entry.isFile() && /^\d+_.+\.sql$/i.test(entry.name)) files.push({ filename, name });
  }
  return files;
}

function compareMigrations(a, b) {
  const left = path.basename(a.filename), right = path.basename(b.filename);
  return parseInt(left, 10) - parseInt(right, 10)
    || left.replace(/^\d+_?/, '').localeCompare(right.replace(/^\d+_?/, ''))
    || a.name.localeCompare(b.name);
}

export async function loadBaselineSources() {
  const [archived, active, lottery] = await Promise.all([
    listSqlFiles(path.join(root, 'supabase/archive/migrations'), 'archive'),
    listSqlFiles(path.join(root, 'supabase/migrations'), 'active'),
    listSqlFiles(path.join(root, 'node_modules/open-lottery/supabase/migrations'), 'open-lottery'),
  ]);
  const ordered = [...archived, ...active].sort(compareMigrations);
  const extensionIndex = ordered.findIndex(file => file.name === firstLotteryExtension);
  if (extensionIndex < 0 || !lottery.length) throw new Error('Cannot locate the pinned lottery schema and its host extension.');
  ordered.splice(extensionIndex, 0, ...lottery.sort(compareMigrations));
  return Promise.all(ordered.map(async ({ name, filename }) => {
    const raw = await readFile(filename, 'utf8');
    const content = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n').map(line => line.trimEnd()).join('\n').trim();
    return { name, block: `-- >>> BEGIN MIGRATION: ${name}\n${content}\n-- <<< END MIGRATION: ${name}` };
  }));
}
