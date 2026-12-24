import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'

const windows = process.platform === 'win32'
const shims = resolve(import.meta.dir, '../shims')

for (const [name, args] of [
  ['omp', []],
  ['omp', ['--print', 'input & output!', '--', '', 'two words']],
  ['tern', ['acp', '--typed=example', '--model', 'custom (local)']],
  ['tern', ['--version']],
] as const) {
  test(`${name} ${args.join(' ')} forwards arguments and exit status from PATH`, () => {
    const cwd = mkdtempSync(join(tmpdir(), 'emoji shim '))
    try {
      const launcher = join(cwd, 'test launcher.ts')
      writeFileSync(launcher, 'console.log(JSON.stringify(process.argv.slice(2))); process.exitCode = 23\n')
      const env = { ...process.env }
      if (windows) delete env.Path
      const result = Bun.spawnSync({
        cwd,
        cmd: windows
          ? ['cmd.exe', '/d', '/v:off', '/c', name, ...args]
          : ['/bin/sh', '-c', 'exec "$@"', 'sh', name, ...args],
        env: {
          ...env,
          PATH: shims + delimiter + process.env.PATH,
          TERN_EMOJI_BUN: process.execPath,
          TERN_EMOJI_LAUNCHER: launcher,
        },
      })
      expect(result.exitCode, result.stderr.toString()).toBe(23)
      expect(JSON.parse(result.stdout.toString())).toEqual(['--shim', name, ...args])
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })
}
