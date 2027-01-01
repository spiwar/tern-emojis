import { expect, test } from 'bun:test'
import { Animation, Frame, Image } from 'imagescript'
import { atlas } from '../src/atlas'

const size = 224

function solid(width: number, height: number, r: number, g: number, b: number, a = 255): Image {
  const img = new Image(width, height)
  const bitmap = img.bitmap
  for (let i = 0; i < bitmap.length; i += 4) {
    bitmap[i] = r
    bitmap[i + 1] = g
    bitmap[i + 2] = b
    bitmap[i + 3] = a
  }
  return img
}

async function animate(frames: { image: Image; duration: number }[], format: 'gif' | 'apng' | 'webp' = 'gif'): Promise<Buffer> {
  const animation = new Animation(frames.map(f => new Frame(f.image, { duration: f.duration })))
  if (format === 'webp') return Buffer.from(await animation.encodeWebP({ optimize: false, threads: 1 }))
  return Buffer.from(format === 'apng' ? await animation.encodeAPNG() : await animation.encodeGIF())
}

function chunks(png: Buffer): { type: string; data: Buffer }[] {
  const result: { type: string; data: Buffer }[] = []
  let offset = 8
  while (offset + 12 <= png.length) {
    const length = png.readUInt32BE(offset)
    const type = png.toString('latin1', offset + 4, offset + 8)
    result.push({ type, data: png.subarray(offset + 8, offset + 8 + length) })
    offset += 12 + length
  }
  return result
}

function textChunk(png: Buffer): string | undefined {
  return chunks(png).find(c => c.type === 'tEXt')?.data.toString('latin1')
}

function px(decoded: Image, x: number, y: number): number[] {
  const i = (y * size + x) * 4
  return [decoded.bitmap[i], decoded.bitmap[i + 1], decoded.bitmap[i + 2], decoded.bitmap[i + 3]]
}

test('static png returns undefined', async () => {
  const png = Buffer.from(await solid(20, 20, 255, 0, 0).encodePNG())
  expect(await atlas(png)).toBeUndefined()
})

test('malformed and empty inputs return undefined', async () => {
  expect(await atlas(Buffer.from('not an image at all'))).toBeUndefined()
  expect(await atlas(Buffer.alloc(0))).toBeUndefined()
  expect(await atlas(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBeUndefined()
})

test('sources over the byte limit return undefined', async () => {
  const gif = await animate([
    { image: solid(20, 20, 255, 0, 0), duration: 500 },
    { image: solid(20, 20, 0, 0, 255), duration: 500 },
  ])
  expect(await atlas(gif)).toBeDefined()
  const padded = Buffer.concat([gif, Buffer.alloc(512 * 1024 + 1 - gif.length)])
  expect(await atlas(padded)).toBeUndefined()
})

test('two-frame animation produces 224x224 atlas with tEXt duration marker', async () => {
  const gif = await animate([
    { image: solid(20, 20, 255, 0, 0), duration: 500 },
    { image: solid(20, 20, 0, 0, 255), duration: 500 },
  ])
  const result = await atlas(gif)
  expect(result).toBeDefined()
  const png = result!
  expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  expect(png.readUInt32BE(16)).toBe(size)
  expect(png.readUInt32BE(20)).toBe(size)
  expect(png.toString('latin1', 12, 16)).toBe('IHDR')
  expect(png.toString('latin1', 37, 41)).toBe('tEXt')
  expect(textChunk(png)).toBe('te\0d1000')
})

test('duration bucket selection picks nearest threshold', async () => {
  const cases: [number, string][] = [
    [900, 'te\0d1000'],
    [1600, 'te\0d2000'],
    [2600, 'te\0d3000'],
    [3600, 'te\0d4000'],
    [5500, 'te\0d6000'],
    [7500, 'te\0d8000'],
  ]
  for (const [total, expected] of cases) {
    const half = total / 2
    const gif = await animate([
      { image: solid(10, 10, 255, 0, 0), duration: half },
      { image: solid(10, 10, 0, 255, 0), duration: half },
    ])
    const result = await atlas(gif)
    expect(result).toBeDefined()
    expect(textChunk(result!)).toBe(expected)
  }
})

test('alpha channel is preserved in atlas cells', async () => {
  const clear = new Image(20, 20)
  const red = solid(20, 20, 255, 0, 0)
  const gif = await animate([
    { image: clear, duration: 500 },
    { image: red, duration: 500 },
  ])
  const result = await atlas(gif)
  expect(result).toBeDefined()
  const decoded = await Image.decode(result!)
  expect(decoded.width).toBe(size)
  expect(decoded.height).toBe(size)
  expect(px(decoded, 14, 14)).toEqual([0, 0, 0, 0])
  expect(px(decoded, 14, 126)).toEqual([255, 0, 0, 255])
})

test('wide frames are contained with transparent top and bottom margins', async () => {
  const gif = await animate([
    { image: solid(56, 28, 0, 255, 0), duration: 500 },
    { image: solid(56, 28, 255, 0, 0), duration: 500 },
  ])
  const result = await atlas(gif)
  expect(result).toBeDefined()
  const decoded = await Image.decode(result!)
  expect(px(decoded, 14, 3)).toEqual([0, 0, 0, 0])
  expect(px(decoded, 14, 14)).toEqual([0, 255, 0, 255])
  expect(px(decoded, 14, 25)).toEqual([0, 0, 0, 0])
  expect(px(decoded, 14, 115)).toEqual([0, 0, 0, 0])
  expect(px(decoded, 14, 126)).toEqual([255, 0, 0, 255])
  expect(px(decoded, 14, 137)).toEqual([0, 0, 0, 0])
})

test('tall frames are contained with transparent left and right margins', async () => {
  const gif = await animate([
    { image: solid(28, 56, 0, 0, 255), duration: 500 },
    { image: solid(28, 56, 255, 255, 0), duration: 500 },
  ])
  const result = await atlas(gif)
  expect(result).toBeDefined()
  const decoded = await Image.decode(result!)
  expect(px(decoded, 3, 14)).toEqual([0, 0, 0, 0])
  expect(px(decoded, 14, 14)).toEqual([0, 0, 255, 255])
  expect(px(decoded, 25, 14)).toEqual([0, 0, 0, 0])
  expect(px(decoded, 3, 126)).toEqual([0, 0, 0, 0])
  expect(px(decoded, 14, 126)).toEqual([255, 255, 0, 255])
  expect(px(decoded, 25, 126)).toEqual([0, 0, 0, 0])
})

test('single-frame gif returns undefined', async () => {
  const gif = await animate([
    { image: solid(20, 20, 255, 0, 0), duration: 1000 },
  ])
  expect(await atlas(gif)).toBeUndefined()
})

test('zero-duration animation returns undefined', async () => {
  const gif = await animate([
    { image: solid(20, 20, 255, 0, 0), duration: 0 },
    { image: solid(20, 20, 0, 0, 255), duration: 0 },
  ])
  expect(await atlas(gif)).toBeUndefined()
})

test('disproportionate durations sample correctly via APNG', async () => {
  const apng = await animate([
    { image: solid(20, 20, 255, 0, 0), duration: 100 },
    { image: solid(20, 20, 0, 0, 255), duration: 900 },
  ], 'apng')
  const result = await atlas(apng)
  expect(result).toBeDefined()
  expect(textChunk(result!)).toBe('te\0d1000')
  const decoded = await Image.decode(result!)
  expect(px(decoded, 14, 14)).toEqual([255, 0, 0, 255])
  expect(px(decoded, 14, 42)).toEqual([0, 0, 255, 255])
  expect(px(decoded, 14, 126)).toEqual([0, 0, 255, 255])
  expect(px(decoded, 14, 210)).toEqual([0, 0, 255, 255])
})

test('animated webp produces a marked atlas with time-sampled cells', async () => {
  const webp = await animate([
    { image: solid(20, 20, 255, 0, 0), duration: 500 },
    { image: solid(20, 20, 0, 0, 255), duration: 500 },
  ], 'webp')
  const result = await atlas(webp)
  expect(result).toBeDefined()
  expect(textChunk(result!)).toBe('te\0d1000')
  const decoded = await Image.decode(result!)
  expect(px(decoded, 14, 14)).toEqual([255, 0, 0, 255])
  expect(px(decoded, 14, 126)).toEqual([0, 0, 255, 255])
})
