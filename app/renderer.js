import { pose, unit, clamp } from './scenes.js'
import { coverage, mosaic, footprint } from './tiles.js'

const vertex = `#version 300 es
void main(){
  vec2 p=vec2(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.);
  gl_Position=vec4(p,0.,1.);
}`

async function get(path) {
  const res = await fetch(path)
  if (!res.ok) throw Error('Could not load ' + path)
  return res
}

export async function createRenderer(canvas, progress = () => {}) {
  const gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: false,
    powerPreference: 'high-performance',
  })
  if (!gl) throw Error('WebGL 2 is unavailable. Enable graphics acceleration in your browser.')
  const program = gl.createProgram()
  const textures = new Map(),
    maps = {}
  const ready = []
  const lowMemory = matchMedia('(pointer: coarse)').matches || navigator.deviceMemory <= 4
  const max = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), lowMemory ? 4096 : 8192)
  const slots = ['landMap', 'oceans', 'normals', 'deck', 'tile', 'field', 'turbulence']
  function shader(kind, src) {
    const s = gl.createShader(kind)
    gl.shaderSource(s, src)
    gl.compileShader(s)
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(s))
    gl.attachShader(program, s)
  }
  const image = async (path) =>
    createImageBitmap(await (await get(path)).blob(), {
      premultiplyAlpha: 'none',
      colorSpaceConversion: 'none',
    })
  function setup(target, texture, wrap, mip) {
    gl.bindTexture(target, texture)
    gl.texParameteri(target, gl.TEXTURE_WRAP_S, wrap ? gl.REPEAT : gl.CLAMP_TO_EDGE)
    gl.texParameteri(target, gl.TEXTURE_WRAP_T, target === gl.TEXTURE_3D ? gl.REPEAT : gl.CLAMP_TO_EDGE)
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR)
  }
  async function upload(path, mono = false, wrap = false) {
    // Request a smaller decode up front on tablets and phones to avoid
    // allocating three full-size planetary bitmaps alongside GPU textures.
    let bitmap =
      wrap && max < 8192
        ? await createImageBitmap(await (await get(path)).blob(), {
            premultiplyAlpha: 'none',
            colorSpaceConversion: 'none',
            resizeWidth: max,
            resizeHeight: max / 2,
          })
        : await image(path)
    if (bitmap.width > max) {
      const next = await createImageBitmap(bitmap, {
        resizeWidth: max,
        resizeHeight: Math.round((bitmap.height * max) / bitmap.width),
        premultiplyAlpha: 'none',
      })
      bitmap.close()
      bitmap = next
    }
    const tex = gl.createTexture()
    setup(gl.TEXTURE_2D, tex, wrap, true)
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      mono ? gl.R8 : gl.RGBA8,
      mono ? gl.RED : gl.RGBA,
      gl.UNSIGNED_BYTE,
      bitmap,
    )
    gl.generateMipmap(gl.TEXTURE_2D)
    bitmap.close()
    return tex
  }
  async function volume() {
    const b = await image('assets/noise.png?v=2')
    const c = document.createElement('canvas')
    c.width = 1024
    c.height = 2048
    const ctx = c.getContext('2d')
    ctx.drawImage(b, 0, 0)
    b.close()
    const { data } = ctx.getImageData(0, 0, 1024, 2048)
    const vol = new Uint8Array(128 ** 3 * 4)
    for (let z = 0; z < 128; z++)
      for (let y = 0; y < 128; y++)
        for (let x = 0; x < 128; x++) {
          const index = ((z >> 3) * 128 * 1024 + y * 1024 + (z & 7) * 128 + x) * 4
          const dest = ((z * 128 + y) * 128 + x) * 4
          for (let channel = 0; channel < 4; channel++) vol[dest + channel] = data[index + channel]
        }
    const tex = gl.createTexture()
    setup(gl.TEXTURE_3D, tex, true, true)
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, 128, 128, 128, 0, gl.RGBA, gl.UNSIGNED_BYTE, vol)
    gl.generateMipmap(gl.TEXTURE_3D)
    return tex
  }
  function asset(name, promise) {
    ready.push(
      promise.then((tex) => {
        maps[name] = tex
        progress(name)
      }),
    )
  }
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
  const regions = get('assets/regions.json').then((r) => r.json())
  asset('landMap', upload('assets/earth.jpg', false, true))
  asset('oceans', upload('assets/water.png', true, true))
  asset('deck', upload('assets/clouds.jpg', true, true))
  asset('normals', upload('assets/relief.jpg', false, true))
  asset('turbulence', volume())
  shader(gl.VERTEX_SHADER, vertex)
  shader(gl.FRAGMENT_SHADER, await (await get('planet.frag')).text())
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program))
  gl.useProgram(program)
  const loc = {}
  for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i++) {
    const { name } = gl.getActiveUniform(program, i)
    loc[name] = gl.getUniformLocation(program, name)
  }
  slots.forEach((name, i) => gl.uniform1i(loc[name], i))
  const bounds = await regions
  await Promise.all(ready)
  const error = gl.getError()
  if (error) throw Error('Texture initialization failed (' + error + ')')

  // Regional maps are loaded only as needed. Limit GPU residency on smaller devices.
  function cached(path) {
    if (!textures.has(path)) {
      const record = { pending: upload(path).then((tex) => (record.tex = tex)) }
      textures.set(path, record)
    }
    const record = textures.get(path)
    textures.delete(path)
    textures.set(path, record)
    return record.pending
  }
  function prepare(s, region = s.region) {
    return Promise.all([
      s.field && cached('weather/' + s.id + '.webp?v=2'),
      region && cached('assets/' + region + '.webp'),
    ])
  }
  function regionAt(s, cam) {
    if (cam[2] > 3500) return
    const p = footprint(cam)
    const lon = (p.lon * 180) / Math.PI,
      lat = (p.lat * 180) / Math.PI
    const contains = (key) => {
      if (!key) return false
      const [w, b, e, n] = bounds[key]
      return lon >= w && lon <= e && lat >= b && lat <= n
    }
    return contains(s.region) ? s.region : Object.keys(bounds).find(contains)
  }
  let request, loaded
  function stream(cam, sensor, refresh) {
    const region = cam && coverage(cam, sensor)
    if (request?.key === region?.key) return
    request?.controller.abort()
    request = undefined
    if (!region || region.key === loaded?.key) return
    const controller = new AbortController()
    request = { key: region.key, controller }
    mosaic(region, controller.signal)
      .then((pixels) => {
        if (controller.signal.aborted) return
        if (loaded) gl.deleteTexture(loaded.tex)
        const tex = gl.createTexture()
        setup(gl.TEXTURE_2D, tex, false, true)
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
        gl.generateMipmap(gl.TEXTURE_2D)
        loaded = { ...region, tex }
        request = undefined
        refresh()
      })
      .catch(() => {
        // Retain the bundled maps offline or beyond the imagery footprint.
        controller.abort()
      })
  }
  function render(s, cam, opts = {}, region = regionAt(s, cam)) {
    const { width: w, height: h } = canvas
    const { axes, eye } = pose(cam)
    const base = pose(s.camera)
    maps.tile = textures.get('assets/' + region + '.webp')?.tex
    const streamed = !region && loaded && opts.explore && cam[2] < 3500
    if (streamed) maps.tile = loaded.tex
    maps.field = textures.get('weather/' + s.id + '.webp?v=2')?.tex
    for (const [path, record] of textures) {
      if (textures.size <= 4) break
      if (record.tex && record.tex !== maps.tile && record.tex !== maps.field) {
        gl.deleteTexture(record.tex)
        textures.delete(path)
      }
    }
    slots.forEach((name, i) => {
      gl.activeTexture(gl.TEXTURE0 + i)
      gl.bindTexture(i === 6 ? gl.TEXTURE_3D : gl.TEXTURE_2D, maps[name] || maps.oceans)
    })
    gl.viewport(0, 0, w, h)
    gl.uniform3fv(loc.eye, eye)
    gl.uniform3fv(loc.sun, unit(s.sun[0], s.sun[1] + (opts.sun || 0)))
    gl.uniformMatrix3fv(loc.axes, false, axes)
    gl.uniformMatrix3fv(loc.anchorAxes, false, base.axes)
    gl.uniform3fv(loc.anchor, base.eye)
    gl.uniform2f(loc.frame, s.camera[6] / 36, (-s.aspect * s.camera[6]) / 36)
    gl.uniform2f(loc.resolution, w, h)
    const aspect = w / h
    const scale = opts.sensor ?? (36 / cam[6]) * Math.max(1, aspect / s.aspect)
    gl.uniform2f(loc.sensor, scale, scale / aspect)
    gl.uniform2f(loc.offset, 0, opts.offset || 0)
    const depth = opts.depth ?? 1
    gl.uniform4fv(loc.weather, [s.weather[0], s.weather[1] * depth, s.weather[2] * depth, s.weather[3]])
    gl.uniform4fv(
      loc.rect,
      streamed ? [loaded.x, loaded.y, loaded.tiles, 4] : bounds[region] || [0, 0, 1, 1],
    )
    const [ev, air, width, spec, sat] = s.film
    const distance = clamp((cam[2] - 480) / 4000, 0, 1)
    gl.uniform3fv(
      loc.balance,
      s.response.slice(0, 3).map((v) => v * (1 - distance) + distance),
    )
    gl.uniform1f(loc.contrast, s.response[3] * (1 - distance) + distance)
    const params = {
      controls: maps.field ? (opts.guidance ?? 1) : 0,
      detail: streamed ? 2 : maps.tile ? 1 : 0,
      altitude: cam[2],
      depth,
      exposure: (opts.exposure ?? 0) + ev * (1 - distance),
      haze: air * (opts.haze ?? 1),
      amount: opts.clouds ?? 1,
      glint: spec * (opts.glint ?? 1),
      roughness: width,
      saturation: sat,
      reach: opts.shadows ?? 1,
      wind: opts.wind ?? 0,
    }
    for (const [name, value] of Object.entries(params)) gl.uniform1f(loc[name], value)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }
  const debug = gl.getExtension('WEBGL_debug_renderer_info')
  const software =
    debug && /swiftshader|llvmpipe|software/i.test(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL))
  return { gl, render, prepare, regionAt, stream, software }
}
