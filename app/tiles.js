import { pose, R, clamp } from './scenes.js'

// Only free exploration needs a network layer. Both products use the same
// Web Mercator tile grid. The default demo uses only the local data.
export function footprint(cam, x = 0, y = 0) {
  const { axes, eye } = pose(cam),
    vector = axes.slice(6).map((v, i) => v + x * axes[i] + y * axes[i + 3])
  const len = Math.hypot(...vector)
  const dir = vector.map((v) => v / len)
  const t = -eye.reduce((a, c, i) => a + c * dir[i], 0)
  const discriminant = t * t - cam[2] * (2 * R + cam[2])
  // A view of the sky refers to the ground below the camera.
  if (t <= 0) return { lon: Math.atan2(eye[0], eye[2]), lat: Math.asin(eye[1] / Math.hypot(...eye)), range: cam[2] }
  const range = t - Math.sqrt(Math.max(0, discriminant))
  const p = eye.map((x, i) => x + dir[i] * range)
  return { lon: Math.atan2(p[0], p[2]), lat: Math.asin(p[1] / Math.hypot(...p)), range }
}

// Choose a footprint in physical units. Round outward to whole tiles and
// keep the center stable across small pans. The parent water mask covers
// four image tiles at the highest zoom.
export function coverage(cam, sensor, budget = 6, aspect = 1.6) {
  const { lat, lon, range } = footprint(cam)
  const span = range * sensor
  if (Math.abs(lat) > 1.46 || range <= 0 || cam[2] > 3800 || span > 2600) return
  const perimeter = 2 * Math.PI * R * Math.cos(lat)
  // Long lenses and oblique views can expose the corners of a fixed
  // tile square. Measure the view in the map projection, unwrapping the
  // antimeridian relative to the optical axis.
  let radius = span / (2 * perimeter)
  const vertical = sensor / aspect
  const mercator = (a) => Math.asinh(Math.tan(a)) / (2 * Math.PI)
  for (const i of [-0.5, 0.5])
    for (const j of [-0.5, 0.5]) {
      const p = footprint(cam, i * sensor, j * vertical)
      const dx = (p.lon - lon) / (2 * Math.PI)
      const dy = mercator(p.lat) - mercator(lat)
      radius = Math.max(radius, Math.abs(dx - Math.round(dx)), Math.abs(dy))
    }
  // At the horizon, retain fine detail at the target. Distant terrain
  // there already covers many kilometers per pixel.
  radius = Math.min(radius, span / perimeter)
  const zoom = clamp(Math.floor(Math.log2((budget + 0.55) / (2 * radius))), 5, 14)
  const tiles = 2 ** zoom
  const u = tiles * (lon / (2 * Math.PI) + 0.5)
  const v = tiles * (0.5 - mercator(lat))
  const size = clamp(Math.ceil(2 * radius * tiles + 1.45), 4, budget + 2)
  const x = Math.round(u - size / 2),
    y = clamp(Math.round(v - size / 2), 0, tiles - size)
  return { x, y, tiles, zoom, size, key: [x, y, zoom, size].join('/') }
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
    const load = () => fetch(url, { signal, referrerPolicy: 'no-referrer', credentials: 'omit' })
    let r
    try {
      r = await load()
    } catch (error) {
      if (signal.aborted) throw error
      // One transient network reset would otherwise discard an entire view.
      await new Promise((resolve) => setTimeout(resolve, 360))
      r = await load()
    }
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
