import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expandEmojiMarkdown, loadEmojiPack } from '../src/emoji-pack'
import { EmojiStream } from '../src/tsp'

const apc = '\x1b_tsp;'
const st = '\x1b\\'
const dir = mkdtempSync(join(tmpdir(), 'emoji stream delta '))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const wave = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')
const spark = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg">'.padEnd(40_000 - 6) + '</svg>')
writeFileSync(join(dir, 'wave.gif'), wave)
writeFileSync(join(dir, 'spark.gif'), spark)
writeFileSync(join(dir, 'large.svg'), svg)
const pack = loadEmojiPack(dir)!
const wave64 = wave.toString('base64')
const spark64 = spark.toString('base64')
const large64 = svg.toString('base64')
const stream = () => new EmojiStream(pack, () => {})
const frame = (ops: unknown[], sf = 'acp', s = 1) => Buffer.from(`${apc}f;${JSON.stringify({ sf, s, ops })}${st}`)
const md = (text: string) => ({ id: 'body', k: 'md', p: { text } })
const reply = (text: string) => ['add', 'answer', 'main', null, {
  id: 'answer', k: 'col', p: { role: 'omp.assistant' }, c: [md(text)],
}]

function boundary(text: string, at: number) {
  const code = text.charCodeAt(at)
  return !(code >= 0xdc00 && code <= 0xdfff)
}

function opsOf(bytes: Uint8Array) {
  const text = Buffer.from(bytes).toString()
  expect(text.startsWith(apc + 'f;{')).toBe(true)
  expect(text.endsWith(st)).toBe(true)
  return (JSON.parse(text.slice(apc.length + 2, -st.length)) as { ops: unknown[] }).ops
}

function mountedText(bytes: Uint8Array): string {
  const add = opsOf(bytes)[0] as unknown[]
  const view = add[4] as { c: { p: { text: string } }[] }
  return view.c[0].p.text
}

function applyOps(display: string, ops: unknown[]) {
  for (const op of ops) {
    if (!Array.isArray(op)) continue
    const [verb, , arg, value, tail] = op
    if (verb === 'text' && arg === 'append' && typeof value === 'string') display += value
    else if (verb === 'text' && arg === 'replace' && typeof value === 'string') display = value
    else if (verb === 'splice' && typeof arg === 'number' && typeof value === 'number' && typeof tail === 'string') {
      expect(boundary(display, arg)).toBe(true)
      expect(boundary(display, arg + value)).toBe(true)
      display = display.slice(0, arg) + tail + display.slice(arg + value)
    } else if (verb === 'set' && arg !== null && typeof arg === 'object' && !Array.isArray(arg)) {
      const text = (arg as Record<string, unknown>).text
      if (typeof text === 'string') display = text
      else if (text === null) display = ''
    }
  }
  return display
}

test('ordinary appends after a large image pass through unchanged without base64 retransmission', () => {
  const proxy = stream()
  let raw = ':large:'
  let display = mountedText(proxy.output(frame([reply(raw)])))
  expect(display).toBe(expandEmojiMarkdown(raw, pack))
  expect(display).toContain(large64)
  for (const [index, value] of [' more', ' text', ' here', '!'].entries()) {
    raw += value
    const sent = frame([['text', 'body', 'append', value]], 'acp', index + 2)
    const out = proxy.output(sent)
    expect(out).toEqual(sent)
    expect(Buffer.from(out).toString()).not.toContain('base64')
    display = applyOps(display, opsOf(out))
    expect(display).toBe(expandEmojiMarkdown(raw, pack))
  }
  raw += ' :spark:'
  const out = proxy.output(frame([['text', 'body', 'append', ' :spark:']], 'acp', 6))
  const text = Buffer.from(out).toString()
  expect(text).toContain(spark64)
  expect(text).not.toContain(large64)
  display = applyOps(display, opsOf(out))
  expect(display).toBe(expandEmojiMarkdown(raw, pack))
})

test('a split second shortcode emits only the new image without repeating the first', () => {
  const proxy = stream()
  let raw = ':wave: '
  let display = mountedText(proxy.output(frame([reply(raw)])))
  expect(display).toBe(expandEmojiMarkdown(raw, pack))
  raw += ':sp'
  const partial = frame([['text', 'body', 'append', ':sp']], 'acp', 2)
  const held = proxy.output(partial)
  expect(held).toEqual(partial)
  display = applyOps(display, opsOf(held))
  expect(display).toBe(expandEmojiMarkdown(raw, pack))
  raw += 'ark:'
  const out = proxy.output(frame([['text', 'body', 'append', 'ark:']], 'acp', 3))
  const text = Buffer.from(out).toString()
  expect(text).toContain(spark64)
  expect(text).not.toContain(wave64)
  const ops = opsOf(out)
  expect(ops).toHaveLength(1)
  display = applyOps(display, ops)
  expect(display).toBe(expandEmojiMarkdown(raw, pack))
})

test('appending x to :wave: retroactively invalidates the expansion and replays to raw markdown', () => {
  const proxy = stream()
  let raw = ':wave:'
  let display = mountedText(proxy.output(frame([reply(raw)])))
  expect(display).toBe(expandEmojiMarkdown(raw, pack))
  expect(display).toContain(wave64)
  raw += 'x'
  const out = proxy.output(frame([['text', 'body', 'append', 'x']], 'acp', 2))
  expect(Buffer.from(out).toString()).not.toContain(wave64)
  display = applyOps(display, opsOf(out))
  expect(display).toBe(expandEmojiMarkdown(raw, pack))
  expect(display).toBe(':wave:x')
})

test('a closing markdown link retroactively invalidates the expansion and replays to raw markdown', () => {
  const proxy = stream()
  let raw = '[see :wave:'
  let display = mountedText(proxy.output(frame([reply(raw)])))
  expect(display).toBe(expandEmojiMarkdown(raw, pack))
  expect(display).toContain(wave64)
  raw += '](https://example.com)'
  const out = proxy.output(frame([['text', 'body', 'append', '](https://example.com)']], 'acp', 2))
  expect(Buffer.from(out).toString()).not.toContain(wave64)
  display = applyOps(display, opsOf(out))
  expect(display).toBe(expandEmojiMarkdown(raw, pack))
  expect(display).toBe(raw)
})

test('a raw edit replacing an astral scalar that shares a low surrogate keeps splice boundaries', () => {
  const proxy = stream()
  const before = ':wave: \u{10400}'
  let display = mountedText(proxy.output(frame([reply(before)])))
  expect(display).toBe(expandEmojiMarkdown(before, pack))
  const after = ':wave: \u{10000}'
  const out = proxy.output(frame([['splice', 'body', 7, 2, '\u{10000}']], 'acp', 2))
  display = applyOps(display, opsOf(out))
  expect(display).toBe(expandEmojiMarkdown(after, pack))
})

test('a raw edit replacing an astral scalar that shares a high surrogate keeps splice boundaries', () => {
  const proxy = stream()
  const before = '\u{10400} :wave:'
  let display = mountedText(proxy.output(frame([reply(before)])))
  expect(display).toBe(expandEmojiMarkdown(before, pack))
  const after = '\u{10401} :wave:'
  const out = proxy.output(frame([['splice', 'body', 0, 2, '\u{10401}']], 'acp', 2))
  display = applyOps(display, opsOf(out))
  expect(display).toBe(expandEmojiMarkdown(after, pack))
})

test('multiple ops in one frame replay in order to the exact expanded markdown', () => {
  const proxy = stream()
  let display = mountedText(proxy.output(frame([reply(':wave:')])))
  const out = proxy.output(frame([
    ['text', 'body', 'append', ' :sp'],
    ['text', 'body', 'append', 'ark:'],
    ['splice', 'body', 0, 6, ''],
  ], 'acp', 2))
  expect(Buffer.from(out).toString()).not.toContain(wave64)
  const ops = opsOf(out)
  expect(ops).toHaveLength(3)
  for (const [index, raw] of [':wave: :sp', ':wave: :spark:', ' :spark:'].entries()) {
    display = applyOps(display, [ops[index]])
    expect(display).toBe(expandEmojiMarkdown(raw, pack))
  }
})

test('set text null plus adopted and restored sessions keep delta state compatible', () => {
  const proxy = stream()
  const sf = 'acp'
  let raw = ':wave: '
  let display = mountedText(proxy.output(frame([reply(raw)], sf)))
  expect(display).toBe(expandEmojiMarkdown(raw, pack))
  proxy.output(Buffer.from(`${apc}o;{"id":"${sf}","adopt":true}${st}`))
  raw += ':sp'
  const partial = frame([['text', 'body', 'append', ':sp']], sf, 2)
  const held = proxy.output(partial)
  expect(held).toEqual(partial)
  display = applyOps(display, opsOf(held))
  expect(display).toBe(expandEmojiMarkdown(raw, pack))
  raw += 'ark:'
  let out = proxy.output(frame([['text', 'body', 'append', 'ark:']], sf, 3))
  expect(Buffer.from(out).toString()).toContain(spark64)
  expect(Buffer.from(out).toString()).not.toContain(wave64)
  display = applyOps(display, opsOf(out))
  expect(display).toBe(expandEmojiMarkdown(raw, pack))
  out = proxy.output(frame([['set', 'body', { text: null }]], sf, 4))
  expect(Buffer.from(out).toString()).not.toContain('base64')
  display = applyOps(display, opsOf(out))
  expect(display).toBe('')
  const plain = frame([['text', 'body', 'append', 'next']], sf, 5)
  out = proxy.output(plain)
  expect(out).toEqual(plain)
  display = applyOps(display, opsOf(out))
  expect(display).toBe('next')
  raw = ':wave:'
  out = proxy.output(frame([['set', 'body', { text: raw }]], sf, 6))
  expect(Buffer.from(out).toString()).toContain(wave64)
  display = applyOps(display, opsOf(out))
  expect(display).toBe(expandEmojiMarkdown(raw, pack))
  proxy.output(Buffer.from(`${apc}x;{"id":"${sf}"}${st}`))
  const dropped = frame([['text', 'body', 'append', 'y']], sf, 7)
  expect(proxy.output(dropped)).toEqual(dropped)
  out = proxy.output(frame([reply(':wave: ')], sf, 8))
  expect(Buffer.from(out).toString()).toContain(wave64)
  expect(mountedText(out)).toBe(expandEmojiMarkdown(':wave: ', pack))
})
