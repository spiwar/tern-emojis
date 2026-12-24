import { once } from 'node:events'
import { join } from 'node:path'
import type { EmojiPack } from './emoji-pack'
import { EmojiStream } from './tsp'
import { startWinStdin } from './win-stdin'

const windows = process.platform === 'win32'

function python(env: NodeJS.ProcessEnv) {
  const names = env.TERN_EMOJI_PYTHON ? [env.TERN_EMOJI_PYTHON] : windows ? ['py', 'python', 'python3'] : ['python3']
  for (const name of names) {
    const path = Bun.which(name, { PATH: env.PATH ?? env.Path })
    if (path) return windows && /[\\/]py\.exe$/i.test(path) ? [path, '-3'] : [path]
  }
  throw new Error('tern-emojis needs Python 3. Install it or set TERN_EMOJI_PYTHON to the interpreter path.')
}

function dimension(value: number, fallback: number) {
  return Number.isInteger(value) && value > 0 && value <= 32767 ? value : fallback
}

export async function runTerminal(argv: string[], env: NodeJS.ProcessEnv, pack: EmojiPack): Promise<number> {
  const { stdin, stdout } = process
  const cols = dimension(stdout.columns || Number(env.COLUMNS), 120)
  const rows = dimension(stdout.rows || Number(env.LINES), 32)
  const helper = join(import.meta.dir, 'pty-helper.py')
  const child = Bun.spawn({
    cmd: [...python(env), '-I', helper, String(cols), String(rows), ...argv],
    stdin: 'pipe', stdout: 'pipe', stderr: 'inherit', windowsHide: true,
    env: { ...env, TERM_PROGRAM: env.TERM_PROGRAM ?? 'tern', TERN_PANE: env.TERN_PANE || env.TERN_WINDOW_PANE },
  })

  let closed = false
  const disconnect = () => {
    if (closed) return
    closed = true
    child.stdin.end()
  }
  // The helper receives length-prefixed input; a zero length introduces a resize.
  const header = Buffer.alloc(4)
  const size = Buffer.alloc(8)
  const stream = new EmojiStream(pack, resize)
  function resize(width: number, height: number) {
    if (closed || !dimension(width, 0) || !dimension(height, 0)) return
    size.writeUInt16LE(width, 4)
    size.writeUInt16LE(height, 6)
    child.stdin.write(size)
  }
  const windowResize = () => resize(stdout.columns, stdout.rows)
  const input = (chunk: Uint8Array) => {
    if (closed || !chunk.length) return
    stream.input(chunk)
    header.writeUInt32LE(chunk.length)
    child.stdin.write(header)
    child.stdin.write(chunk)
  }
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const
  let stop: (() => void) | undefined
  try {
    if (windows && stdin.isTTY) stop = startWinStdin(input, disconnect)
    if (!stop) {
      const raw = stdin.isRaw
      if (stdin.isTTY) stdin.setRawMode(true)
      stop = () => {
        stdin.off('data', input).off('end', disconnect).pause()
        if (stdin.isTTY) stdin.setRawMode(!!raw)
      }
      stdin.on('data', input).once('end', disconnect)
    }
    process.once('exit', stop)
    for (const signal of signals) process.on(signal, disconnect)
    stdout.on('resize', windowResize)
    for await (const chunk of child.stdout) {
      const output = stream.output(chunk)
      if (output.length && !stdout.write(output)) await once(stdout, 'drain')
    }
    const tail = stream.end()
    if (tail.length && !stdout.write(tail)) await once(stdout, 'drain')
    return await child.exited
  } finally {
    stdout.off('resize', windowResize)
    for (const signal of signals) process.off(signal, disconnect)
    if (stop) {
      process.off('exit', stop)
      stop()
    }
    disconnect()
    await child.exited
  }
}
