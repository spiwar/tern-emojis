import {expect, test} from 'bun:test'
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {delimiter, dirname, join} from 'node:path'
import {isAdapter, relay} from '../src/acp'
import {configureGuidance} from '../src/guidance'
import emojiExtension from '../src/omp'

const hint = 'Host guidance sentinel: :wave: (verbatim).'

test('omp keeps Tern and user prompts, including flags before the literal argument delimiter', () => {
  const args = ['omp', '--append-system-prompt', 'Tern', '--system-prompt=user', '--', 'hello']
  const env: NodeJS.ProcessEnv = {}
  configureGuidance(args, env, 'omp', hint)
  configureGuidance(args, env, 'omp', hint)
  expect(args).toEqual(['omp', '--extension', join(import.meta.dir, '../src/omp.ts'), '--append-system-prompt', 'Tern', '--system-prompt=user', '--', 'hello'])
  const previous = process.env.TERN_EMOJI_HINT
  try {
    process.env.TERN_EMOJI_HINT = env.TERN_EMOJI_HINT
    let prompt = ['user', 'Tern']
    emojiExtension({on(event, apply) {
      expect(event).toBe('before_agent_start')
      for (let n = 0; n < 2; n++) prompt = apply({systemPrompt: prompt})?.systemPrompt ?? prompt
    }})
    expect(prompt).toEqual(['user', 'Tern', hint])
  } finally {
    if (previous === undefined) delete process.env.TERN_EMOJI_HINT
    else process.env.TERN_EMOJI_HINT = previous
  }
})

test('empty packs and unsupported agents leave argv and env untouched', () => {
  for (const agent of ['omp', 'agy', 'claude', 'codex', 'copilot', 'custom']) {
    const args = [agent]
    const env = {PATH: 'unchanged'}
    configureGuidance(args, env, agent, agent === 'custom' ? hint : '')
    expect(args).toEqual([agent])
    expect(env).toEqual({PATH: 'unchanged'})
  }
})

test('Copilot adds one private custom instruction root after existing directories', () => {
  const env = {COPILOT_CUSTOM_INSTRUCTIONS_DIRS: 'first,second'}
  configureGuidance([], env, 'copilot', hint)
  configureGuidance([], env, 'copilot', hint)
  const dirs = env.COPILOT_CUSTOM_INSTRUCTIONS_DIRS.split(',')
  expect(dirs).toEqual(['first', 'second', expect.any(String)])
  const path = join(dirs[2], '.github', 'instructions', 'emojis.instructions.md')
  expect(readFileSync(path, 'utf8')).toBe(`---\napplyTo: "**"\n---\n${hint}\n`)
})

test('only selected adapter invocations qualify, never login or other Node scripts', () => {
  const claude = 'C:\\Tern Agents\\node_modules\\@agentclientprotocol\\claude-agent-acp\\dist\\index.js'
  const codex = '/tmp/node_modules/@agentclientprotocol/codex-acp/dist/index.js'
  expect(isAdapter('claude', [claude])).toBe(true)
  expect(isAdapter('codex', [codex])).toBe(true)
  expect(isAdapter('codex', [claude])).toBe(false)
  expect(isAdapter('claude', [claude, '--cli', '--help'])).toBe(false)
  expect(isAdapter('codex', [codex, 'login'])).toBe(false)
  expect(isAdapter('codex', ['-e', '1'])).toBe(false)
  expect(isAdapter('agy', ['acp', '--sandbox'])).toBe(true)
  expect(isAdapter('agy', ['acp', '--login'])).toBe(false)
  expect(isAdapter('agy', ['--version'])).toBe(false)
})

function session(agent: string, caps: object) {
  const sent: string[] = [], received: string[] = []
  const proxy = relay(agent, hint, line => sent.push(line), line => received.push(line))
  proxy.fromClient(JSON.stringify({id: 0, method: 'initialize'}))
  proxy.fromAgent(JSON.stringify({id: 0, result: {agentCapabilities: caps}}))
  const request = (params: object, method = 'session/new') => {
    const line = JSON.stringify({id: sent.length, method, params})
    proxy.fromClient(line)
    return JSON.parse(sent.at(-1)!).params
  }
  return {proxy, sent, received, request}
}

test('ACP negotiates append mode, respects overrides and retries only a rejected prompt', () => {
  const {proxy, request, sent, received} = session('claude', {sessionCapabilities: {systemPrompt: {}}})
  const existing = {type: 'text', text: 'keep me'}
  const params = {systemPrompt: {mode: 'append', content: [existing]}, cwd: '/project'}
  const next = request(params, 'session/load')
  expect(next.systemPrompt.content).toEqual([existing, {type: 'text', text: hint}])
  expect(request(next, 'session/resume')).toEqual(next)
  const override = {systemPrompt: {mode: 'replace', content: [existing]}}
  expect(request(override)).toEqual(override)
  const meta = {_meta: {systemPrompt: 'user override'}}
  expect(request(meta)).toEqual(meta)
  expect(request({}, 'session/prompt')).toEqual({})
  proxy.fromAgent(JSON.stringify({id: 1, error: {code: -32602, message: 'unsupported systemPrompt'}}))
  expect(JSON.parse(sent.at(-1)!)).toEqual({id: 1, method: 'session/load', params})
  expect(received).toHaveLength(1)
  expect(request({})).toEqual({})
  expect(session('codex', {}).request({})).toEqual({})
})

test('Antigravity only appends on supported session opens and keeps provider settings', () => {
  const caps = {_meta: {antigravity: {systemPrompt: {append: true}}}}
  const {request} = session('agy', caps)
  const params = {_meta: {antigravity: {systemPrompt: {append: 'existing'}, other: 1}}}
  const next = request(params, 'session/fork')
  expect(next).toEqual({_meta: {antigravity: {systemPrompt: {append: `existing\n\n${hint}`}, other: 1}}})
  expect(request(next)).toEqual(next)
  expect(request(params, 'session/load')).toEqual(params)
  const override = {_meta: {antigravity: {systemPrompt: {override: 'explicit'}}}}
  expect(request(override)).toEqual(override)
  expect(session('codex', caps).request({})).toEqual({})
})

test('the configured Bun shim routes the installed adapter and restores PATH for the real runner', async () => {
  const root = mkdtempSync(join(tmpdir(), 'emoji adapter '))
  try {
    const script = join(root, 'node_modules', '@agentclientprotocol', 'codex-acp', 'dist', 'index.js')
    mkdirSync(dirname(script), {recursive: true})
    writeFileSync(script, `
      import {createInterface} from 'node:readline'
      for await (const line of createInterface({input: process.stdin})) {
        const {id, method, params} = JSON.parse(line)
        const result = method === 'initialize' ? {agentCapabilities:{sessionCapabilities:{systemPrompt:true}}} : {params, path:process.env.PATH}
        console.log(JSON.stringify({jsonrpc:'2.0', id, result}))
      }
    `)
    const path = dirname(process.execPath)
    const env: NodeJS.ProcessEnv = {...process.env}
    for (const key in env) if (key.toUpperCase() === 'PATH' || key.startsWith('TERN_EMOJI_')) delete env[key]
    env.PATH = path
    configureGuidance(['tern', 'acp', 'codex'], env, 'codex', hint)
    const windows = process.platform === 'win32'
    const dir = (env.Path ?? env.PATH).split(delimiter).find(p => p.endsWith(join('adapter-shims', 'bun')))!
    const cmd = windows ? [process.env.ComSpec ?? 'cmd.exe', '/d', '/c', 'call', join(dir, 'bun.cmd')] : [join(dir, 'bun')]
    const version = Bun.spawnSync([...cmd, '--version'], {cwd: root, env})
    expect(version.exitCode).toBe(0)
    expect(version.stdout.toString().trim()).toBe(Bun.version)
    const child = Bun.spawn([...cmd, script], {cwd: root, env, stdin: 'pipe', stdout: 'pipe', stderr: 'inherit'})
    try {
      const reader = child.stdout.getReader()
      const request = async (id: number, method: string) => {
        child.stdin.write(JSON.stringify({jsonrpc: '2.0', id, method, params: {}}) + '\n')
        await child.stdin.flush()
        const decoder = new TextDecoder()
        let line = ''
        while (!line.endsWith('\n')) {
          const {value, done} = await reader.read()
          if (done) throw new Error('adapter closed before replying')
          line += decoder.decode(value, {stream: true})
        }
        return JSON.parse(line).result
      }
      await request(0, 'initialize')
      expect(await request(1, 'session/new')).toEqual({path, params: {systemPrompt: {mode: 'append', content: [{type: 'text', text: hint}]}}})
      child.stdin.end()
      expect(await child.exited).toBe(0)
    } finally {
      if (child.exitCode === null) child.kill()
    }
  } finally {
    rmSync(root, {recursive: true, force: true, maxRetries: 5})
  }
}, 10000)
