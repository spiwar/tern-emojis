import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, join, resolve } from 'node:path'
import { emojiGuidance, loadEmojiPack } from './emoji-pack'
import { configureGuidance } from './guidance'
import { runTerminal } from './transport'

const windows = process.platform === 'win32'
const shimDir = resolve(import.meta.dir, '../shims')

function pathKey(path: string) {
  const absolute = resolve(path.replace(/^"(.*)"$/, '$1'))
  return windows ? absolute.toLowerCase() : absolute
}

function resolveCommand(argv: string[], env: NodeJS.ProcessEnv, shim: boolean) {
  const shims = new Set([pathKey(shimDir)])
  if (env.TERN_ORCH_CLI) shims.add(pathKey(resolve(dirname(env.TERN_ORCH_CLI), '../shims')))
  const clean = (path: string) => path.split(delimiter).filter(entry => !shims.has(pathKey(entry))).join(delimiter)
  // Both plugins prepend their own `tern` and `omp`. The adapter and all its
  // descendants must see the real binaries, including on case-insensitive PATHs.
  const keys = windows ? Object.keys(env).filter(key => key.toUpperCase() === 'PATH').sort() : ['PATH']
  const path = clean(env[keys[0]] ?? '')
  for (const key of keys) delete env[key]
  env.PATH = path
  if (env.TERN_PATH_PREPEND) env.TERN_PATH_PREPEND = clean(env.TERN_PATH_PREPEND)
  const isShim = (file: string) => shims.has(pathKey(dirname(file)))
  const tern = [env.TERN_EMOJI_REAL_TERN, env.TERN_ORCH_REAL_TERN, env.TERN_EXE]
    .find(file => file && /[/\\]/.test(file) && !isShim(file))
  if (env.TERN_ACP && isShim(env.TERN_ACP)) env.TERN_ACP = tern || 'tern'
  if (env.TERN_OMP_BIN && isShim(env.TERN_OMP_BIN)) delete env.TERN_OMP_BIN
  const requested = argv[0]
  const native = /^omp(?:\.(?:cmd|exe))?$/i.test(basename(requested)) || requested === env.TERN_OMP_BIN
  const configured = native ? env.TERN_OMP_BIN : tern
  let command = !shim && !isShim(requested) && /[/\\]/.test(requested) ? requested : configured
  if (!command || isShim(command)) command = native ? 'omp' : 'tern'
  if (!/[/\\]/.test(command)) {
    const exe = windows && native && command === 'omp' ? 'omp.exe' : command
    let found = windows && !native ? Bun.which('tern.com', { PATH: path }) : null
    found ??= Bun.which(exe, { PATH: path })
    if (!found && native && windows && env.LOCALAPPDATA) {
      found = Bun.which(join(env.LOCALAPPDATA, 'Tern', 'omp', 'bin', 'omp.exe'))
    }
    if (!found && native) found = Bun.which(join(homedir(), '.bun', 'bin', exe))
    if (!found || isShim(found)) return
    command = found
  }
  argv[0] = command
  return native ? 'omp' : 'tern'
}

const ompCommands = new Set(('acp agents anonymize auth auth-broker auth-gateway bash bench browser-relay cleanse clip collab commit completions compress config debug dry-balance find gallery gc git grep grievances if-bench images install join login models mv play plugin predict ps read render render-system say search secrets session setup sh share shell size-bench skill spot ssh stats stream tiny-models token toks ttsr update usage wm-bench worktree zsh').split(' '))
const ompValues = new Set('--model --smol --slow --plan --preset --goal --prewalk-into --plan-yolo-into --provider --api-key --system-prompt --system-prompt-template --append-system-prompt --agent-name --profile --cwd --config --add-dir --resume -r --restore --fork --session-dir --session-id --models --tools --thinking --service-tier --hook --extension -e --skills --skill --only-mcp --spinner-interval --max-fps --motion --prepaint --max-time --warn-cost --max-cost --approval-mode --plugin-dir --effort'.split(' '))
const typedCommands = new Set('exec e acp mcp auth login logout config doctor update upgrade install uninstall plugin plugins completion completions setup-token app-server apply review cloud sandbox debug features init help version'.split(' '))
const typedValues = new Set('--model -m --effort --mode --add-dir --cwd -C --resume -r --config -c --permission-mode --system-prompt --append-system-prompt'.split(' '))

function interactive(argv: string[], typed: boolean) {
  const commands = typed ? typedCommands : ompCommands
  const values = typed ? typedValues : ompValues
  let positional = false
  for (let i = typed ? 3 : 1; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--') break
    if (/^(?:-p|--print|-h|--help|-v|-V|--version)(?:=|$)/.test(arg)) return false
    if (typed ? /^(?:--acp|--output-format|--input-format|--sdk-url)(?:=|$)/.test(arg)
      : /^(?:--export|--alias|--mode|--output-schema|--output-schema-mode)(?:=|$)/.test(arg)) return false
    if (arg.startsWith('-')) {
      if (values.has(arg) && !argv[i + 1]?.startsWith('-')) i++
    } else if (!positional) {
      if (commands.has(arg.toLowerCase())) return false
      positional = true
    }
  }
  return true
}

function acpChat(argv: string[]): { agent: string, effort?: string } | undefined {
  if (argv[1] !== 'acp') return
  const typed = argv[2]?.match(/^--typed=(.+)$/)
  if (typed) {
    if (!interactive(argv, true)) return
    return { agent: typed[1].toLowerCase() }
  }
  let id: string | undefined, session: string | undefined, effort: string | undefined
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--') break
    if (!arg.startsWith('-')) {
      id ??= arg
      continue
    }
    if (arg === '--continue' || arg === '--sessions') continue
    const option = arg.match(/^--(resume|restore|fork|model|mode|prompt|add-dir|handoff|effort|orch-effort)(?:=(.*))?$/s)
    if (!option) return
    const flag = option[1]
    if (flag === 'orch-effort') argv[i] = arg.replace('--orch-effort', '--effort')
    const value = option[2] ?? argv[++i]
    if (flag === 'resume' || flag === 'restore' || flag === 'fork') session = value
    if (flag === 'effort' || flag === 'orch-effort') effort = value
  }
  const agent = (id ?? session?.match(/^([^:]+):.+$/)?.[1])?.toLowerCase()
  if (agent) return { agent, effort }
}

function forward(argv: string[], env: NodeJS.ProcessEnv) {
  return Bun.spawn(argv, { env, stdin: 'inherit', stdout: 'inherit', stderr: 'inherit' }).exited
}

async function launch(args: string[]) {
  const shim = args[0] === '--shim'
  const ompArgs = args[0] === '--omp-args'
  const argv = args.slice(ompArgs ? 2 : shim || args[0] === '--' ? 1 : 0)
  if (!argv[0] || (shim && argv[0] !== 'omp' && argv[0] !== 'tern') || (ompArgs && (args[1] !== '--' || argv.length !== 1))) {
    console.error('usage: launch.ts -- <program> [args...] | --shim omp|tern [args...] | --omp-args -- <omp>')
    return 2
  }
  const env: NodeJS.ProcessEnv = { ...process.env }
  if (ompArgs) {
    // PowerShell uses JSON to preserve empty arguments and literal quotes through cmd.exe.
    const encoded = env.TERN_ORCH_OMP_ARGS
    delete env.TERN_ORCH_OMP_ARGS
    let values: unknown
    try { values = JSON.parse(encoded ?? 'null') } catch { values = null }
    if (!Array.isArray(values) || !values.every(value => typeof value === 'string' && !value.includes('\0'))) {
      console.error('TERN_ORCH_OMP_ARGS must be a JSON array of strings')
      return 2
    }
    argv.push(...values)
  }
  const kind = resolveCommand(argv, env, shim)
  if (!kind) {
    console.error(`${argv[0]}: real executable not found`)
    return 127
  }
  if (env.TERN_ORCH_TSP_WRAPPED === '1') return forward(argv, env)
  const disabled = env.TERN_EMOJI_WRAPPED === '1' || env.TERN_TSP === '0' || env.TMUX || env.STY || env.ZELLIJ
  const chat = !disabled && (kind === 'omp'
    ? env.PI_TUI_NATIVE !== '0' && (!shim || env.TERN_PANE || env.TERN_WINDOW_PANE) && interactive(argv, false) && { agent: 'omp', effort: undefined }
    : acpChat(argv))
  if (!chat) {
    delete env.TERN_EMOJI_PACK
    return forward(argv, env)
  }
  env.TERN_EMOJI_WRAPPED = '1'
  const { agent, effort } = chat
  const cli = env.TERN_ORCH_CLI
  // The later spawn hook publishes these even when it sees Bun rather than
  // the original agent. A broker may not have started yet; only check the CLI.
  const active = cli && env.TERN_ORCH_BROKER && statSync(cli, { throwIfNoEntry: false })?.isFile()
  const excluded = env.TERN_ORCH_NO_WRAP_AGENTS?.toLowerCase().split(/[,\s]+/).includes(agent)
  if (active && effort) env.TERN_ORCH_EFFORT = effort
  if (active && !excluded) {
    const bun = env.TERN_ORCH_BUN ? Bun.which(env.TERN_ORCH_BUN, { PATH: env.PATH }) : process.execPath
    if (bun) {
      env.TERN_ORCH_TSP_WRAPPED = '1'
      return forward([bun, 'run', cli, 'tsp-wrap', '--', ...argv], env)
    }
  }
  if (active && excluded && agent === 'codex' && effort) {
    let config
    try { config = JSON.parse(env.CODEX_CONFIG || '{}') } catch { config = {} }
    env.CODEX_CONFIG = JSON.stringify({ ...config, model_reasoning_effort: effort })
  }
  const pack = loadEmojiPack(env.TERN_EMOJI_PACK)
  // The orchestration omp extension can remain installed independently of
  // its host plugin. Only the owner of this stream should inject the hint.
  delete env.TERN_EMOJI_PACK
  if (!pack) return forward(argv, env)
  // ACP agent IDs can match the native executable, but Tern cannot take omp flags.
  if (kind === 'omp' || agent !== 'omp') configureGuidance(argv, env, agent, emojiGuidance(pack))
  return runTerminal(argv, env, pack)
}

process.exitCode = await launch(process.argv.slice(2))
