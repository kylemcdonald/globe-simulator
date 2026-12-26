import { pose, R, clamp } from './scenes.js'

// Only free exploration needs a network layer. Both products use the same
// Web Mercator tile grid. The default demo uses only the local data.
export function footprint(cam) {
  const { axes, eye } = pose(cam),
    dir = axes.slice(6)
  const t = -eye.reduce((a, c, i) => a + c * dir[i], 0)
  const discriminant = t * t - cam[2] * (2 * R + cam[2])
  const range = t - Math.sqrt(Math.max(0, discriminant))
  const p = eye.map((x, i) => x + dir[i] * range)
  return { lon: Math.atan2(p[0], p[2]), lat: Math.asin(p[1] / Math.hypot(...p)), range }
}

export function coverage(cam, sensor) {
  const { lat, lon, range } = footprint(cam)
  if (Math.abs(lat) > 1.46 || cam[2] > 3150 || range * sensor > 1950) return
  const zoom = clamp(
    Math.round(Math.log2((2.95 * 2 * Math.PI * R * Math.cos(lat)) / (range * sensor))),
    5,
    12,
  )
  const tiles = 2 ** zoom
  const u = tiles * (lon / (2 * Math.PI) + 0.5)
  const v = tiles * (0.5 - Math.asinh(Math.tan(lat)) / (2 * Math.PI))
  const x = Math.round(u) - 2,
    y = clamp(Math.round(v) - 2, 0, tiles - 4)
  return { x, y, tiles, zoom, key: [x, y, zoom].join('/') }
}

export async function mosaic({ x, y, tiles, zoom }, signal) {
  const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
  ctx.canvas.width = ctx.canvas.height = 1024
  const water = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
  water.canvas.width = water.canvas.height = 1024
  const paint = async (url, context, i, j) => {
    const r = await fetch(url, { signal, referrerPolicy: 'no-referrer', credentials: 'omit' })
    if (!r.ok) throw Error('Tile unavailable')
    const bmp = await createImageBitmap(await r.blob())
    context.drawImage(bmp, i * 256, j * 256)
    bmp.close()
  }
  let cursor = 0
  async function worker() {
    while (cursor < 16) {
      const k = cursor++,
        i = k % 4,
        j = Math.floor(k / 4)
      const a = (x + i + tiles) % tiles,
        b = y + j
      await Promise.all([
        paint(
          'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/' +
            zoom +
            '/' +
            b +
            '/' +
            a +
            '.jpg',
          ctx,
          i,
          j,
        ),
        paint(
          'https://storage.googleapis.com/global-surface-water/tiles2021/occurrence/' +
            zoom +
            '/' +
            a +
            '/' +
            b +
            '.png',
          water,
          i,
          j,
        ),
      ])
    }
  }
  await Promise.all(Array.from({ length: 3 }, worker))
  const pixels = ctx.getImageData(0, 0, 1024, 1024)
  const mask = water.getImageData(0, 0, 1024, 1024).data
  for (let i = 3; i < mask.length; i += 4) {
    if (pixels.data[i] === 0) continue
    pixels.data[i] = 255 - Math.round(240 * clamp((mask[i] - 34) / 136, 0, 1))
  }
  return pixels
}
