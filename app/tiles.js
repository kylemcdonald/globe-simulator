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

// Choose a footprint in physical units. Round outward to whole tiles and
// keep the center stable across small pans. The parent water mask covers
// four image tiles at the highest zoom.
export function coverage(cam, sensor, size = 6) {
  const { lat, lon, range } = footprint(cam)
  const span = range * sensor
  if (Math.abs(lat) > 1.46 || range <= 0 || cam[2] > 3800 || span > 2600) return
  const perimeter = 2 * Math.PI * R * Math.cos(lat)
  const zoom = clamp(Math.floor(Math.log2((1.08 * size * perimeter) / span)), 5, 14)
  const tiles = 2 ** zoom
  const u = tiles * (lon / (2 * Math.PI) + 0.5)
  const v = tiles * (0.5 - Math.asinh(Math.tan(lat)) / (2 * Math.PI))
  const x = Math.round(u) - size / 2,
    y = clamp(Math.round(v) - size / 2, 0, tiles - size)
  return { x, y, tiles, zoom, size, key: [x, y, zoom].join('/') }
}

export async function mosaic({ x, y, tiles, zoom, size }, signal) {
  const width = 256 * size
  function surface() {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
    ctx.canvas.width = ctx.canvas.height = width
    return ctx
  }
  const rgb = surface(),
    water = surface()
  const read = async (url) => {
    const r = await fetch(url, { signal, referrerPolicy: 'no-referrer', credentials: 'omit' })
    if (!r.ok) throw Error('Tile unavailable')
    return createImageBitmap(await r.blob())
  }
  const masks = new Map()
  const maskZoom = Math.min(13, zoom)
  const factor = 2 ** (zoom - maskZoom)
  const source = 256 / factor
  let cursor = 0
  async function worker() {
    while (cursor < size * size) {
      const k = cursor++,
        i = k % size,
        j = Math.floor(k / size)
      const a = (x + i + tiles) % tiles,
        b = y + j
      const key = [maskZoom, Math.floor(a / factor), Math.floor(b / factor)].join('/')
      if (!masks.has(key))
        masks.set(
          key,
          read(
            'https://storage.googleapis.com/global-surface-water/tiles2021/occurrence/' + key + '.png',
          ),
        )
      const [image, mask] = await Promise.all([
        read(
          'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/' +
            [zoom, b, a].join('/') +
            '.jpg',
        ),
        masks.get(key),
      ])
      rgb.drawImage(image, i * 256, j * 256)
      image.close()
      water.drawImage(
        mask,
        (a % factor) * source,
        (b % factor) * source,
        source,
        source,
        i * 256,
        j * 256,
        256,
        256,
      )
    }
  }
  try {
    await Promise.all(Array.from({ length: 4 }, worker))
  } finally {
    for (const pending of masks.values())
      pending.then(
        (bmp) => bmp.close(),
        () => {},
      )
  }
  const pixels = rgb.getImageData(0, 0, width, width)
  const mask = water.getImageData(0, 0, width, width).data
  for (let i = 3; i < mask.length; i += 4) {
    if (pixels.data[i] === 0) continue
    pixels.data[i] = 255 - Math.round(240 * clamp((mask[i] - 34) / 136, 0, 1))
  }
  return pixels
}
