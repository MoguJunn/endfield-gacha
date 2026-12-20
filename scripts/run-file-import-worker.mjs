import { setTimeout as wait } from 'node:timers/promises';
import { createClient } from '@supabase/supabase-js';
import { resolveSupabaseSecretKey, resolveSupabaseUrl } from '../api/_lib/supabaseEnv.js';
import { processNextFileImport, classifyImportFailure } from '../api/_lib/fileImportWorker.js';

const url = resolveSupabaseUrl();
const key = resolveSupabaseSecretKey();
if (!url || !key) throw new Error('File import worker requires server Supabase configuration');
const db = createClient(url, key, {
  auth: { persistSession: false, autoRefreshToken: false },
  global: {
    fetch(input, init) {
      const timeout = AbortSignal.timeout(45000);
      return fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout });
    },
  },
});
let stopped = false;
const stop = () => {
  stopped = true;
};
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
let nextCleanup = 0;
const once = process.argv.includes('--once');
do {
  const started = Date.now();
  try {
    if (started >= nextCleanup) {
      nextCleanup = started + 300000;
      const { error } = await db.rpc('cleanup_file_imports');
      if (error) console.warn('file-import.cleanup', classifyImportFailure(error).code);
    }
    const state = await processNextFileImport(db);
    if (state || once)
      console.info(JSON.stringify({ event: 'file-import', state: state || 'idle', ms: Date.now() - started }));
    if (!once && !stopped) await wait(state ? 250 : 5000);
  } catch (error) {
    console.error('file-import.worker', classifyImportFailure(error).code);
    if (once) process.exitCode = 1;
    else await wait(10000);
  }
} while (!once && !stopped);
