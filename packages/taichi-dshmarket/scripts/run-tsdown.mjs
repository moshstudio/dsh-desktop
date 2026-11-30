/**
 * Market client bundle via tsdown. Catalog base URLs come from shared constants
 * in tsdown.config; runtime picks local vs production by probing /health.
 * Explicit TAICHI_PRIVATE_CATALOG_URL (if set) is injected as a full override.
 */
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const result = spawnSync('npx', ['tsdown'], {
  cwd: packageRoot,
  env: process.env,
  stdio: 'inherit',
  shell: true,
})
process.exit(result.status === null ? 1 : result.status)
