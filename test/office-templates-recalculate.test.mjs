import { mkdtemp, rm, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { afterEach, it } from 'vitest'
import { electronExecutable } from '../scripts/verify/electron-node-loader.mjs'
import { officeCliCommand, runOfficeCli } from '../scripts/office-runtime/prepare-templates.mjs'

const scratch = []
afterEach(async () => {
  for (const directory of scratch.splice(0)) await rm(directory, { recursive: true, force: true })
})
async function temporary() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'office-template-')))
  scratch.push(root)
  return root
}

const resources = resolve('.build/office-runtime/templates')

// Live Kit recalculation can hang on macOS CI even after process recycling.
// Release shared suites exclude this file; local and full `npm test` still run it.
// `npm run build` already recalculates templates through prepare-templates.
it('produces the same workbook semantics across repeated official Kit recalculations', async () => {
  const directory = await temporary()
  const python = resolve('.build/office-runtime/primary-runtime/dependencies/python', process.platform === 'win32' ? 'python.exe' : 'bin/python3')
  const input = join(resources, 'annual-business/example.xlsx')
  const outputs = []
  for (const filename of ['first.xlsx', 'second.xlsx']) {
    const output = join(directory, filename)
    outputs.push(output)
    // Electron starts before the Kit timer. macOS CI sometimes blocks inside LibreOffice;
    // packaging retries that hang in a fresh process instead of failing the workbook.
    await runOfficeCli('recalculate', async () => {
      await rm(output, { force: true })
      const command = officeCliCommand(electronExecutable(resolve('.')), resolve('build/office-cli.mjs'), ['recalculate', '--input', input, '--output', output])
      await promisify(execFile)(command.file, command.args, {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: command.timeout, maxBuffer: 4 * 1024 * 1024, windowsHide: true
      })
    })
    await promisify(execFile)(python, ['-I', '-B', resolve('scripts/office-runtime/normalize-package.py'), output])
  }
  await promisify(execFile)(python, ['-I', '-B', '-c', `
import sys
from openpyxl import load_workbook
from zipfile import ZipFile

def snapshot(path, data_only):
    workbook = load_workbook(path, data_only=data_only)
    return [(
        sheet.title, sheet.max_row, sheet.max_column, str(sheet.freeze_panes),
        tuple(str(region) for region in sheet.merged_cells.ranges),
        tuple((cell.coordinate, cell.data_type, cell.value) for row in sheet for cell in row if cell.value is not None),
        len(sheet._charts),
    ) for sheet in workbook]

for path in sys.argv[1:]:
    with ZipFile(path) as archive:
        assert archive.testzip() is None
assert snapshot(sys.argv[1], False) == snapshot(sys.argv[2], False)
assert snapshot(sys.argv[1], True) == snapshot(sys.argv[2], True)
`, ...outputs])
}, 300_000)
