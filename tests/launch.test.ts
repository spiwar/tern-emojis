import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { image } from './expected-image'

const launcher = resolve(import.meta.dir, '../src/launch.ts')
const shims = resolve(import.meta.dir, '../shims')
const svg = '<svg xmlns="http://www.w3.org/2000/svg"/>'
const exampleSrc = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
const rendered = `Hi ${image(':example:', exampleSrc)}`

const frame = { sf: 'acp', s: 1, ops: [
  ['add', 'reply', 'acp', null, { id: 'reply', k: 'md', p: { role: 'omp.assistant', text: 'Hi :example:' } }],
] }
const packet = process.platform === 'win32'
  ? `\x1b]877;tsp;f;${JSON.stringify(frame)}\x07`
  : `\x1b_tsp;f;${JSON.stringify(frame)}\x1b\\`
const hostGuidance = 'Host guidance sentinel: :example: (verbatim).'
const record = `
const env = process.env
await Bun.write('route.json', JSON.stringify({
  entry: import.meta.file, args: process.argv.slice(2), pack: env.TERN_EMOJI_PACK,
  wrapped: env.TERN_EMOJI_WRAPPED, orchestration: env.TERN_ORCH_TSP_WRAPPED,
  hint: env.TERN_EMOJI_HINT, guidance: env.TERN_EMOJI_GUIDANCE,
  effort: env.TERN_ORCH_EFFORT, config: env.CODEX_CONFIG,
  encoded: env.TERN_ORCH_OMP_ARGS,
  path: env.PATH, prepend: env.TERN_PATH_PREPEND, acp: env.TERN_ACP,
}))
if (process.stdin.isTTY) process.stdin.setRawMode(true)
const { promise, resolve, reject } = Promise.withResolvers<void>()
process.stdout.write(${JSON.stringify(packet)}, error => error ? reject(error) : resolve())
await promise`

type Mode = 'active' | 'absent' | 'uninstalled' | 'excluded'
async function run(args: string[], mode: Mode, extra: NodeJS.ProcessEnv = {}, empty = false) {
  const cwd = mkdtempSync(join(tmpdir(), 'emoji route '))
  try {
    const cli = join(cwd, 'src', 'cli.ts')
    const otherShims = join(cwd, 'shims')
    const pack = join(cwd, 'pack')
    mkdirSync(dirname(cli))
    mkdirSync(pack)
    if (!empty) writeFileSync(join(pack, 'example.svg'), svg)
    if (mode !== 'uninstalled') writeFileSync(cli, `${record}\nprocess.exitCode = 23`)
    writeFileSync(join(cwd, 'agent.ts'), record)
    writeFileSync(join(cwd, 'package.json'), JSON.stringify({ scripts: { acp: `"${process.execPath}" run agent.ts` } }))
    const expectedGuidance = extra.TERN_EMOJI_GUIDANCE ?? hostGuidance
    const env: NodeJS.ProcessEnv = { ...process.env }
    for (const key of Object.keys(env)) {
      if (/^(?:TERN_|TMUX$|STY$|ZELLIJ$|PI_TUI_NATIVE$|PATH$|CODEX_CONFIG$)/i.test(key)) delete env[key]
    }
    const paths = [shims, otherShims, dirname(process.execPath)]
    if (mode !== 'absent') {
      env.TERN_ORCH_BROKER = join(cwd, 'broker.json')
      env.TERN_ORCH_CLI = cli
      env.TERN_ORCH_BUN = process.execPath
      env.TERN_ACP = join(otherShims, 'tern')
    }
    if (mode === 'excluded') env.TERN_ORCH_NO_WRAP_AGENTS = 'other, COPILOT\tCodex'
    const child = Bun.spawn({
      cmd: [process.execPath, 'run', launcher, ...args], cwd,
      env: {
        ...env, PATH: [...paths, process.env.PATH].join(delimiter), TERN_PANE: 'fixture',
        TERN_PATH_PREPEND: paths.join(delimiter), TERN_EMOJI_PACK: pack,
        TERN_EMOJI_GUIDANCE: hostGuidance,
        TERN_EMOJI_REAL_TERN: process.execPath, TERN_OMP_BIN: process.execPath, ...extra,
      },
      stdin: 'pipe', stdout: 'pipe', stderr: 'pipe', timeout: 8000,
    })
    const [code, stdout, stderr] = await Promise.all([
      child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
    ])
    expect(code, stdout + stderr).toBe(mode === 'active' ? 23 : 0)
    const route = JSON.parse(readFileSync(join(cwd, 'route.json'), 'utf8'))
    expect(route.path.split(delimiter)).not.toContain(shims)
    if (mode !== 'absent') {
      expect(route.path.split(delimiter)).not.toContain(otherShims)
      expect(route.prepend).toBe(dirname(process.execPath))
      expect(route.acp).toBe(process.execPath)
    }
    if (mode === 'active') {
      expect(route.entry).toBe('cli.ts')
      expect(route.pack).toBe(pack)
      expect(route.orchestration).toBe('1')
      expect(route.hint).toBeUndefined()
      expect(route.guidance).toBe(expectedGuidance)
    } else {
      expect(route.entry).toBe('agent.ts')
      expect(route.pack).toBeUndefined()
      expect(route.guidance).toBeUndefined()
    }
    route.stdout = stdout
    return route
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

test('the later orchestration hook owns direct ACP, with effort and original prompt boundaries', async () => {
  const tern = join(tmpdir(), 'app dir', 'tern.com')
  const args = ['acp', '--model', 'local model', '--resume=example:id', '--prompt', '--effort=low', '--orch-effort', 'high']
  const route = await run(['--', tern, ...args], 'active')
  expect(route.args).toEqual(['tsp-wrap', '--', tern, ...args.slice(0, -2), '--effort', 'high'])
  expect(route.effort).toBe('high')
  expect(route.wrapped).toBe('1')
})

test('shimmed native chat delegates to the real executable without altering argv', async () => {
  const args = ['--model', 'read', 'prompt with spaces']
  const route = await run(['--shim', 'omp', ...args], 'active')
  expect(route.args).toEqual(['tsp-wrap', '--', process.execPath, ...args])
})

test('PowerShell native arguments survive the handoff exactly once', async () => {
  const omp = join(tmpdir(), 'app dir', 'omp.exe')
  const args = ['--model', 'example', '', 'say "hello" & wait']
  const route = await run(['--omp-args', '--', omp], 'active', { TERN_ORCH_OMP_ARGS: JSON.stringify(args) })
  expect(route.args).toEqual(['tsp-wrap', '--', omp, ...args])
  expect(route.encoded).toBeUndefined()
})

for (const [mode, args] of [
  ['absent', ['--typed=copilot', '--model', 'work']],
  ['excluded', ['--fork', 'Copilot:id', '--handoff', 'token']],
  ['excluded', ['--typed=copilot', '--model', 'example']],
  ['uninstalled', ['--restore=copilot:id']],
] as const) {
  test(`${mode} orchestration: ${args[0]} runs standalone and hides the pack from installed extensions`, async () => {
    const route = await run(['--shim', 'tern', 'acp', ...args], mode)
    expect(route.hint).toBe(hostGuidance)
    expect(route.guidance).toBeUndefined()
    expect(route.stdout).toContain(JSON.stringify(rendered))
    expect(route.stdout).not.toContain('example.svg')
    expect(route.wrapped).toBe('1')
    expect(route.orchestration).toBeUndefined()
  }, 10000)
}

for (const args of [
  ['omp', '--prompt', 'hello world'],
  ['--typed=omp', '--resume', 'session id'],
  ['--resume=omp:session'],
]) {
  test(`ACP ${args.join(' ')} renders without native omp flags`, async () => {
    const route = await run(['--shim', 'tern', 'acp', ...args], 'absent')
    expect(route.args).toEqual(args)
    expect(route.hint).toBeUndefined()
    expect(route.guidance).toBeUndefined()
    expect(route.stdout).toContain(JSON.stringify(rendered))
    expect(route.stdout).not.toContain('example.svg')
  }, 10000)
}

test('ACP omp without a pack preserves argv and raw TSP', async () => {
  const args = ['--typed=omp', 'hello world']
  const route = await run(['--shim', 'tern', 'acp', ...args], 'absent', {}, true)
  expect(route.args).toEqual(args)
  expect(route.hint).toBeUndefined()
  expect(route.guidance).toBeUndefined()
  expect(route.stdout).toContain('Hi :example:')
})

test('host guidance without a usable pack adds no hint and clears the shared variable', async () => {
  const route = await run(['--shim', 'tern', 'acp', 'copilot'], 'absent', {}, true)
  expect(route.hint).toBeUndefined()
  expect(route.guidance).toBeUndefined()
  expect(route.args).toEqual(['copilot'])
  expect(route.stdout).toContain('Hi :example:')
}, 10000)

test('a child of a wrapped session does not launch another terminal', async () => {
  const route = await run(['--shim', 'tern', 'acp', 'copilot'], 'absent', { TERN_EMOJI_WRAPPED: '1', TERN_EMOJI_PYTHON: 'missing-python' })
  expect(route.hint).toBeUndefined()
  expect(route.guidance).toBeUndefined()
  expect(route.args).toEqual(['copilot'])
})

test('standalone forwards host guidance verbatim without leaving it for the child', async () => {
  const sentinel = 'Host guidance sentinel: :example: keep  spacing & "quotes" verbatim.'
  const route = await run(['--shim', 'tern', 'acp', 'copilot'], 'absent', { TERN_EMOJI_GUIDANCE: sentinel })
  expect(route.hint).toBe(sentinel)
  expect(route.guidance).toBeUndefined()
  expect(route.hint).not.toContain('example.svg')
  expect(route.stdout).toContain(JSON.stringify(rendered))
  expect(route.stdout).not.toContain('example.svg')
}, 15000)

test('excluded Codex applies host guidance verbatim once without leaving it for the child', async () => {
  const route = await run(['--shim', 'tern', 'acp', '--typed=codex'], 'excluded')
  expect(route.hint).toBe(hostGuidance)
  expect(route.guidance).toBeUndefined()
  expect(route.orchestration).toBeUndefined()
  expect(route.wrapped).toBe('1')
}, 10000)

test('delegated orchestration passes host guidance through unchanged without injecting a hint', async () => {
  const sentinel = 'Delegated host sentinel: :example:\nsecond line'
  const route = await run(['--shim', 'tern', 'acp', 'copilot'], 'active', { TERN_EMOJI_GUIDANCE: sentinel })
  expect(route.guidance).toBe(sentinel)
  expect(route.hint).toBeUndefined()
  expect(route.args).toEqual(['tsp-wrap', '--', process.execPath, 'acp', 'copilot'])
  expect(route.orchestration).toBe('1')
  expect(route.pack).toContain('pack')
})

test('excluded Codex keeps its existing config and explicit effort without a pack', async () => {
  const route = await run(['--shim', 'tern', 'acp', '--effort=high', 'codex'], 'excluded', { CODEX_CONFIG: '{"keep":true}' }, true)
  expect(JSON.parse(route.config)).toEqual({ keep: true, model_reasoning_effort: 'high' })
  expect(route.hint).toBeUndefined()
  expect(route.guidance).toBeUndefined()
})

for (const [args, extra] of [
  [['omp', 'agent.ts', '--print', 'a b'], {}],
  [['tern', 'acp', '--typed=claude', '-p', 'a b'], {}],
  [['tern', 'acp', '--typed=codex', 'exec'], {}],
  [['tern', 'acp', 'omp'], { TERN_TSP: '0' }],
  [['tern', 'acp', 'copilot'], { TERN_TSP: '0' }],
] as const) {
  test(`non-chat or disabled: ${args.join(' ')}`, async () => {
    const route = await run(['--shim', ...args], 'excluded', extra)
    expect(route.hint).toBeUndefined()
    expect(route.guidance).toBeUndefined()
    expect(route.wrapped).toBeUndefined()
    expect(route.args).toEqual(args.slice(2))
  })
}
