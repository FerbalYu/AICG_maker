#!/usr/bin/env node
// Run one test tier without maintaining a second hand-edited TS file list.
//   node scripts/run-test-tier.mjs unit        -> tests/*.test.ts minus *.integration.test.ts
//   node scripts/run-test-tier.mjs integration -> tests/*.integration.test.ts
// `npm test` remains the explicit full-suite list, so its historical order is untouched.
import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const tier = process.argv[2];
if (tier !== 'unit' && tier !== 'integration') {
  console.error('usage: node scripts/run-test-tier.mjs <unit|integration>');
  process.exit(2);
}
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const testsDirectory = path.join(root, 'tests');
const files = readdirSync(testsDirectory)
  .filter((name) => name.endsWith('.test.ts'))
  .filter((name) => (tier === 'integration') === name.endsWith('.integration.test.ts'))
  .sort()
  .map((name) => path.join('tests', name));
const tsxCli = path.join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const result = spawnSync(
  process.execPath,
  [tsxCli, '--test', '--test-concurrency=1', ...files],
  { cwd: root, stdio: 'inherit' },
);
process.exit(result.status ?? 1);
