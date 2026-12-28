// Satellite scans as textures. Each belongs to one hour of weather. The overview of the whole
// disk loads first. Tiles follow for the area in view, and the maps are drawn again with them.
const ROOT = 'sky/'
// Hour of the weather, and the folder that scripts/satellite/sky.py wrote for it.
const SCANS = {
  '2025-03-10T20': '20250310',
  '2025-02-01T15': '617674',
  '2024-12-28T19': '421839',
  '2025-04-11T21': '1000000',
  '2025-01-01T13': '420661',
  '2024-12-18T18': '394498',
  '2024-12-18T15': '394484',
  '2024-11-05T10': '145182',
  '2025-03-10T08': '769023',
}
// Photographs with a scan of their own, at the minute of the picture.
const OWN = { 742575: '742575' }
const WIDE = 4, NEAR = 8 // Slots per side. A tile always returns to the same slot.

export const unpack = `
uniform sampler2D blank;
uniform ivec2 corner[4];
out vec4 frag;
void main(){
  ivec2 p=ivec2(gl_FragCoord.xy);
  frag=vec4(texelFetch(blank,p+corner[0],0).r,texelFetch(blank,p+corner[1],0).r,
    texelFetch(blank,p+corner[2],0).r,texelFetch(blank,p+corner[3],0).r);
}`

export function createSky(gl, { unit, target, use, triangle, small }) {
  const array = gl.TEXTURE_2D_ARRAY
  const scans = new Map()
  const wideCells = new Float32Array(3 * WIDE * WIDE),
    nearCells = new Float32Array(3 * NEAR * NEAR)
  const sky = { maps: {}, wake: () => {}, current: undefined, picture: false }
  const jobs = new Set()
  const failed = new Set()

  function texture(format, size, layers, mip) {
    const tex = gl.createTexture()
    unit()
    gl.bindTexture(array, tex)
    gl.texStorage3D(array, mip ? Math.floor(Math.log2(size)) + 1 : 1, format, size, size, layers)
    gl.texParameteri(array, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(array, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texParameteri(array, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(array, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR)
    gl.bindTexture(array, null)
    return { tex, target: array }
  }
  async function image(path, resizeWidth) {
    const res = await fetch(ROOT + path)
    if (!res.ok) throw Error('Could not load ' + path)
    const opts = { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }
    if (resizeWidth) Object.assign(opts, { resizeWidth, resizeHeight: resizeWidth })
    return createImageBitmap(await res.blob(), opts)
  }
  // The files are gray. Several planes side by side become the channels of one texture.
  function write(bitmap, map, size, outputs) {
    const tex = gl.createTexture()
    unit()
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, bitmap)
    bitmap.close()
    const loc = use('unpack')
    unit()
    for (const { layer, corners = Array(8).fill(0), mask = [true, true, true, true] } of outputs) {
      gl.uniform2iv(loc.corner, corners)
      gl.colorMask(...mask)
      target(size, [[map, layer]])
      triangle()
    }
    gl.colorMask(true, true, true, true)
    gl.bindTexture(gl.TEXTURE_2D, null)
    gl.deleteTexture(tex)
  }
  function track(promise) {
    const job = promise.catch((e) => console.warn(e.message)).finally(() => {
      jobs.delete(job)
      sky.wake()
    })
    jobs.add(job)
    return job
  }

  function open(hour, id) {
    const key = OWN[id] ?? SCANS[new Date(hour * 3600000).toISOString().slice(0, 13)]
    if (!key) return
    if (scans.has(key)) return scans.get(key)
    const scan = { key, folder: key + '/' }
    scans.set(key, scan)
    scan.pending = track(
      (async () => {
        const res = await fetch(ROOT + scan.folder + 'info.json')
        if (!res.ok) throw Error('No satellite scan for this hour. The forecast draws the clouds.')
        const info = await res.json()
        const size = small ? Math.min(info.size, 1356) : info.size
        const map = texture(gl.RGBA8, size, 3, true)
        await Promise.all(
          Array.from({ length: 9 }, async (_, k) => {
            const bitmap = await image(scan.folder + `disk-${k}.webp`, size < info.size && size)
            write(bitmap, map, size, [{ layer: k >> 2, mask: [0, 1, 2, 3].map((c) => c === k % 4 || k === 8) }])
          }),
        )
        unit()
        gl.bindTexture(array, map.tex)
        gl.generateMipmap(array)
        gl.bindTexture(array, null)
        const a = (info.lon * Math.PI) / 180
        Object.assign(scan, { info, map, axis: [Math.cos(a), Math.sin(a)], wide: new Set(info.planes), near: new Set(info.tiles) })
      })(),
    )
    return scan
  }
  function activate(scan) {
    if (sky.current === scan) return
    sky.current = scan
    if (!sky.maps.skyWide) {
      sky.maps.skyWide = texture(gl.RGBA8, 686, 2 * WIDE * WIDE)
      sky.maps.skyNear = texture(gl.RG8, 686, NEAR * NEAR)
    }
    sky.maps.skyDisk = scan.map
    wideCells.fill(0)
    nearCells.fill(0)
  }
  // Select the scan of an hour once its overview is there. Returns what it is drawn from, so
  // that the maps of the previous one can be told apart.
  sky.select = (hour, id) => {
    const scan = open(hour, id)
    if (scan?.map) activate(scan)
    else sky.current = undefined
    return sky.current?.key
  }
  sky.ready = (hour, id) => Promise.resolve(open(hour, id)?.pending)

  function project(n, [c, s]) {
    const g = n[2] * c + n[0] * s, e = n[0] * c - n[2] * s
    const a = 1 / Math.sqrt(1 - 0.00669438 * n[1] * n[1])
    const x = 6.61073288 - g * a, y = e * a, z = 0.99330562 * n[1] * a
    return [0.5 + Math.atan2(y, Math.hypot(x, z)) / 0.303744, 0.5 - Math.atan2(z, x) / 0.303744, g]
  }
  // Tiles below some directions from the center of the Earth. They are requested if missing.
  sky.request = (directions, texel) => {
    const scan = sky.current
    if (!scan) return []
    const wanted = new Map()
    for (const n of directions) {
      const [u, v, g] = project(n, scan.axis)
      if (g < 0.18) continue
      const add = (count, side, kind) => {
        // Include the neighbor when a sample lies close to the edge of a tile.
        for (const i of new Set([u * count - 0.04, u * count + 0.04].map(Math.floor)))
          for (const j of new Set([v * count - 0.04, v * count + 0.04].map(Math.floor))) {
            const id = i + '-' + j
            if (scan[kind].has(id)) wanted.set(kind + id, { i, j, kind, side, scan, slot: side * (((j % side) + side) % side) + (((i % side) + side) % side) })
          }
      }
      if (texel < 2.5) add(8, WIDE, 'wide')
      if (texel < (small ? 0.5 : 1)) add(32, NEAR, 'near')
    }
    const missing = []
    for (const [key, job] of wanted) {
      if (has(job)) continue
      const name = scan.key + key + (sky.picture ? 'p' : '')
      if (failed.has(name)) continue
      missing.push(job)
      if (loading.has(name)) continue
      loading.add(name)
      track(load(job, name))
    }
    return missing
  }
  const loading = new Set()
  const cellsOf = (kind) => (kind === 'wide' ? wideCells : nearCells)
  const pictured = new Set()
  function has({ i, j, kind, slot, scan }) {
    const cells = cellsOf(kind)
    return scan === sky.current && cells[3 * slot] === i && cells[3 * slot + 1] === j && cells[3 * slot + 2] > 0 && (kind === 'wide' || !sky.picture || pictured.has(scan.key + i + '-' + j))
  }
  sky.missing = (tiles) => tiles.filter((t) => t.scan === sky.current && !has(t) && !failed.has(t.scan.key + t.kind + t.i + '-' + t.j + (sky.picture ? 'p' : ''))).length
  async function load(job, name) {
    const { i, j, kind, slot, scan } = job
    try {
      const files = kind === 'wide' ? ['planes'] : sky.picture ? ['tile', 'seen'] : ['tile']
      const bitmaps = await Promise.all(files.map((f) => image(scan.folder + `${f}-${i}-${j}.webp`)))
      if (sky.current !== scan) return bitmaps.forEach((b) => b.close())
      if (kind === 'wide') {
        const at = (r) => [0, 1, 2, 3].flatMap((c) => [686 * c, 686 * r])
        write(bitmaps[0], sky.maps.skyWide, 686, [0, 1].map((r) => ({ layer: 2 * slot + r, corners: at(r) })))
      } else {
        bitmaps.forEach((b, k) => write(b, sky.maps.skyNear, 686, [{ layer: slot, mask: [k === 0, k === 1, false, false] }]))
        if (sky.picture) pictured.add(scan.key + i + '-' + j)
      }
      cellsOf(kind).set([i, j, 1], 3 * slot)
    } catch (e) {
      failed.add(name)
      throw e
    } finally {
      loading.delete(name)
    }
  }
  sky.uniforms = (loc, detail) => {
    const scan = sky.current
    if (loc.sky) gl.uniform4f(loc.sky, ...(scan ? scan.axis : [1, 0]), scan ? 1 : 0, detail)
    if (loc.wideCells) gl.uniform3fv(loc.wideCells, wideCells)
    if (loc.nearCells) gl.uniform3fv(loc.nearCells, nearCells)
  }
  // Resolves when nothing is on its way.
  sky.settled = async () => {
    while (jobs.size) await Promise.all(jobs)
  }
  sky.busy = () => jobs.size > 0
  return sky
}
