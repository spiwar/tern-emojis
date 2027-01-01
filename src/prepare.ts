import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readSync, realpathSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { atlas } from './atlas'

const maxImages = 512
const maxImageBytes = 512 * 1024
const maxPackBytes = 32 * 1024 * 1024
const maxManifestBytes = 1024 * 1024
const imageFile = /\.(?:webp|png|apng|svg|jpe?g|gif)$/i
const formatVersion = 'tern-emojis-shadow-v3\n'
const markerName = '.tern-emojis-shadow'
const markerPrefix = 'tern-emojis-shadow-v'
const stagingPrefix = '.prepare-'
const snapshotName = /^[0-9a-f]{64}$/
const maxSnapshotAge = 30 * 24 * 60 * 60 * 1000
const keepNewestSnapshots = 4

const fold = (name: string) => (process.platform === 'win32' ? name.toLowerCase() : name)
const isManifest = (name: string) => fold(name) === 'emojis.json'

function insideDirectory(directory: string, path: string) {
  const rel = relative(directory, path)
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel))
}

interface PackFile {
  name: string
  bytes: Buffer
  converted: Buffer | undefined
  shadowName: string
  shadowBytes: Buffer
}

function rewriteManifest(bytes: Buffer, renames: Map<string, string>) {
  let data: unknown
  try {
    data = JSON.parse(bytes.toString('utf8'))
  } catch {
    return undefined
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return undefined
  let changed = false
  const output: Record<string, unknown> = {}
  for (const [code, entry] of Object.entries(data as Record<string, unknown>)) {
    const record = entry && typeof entry === 'object' && !Array.isArray(entry) ? (entry as Record<string, unknown>) : undefined
    const renamed = record && typeof record.file === 'string' ? renames.get(fold(record.file)) : undefined
    if (record && renamed) {
      output[code] = { ...record, file: renamed }
      changed = true
    } else {
      output[code] = entry
    }
  }
  return changed ? Buffer.from(JSON.stringify(output), 'utf8') : undefined
}

function readPackFile(file: { name: string; path: string; size: number }, cap: number) {
  let fd = -1
  try {
    fd = openSync(file.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const info = fstatSync(fd, { bigint: true })
    if (!info.isFile() || info.size > BigInt(cap) || info.size !== BigInt(file.size)) throw new Error('bounds')
    const current = statSync(file.path, { bigint: true })
    if (current.dev !== info.dev || current.ino !== info.ino || realpathSync.native(file.path) !== file.path) throw new Error('changed')
    const bytes = Buffer.allocUnsafe(Number(info.size))
    let offset = 0
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, null)
      if (!count) throw new Error('short')
      offset += count
    }
    if (fstatSync(fd).size !== bytes.length) throw new Error('changed')
    return bytes
  } catch {
    throw new Error(`pack file changed or unreadable: ${file.name}`)
  } finally {
    if (fd >= 0) closeSync(fd)
  }
}

function tryLstat(path: string) {
  try {
    return lstatSync(path)
  } catch {
    return undefined
  }
}

function readMarker(path: string) {
  const markerPath = join(path, markerName)
  const info = tryLstat(markerPath)
  if (!info || !info.isFile() || info.isSymbolicLink()) return undefined
  try {
    const content = readPackFile({ name: markerName, path: markerPath, size: info.size }, 64).toString('utf8')
    return { content, time: info.mtimeMs }
  } catch {
    return undefined
  }
}

function validSnapshot(path: string) {
  const info = tryLstat(path)
  if (!info || !info.isDirectory() || info.isSymbolicLink()) return false
  const marker = readMarker(path)
  return marker !== undefined && marker.content === formatVersion
}

function touchMarker(path: string) {
  try {
    const now = new Date()
    utimesSync(join(path, markerName), now, now)
  } catch {}
}

function pruneSnapshots(cacheRoot: string, current: string) {
  const snapshots: { path: string; time: number }[] = []
  let names: string[]
  try {
    names = readdirSync(cacheRoot)
  } catch {
    return
  }
  for (const name of names) {
    if (!snapshotName.test(name)) continue
    const path = join(cacheRoot, name)
    const info = tryLstat(path)
    if (!info || info.isSymbolicLink() || !info.isDirectory()) continue
    const marker = readMarker(path)
    if (!marker || !marker.content.startsWith(markerPrefix)) continue
    snapshots.push({ path, time: marker.time })
  }
  snapshots.sort((a, b) => b.time - a.time)
  const cutoff = Date.now() - maxSnapshotAge
  for (const snapshot of snapshots.slice(keepNewestSnapshots)) {
    if (snapshot.path === current || snapshot.time >= cutoff) continue
    try {
      rmSync(snapshot.path, { recursive: true, force: true })
    } catch {}
  }
}

export async function prepare(pack: string, cache: string): Promise<string> {
  if (!isAbsolute(pack) || !isAbsolute(cache)) throw new Error('prepare needs absolute pack and cache paths')
  if (insideDirectory(resolve(pack), resolve(cache))) throw new Error('the cache must not be the pack directory or inside it')
  if (insideDirectory(resolve(cache), resolve(pack))) throw new Error('the pack must not be the cache directory or inside it')
  const root = realpathSync.native(pack)
  if (!statSync(root).isDirectory()) throw new Error(`not a pack directory: ${pack}`)
  mkdirSync(cache, { recursive: true })
  const cacheRoot = realpathSync.native(cache)
  if (insideDirectory(root, cacheRoot)) throw new Error('the cache must not be the pack directory or inside it')
  if (insideDirectory(cacheRoot, root)) throw new Error('the pack must not be the cache directory or inside it')

  const wanted: { name: string; path: string; size: number }[] = []
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isFile()) continue
    const name = entry.name
    if (!isManifest(name) && !imageFile.test(name)) continue
    const path = join(root, name)
    if (realpathSync.native(path) !== path) continue
    const info = statSync(path)
    if (info.isFile()) wanted.push({ name, path, size: info.size })
  }
  wanted.sort((a, b) => {
    const fa = fold(a.name)
    const fb = fold(b.name)
    return fa < fb ? -1 : fa > fb ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0
  })

  const seen = new Set<string>()
  let imageCount = 0
  let total = 0
  for (const file of wanted) {
    const key = fold(file.name)
    if (seen.has(key)) throw new Error(`duplicate pack file name: ${file.name}`)
    seen.add(key)
    if (isManifest(file.name)) {
      if (file.size > maxManifestBytes) throw new Error('emojis.json exceeds 1 MiB')
    } else {
      imageCount += 1
      if (imageCount > maxImages) throw new Error('a pack can contain at most 512 images')
      if (file.size <= 0 || file.size > maxImageBytes) throw new Error(`image out of bounds: ${file.name}`)
    }
    total += file.size
    if (total > maxPackBytes) throw new Error('the pack exceeds 32 MiB')
  }

  const files: PackFile[] = []
  for (const file of wanted) {
    const bytes = readPackFile(file, isManifest(file.name) ? maxManifestBytes : maxImageBytes)
    files.push({ name: file.name, bytes, converted: undefined, shadowName: file.name, shadowBytes: bytes })
  }

  const hash = createHash('sha256')
  hash.update(formatVersion)
  for (const file of files) {
    hash.update(file.name)
    hash.update('\0')
    hash.update(String(file.bytes.length))
    hash.update('\0')
    hash.update(file.bytes)
  }
  const shadow = join(cacheRoot, hash.digest('hex'))
  if (tryLstat(shadow)) {
    if (!validSnapshot(shadow)) throw new Error(`cache entry is not a generated snapshot: ${shadow}`)
    touchMarker(shadow)
    pruneSnapshots(cacheRoot, shadow)
    return shadow
  }

  const images = files.filter(file => !isManifest(file.name))
  const owners = new Map<string, PackFile>()
  for (const file of images) owners.set(fold(file.name), file)
  const assigned = new Set<string>()
  let convertedAny = false
  let output = 0
  for (const file of images) {
    try {
      file.converted = await atlas(file.bytes)
    } catch {}
    if (file.converted) {
      convertedAny = true
      const candidate = file.name.slice(0, file.name.length - extname(file.name).length) + '.png'
      const key = fold(candidate)
      const owner = owners.get(key)
      if ((!owner || owner === file) && !assigned.has(key)) {
        file.shadowName = candidate
        file.shadowBytes = file.converted
        assigned.add(key)
        output += file.shadowBytes.length
        if (output > maxPackBytes) throw new Error('the prepared pack exceeds 32 MiB')
        continue
      }
    }
    file.shadowName = file.name
    file.shadowBytes = file.bytes
    assigned.add(fold(file.name))
    output += file.shadowBytes.length
    if (output > maxPackBytes) throw new Error('the prepared pack exceeds 32 MiB')
  }
  if (!convertedAny) return pack

  const renames = new Map<string, string>()
  for (const file of images) if (file.shadowName !== file.name) renames.set(fold(file.name), file.shadowName)
  const manifest = files.find(file => isManifest(file.name))
  const manifestBytes = manifest ? rewriteManifest(manifest.bytes, renames) ?? manifest.bytes : undefined
  if (manifestBytes) output += manifestBytes.length
  if (output > maxPackBytes) throw new Error('the prepared pack exceeds 32 MiB')

  const temp = mkdtempSync(join(cacheRoot, stagingPrefix))
  try {
    for (const file of images) writeFileSync(join(temp, file.shadowName), file.shadowBytes, { flag: 'wx' })
    if (manifest && manifestBytes) writeFileSync(join(temp, manifest.name), manifestBytes, { flag: 'wx' })
    writeFileSync(join(temp, markerName), formatVersion, { flag: 'wx' })
    try {
      renameSync(temp, shadow)
    } catch (error) {
      if (validSnapshot(shadow)) {
        touchMarker(shadow)
        rmSync(temp, { recursive: true, force: true })
        pruneSnapshots(cacheRoot, shadow)
        return shadow
      }
      throw error
    }
  } catch (error) {
    rmSync(temp, { recursive: true, force: true })
    throw error
  }
  pruneSnapshots(cacheRoot, shadow)
  return shadow
}

if (import.meta.main) {
  const [pack, cache, ...extra] = process.argv.slice(2)
  if (!pack || !cache || extra.length > 0) {
    console.error('usage: prepare <pack-dir> <cache-dir>')
    console.log('')
    process.exit(1)
  }
  try {
    const prepared = await prepare(pack, cache)
    const name = basename(prepared)
    console.log(prepared !== pack && snapshotName.test(name) ? name : '')
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    console.log('')
    process.exit(1)
  }
}
