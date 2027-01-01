import { crc32 } from 'node:zlib'
import { Animation, Image, ImageType, type ImageInfo } from 'imagescript'

const buckets = [1000, 2000, 3000, 4000, 6000, 8000]
const cell = 28
const grid = 8
const size = cell * grid
const maxPixels = 4096 * 4096
const maxFrames = 1024
const maxBytes = 512 * 1024
const ihdrEnd = 33

export async function atlas(bytes: Buffer): Promise<Buffer | undefined> {
  if (bytes.length < 8 || bytes.length > maxBytes) return undefined

  let info: ImageInfo | null
  try {
    info = ImageType.info(bytes)
  } catch {
    return undefined
  }
  if (!info) return undefined
  if (info.frameCount < 2 || info.frameCount > maxFrames) return undefined

  let animation: Animation
  try {
    animation = await Animation.decode(bytes, { maxPixels, threads: 1 })
  } catch {
    return undefined
  }

  const frames = animation.frames
  if (frames.length < 2) return undefined

  let total = 0
  const starts: number[] = []
  for (const frame of frames) {
    starts.push(total)
    total += frame.duration
  }
  if (total <= 0) return undefined

  let bucket = buckets[0]
  for (const b of buckets) if (Math.abs(total - b) < Math.abs(total - bucket)) bucket = b

  const sheet = new Image(size, size)
  const count = grid * grid
  let cursor = 0

  for (let i = 0; i < count; i++) {
    const t = (i * total) / count
    while (cursor + 1 < starts.length && starts[cursor + 1] <= t) cursor++

    const tile = frames[cursor].image
    if (Math.max(tile.width, tile.height) !== cell) {
      const scale = cell / Math.max(tile.width, tile.height)
      tile.resize(
        Math.max(1, Math.round(tile.width * scale)),
        Math.max(1, Math.round(tile.height * scale)),
      )
    }

    const x = (i % grid) * cell + ((cell - tile.width) >> 1)
    const y = Math.floor(i / grid) * cell + ((cell - tile.height) >> 1)
    sheet.composite(tile, { x, y })
  }

  const png = Buffer.from(await sheet.encodePNG())
  if (png.length <= ihdrEnd) return undefined

  const digits = String(bucket).padStart(4, '0')
  const data = Buffer.from(`te\0d${digits}`, 'latin1')
  const chunk = Buffer.alloc(12 + data.length)
  chunk.writeUInt32BE(data.length, 0)
  chunk.write('tEXt', 4, 'latin1')
  data.copy(chunk, 8)
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + data.length)), 8 + data.length)

  const result = Buffer.concat([png.subarray(0, ihdrEnd), chunk, png.subarray(ihdrEnd)])
  if (result.length > maxBytes) return undefined
  return result
}
