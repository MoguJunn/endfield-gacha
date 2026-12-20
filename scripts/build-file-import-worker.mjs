import { build } from 'esbuild';

await build({
  entryPoints: ['scripts/run-file-import-worker.mjs'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  outfile: process.argv[2] || '.agent-tmp/file-import-worker.mjs',
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
});
