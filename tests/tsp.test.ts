import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadEmojiPack } from '../src/emoji-pack'
import { EmojiStream } from '../src/tsp'

const apc = '\x1b_tsp;'
const osc = '\x1b]877;tsp;'
const st = '\x1b\\'
const dir = mkdtempSync(join(tmpdir(), 'emoji tsp '))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const gif = 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg">'.padEnd(65_536 - 6) + '</svg>')
writeFileSync(join(dir, 'wave.gif'), Buffer.from(gif, 'base64'))
writeFileSync(join(dir, 'large.svg'), svg)
const pack = loadEmojiPack(dir)!
const raw = ':wave:'
const tag = `<img src="data:image/gif;base64,${gif}" width="20" height="20" alt=":wave:">`
const stream = () => new EmojiStream(pack, () => {})
const frame = (ops: unknown[], sf = 'acp', s = 1) => Buffer.from(`${apc}f;${JSON.stringify({ sf, s, ops })}${st}`)
const md = (id: string, text = raw) => ({ id, k: 'md', p: { text } })
const reply = (text: string) => ['add', 'answer', 'main', null, {
  id: 'answer', k: 'col', p: { role: 'omp.assistant' }, c: [md('body', text)],
}]

function fragmented(proxy: EmojiStream, bytes: Buffer) {
  const parts: Uint8Array[] = []
  for (let i = 0; i < bytes.length; i++) parts.push(proxy.output(bytes.subarray(i, i + 1)))
  parts.push(proxy.end())
  return Buffer.concat(parts)
}

test('ACP streams partial shortcodes and applies UTF-16 splices to the source, not the image tag', () => {
  const proxy = stream()
  const initial = frame([reply('𐐀 :wa')])
  expect(proxy.output(initial)).toEqual(initial)
  const edits = frame([
    ['text', 'body', 'append', 've:'],
    ['text', 'body', 'append', ' ok'],
    ['splice', 'body', 10, 2, 'done'],
    ['splice', 'body', 3, raw.length, 'fixed'],
    ['text', 'body', 'append', '!'],
    ['set', 'body', { text: raw, stream: true }],
    ['text', 'body', 'append', 'x'],
    ['text', 'body', 'replace', raw],
    ['set', 'body', { text: null }],
    ['text', 'body', 'append', 'next'],
  ], 'acp', 2)
  expect(proxy.output(edits)).toEqual(frame([
    ['text', 'body', 'replace', '𐐀 ' + tag],
    ['text', 'body', 'replace', '𐐀 ' + tag + ' ok'],
    ['text', 'body', 'replace', '𐐀 ' + tag + ' done'],
    ['text', 'body', 'replace', '𐐀 fixed done'],
    ['text', 'body', 'append', '!'],
    ['set', 'body', { text: tag, stream: true }],
    ['text', 'body', 'replace', raw + 'x'],
    ['text', 'body', 'replace', tag],
    ['set', 'body', { text: null }],
    ['text', 'body', 'append', 'next'],
  ], 'acp', 2))
})

test('native omp expands only reply Markdown, including nested nodes and later additions', () => {
  const proxy = stream()
  const sf = 's:1'
  const open = Buffer.from(`${apc}o;{"id":"s:1","role":"omp.session"}${st}`)
  const mount = (text: string) => frame([
    ['add', 'main', sf, null, { id: 'main', k: 'col', c: [
      { id: 'user', k: 'col', p: { chatPart: 'prompt' }, c: [md('prompt')] },
      { id: 'reply', k: 'message', p: { chatPart: 'reply' }, c: [
        md('prose', text),
        { id: 'thought', k: 'section', p: { chatPart: 'thought' }, c: [md('reason')] },
        { id: 'live', k: 'section', p: { role: 'omp.thinking.live' }, c: [md('thinking')] },
        { id: 'tool', k: 'tool', c: [md('result')] },
        { id: 'card', k: 'card', p: { title: 'Read' }, c: [md('file')] },
        { id: 'news', k: 'col', p: { role: 'omp.changelog' }, c: [md('story')] },
        { id: 'plain', k: 'text', p: { text: raw } },
      ] },
    ] }],
    ['add', 'later', 'reply', null, md('later', text)],
  ], sf)
  expect(proxy.output(Buffer.concat([open, mount(raw)]))).toEqual(Buffer.concat([open, mount(tag)]))
  const excluded = frame(['prompt', 'reason', 'thinking', 'result', 'file', 'story', 'plain'].map(id => ['text', id, 'append', ' ' + raw]), sf, 2)
  expect(proxy.output(excluded)).toEqual(excluded)
  const move = ['move', 'later', 'tool', null]
  const role = ['set', 'reply', { chatPart: 'prompt' }]
  expect(proxy.output(frame([move, role], sf, 3))).toEqual(frame([
    move, ['text', 'later', 'replace', raw], role, ['text', 'prose', 'replace', raw],
  ], sf, 3))
})

test('deletion, surface reuse, adoption, and terminal reset isolate raw state', () => {
  const proxy = stream()
  const append = frame([['text', 'body', 'append', '!']], 'acp', 2)
  const mount = frame([reply(raw)])
  proxy.output(mount)
  proxy.output(Buffer.from(`${apc}o;{"id":"acp","adopt":true}${st}`))
  expect(proxy.output(append)).toEqual(frame([['text', 'body', 'replace', tag + '!']], 'acp', 2))
  expect(proxy.output(frame([reply('other')], 's:2'))).toEqual(frame([reply('other')], 's:2'))
  for (const reset of [frame([['del', 'answer']]), Buffer.from(`${apc}x;{"id":"acp"}${st}`),
    Buffer.from(`${apc}o;{"id":"acp"}${st}`), Buffer.from('\x1bc')]) {
    expect(proxy.output(reset)).toEqual(reset)
    expect(proxy.output(append)).toEqual(append)
    expect(proxy.output(mount)).toEqual(frame([reply(tag)]))
  }
})

test('byte fragmentation and TSP chunk boundaries may both split UTF-8', () => {
  const prefix = Buffer.from([0xff, 0, 27, 91, 109])
  const body = frame([reply('雪 ' + raw)]).subarray(apc.length + 2, -st.length)
  const split = body.indexOf('雪') + 1
  const bytes = Buffer.concat([
    prefix, Buffer.from(`${apc}f;c=a;m=1;`), body.subarray(0, split), Buffer.from(`${st}${apc}f;c=a;`),
    body.subarray(split), Buffer.from(st), Buffer.from('tail'),
  ])
  expect(fragmented(stream(), bytes)).toEqual(Buffer.concat([prefix, frame([reply('雪 ' + tag)]), Buffer.from('tail')]))
})

test('unknown, invalid, interrupted and partial strings survive byte-for-byte', () => {
  const bytes = Buffer.from(`before${apc}zz;${raw}${st}${osc}e;{}\x07${apc}f;not json${st}` +
    `${apc}f;{ "sf": "acp", "s":1, "ops":[["future", "${raw}"]] }${st}` +
    `${apc}f;c=q;m=1;{"sf":${st}${apc}b;mime=image/png;AQ==${st}${apc}f;c=r;m=1;abc${st}${apc}f;unfinished\x1b`)
  expect(fragmented(stream(), bytes)).toEqual(bytes)
  const empty = new EmojiStream(new Map(), () => {})
  expect(empty.output(frame([reply(raw)]))).toEqual(frame([reply(raw)]))
})

test('observes fragmented APC and Windows OSC 877 resize events without treating other input as events', () => {
  const sizes: number[][] = []
  const proxy = new EmojiStream(pack, (cols, rows) => sizes.push([cols, rows]))
  const input = Buffer.from(`typing${osc}e;{"ev":"resize","cols":100,"rows":30}\x07` +
    `${apc}e;{"ev":"resize","cols":120}${st}${osc}e;{"ev":"resize","rows":32}${st}` +
    `${apc}e;{"ev":"resize","cols":-1}${st}${osc}e;{"ev":"ack","cols":42}${st}`)
  for (let i = 0; i < input.length; i++) proxy.input(input.subarray(i, i + 1))
  expect(sizes).toEqual([[100, 30], [120, 30], [120, 32]])
})

function reassemble(bytes: Uint8Array, limit: number) {
  const chunks = Buffer.from(bytes).toString().split(st)
  expect(chunks.pop()).toBe('')
  expect(chunks.length).toBeGreaterThan(1)
  const payload = chunks.map((part, index) => {
    expect(Buffer.byteLength(part + st)).toBeLessThanOrEqual(limit)
    const header = `${apc}f;c=emoji;${index < chunks.length - 1 ? 'm=1;' : ''}`
    expect(part.startsWith(header)).toBe(true)
    return part.slice(header.length)
  }).join('')
  return JSON.parse(payload)
}

test('expanded frames respect hello limits and reassemble without parameter-shaped data loss', () => {
  const proxy = stream()
  proxy.input(Buffer.from(`${osc}r;{"r":"hello","apc":128}${st}`))
  const text = ('雪 x=1; ' + raw + ' ').repeat(6)
  const message = reassemble(proxy.output(frame([reply(text)])), 128)
  expect(message).toEqual({ sf: 'acp', s: 1, ops: [reply(text.replaceAll(raw, tag))] })
})

test('large padded image URIs survive chunking and subsequent raw UTF-16 edits', () => {
  const proxy = stream()
  const large = `<img src="data:image/svg+xml;base64,${svg.toString('base64')}" width="20" height="20" alt=":large:">`
  const prefix = '𐐀 :large: '
  const mount = proxy.output(frame([reply(prefix + 'ok')]))
  expect(reassemble(mount, 65_536)).toEqual({ sf: 'acp', s: 1, ops: [reply(`𐐀 ${large} ok`)] })
  const edit = proxy.output(frame([['splice', 'body', prefix.length, 2, 'done']], 'acp', 2))
  expect(reassemble(edit, 65_536)).toEqual({
    sf: 'acp', s: 2, ops: [['text', 'body', 'replace', `𐐀 ${large} done`]],
  })
  const remove = frame([['splice', 'body', 3, ':large:'.length, 'fixed']], 'acp', 3)
  expect(proxy.output(remove)).toEqual(frame([['text', 'body', 'replace', '𐐀 fixed done']], 'acp', 3))
})
