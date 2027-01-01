import { expandEmojiMarkdown, type EmojiPack } from './emoji-pack'

const APC = '\x1b_tsp;'
const OSC = '\x1b]877;tsp;'
const ST = '\x1b\\'
const ESC = 27
const BEL = 7
const empty = Buffer.alloc(0)
const parameter = /^([a-z0-9_-]+)=([\x21-\x3a\x3c-\x7e]+);/i
const decoder = new TextDecoder('utf-8', { fatal: true })

function parse(bytes: Uint8Array) {
  try {
    return JSON.parse(decoder.decode(bytes))
  } catch {
    return undefined
  }
}

class Framer {
  private pending: Buffer = empty
  private length = 0

  end() {
    const rest = this.pending.subarray(0, this.length)
    this.length = 0
    this.pending = empty
    return rest
  }

  feed(chunk: Uint8Array, emit: (raw: Buffer, prefix?: string, suffix?: string) => void) {
    let data: Buffer = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
    const previous = this.length
    let scan = 0
    if (this.length) {
      const size = this.length + data.length
      if (size > this.pending.length) {
        const next = Buffer.allocUnsafe(Math.max(size, this.length * 2))
        this.pending.copy(next, 0, 0, this.length)
        this.pending = next
      }
      this.pending.set(data, this.length)
      scan = this.length - 1
      data = this.pending.subarray(0, size)
      this.length = 0
    }
    let at = 0
    while (at < data.length) {
      const esc = data.indexOf(ESC, at)
      if (esc < 0) {
        emit(data.subarray(at))
        break
      }
      if (esc > at) emit(data.subarray(at, esc))
      const prefix = data[esc + 1] === 93 ? OSC : APC
      const start = esc + prefix.length
      const head = data.toString('latin1', esc, start)
      if (!prefix.startsWith(head)) {
        const end = esc + (data[esc + 1] === 99 ? 2 : 1)
        emit(data.subarray(esc, end))
        at = end
        continue
      }
      let i = Math.max(start, scan)
      while (i < data.length && data[i] !== ESC && data[i] !== BEL) i++
      if (i >= data.length || (data[i] === ESC && i + 1 === data.length)) {
        this.length = data.length - esc
        if (!previous || esc !== 0) this.pending = data.subarray(esc)
        break
      }
      if (data[i] === ESC && data[i + 1] !== 92) {
        emit(data.subarray(esc, i))
        at = i
        continue
      }
      const suffix = data[i] === BEL ? '\x07' : ST
      at = i + suffix.length
      emit(data.subarray(esc, at), prefix, suffix)
    }
    if (!this.length) this.pending = empty
  }
}

type Op = unknown[]
type Props = Record<string, unknown>
function object(value: unknown): value is Props {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
const contextKeys = ['role', 'chatPart', 'title', 'name'] as const

type Node = {
  id: string
  kind: string
  parent?: Node
  children?: Set<Node>
  raw: string
  shown?: string
  role?: unknown
  chatPart?: unknown
  title?: unknown
  name?: unknown
}

function assistant(node: Node) {
  let reply = false
  for (let n: Node | undefined = node; n; n = n.parent) {
    const { kind, role, chatPart } = n
    const answer = role === 'omp.assistant' || chatPart === 'reply'
    if (kind === 'tool' || (kind === 'card' && !answer) || (chatPart && chatPart !== 'reply')) return false
    if (typeof role === 'string' && /^omp\.(?:tool|user|changelog|thinking)(?:\.|$)/.test(role)) return false
    if (n.title === 'call_mcp_tool' || n.name === 'call_mcp_tool' || n.name === 'render_widget') return false
    if (answer) reply = true
  }
  return reply
}

function boundary(text: string, at: unknown): at is number {
  if (typeof at !== 'number' || !Number.isInteger(at) || at < 0 || at > text.length) return false
  const code = text.charCodeAt(at)
  return !(code >= 0xdc00 && code <= 0xdfff)
}

class Surface {
  private nodes = new Map<string, Node>()

  constructor(private pack: EmojiPack) {}

  private display(node: Node) {
    return node.raw.includes(':') && assistant(node) ? expandEmojiMarkdown(node.raw, this.pack) : node.raw
  }

  private add(view: Props, parent?: Node, depth = 0): boolean {
    if (depth >= 64 || typeof view.id !== 'string' || typeof view.k !== 'string' || this.nodes.has(view.id)) return false
    const p = object(view.p) ? view.p : undefined
    const node: Node = {
      id: view.id, kind: view.k, parent, raw: '',
      role: p?.role, chatPart: p?.chatPart, title: p?.title, name: p?.name,
    }
    this.nodes.set(node.id, node)
    if (parent) (parent.children ??= new Set()).add(node)
    let changed = false
    if (node.kind === 'md' && typeof p?.text === 'string') {
      node.raw = p.text
      const text = this.display(node)
      if (text !== node.raw) {
        node.shown = text
        p.text = text
        changed = true
      }
    }
    if (Array.isArray(view.c)) {
      for (const child of view.c) if (object(child) && this.add(child, node, depth + 1)) changed = true
    }
    return changed
  }

  private remove(node: Node) {
    this.nodes.delete(node.id)
    if (node.children) for (const child of node.children) this.remove(child)
  }

  private refresh(node: Node, extra: Op[]) {
    if (node.kind === 'md') {
      const text = this.display(node)
      if (text !== (node.shown ?? node.raw)) extra.push(['text', node.id, 'replace', text])
      node.shown = text === node.raw ? undefined : text
    }
    if (node.children) for (const child of node.children) this.refresh(child, extra)
  }

  rewrite(ops: Op[]) {
    let changed = false
    const extra: Op[] = []
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i]
      if (!Array.isArray(op)) continue
      const [verb, id, arg, value, tail] = op
      if (typeof id !== 'string') continue
      if (verb === 'add' && typeof arg === 'string' && object(tail) && tail.id === id) {
        changed = this.add(tail, this.nodes.get(arg)) || changed
        continue
      }
      const node = this.nodes.get(id)
      if (!node) continue
      if (verb === 'del') {
        node.parent?.children?.delete(node)
        this.remove(node)
      } else if (verb === 'move' && typeof arg === 'string') {
        const parent = this.nodes.get(arg)
        if (parent === node.parent) continue
        let ancestor = parent
        while (ancestor && ancestor !== node) ancestor = ancestor.parent
        if (ancestor) continue
        node.parent?.children?.delete(node)
        node.parent = parent
        if (parent) (parent.children ??= new Set()).add(node)
        this.refresh(node, extra)
      } else if (verb === 'set' && object(arg)) {
        const patch = arg
        let contextChanged = false
        for (const key of contextKeys) {
          if (key in patch && node[key] !== patch[key]) {
            node[key] = patch[key]
            contextChanged = true
          }
        }
        if (node.kind === 'md' && (typeof patch.text === 'string' || patch.text === null)) {
          node.raw = patch.text ?? ''
          const text = this.display(node)
          node.shown = text === node.raw ? undefined : text
          if (text !== node.raw) {
            patch.text = text
            changed = true
          }
        }
        if (contextChanged) this.refresh(node, extra)
      } else if (node.kind === 'md') {
        const previous = node.shown
        const before = previous ?? node.raw
        let appended: string | undefined
        if (verb === 'text' && typeof value === 'string' && (arg === 'append' || arg === 'replace')) {
          if (arg === 'append') appended = value
          node.raw = arg === 'append' ? node.raw + value : value
        } else if (verb === 'splice' && typeof tail === 'string' && boundary(node.raw, arg) &&
          typeof value === 'number' && value >= 0 && boundary(node.raw, arg + value)) {
          node.raw = node.raw.slice(0, arg) + tail + node.raw.slice(arg + value)
        } else continue
        const text = this.display(node)
        const expanded = text !== node.raw
        node.shown = expanded ? text : undefined
        if (previous === undefined && !expanded) continue
        if (text.startsWith(before)) {
          const suffix = text.slice(before.length)
          if (suffix === appended) continue
          ops[i] = ['text', id, 'append', suffix]
        } else {
          const max = Math.min(before.length, text.length)
          let prefix = 0
          while (prefix < max && before.charCodeAt(prefix) === text.charCodeAt(prefix)) prefix++
          while (prefix > 0 && (!boundary(before, prefix) || !boundary(text, prefix))) prefix--
          let suffix = 0
          while (suffix < max - prefix && before.charCodeAt(before.length - 1 - suffix) === text.charCodeAt(text.length - 1 - suffix)) suffix++
          while (suffix > 0 && (!boundary(before, before.length - suffix) || !boundary(text, text.length - suffix))) suffix--
          ops[i] = prefix + suffix > 0
            ? ['splice', id, prefix, before.length - prefix - suffix, text.slice(prefix, text.length - suffix)]
            : ['text', id, 'replace', text]
        }
        changed = true
      }
      if (extra.length) {
        ops.splice(i + 1, 0, ...extra)
        i += extra.length
        extra.length = 0
        changed = true
      }
    }
    return changed
  }
}

type Sequence = { id: string; verb: string; frames: Buffer[]; bodies: Buffer[]; plain: Buffer[] }

function joined(buffers: Buffer[]) {
  return buffers.length === 0 ? empty : buffers.length === 1 ? buffers[0] : Buffer.concat(buffers)
}

function encode(message: object, prefix: string, suffix: string, limit: number, out: Buffer[]) {
  const header = prefix + 'f;'
  const json = JSON.stringify(message)
  if (header.length + Buffer.byteLength(json) + suffix.length <= limit) {
    out.push(Buffer.from(header + json + suffix))
    return
  }
  const body = Buffer.from(json.replaceAll('=', '\\u003d'))
  const chunk = header + 'c=emoji;'
  const capacity = limit - chunk.length - 4 - suffix.length
  for (let start = 0; start < body.length;) {
    let end = Math.min(start + capacity, body.length)
    while ((body[end] & 0xc0) === 0x80) end--
    out.push(Buffer.from(chunk + (end < body.length ? 'm=1;' : '')), body.subarray(start, end), Buffer.from(suffix))
    start = end
  }
}

export class EmojiStream {
  private incoming = new Framer()
  private outgoing = new Framer()
  private surfaces = new Map<string, Surface>()
  private sequence?: Sequence
  private cols = 0
  private rows = 0
  private limit = 65_536

  constructor(private pack: EmojiPack, private resize: (cols: number, rows: number) => void) {}

  input(chunk: Uint8Array): void {
    this.incoming.feed(chunk, (raw, prefix, suffix) => {
      if (!prefix || !suffix) return
      const verb = raw.toString('latin1', prefix.length, prefix.length + 2)
      if (verb !== 'e;' && verb !== 'r;') return
      const event = parse(raw.subarray(prefix.length + 2, -suffix.length))
      if (verb === 'r;' && event?.r === 'hello' && Number.isSafeInteger(event.apc) && event.apc >= 128) {
        this.limit = Math.min(event.apc, 65_536)
      }
      if (verb !== 'e;' || event?.ev !== 'resize') return
      const cols = Number.isSafeInteger(event.cols) && event.cols > 0
      const rows = Number.isSafeInteger(event.rows) && event.rows > 0
      if (cols) this.cols = event.cols
      if (rows) this.rows = event.rows
      if ((cols || rows) && this.cols && this.rows) this.resize(this.cols, this.rows)
    })
  }

  output(chunk: Uint8Array): Uint8Array {
    if (!this.pack.size) return chunk
    const out: Buffer[] = []
    this.outgoing.feed(chunk, (raw, prefix, suffix) => {
      if (!prefix || !suffix) {
        if (raw.length === 2 && raw[0] === ESC && raw[1] === 99) {
          this.flush(out)
          this.surfaces.clear()
        }
        if (this.sequence) {
          this.sequence.frames.push(raw)
          this.sequence.plain.push(raw)
        } else out.push(raw)
        return
      }
      const verb = raw.toString('latin1', prefix.length, prefix.length + 2)
      if (verb !== 'f;' && verb !== 'o;' && verb !== 'x;') {
        this.flush(out)
        out.push(raw)
        return
      }
      let body = raw.subarray(prefix.length + 2, -suffix.length)
      let id: string | undefined
      let more = false
      if (body[0] !== 123) {
        let rest = body.toString('latin1')
        for (let match; (match = parameter.exec(rest)); rest = rest.slice(match[0].length)) {
          if (match[1] === 'c') id = match[2]
          if (match[1] === 'm') more = match[2] === '1'
          body = body.subarray(match[0].length)
        }
      }
      if (this.sequence && (this.sequence.id !== id || this.sequence.verb !== verb)) this.flush(out)
      if (id !== undefined) {
        const seq: Sequence = this.sequence ??= { id, verb, frames: [], bodies: [], plain: [] }
        seq.frames.push(raw)
        seq.bodies.push(body)
        if (more) return
        body = joined(seq.bodies)
      }
      const message = parse(body)
      let changed = false
      if (verb === 'f;' && typeof message?.sf === 'string' && Number.isSafeInteger(message.s) && Array.isArray(message.ops)) {
        let surface = this.surfaces.get(message.sf)
        if (!surface) this.surfaces.set(message.sf, surface = new Surface(this.pack))
        changed = surface.rewrite(message.ops)
      } else if (verb === 'x;' || (verb === 'o;' && !message?.adopt)) {
        this.surfaces.delete(message?.id)
      }
      if (changed) {
        if (this.sequence) for (const bytes of this.sequence.plain) out.push(bytes)
        this.sequence = undefined
        encode(message, prefix, suffix, this.limit, out)
      } else if (this.sequence) this.flush(out)
      else out.push(raw)
    })
    return joined(out)
  }

  private flush(out: Buffer[]) {
    if (!this.sequence) return
    for (const frame of this.sequence.frames) out.push(frame)
    this.sequence = undefined
  }

  end(): Uint8Array {
    const out: Buffer[] = []
    this.flush(out)
    out.push(this.outgoing.end())
    this.incoming.end()
    this.surfaces.clear()
    return joined(out)
  }
}
