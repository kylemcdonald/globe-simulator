import { source, detailField } from '../cloud-lab/detail.js'

const vertex = `#version 300 es
void main(){
  vec2 pos=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
  gl_Position=vec4(pos*2.-1.,0.,1.);
}`
export const D = Math.PI / 180,
  R = 6371
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const { sin, cos, atan2, hypot } = Math
export function basis(lon, lat) {
  const a = lon * D,
    b = lat * D
  return [
    [-sin(a), cos(a), 0],
    [-sin(b) * cos(a), -sin(b) * sin(a), cos(b)],
    [cos(b) * cos(a), cos(b) * sin(a), sin(b)],
  ]
}
export function project(lon, lat) {
  const c = cos(lat * D),
    s = sin(lat * D),
    e = (lon + 137) * D
  const g = cos(e) * c,
    a = 1 / Math.sqrt(1 - 0.00669438 * s * s)
  const x = 6.61073288 - g * a,
    y = c * sin(e) * a,
    z = 0.99330562 * s * a
  return { u: 0.5 + atan2(y, hypot(x, z)) / 0.303744, v: 0.5 - atan2(z, x) / 0.303744, g }
}
const path = (name) => new URL('./maps/' + name, import.meta.url)
async function data(name, side, signal, height = side) {
  const r = await fetch(path(name + '.bin.gz'), { signal })
  if (!r.ok) throw Error('Missing data for ' + name)
  const stream = r.body.pipeThrough(new DecompressionStream('gzip'))
  const a = new Uint8Array(await new Response(stream).arrayBuffer())
  if (a.length !== side * height * 4) throw Error('Unexpected length for ' + name)
  for (let y = 0; y < height; y++) {
    const end = (y + 1) * side * 4
    for (let i = y * side * 4 + 4; i < end; i++) a[i] += a[i - 4]
  }
  return a
}

export async function engine(canvas, refresh, stage) {
  const gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: true,
  })
  if (!gl) throw Error('Enable WebGL 2 to explore the globe.')
  const info = await fetch(path('info.json'))
  if (!info.ok) throw Error('Run the satellite disk preparation step to build the weather maps.')
  const settings = await info.json()
  const program = gl.createProgram()
  function attach(type, code) {
    const sh = gl.createShader(type)
    gl.shaderSource(sh, code)
    gl.compileShader(sh)
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS))
      throw Error(gl.getShaderInfoLog(sh) || 'WebGL could not compile the cloud renderer.')
    gl.attachShader(program, sh)
  }
  attach(gl.VERTEX_SHADER, vertex)
  attach(gl.FRAGMENT_SHADER, await source(new URL('globe.frag', import.meta.url)))
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program))
  gl.useProgram(program)
  const loc = (name) => gl.getUniformLocation(program, name)
  const t = gl.TEXTURE_2D,
    arr = gl.TEXTURE_2D_ARRAY
  function texture(name, unit, target = t, mips = true, repeat = false) {
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(target, gl.createTexture())
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR)
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(target, gl.TEXTURE_WRAP_S, repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE)
    gl.texParameteri(target, gl.TEXTURE_WRAP_T, target === gl.TEXTURE_3D ? gl.REPEAT : gl.CLAMP_TO_EDGE)
    gl.uniform1i(loc(name), unit)
  }
  let done = 0
  function completed() {
    stage(++done)
  }
  async function base(name, unit, side, height = side) {
    const a = await data(name, side, undefined, height)
    texture(name, unit, t, true, name === 'world')
    gl.texImage2D(t, 0, gl.RGBA8, side, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, a)
    gl.generateMipmap(t)
    completed()
    return name === 'world' ? a : null
  }
  const small = gl.getParameter(gl.MAX_TEXTURE_SIZE) < 8192 || matchMedia('(max-width: 760px)').matches
  async function surface(name, unit, file) {
    const r = await fetch(new URL('../assets/' + file, import.meta.url))
    const opts = { colorSpaceConversion: 'none' }
    if (small) {
      opts.resizeWidth = 2048
      opts.resizeHeight = 1024
    }
    const img = await createImageBitmap(await r.blob(), opts)
    texture(name, unit, t, true, true)
    // Only the red component of the coast mask is ever sampled.
    if (name === 'water') gl.texImage2D(t, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, img)
    else gl.texImage2D(t, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img)
    gl.generateMipmap(t)
    img.close()
    completed()
  }
  stage(0)
  const [world] = await Promise.all([
    base('world', 0, 4096, 2048),
    base('disk', 1, 2712),
    base('thermal', 2, 2712),
    surface('earth', 3, 'earth.jpg'),
    surface('water', 4, 'water.png'),
    surface('relief', 5, 'relief.jpg'),
    detailField(gl, program, 6).then(completed),
  ])
  const bytes = new Uint8Array(64 ** 3)
  let state = 56894327
  for (let i = 0; i < bytes.length; i++) {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    bytes[i] = state >>> 24
  }
  texture('grain', 7, gl.TEXTURE_3D, false, true)
  gl.texImage3D(gl.TEXTURE_3D, 0, gl.R8, 64, 64, 64, 0, gl.RED, gl.UNSIGNED_BYTE, bytes)
  const side = settings.tile + 2 * settings.gutter
  texture('tiles', 8, arr, false)
  // The 2 km layer fields travel with the 8 × 8 level. They reuse its
  // residency, gutters and fade weights in the final sixteen slices.
  gl.texStorage3D(arr, 1, gl.RGBA8, side, side, 64)
  const [longitude, decl] = settings.sun
  const sun = [cos(longitude) * cos(decl), sin(longitude) * cos(decl), sin(decl)]
  gl.uniform3fv(loc('sun'), sun)
  const uniforms = Object.fromEntries(
    [
      'mode',
      'axes',
      'pixel',
      'size',
      'generation',
      'slots[0]',
      'shift',
      'offsetKm',
      'lag',
      'isolate',
      'registration',
    ].map((x) => [x, loc(x)]),
  )
  if (gl.getError()) throw Error('Could not allocate weather textures.')
  const slots = Array(32).fill(null)
  const meta = new Float32Array(32 * 3)
  const requests = new Map(),
    failed = new Map()
  let wanted = new Map()
  let last = ''
  function pump() {
    for (const [key, job] of wanted) {
      if (requests.size >= 4) break
      if (
        slots[job.slot]?.key === key ||
        requests.has(key) ||
        (failed.get(key) || 0) > performance.now()
      )
        continue
      const ctrl = new AbortController()
      requests.set(key, ctrl)
      const load = (name) => data(name, side, ctrl.signal)
      const batch = [load(key)]
      if (job.slot < 16) {
        batch.push(load(`layers-${job.x}-${job.y}`), load(`profile-${job.x}-${job.y}`))
      }
      Promise.all(batch)
        .then(([a, layers, profile]) => {
          if (!wanted.has(key)) return
          gl.activeTexture(gl.TEXTURE8)
          // The 2 km maps share a slot and one fade time. Never expose a
          // height or flow tile from a previous occupant of this slot.
          const send = (base, bytes) =>
            gl.texSubImage3D(
              arr,
              0,
              0,
              0,
              job.slot + base,
              side,
              side,
              1,
              gl.RGBA,
              gl.UNSIGNED_BYTE,
              bytes,
            )
          send(0, a)
          if (layers) {
            send(32, layers)
            send(48, profile)
          }
          slots[job.slot] = { ...job, key, time: performance.now() }
          failed.delete(key)
        })
        .catch((e) => {
          if (!ctrl.signal.aborted) {
            failed.set(key, performance.now() + 15000)
            console.warn('Using overview for ' + key, e)
            setTimeout(() => {
              if (wanted.has(key)) {
                pump()
                refresh()
              }
            }, 15010)
          }
        })
        .finally(() => {
          requests.delete(key)
          pump()
          refresh()
        })
    }
  }
  function update(p, pixel) {
    const tasks = []
    if (p.g > 0.14)
      for (const count of [32, 8]) {
        if (pixel > (count === 32 ? 1.5 : 4.7)) continue
        const u = p.u * count,
          v = p.v * count
        const extent = (Math.hypot(canvas.width, canvas.height) * pixel * 0.56 * count) / 10870
        const radius = clamp(extent + 0.23, 0.23, 1.48)
        for (let y = Math.floor(v - radius); y <= Math.floor(v + radius); y++)
          for (let x = Math.floor(u - radius); x <= Math.floor(u + radius); x++) {
            if (x < 0 || y < 0 || x >= count || y >= count) continue
            const slot = (count === 8 ? 0 : 16) + 4 * (y % 4) + (x % 4)
            const rank = Math.hypot(0.5 + x - u, 0.5 + y - v) + (count === 32 && pixel > 0.55 ? 0.5 : 0)
            tasks.push({ slot, x, y, key: [count, x, y].join('-'), rank })
          }
      }
    tasks.sort((a, b) => a.rank - b.rank)
    const signature = tasks.map((j) => j.key).join('/')
    if (signature === last) return
    last = signature
    wanted = new Map(tasks.map((job) => [job.key, job]))
    for (const [k, c] of requests) if (!wanted.has(k)) c.abort()
    pump()
  }
  function draw({
    lon,
    lat,
    span,
    mode,
    detail,
    seed,
    east = 0,
    north = 0,
    lag = 0,
    isolate = 0,
    registration = [0, 0, 0, 0],
  }) {
    const p = project(lon, lat)
    const axes = basis(lon, lat)
    const px = span / canvas.height
    const now = performance.now()
    update(p, px)
    let fading = false
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i]
      if (!s) continue
      const alpha = clamp((now - s.time) / 250, 0, 1)
      if (alpha < 1) fading = true
      meta.set([s.x, s.y, alpha], i * 3)
    }
    if (fading) refresh()
    gl.uniform3fv(uniforms['slots[0]'], meta)
    gl.uniformMatrix3fv(uniforms.axes, false, axes.flat())
    gl.uniform2f(uniforms.offsetKm, east, north)
    gl.uniform1f(uniforms.pixel, px)
    gl.uniform2f(uniforms.size, canvas.width, canvas.height)
    gl.uniform1f(uniforms.generation, detail)
    gl.uniform2f(uniforms.shift, seed * 13.4, seed * 3.7)
    gl.uniform1i(uniforms.mode, mode)
    gl.uniform4fv(uniforms.registration, registration)
    gl.uniform1i(uniforms.isolate, isolate)
    gl.uniform1f(uniforms.lag, clamp(lag / 600, 0, 1))
    gl.viewport(0, 0, canvas.width, canvas.height)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    const w = clamp(Math.floor(((lon + 180) / 360) * 4096), 0, 4095)
    const h = clamp(Math.floor(((90 - lat) / 180) * 2048), 0, 2047)
    const coverage = world[(h * 4096 + w) * 4 + 3] / 255
    return {
      g: p.g,
      mu: dot(sun, axes[2]),
      coverage,
      px,
      busy: requests.size > 0,
      missing: [...wanted.keys()].some((k) => failed.has(k)),
    }
  }
  return { draw }
}
