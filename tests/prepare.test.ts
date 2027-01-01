import { afterEach, expect, test } from 'bun:test'
import { Animation, Frame, Image } from 'imagescript'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, isAbsolute, join, relative, sep } from 'node:path'
import { crc32 } from 'node:zlib'
import template from '../src/emoji-image.json'
import { expandEmojiMarkdown, loadEmojiPack } from '../src/emoji-pack'
import { prepare } from '../src/prepare'

const dirs: string[] = []

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'tern-prepare-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

async function animatedGif(frameCount: number, size = 28): Promise<Buffer> {
  const frames: Frame[] = []
  for (let i = 0; i < frameCount; i++) {
    frames.push(new Frame(new Image(size, size).fill(0xff0000ff + i * 0x10000), { duration: 250 }))
  }
  return Buffer.from(await new Animation(frames).encodeGIF())
}

async function staticPng(size = 28): Promise<Buffer> {
  return Buffer.from(await new Image(size, size).fill(0x3366ccff).encodePNG())
}

function ageMarker(dir: string, days: number) {
  const time = new Date(Date.now() - days * 24 * 60 * 60 * 1000)
  utimesSync(join(dir, '.tern-emojis-shadow'), time, time)
}

function expectMarkedAtlas(bytes: Buffer) {
  expect(bytes.length).toBeGreaterThan(64)
  expect(bytes.length).toBeLessThanOrEqual(512 * 1024)
  expect(bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true)
  expect(bytes.readUInt32BE(8)).toBe(13)
  expect(bytes.toString('latin1', 12, 16)).toBe('IHDR')
  expect(crc32(bytes.subarray(12, 29))).toBe(bytes.readUInt32BE(29))
  expect(bytes.readUInt32BE(16)).toBe(224)
  expect(bytes.readUInt32BE(20)).toBe(224)
  expect(bytes.readUInt32BE(33)).toBe(8)
  expect(bytes.toString('latin1', 37, 41)).toBe('tEXt')
  const data = bytes.subarray(41, 49)
  expect(data.toString('latin1', 0, 4)).toBe('te\0d')
  expect(['1000', '2000', '3000', '4000', '6000', '8000']).toContain(data.toString('latin1', 4, 8))
  expect(crc32(bytes.subarray(37, 49))).toBe(bytes.readUInt32BE(49))
  const end = bytes.length - 12
  expect(bytes.readUInt32BE(end)).toBe(0)
  expect(bytes.toString('latin1', end + 4, end + 8)).toBe('IEND')
}

function tag(token: string, bytes: Buffer, mime = 'png') {
  return template.replace('{token}', token).replace('{src}', `data:image/${mime};base64,${bytes.toString('base64')}`)
}

function snapshot(dir: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isFile()) out.set(entry.name, readFileSync(path).toString('base64'))
    else if (entry.isDirectory()) for (const [name, bytes] of snapshot(path)) out.set(`${entry.name}/${name}`, bytes)
  }
  return out
}

function walk(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    out.push(path)
    if (entry.isDirectory()) out.push(...walk(path))
  }
  return out
}

function expectInside(directory: string, path: string) {
  const rel = relative(directory, path)
  expect(rel !== '' && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)).toBe(true)
}

test('prepares a loose folder into a shadow pack the unmodified loader renders inline', async () => {
  const root = tempDir()
  const pack = join(root, 'pack')
  const cache = join(root, 'cache')
  mkdirSync(pack)
  const gif = await animatedGif(3)
  const png = await staticPng()
  writeFileSync(join(pack, 'wave.gif'), gif)
  writeFileSync(join(pack, 'pic.png'), png)
  writeFileSync(join(pack, 'emojis.json'), JSON.stringify({
    wave: { file: 'wave.gif', aliases: ['hello'], meaning: 'friendly wave' },
    pic: { file: 'pic.png' },
  }))
  const before = snapshot(pack)

  const shadow = await prepare(pack, cache)
  expect(isAbsolute(shadow)).toBe(true)
  expect(basename(shadow)).toMatch(/^[0-9a-f]{64}$/)
  expectInside(realpathSync(cache), shadow)
  expect(readdirSync(shadow).sort()).toEqual(['.tern-emojis-shadow', 'emojis.json', 'pic.png', 'wave.png'])
  expect(readFileSync(join(shadow, '.tern-emojis-shadow'), 'utf8')).toMatch(/^tern-emojis-shadow-v\d+\n$/)

  const atlasBytes = readFileSync(join(shadow, 'wave.png'))
  expect(atlasBytes.equals(gif)).toBe(false)
  expectMarkedAtlas(atlasBytes)
  expect(readFileSync(join(shadow, 'pic.png')).equals(png)).toBe(true)

  const manifest = JSON.parse(readFileSync(join(shadow, 'emojis.json'), 'utf8'))
  expect(manifest.wave).toEqual({ file: 'wave.png', aliases: ['hello'], meaning: 'friendly wave' })
  expect(manifest.pic).toEqual({ file: 'pic.png' })

  expect(snapshot(pack)).toEqual(before)

  const loaded = loadEmojiPack(shadow)!
  expect([...loaded.keys()].sort()).toEqual(['hello', 'pic', 'wave'])
  const expanded = expandEmojiMarkdown(':wave: :hello: :pic:', loaded)
  expect(expanded).toBe([tag(':wave:', atlasBytes), tag(':hello:', atlasBytes), tag(':pic:', png)].join(' '))
  expect(expanded).toContain('width%3D%2220%22')
})

test('returns the original pack for static-only packs without copying', async () => {
  const root = tempDir()
  const pack = join(root, 'pack')
  const cache = join(root, 'cache')
  mkdirSync(pack)
  const png = await staticPng()
  const still = await staticPng(20)
  writeFileSync(join(pack, 'pic.png'), png)
  writeFileSync(join(pack, 'still.apng'), still)
  writeFileSync(join(pack, 'emojis.json'), JSON.stringify({ pic: { file: 'pic.png' } }))
  const before = snapshot(pack)

  const prepared = await prepare(pack, cache)
  expect(prepared).toBe(pack)
  expect(readdirSync(cache)).toEqual([])
  expect(snapshot(pack)).toEqual(before)

  const loaded = loadEmojiPack(pack)!
  expect([...loaded.keys()].sort()).toEqual(['pic', 'still'])
})

test('reuses the warm shadow pack without rewriting it', async () => {
  const root = tempDir()
  const pack = join(root, 'pack')
  const cache = join(root, 'cache')
  mkdirSync(pack)
  writeFileSync(join(pack, 'wave.gif'), await animatedGif(2))
  writeFileSync(join(pack, 'emojis.json'), JSON.stringify({ wave: { file: 'wave.gif' } }))

  const first = await prepare(pack, cache)
  const sentinel = join(first, 'sentinel.txt')
  writeFileSync(sentinel, 'warm')
  const entries = readdirSync(first).sort()
  const mtimes = new Map(entries
    .filter(name => name !== '.tern-emojis-shadow')
    .map(name => [name, statSync(join(first, name)).mtimeMs] as [string, number]))
  const listing = readdirSync(cache).sort()

  const started = Date.now()
  const second = await prepare(pack, cache)
  expect(second).toBe(first)
  expect(existsSync(sentinel)).toBe(true)
  expect(readdirSync(cache).sort()).toEqual(listing)
  expect(readdirSync(second).sort()).toEqual(entries)
  for (const [name, mtime] of mtimes) expect(statSync(join(second, name)).mtimeMs).toBe(mtime)
  expect(statSync(join(second, '.tern-emojis-shadow')).mtimeMs).toBeGreaterThanOrEqual(started - 2000)

  rmSync(join(first, '.tern-emojis-shadow'))
  await expect(prepare(pack, cache)).rejects.toThrow(/generated snapshot/)
})

test('content changes key new shadow packs and keep prior snapshots', async () => {
  const root = tempDir()
  const pack = join(root, 'pack')
  const cache = join(root, 'cache')
  mkdirSync(pack)
  const original = await animatedGif(2)
  writeFileSync(join(pack, 'wave.gif'), original)
  writeFileSync(join(pack, 'pic.png'), await staticPng())
  writeFileSync(join(pack, 'emojis.json'), JSON.stringify({ wave: { file: 'wave.gif' }, pic: { file: 'pic.png' } }))

  const first = await prepare(pack, cache)
  const firstWave = readFileSync(join(first, 'wave.png'))
  expectMarkedAtlas(firstWave)

  writeFileSync(join(pack, 'wave.gif'), await animatedGif(4))
  const second = await prepare(pack, cache)
  expect(second).not.toBe(first)
  expect(existsSync(first)).toBe(true)
  expect(existsSync(second)).toBe(true)
  expect(readFileSync(join(second, 'wave.png')).equals(firstWave)).toBe(false)
  expectMarkedAtlas(readFileSync(join(second, 'wave.png')))

  writeFileSync(join(pack, 'extra.png'), await staticPng())
  const third = await prepare(pack, cache)
  expect(third).not.toBe(second)
  expect(existsSync(first)).toBe(true)
  expect(existsSync(second)).toBe(true)
  expect(existsSync(third)).toBe(true)
  expect(readdirSync(third).sort()).toEqual(['.tern-emojis-shadow', 'emojis.json', 'extra.png', 'pic.png', 'wave.png'])

  writeFileSync(join(pack, 'wave.gif'), original)
  rmSync(join(pack, 'extra.png'))
  const fourth = await prepare(pack, cache)
  expect(fourth).toBe(first)
  expect(readFileSync(join(fourth, 'wave.png')).equals(firstWave)).toBe(true)
  expect(existsSync(second)).toBe(true)
  expect(existsSync(third)).toBe(true)
  expect(readdirSync(pack).sort()).toEqual(['emojis.json', 'pic.png', 'wave.gif'])
})

test('keeps simultaneous different packs in one cache', async () => {
  const root = tempDir()
  const cache = join(root, 'cache')
  const a = join(root, 'a')
  const b = join(root, 'b')
  mkdirSync(a)
  mkdirSync(b)
  writeFileSync(join(a, 'wave.gif'), await animatedGif(2))
  writeFileSync(join(b, 'dance.gif'), await animatedGif(3))

  const snapA = await prepare(a, cache)
  const snapB = await prepare(b, cache)
  expect(snapA).not.toBe(snapB)
  expect(existsSync(snapA)).toBe(true)
  expect(existsSync(snapB)).toBe(true)

  writeFileSync(join(a, 'wave.gif'), await animatedGif(4))
  const snapA2 = await prepare(a, cache)
  expect(snapA2).not.toBe(snapA)
  expect(existsSync(snapA)).toBe(true)
  expect(existsSync(snapA2)).toBe(true)
  expect(existsSync(snapB)).toBe(true)
  expect(readdirSync(cache).sort()).toEqual([basename(snapA), basename(snapA2), basename(snapB)].sort())
})

test('contains pack reads and cache writes to direct regular files', async () => {
  const root = tempDir()
  const pack = join(root, 'pack')
  const cache = join(root, 'cache')
  const outside = join(root, 'outside')
  mkdirSync(pack)
  mkdirSync(outside)
  mkdirSync(join(pack, 'nested'))
  const png = await staticPng()
  writeFileSync(join(outside, 'secret.png'), png)
  writeFileSync(join(pack, 'nested', 'deep.png'), png)
  writeFileSync(join(pack, 'ok.png'), png)
  writeFileSync(join(pack, 'wave.gif'), await animatedGif(2))
  writeFileSync(join(pack, 'notes.txt'), 'not an image')
  writeFileSync(join(pack, 'emojis.json'), JSON.stringify({
    ok: { file: 'ok.png' },
    wave: { file: 'wave.gif' },
    escape: { file: '../outside/secret.png' },
    absolute: { file: join(outside, 'secret.png') },
    deep: { file: 'nested/deep.png' },
    linked: { file: 'link.png' },
  }))
  let linked = false
  try {
    symlinkSync(join(outside, 'secret.png'), join(pack, 'link.png'), 'file')
    linked = true
  } catch (error) {
    if (!['EPERM', 'EACCES', 'ENOTSUP'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
  }
  const rootReal = realpathSync(root)
  const before = new Set(walk(rootReal))
  const packBefore = snapshot(pack)
  const packListing = readdirSync(pack).sort()
  const outsideBefore = readFileSync(join(outside, 'secret.png'))

  const shadow = await prepare(pack, cache)
  const cacheReal = realpathSync(cache)
  expectInside(cacheReal, shadow)
  for (const entry of readdirSync(shadow, { withFileTypes: true })) {
    expect(entry.isFile()).toBe(true)
    expect(entry.isSymbolicLink()).toBe(false)
  }
  expect(readdirSync(shadow).sort()).toEqual(['.tern-emojis-shadow', 'emojis.json', 'ok.png', 'wave.png'])
  for (const name of readdirSync(shadow)) expect(statSync(join(shadow, name)).size).toBeLessThanOrEqual(512 * 1024)

  const manifest = JSON.parse(readFileSync(join(shadow, 'emojis.json'), 'utf8'))
  expect(manifest.ok.file).toBe('ok.png')
  expect(manifest.wave.file).toBe('wave.png')
  expect(manifest.escape.file).toBe('../outside/secret.png')
  expect(manifest.absolute.file).toBe(join(outside, 'secret.png'))
  expect(manifest.deep.file).toBe('nested/deep.png')
  if (linked) expect(manifest.linked.file).toBe('link.png')

  const loaded = loadEmojiPack(shadow)!
  expect([...loaded.keys()].sort()).toEqual(['ok', 'wave'])
  expect(expandEmojiMarkdown(':escape: :deep: :linked:', loaded)).toBe(':escape: :deep: :linked:')

  expect(snapshot(pack)).toEqual(packBefore)
  expect(readdirSync(pack).sort()).toEqual(packListing)
  expect(readFileSync(join(outside, 'secret.png')).equals(outsideBefore)).toBe(true)
  for (const path of walk(rootReal)) {
    if (before.has(path)) continue
    expect(path === cacheReal || path.startsWith(cacheReal + sep)).toBe(true)
  }
})

test('prepares the flat output shape of the zip installer and ignores its marker', async () => {
  const root = tempDir()
  const pack = join(root, 'installed')
  const cache = join(root, 'cache')
  mkdirSync(pack)
  writeFileSync(join(pack, '.tern-emojis-pack'), '1')
  writeFileSync(join(pack, 'wave.gif'), await animatedGif(2))
  writeFileSync(join(pack, 'solo.png'), await staticPng())
  writeFileSync(join(pack, 'emojis.json'), JSON.stringify({ wave: { file: 'wave.gif', aliases: ['hi'] } }))

  const shadow = await prepare(pack, cache)
  expect(readdirSync(shadow).sort()).toEqual(['.tern-emojis-shadow', 'emojis.json', 'solo.png', 'wave.png'])
  expect(existsSync(join(shadow, '.tern-emojis-pack'))).toBe(false)
  const manifest = JSON.parse(readFileSync(join(shadow, 'emojis.json'), 'utf8'))
  expect(manifest.wave).toEqual({ file: 'wave.png', aliases: ['hi'] })
  const loaded = loadEmojiPack(shadow)!
  expect([...loaded.keys()].sort()).toEqual(['hi', 'solo', 'wave'])
})

test('supports loose .apng files, converting animated ones to marked .png', async () => {
  const root = tempDir()
  const pack = join(root, 'pack')
  const cache = join(root, 'cache')
  mkdirSync(pack)
  const frames: Frame[] = []
  for (let i = 0; i < 2; i++) frames.push(new Frame(new Image(28, 28).fill(0xff0000ff + i * 0x10000), { duration: 250 }))
  const apng = Buffer.from(await new Animation(frames).encodeAPNG())
  const still = await staticPng()
  writeFileSync(join(pack, 'dance.apng'), apng)
  writeFileSync(join(pack, 'still.apng'), still)
  writeFileSync(join(pack, 'emojis.json'), JSON.stringify({ dance: { file: 'dance.apng', aliases: ['groove'] } }))

  const shadow = await prepare(pack, cache)
  expect(readdirSync(shadow).sort()).toEqual(['.tern-emojis-shadow', 'dance.png', 'emojis.json', 'still.apng'])
  const atlasBytes = readFileSync(join(shadow, 'dance.png'))
  expect(atlasBytes.equals(apng)).toBe(false)
  expectMarkedAtlas(atlasBytes)
  expect(readFileSync(join(shadow, 'still.apng')).equals(still)).toBe(true)
  const manifest = JSON.parse(readFileSync(join(shadow, 'emojis.json'), 'utf8'))
  expect(manifest.dance).toEqual({ file: 'dance.png', aliases: ['groove'] })
  const loaded = loadEmojiPack(shadow)!
  expect([...loaded.keys()].sort()).toEqual(['dance', 'groove', 'still'])
  const expanded = expandEmojiMarkdown(':dance: :groove: :still:', loaded)
  expect(expanded).toBe([tag(':dance:', atlasBytes), tag(':groove:', atlasBytes), tag(':still:', still)].join(' '))
})

test('enforces the pack bounds and falls back to the original for static or invalid images', async () => {
  const root = tempDir()
  const cache = join(root, 'cache')
  const png = await staticPng()

  const many = join(root, 'many')
  mkdirSync(many)
  for (let i = 0; i < 513; i++) writeFileSync(join(many, `e${i}.png`), png)
  await expect(prepare(many, cache)).rejects.toThrow(/512/)

  const big = join(root, 'big')
  mkdirSync(big)
  writeFileSync(join(big, 'big.png'), Buffer.alloc(512 * 1024 + 1))
  await expect(prepare(big, cache)).rejects.toThrow(/bounds/)

  const empty = join(root, 'empty')
  mkdirSync(empty)
  writeFileSync(join(empty, 'empty.png'), '')
  await expect(prepare(empty, cache)).rejects.toThrow(/bounds/)

  const huge = join(root, 'huge')
  mkdirSync(huge)
  for (let i = 0; i < 65; i++) writeFileSync(join(huge, `h${i}.png`), Buffer.alloc(512 * 1024, i))
  await expect(prepare(huge, cache)).rejects.toThrow(/32 MiB/)

  const manifest = join(root, 'manifest')
  mkdirSync(manifest)
  writeFileSync(join(manifest, 'emojis.json'), Buffer.alloc(1024 * 1024 + 1, 32))
  writeFileSync(join(manifest, 'a.png'), png)
  await expect(prepare(manifest, cache)).rejects.toThrow(/1 MiB/)

  await expect(prepare('relative', cache)).rejects.toThrow(/absolute/)
  await expect(prepare(many, 'relative')).rejects.toThrow(/absolute/)
  await expect(prepare(many, join(many, 'cache'))).rejects.toThrow(/cache/)
  await expect(prepare(cache, cache)).rejects.toThrow(/cache/)
  await expect(prepare(join(cache, 'inner'), cache)).rejects.toThrow(/cache/)

  const odd = join(root, 'odd')
  mkdirSync(odd)
  const junk = Buffer.alloc(512 * 1024, 7)
  writeFileSync(join(odd, 'junk.png'), junk)
  expect(await prepare(odd, cache)).toBe(odd)
  expect(readdirSync(cache)).toEqual([])
  expect(readFileSync(join(odd, 'junk.png')).equals(junk)).toBe(true)

  const mixed = join(root, 'mixed')
  mkdirSync(mixed)
  writeFileSync(join(mixed, 'junk.png'), junk)
  writeFileSync(join(mixed, 'wave.gif'), await animatedGif(2))
  writeFileSync(join(mixed, 'emojis.json'), JSON.stringify({ junk: { file: 'junk.png' }, wave: { file: 'wave.gif' } }))
  const shadow = await prepare(mixed, cache)
  expect(shadow).not.toBe(mixed)
  expect(readFileSync(join(shadow, 'junk.png')).equals(junk)).toBe(true)
  expectMarkedAtlas(readFileSync(join(shadow, 'wave.png')))
  const mixedManifest = JSON.parse(readFileSync(join(shadow, 'emojis.json'), 'utf8'))
  expect(mixedManifest.junk.file).toBe('junk.png')
  expect(mixedManifest.wave.file).toBe('wave.png')
  expect([...loadEmojiPack(shadow)!.keys()].sort()).toEqual(['junk', 'wave'])
})

test('converted extensions never collide and fall back to the original file', async () => {
  const root = tempDir()
  const pack = join(root, 'pack')
  const cache = join(root, 'cache')
  mkdirSync(pack)
  const gif = await animatedGif(2)
  const png = await staticPng()
  writeFileSync(join(pack, 'wave.gif'), gif)
  writeFileSync(join(pack, 'wave.png'), png)
  writeFileSync(join(pack, 'emojis.json'), JSON.stringify({ gif: { file: 'wave.gif' }, png: { file: 'wave.png' } }))

  const shadow = await prepare(pack, cache)
  expect(readdirSync(shadow).sort()).toEqual(['.tern-emojis-shadow', 'emojis.json', 'wave.gif', 'wave.png'])
  expect(readFileSync(join(shadow, 'wave.gif')).equals(gif)).toBe(true)
  expect(readFileSync(join(shadow, 'wave.png')).equals(png)).toBe(true)
  const manifest = JSON.parse(readFileSync(join(shadow, 'emojis.json'), 'utf8'))
  expect(manifest.gif.file).toBe('wave.gif')
  expect(manifest.png.file).toBe('wave.png')
  const loaded = loadEmojiPack(shadow)!
  expect(expandEmojiMarkdown(':gif: :png:', loaded)).toBe([tag(':gif:', gif, 'gif'), tag(':png:', png)].join(' '))
})

test('prunes only old marked generated snapshots beyond the newest four', async () => {
  const root = tempDir()
  const pack = join(root, 'pack')
  const cache = join(root, 'cache')
  const outside = join(root, 'outside')
  mkdirSync(pack)
  mkdirSync(cache)
  mkdirSync(outside)
  writeFileSync(join(outside, 'secret.txt'), 'keep')
  writeFileSync(join(cache, 'user-file.txt'), 'keep')
  mkdirSync(join(cache, 'user-data'))
  writeFileSync(join(cache, 'user-data', 'keep.txt'), 'keep')
  const plainHex = 'a'.repeat(64)
  mkdirSync(join(cache, plainHex))
  writeFileSync(join(cache, plainHex, 'keep.txt'), 'keep')
  const wrongMarker = 'b'.repeat(64)
  mkdirSync(join(cache, wrongMarker))
  writeFileSync(join(cache, wrongMarker, '.tern-emojis-shadow'), 'not-ours')
  writeFileSync(join(cache, wrongMarker, 'keep.txt'), 'keep')
  mkdirSync(join(cache, '.prepare-stale'))
  writeFileSync(join(cache, '.prepare-stale', 'x'), 'x')
  let linked = false
  const linkHex = 'c'.repeat(64)
  try {
    symlinkSync(outside, join(cache, linkHex), 'dir')
    linked = true
  } catch (error) {
    if (!['EPERM', 'EACCES', 'ENOTSUP'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
  }

  const snapshots: string[] = []
  for (let i = 0; i < 5; i++) {
    writeFileSync(join(pack, 'wave.gif'), await animatedGif(i + 2))
    snapshots.push(await prepare(pack, cache))
  }
  ageMarker(snapshots[0], 40)
  ageMarker(snapshots[1], 35)
  ageMarker(snapshots[4], 10)

  const started = Date.now()
  const current = await prepare(pack, cache)
  expect(current).toBe(snapshots[4])
  expect(existsSync(snapshots[0])).toBe(false)
  for (const snap of snapshots.slice(1)) expect(existsSync(snap)).toBe(true)
  expect(statSync(join(current, '.tern-emojis-shadow')).mtimeMs).toBeGreaterThanOrEqual(started - 2000)

  expect(readFileSync(join(cache, 'user-file.txt'), 'utf8')).toBe('keep')
  expect(readFileSync(join(cache, 'user-data', 'keep.txt'), 'utf8')).toBe('keep')
  expect(readFileSync(join(cache, plainHex, 'keep.txt'), 'utf8')).toBe('keep')
  expect(readFileSync(join(cache, wrongMarker, 'keep.txt'), 'utf8')).toBe('keep')
  expect(readFileSync(join(cache, wrongMarker, '.tern-emojis-shadow'), 'utf8')).toBe('not-ours')
  expect(existsSync(join(cache, '.prepare-stale'))).toBe(true)
  if (linked) {
    expect(lstatSync(join(cache, linkHex)).isSymbolicLink()).toBe(true)
    expect(readFileSync(join(outside, 'secret.txt'), 'utf8')).toBe('keep')
  }
})

test('CLI prints only the cache folder name or an empty line', async () => {
  const root = tempDir()
  const pack = join(root, 'pack')
  const staticPack = join(root, 'static')
  const cache = join(root, 'cache')
  mkdirSync(pack)
  mkdirSync(staticPack)
  writeFileSync(join(pack, 'wave.gif'), await animatedGif(2))
  writeFileSync(join(staticPack, 'pic.png'), await staticPng())
  const cli = join(import.meta.dir, '..', 'src', 'prepare.ts')

  const expected = await prepare(pack, cache)
  const run = Bun.spawnSync([process.execPath, cli, pack, cache], { cwd: import.meta.dir })
  expect(run.exitCode).toBe(0)
  expect(run.stdout.toString().trim()).toBe(basename(expected))
  expect(run.stdout.toString().trim()).toMatch(/^[0-9a-f]{64}$/)
  expect(run.stdout.toString().trim()).not.toBe(expected)

  const still = Bun.spawnSync([process.execPath, cli, staticPack, cache], { cwd: import.meta.dir })
  expect(still.exitCode).toBe(0)
  expect(still.stdout.toString().trim()).toBe('')
  expect(existsSync(expected)).toBe(true)

  const bad = Bun.spawnSync([process.execPath, cli, join(root, 'missing'), cache], { cwd: import.meta.dir })
  expect(bad.exitCode).not.toBe(0)
  expect(bad.stderr.toString().trim()).not.toBe('')
  expect(bad.stdout.toString().trim()).toBe('')

  const usage = Bun.spawnSync([process.execPath, cli, pack], { cwd: import.meta.dir })
  expect(usage.exitCode).not.toBe(0)
  expect(usage.stderr.toString().trim()).not.toBe('')
})
