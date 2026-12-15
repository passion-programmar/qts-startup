const path = require('node:path');
const { spawnSync } = require('node:child_process');

const shimPath = path.resolve(__dirname, 'node-user-shim.cjs');
// NODE_OPTIONS is split on spaces and treats backslashes as escapes, so quote the
// preload path and use forward slashes: a checkout under "C:\Users\First Last\..."
// otherwise fails before any test runs ("Cannot find module 'C:\Users\First'").
const shimOption = `--require="${shimPath.replaceAll('\\', '/')}"`;
const nodeOptions = [
  process.env.NODE_OPTIONS,
  shimOption,
].filter(Boolean).join(' ');

const result = spawnSync(
  process.execPath,
  [
    './node_modules/tsx/dist/cli.mjs',
    '--test',
    'src/server/**/*.test.ts',
  ],
  {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, NODE_OPTIONS: nodeOptions },
    stdio: 'inherit',
  },
);

process.exit(result.status ?? 1);
