import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'

type Fields = Record<string, unknown>
function fields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isAdapter(agent: string, args: readonly string[]) {
  if (agent === 'agy') return args[0] === 'acp' && !args.some(arg => ['--login', '--help', '--version', '-h', '-v'].includes(arg))
  const pkg = agent === 'codex' ? 'codex-acp' : agent === 'claude' ? 'claude-agent-acp' : undefined
  return !!pkg && args.length === 1 && !!args[0]?.replaceAll('\\', '/').endsWith(`/@agentclientprotocol/${pkg}/dist/index.js`)
}

function appendPrompt(params: Fields, hint: string) {
  const meta = params._meta
  if (fields(meta) && (meta.systemPrompt != null || fields(meta.claudeCode) && fields(meta.claudeCode.options) && meta.claudeCode.options.systemPrompt != null)) return
  const prompt = params.systemPrompt ?? {mode: 'append', content: []}
  if (!fields(prompt) || prompt.mode !== 'append' || !Array.isArray(prompt.content)) return
  if (prompt.content.some(block => fields(block) && typeof block.text === 'string' && block.text.includes(hint))) return
  return {...params, systemPrompt: {...prompt, content: [...prompt.content, {type: 'text', text: hint}]}}
}

function appendAntigravity(params: Fields, hint: string) {
  const meta = params._meta ?? {}
  if (!fields(meta) || params.systemPrompt != null) return
  const agy = meta.antigravity ?? {}
  if (!fields(agy)) return
  const prompt = agy.systemPrompt ?? {}
  if (!fields(prompt) || prompt.override != null) return
  const previous = prompt.append ?? ''
  if (typeof previous !== 'string' || previous.includes(hint)) return
  const append = previous ? previous + '\n\n' + hint : hint
  return {...params, _meta: {...meta, antigravity: {...agy, systemPrompt: {...prompt, append}}}}
}

function parse(line: string) {
  try {
    const value: unknown = JSON.parse(line)
    if (fields(value)) return value
  } catch {
    // Pass non-JSON lines through unchanged.
  }
}

// ACP uses one JSON-RPC message per line. Only rewrite session opens after negotiation.
export function relay(agent: string, hint: string, send: (line: string) => void, receive: (line: string) => void) {
  let initializeId: unknown
  let route: 'standard' | 'antigravity' | undefined
  const originals = new Map<unknown, string>()
  return {
    fromClient(line: string) {
      const message = parse(line)
      if (!message || message.id == null || typeof message.method !== 'string') return send(line)
      if (message.method === 'initialize') {
        initializeId = message.id
        route = undefined
      }
      if (!route || !fields(message.params) || !/^session\/(new|load|resume|fork)$/.test(message.method)) return send(line)
      const params = route === 'standard' ? appendPrompt(message.params, hint)
        : message.method === 'session/new' || message.method === 'session/fork' ? appendAntigravity(message.params, hint) : undefined
      if (!params) return send(line)
      originals.set(message.id, line)
      send(JSON.stringify({...message, params}))
    },
    fromAgent(line: string) {
      if (initializeId == null && !originals.size) return receive(line)
      const message = parse(line)
      if (!message || message.id == null || message.method != null) return receive(line)
      if (message.id === initializeId) {
        initializeId = undefined
        const caps = fields(message.result) ? message.result.agentCapabilities : undefined
        if (fields(caps)) {
          const session = caps.sessionCapabilities
          const agy = fields(caps._meta) ? caps._meta.antigravity : undefined
          if (fields(session) && (fields(session.systemPrompt) || session.systemPrompt === true)) route = 'standard'
          else if (agent === 'agy' && fields(agy) && fields(agy.systemPrompt) && agy.systemPrompt.append === true) route = 'antigravity'
        }
      }
      const original = originals.get(message.id)
      if (original) {
        originals.delete(message.id)
        const error = message.error
        // A few adapters advertise support but reject the field. Retry only this validation failure.
        if (fields(error) && error.code === -32602 && typeof error.message === 'string' && /system[ _-]?prompt/i.test(error.message)) {
          route = undefined
          return send(original)
        }
      }
      receive(line)
    },
  }
}

function run(exe: string, args: string[]) {
  const {TERN_EMOJI_HINT: hint = '', TERN_EMOJI_ADAPTER: agent = '', TERN_EMOJI_ADAPTER_PATH: path} = process.env
  if (path) process.env.PATH = path
  delete process.env.TERN_EMOJI_HINT
  delete process.env.TERN_EMOJI_ADAPTER
  delete process.env.TERN_EMOJI_ADAPTER_PATH
  const bridge = agent && hint && isAdapter(agent, args)
  const child = spawn(exe, args, {stdio: bridge ? ['pipe', 'pipe', 'inherit'] : 'inherit'})
  const interrupt = () => child.kill('SIGINT')
  const terminate = () => child.kill('SIGTERM')
  process.once('SIGINT', interrupt)
  process.once('SIGTERM', terminate)
  child.once('close', code => {
    process.off('SIGINT', interrupt)
    process.off('SIGTERM', terminate)
    process.exitCode = code ?? 1
  })
  if (!bridge || !child.stdin || !child.stdout) return
  const stdin = child.stdin
  const client = createInterface({input: process.stdin, crlfDelay: Infinity})
  const adapter = createInterface({input: child.stdout, crlfDelay: Infinity})
  const proxy = relay(agent, hint, line => {
    if (!stdin.write(line + '\n')) client.pause()
  }, line => {
    if (!process.stdout.write(line + '\n')) adapter.pause()
  })
  stdin.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EPIPE') throw error
    client.close()
  })
  stdin.on('drain', () => client.resume())
  process.stdout.on('drain', () => adapter.resume())
  client.on('line', proxy.fromClient)
  adapter.on('line', proxy.fromAgent)
  client.on('close', () => stdin.end())
  child.once('close', () => client.close())
}

if (import.meta.main) {
  const [exe, ...args] = Bun.argv.slice(2)
  if (!exe) throw new Error('Missing ACP adapter executable')
  run(exe, args)
}
