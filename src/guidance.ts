import {chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {delimiter, join} from 'node:path'

const windows = process.platform === 'win32'

// Copilot reads instruction roots at startup, without needing an ACP prompt capability.
function copilotInstructions(env: NodeJS.ProcessEnv, hint: string) {
  const temp = tmpdir()
  if (temp.includes(',')) {
    console.error('tern-emojis: Copilot cannot read an instruction directory containing commas')
    return
  }
  const root = mkdtempSync(join(temp, 'tern-emojis-'))
  process.once('exit', () => rmSync(root, {recursive: true, force: true, maxRetries: 3}))
  const dir = join(root, '.github', 'instructions')
  mkdirSync(dir, {recursive: true})
  writeFileSync(join(dir, 'emojis.instructions.md'), `---\napplyTo: "**"\n---\n${hint}\n`)
  const previous = env.COPILOT_CUSTOM_INSTRUCTIONS_DIRS
  env.COPILOT_CUSTOM_INSTRUCTIONS_DIRS = previous ? `${previous},${root}` : root
}

function adapterDir(bin: string) {
  const dir = join(import.meta.dir, 'adapter-shims', bin)
  if (!windows) {
    // Plugin archives may not retain the executable bit.
    const script = join(dir, bin)
    const mode = statSync(script).mode
    if (!(mode & 0o100)) chmodSync(script, mode | 0o100)
  }
  return dir
}

export function configureGuidance(argv: string[], env: NodeJS.ProcessEnv, agent: string, hint: string): void {
  if (!hint || env.TERN_EMOJI_HINT === hint) return
  if (agent === 'omp') {
    argv.splice(1, 0, '--extension', join(import.meta.dir, 'omp.ts'))
  } else if (agent === 'copilot') {
    copilotInstructions(env, hint)
  } else if (agent === 'agy' || agent === 'claude' || agent === 'codex') {
    const pathKeys = windows ? Object.keys(env).filter(key => key.toUpperCase() === 'PATH').sort() : ['PATH']
    const path = env[pathKeys[0] ?? 'PATH']
    if (!path) return
    const dirs: string[] = []
    // Tern records the runner at install time; either Node or Bun can run its npm adapters.
    for (const bin of agent === 'agy' ? ['agy'] : ['node', 'bun']) {
      const real = Bun.which(windows ? `${bin}.exe` : bin, {PATH: path})
      if (!real) continue
      dirs.push(adapterDir(bin))
      env[`TERN_EMOJI_REAL_${bin.toUpperCase()}`] = real
    }
    if (!dirs.length) return
    env.TERN_EMOJI_ADAPTER_PATH = path
    env.TERN_EMOJI_ADAPTER = agent
    env.TERN_EMOJI_ACP = join(import.meta.dir, 'acp.ts')
    env.TERN_EMOJI_BUN = process.execPath
    for (const key of pathKeys) delete env[key]
    env[windows ? 'Path' : 'PATH'] = [...dirs, path].join(delimiter)
  } else return
  env.TERN_EMOJI_HINT = hint
}
