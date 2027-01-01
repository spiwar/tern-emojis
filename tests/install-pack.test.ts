import { afterEach, expect, test } from 'bun:test'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { image } from './expected-image'
import { expandEmojiMarkdown, loadEmojiPack } from '../src/emoji-pack'

const python = process.env.TERN_EMOJI_PYTHON || (process.platform === 'win32' ? Bun.which('py') || 'python' : 'python3')
const interpreter = /[\\/]py\.exe$/i.test(python) ? [python, '-3', '-I'] : [python, '-I']
const installer = join(import.meta.dir, '../src/install-pack.py')
const webp = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64')
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function fixture() {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'emoji install '))
  dirs.push(dir)
  const root = join(dir, 'packs')
  const source = join(dir, 'My pack')
  mkdirSync(source)
  writeFileSync(join(source, 'Wave.WEBP'), webp)
  const run = (...args: string[]) => Bun.spawnSync([...interpreter, installer, root, ...args], { cwd: dir })
  function success(...args: string[]) {
    const result = run(...args)
    expect(result.exitCode, result.stderr.toString()).toBe(0)
    return result.stdout.toString().trim()
  }
  function reject(...args: string[]) {
    const result = run(...args)
    expect(result.exitCode).not.toBe(0)
    expect(result.stdout.toString()).toBe('')
    expect(result.stderr.toString().trim()).not.toBe('')
    expect(result.stderr.toString()).not.toContain('Traceback')
  }
  return { dir, root, source, success, reject }
}

test('installs a flat folder with safe metadata and working renderer aliases, without running scripts', () => {
  const { dir, source, root, success, reject } = fixture()
  writeFileSync(join(source, 'emojis.json'), JSON.stringify({
    greet: { file: 'Wave.WEBP', aliases: ['hello', 'wave'], meaning: '  friendly\n\u0000wave ' + 'x'.repeat(100) },
  }))
  writeFileSync(join(source, 'setup.py'), `open('executed', 'w').close()`)
  expect(success(source)).toBe('My-pack')
  const pack = join(root, 'My-pack')
  expect(readdirSync(pack).sort()).toEqual(['.tern-emojis-pack', 'Wave.WEBP', 'emojis.json'])
  expect(readFileSync(join(pack, '.tern-emojis-pack'), 'utf8')).toBe('1')
  expect(existsSync(join(dir, 'executed'))).toBe(false)
  const loaded = loadEmojiPack(pack)!
  expect(loaded.get('hello')).toBe(loaded.get('greet'))
  expect(loaded.get('wave')?.meaning).toBe('friendly wave ' + 'x'.repeat(65) + '…')
  expect(expandEmojiMarkdown(':hello:', loaded)).toBe(image(':hello:', `data:image/webp;base64,${webp.toString('base64')}`))
  writeFileSync(join(pack, 'Wave.WEBP'), 'user edit')
  reject(source)
  expect(readFileSync(join(pack, 'Wave.WEBP'), 'utf8')).toBe('user edit')
  expect(readdirSync(root)).toEqual(['My-pack'])
})

test('installs a valid .apng as PNG with manifest aliases and image/png rendering', () => {
  const { source, root, success } = fixture()
  writeFileSync(join(source, 'dance.apng'), png)
  writeFileSync(join(source, 'emojis.json'), JSON.stringify({
    groove: { file: 'dance.apng', aliases: ['move'] },
  }))
  expect(success(source)).toBe('My-pack')
  const loaded = loadEmojiPack(join(root, 'My-pack'))!
  expect([...loaded.keys()].sort()).toEqual(['groove', 'move', 'wave'])
  expect(expandEmojiMarkdown(':groove: :move:', loaded)).toBe(
    [image(':groove:', `data:image/png;base64,${png.toString('base64')}`),
     image(':move:', `data:image/png;base64,${png.toString('base64')}`)].join(' '),
  )
})

test('installs a wrapped ZIP using its basename and discovers image-only codes', () => {
  const { dir, root, source, success } = fixture()
  const zip = join(dir, 'friends.zip')
  const create = Bun.spawnSync([...interpreter, '-c', `
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], 'w', zipfile.ZIP_DEFLATED) as z:
    z.write(sys.argv[2], 'friends-main/Wave.WEBP')
    z.writestr('friends-main/happy.svg', '<svg xmlns="http://www.w3.org/2000/svg"><circle r="5"/></svg>')
`, zip, join(source, 'Wave.WEBP')])
  expect(create.exitCode, create.stderr.toString()).toBe(0)
  expect(success(zip)).toBe('friends')
  const pack = loadEmojiPack(join(root, 'friends'))!
  expect([...pack.keys()].sort()).toEqual(['happy', 'wave'])
})

test('rejects malformed or ambiguous metadata before publishing any files', () => {
  const { source, root, reject } = fixture()
  mkdirSync(root)
  const entry = { file: 'Wave.WEBP' }
  for (const manifest of [
    '{', '[]', '{"aa":{"file":"Wave.WEBP"},"aa":{"file":"Wave.WEBP"}}',
    JSON.stringify({ aa: { file: '../Wave.WEBP' } }),
    JSON.stringify({ aa: { file: 'missing.gif' } }),
    JSON.stringify({ aa: { ...entry, aliases: 'bad' } }),
    JSON.stringify({ aa: { ...entry, aliases: ['bad name'] } }),
    JSON.stringify({ aa: { ...entry, aliases: ['aa'] } }),
    JSON.stringify({ aa: { ...entry, aliases: ['bb'] }, bb: entry }),
    JSON.stringify({ aa: { ...entry, meaning: 12 } }),
    JSON.stringify({ A: entry }),
  ]) {
    writeFileSync(join(source, 'emojis.json'), manifest)
    reject(source)
  }
  writeFileSync(join(source, 'hello.webp'), webp)
  writeFileSync(join(source, 'emojis.json'), JSON.stringify({ aa: { ...entry, aliases: ['hello'] } }))
  reject(source)
  expect(readdirSync(root)).toEqual([])
})

test('rejects mismatched signatures, active SVG and conflicting filename codes', () => {
  const { root, source, reject } = fixture()
  mkdirSync(root)
  for (const [file, data] of [
    ['fake.png', webp], ['fake.apng', webp], ['fake.gif', 'GIF89a'], ['fake.webp', 'RIFF1234WEBP'], ['fake.jpg', 'not an image'],
    ['fake.svg', '<svg><script>alert(1)</script></svg>'], ['fake.svg', '<svg onload="alert(1)"/>'],
    ['fake.svg', '<!DOCTYPE svg><svg/>'], ['wave.svg', '<svg/>'],
  ] as const) {
    writeFileSync(join(source, file), data)
    reject(source)
    rmSync(join(source, file))
  }
  expect(readdirSync(root)).toEqual([])
})

test('uninstall archives user additions intact across repeated installs and archive conflicts', () => {
  const { root, source, success } = fixture()
  const removed = join(root, '.removed')
  mkdirSync(join(removed, 'My-pack'), { recursive: true })
  for (const note of ['first', 'second']) {
    const name = success(source)
    const pack = join(root, name)
    mkdirSync(join(pack, 'notes'))
    writeFileSync(join(pack, 'notes', 'mine'), note)
    expect(success('--uninstall', name)).toBe(name)
    expect(existsSync(pack)).toBe(false)
  }
  const archives = readdirSync(removed).filter(name => name !== 'My-pack')
  expect(archives.map(name => readFileSync(join(removed, name, 'notes', 'mine'), 'utf8')).sort()).toEqual(['first', 'second'])
  expect(readdirSync(join(removed, 'My-pack'))).toEqual([])
})

test('does not overwrite empty directories or move unmanaged, invalid or linked targets', () => {
  const { dir, root, source, reject } = fixture()
  const pack = join(root, 'My-pack')
  const marker = join(pack, '.tern-emojis-pack')
  mkdirSync(pack, { recursive: true })
  reject(source)
  reject('--uninstall', 'My-pack')
  writeFileSync(marker, '0')
  reject('--uninstall', 'My-pack')
  writeFileSync(marker, '1')
  const outside = join(dir, 'outside')
  mkdirSync(outside)
  writeFileSync(join(outside, '.tern-emojis-pack'), '1')
  for (const name of ['..', '../outside', 'My-pack/.', '.removed', 'NUL']) reject('--uninstall', name)
  rmSync(marker)
  linkSync(join(outside, '.tern-emojis-pack'), marker)
  reject('--uninstall', 'My-pack')
  rmSync(marker)
  writeFileSync(marker, '1')
  symlinkSync(outside, join(root, 'linked'), 'junction')
  reject('--uninstall', 'linked')
  symlinkSync(outside, join(root, '.removed'), 'junction')
  reject('--uninstall', 'My-pack')
  expect(readFileSync(marker, 'utf8')).toBe('1')
  expect(readdirSync(outside)).toEqual(['.tern-emojis-pack'])
})
