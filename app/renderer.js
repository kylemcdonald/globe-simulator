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
  const textures = new Map(),
    maps = {}
  const ready = []
  const lowMemory = matchMedia('(pointer: coarse)').matches || navigator.deviceMemory <= 4
  const max = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), lowMemory ? 4096 : 8192)
  const slots = [
    'landMap',
    'oceans',
    'normals',
    'deck',
    'tile',
    'field',
    'turbulence',
    'localMap',
    'oldMap',
    'occlusion',
  ]
  function shader(program, kind, src) {
    const s = gl.createShader(kind)
    gl.shaderSource(s, src)
    gl.compileShader(s)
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
  const regions = Promise.all(
    ['regions', 'cities'].map((name) => get('assets/' + name + '.json').then((r) => r.json())),
  )
  asset('landMap', upload('assets/earth.jpg', false, true))
  asset('oceans', upload('assets/water.png', true, true))
  asset('deck', upload('assets/clouds.jpg', true, true))
  asset('normals', upload('assets/relief.jpg', false, true))
  asset('turbulence', volume())
  const source = await (await get('planet.frag')).text()
  function build(define = '') {
    const program = gl.createProgram()
    shader(program, gl.VERTEX_SHADER, vertex)
    shader(program, gl.FRAGMENT_SHADER, source.replace('\n', '\n' + define))
    gl.linkProgram(program)
    return program
  }
  function finish(program) {
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      if (gl.isContextLost()) throw Error('Graphics context lost during startup. Reload to try again.')
      const logs = gl.getAttachedShaders(program).map((s) => gl.getShaderInfoLog(s))
      throw Error([gl.getProgramInfoLog(program), ...logs].join('\n'))
    }
    gl.useProgram(program)
    const loc = {}
    for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i++) {
      const { name } = gl.getActiveUniform(program, i)
      loc[name] = gl.getUniformLocation(program, name)
    }
    slots.forEach((name, i) => gl.uniform1i(loc[name] ?? null, i))
    return { program, loc }
  }
  // Start both compilations before waiting for either one.
  const [beauty, shade] = [build(), build('#define OCCLUSION\n')].map(finish)

  // Sunlight reaching each interval of the view rays, on a coarse screen grid.
  // Four intervals share a texel, and the layers are attached eight at a time.
  const grid = { fbo: gl.createFramebuffer(), stride: 4 }
  function resizeGrid(w, h) {
    w = Math.ceil(w / grid.stride) + 1
    h = Math.ceil(h / grid.stride) + 1
    if (grid.w === w && grid.h === h) return
    gl.deleteTexture(maps.occlusion || null)
    maps.occlusion = gl.createTexture()
    gl.activeTexture(gl.TEXTURE0 + slots.indexOf('occlusion'))
    setup(gl.TEXTURE_2D_ARRAY, maps.occlusion, false, false)
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, w, h, 16)
    Object.assign(grid, { w, h })
  }
  const [frames, cities] = await regions
  const bounds = { ...frames, ...cities }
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
      s.field && cached('weather/' + s.id + '.webp?v=3'),
      region && cached('assets/' + region + '.webp?v=2'),
    ])
  }
  function regionAt(s, cam) {
    if (cam[2] >= 4000) return
    const p = footprint(cam)
    const lon = (p.lon * 180) / Math.PI,
      lat = (p.lat * 180) / Math.PI
    const within = (key, margin = 0) => {
      if (!bounds[key]) return false
      const [w, b, e, n] = bounds[key]
      // Keep the map loaded until it has faded completely at the edges.
      return (
        lon >= w - (e - w) * margin &&
        lon <= e + (e - w) * margin &&
        lat >= b - (n - b) * margin &&
        lat <= n + (n - b) * margin
      )
    }
    if (within(s.region)) return s.region
    const keys = Object.keys(bounds)
    return keys.find((key) => within(key)) || keys.find((key) => within(key, 0.6))
  }
  // Keep a single in-flight request, plus the two images involved in the
  // current dissolve. The previous image retains its own world coordinates.
  let request, loaded, previous
  function stream(cam, sensor, refresh) {
    const area = cam && coverage(cam, sensor, lowMemory ? 4 : 6, canvas.width / canvas.height)
    if (request && request.key !== area?.key) {
      clearTimeout(request.timer)
      request.controller.abort()
      request = undefined
    }
    if (!area || request || area.key === loaded?.key) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      const timeout = setTimeout(() => controller.abort(), 20000)
      try {
        const pixels = await mosaic(area, controller.signal)
        if (controller.signal.aborted) return
        const tex = gl.createTexture()
        setup(gl.TEXTURE_2D, tex, false, true)
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
        gl.generateMipmap(gl.TEXTURE_2D)
        if (previous) gl.deleteTexture(previous.tex)
        previous = loaded
        loaded = { ...area, tex, start: performance.now() }
        refresh()
      } catch {
        // Bundled maps stay available offline. Allow retry on the next move.
        controller.abort()
      } finally {
        clearTimeout(timeout)
        if (request?.controller === controller) request = undefined
      }
    }, 165)
    request = { key: area.key, controller, timer }
  }
  function render(s, cam, opts = {}, region = regionAt(s, cam)) {
    const { width: w, height: h } = canvas
    const { axes, eye } = pose(cam)
    const base = pose(s.camera)
    maps.tile = textures.get('assets/' + region + '.webp?v=2')?.tex
    const streamed = opts.explore && loaded && cam[2] < 4000
    const fade = streamed ? clamp((performance.now() - loaded.start) / 510, 0, 1) : 1
    if (fade === 1 && previous) {
      gl.deleteTexture(previous.tex)
      previous = undefined
    }
    maps.localMap = streamed && loaded.tex
    maps.oldMap = streamed && previous?.tex
    maps.field = textures.get('weather/' + s.id + '.webp?v=3')?.tex
    for (const [path, record] of textures) {
      if (textures.size <= 4) break
      if (record.tex && record.tex !== maps.tile && record.tex !== maps.field) {
        gl.deleteTexture(record.tex)
        textures.delete(path)
      }
    }
    resizeGrid(w, h)
    const aspect = w / h
    const sensorWidth = opts.sensor ?? (36 / cam[6]) * Math.max(1, aspect / s.aspect)
    slots.forEach((name, i) => {
      gl.activeTexture(gl.TEXTURE0 + i)
      if (name === 'occlusion') return gl.bindTexture(gl.TEXTURE_2D_ARRAY, maps.occlusion)
      gl.bindTexture(name === 'turbulence' ? gl.TEXTURE_3D : gl.TEXTURE_2D, maps[name] || maps.oceans)
    })
    const apply = ({ program, loc }) => {
      gl.useProgram(program)
      gl.uniform3fv(loc.eye, eye)
      gl.uniform3fv(loc.sun, unit(s.sun[0], s.sun[1] + (opts.sun || 0)))
      gl.uniformMatrix3fv(loc.axes, false, axes)
      gl.uniformMatrix3fv(loc.anchorAxes, false, base.axes)
      gl.uniform3fv(loc.anchor, base.eye)
      gl.uniform2f(loc.frame, s.camera[6] / 36, (-s.aspect * s.camera[6]) / 36)
      gl.uniform2f(loc.resolution, w, h)
      gl.uniform2f(loc.sensor, sensorWidth, sensorWidth / aspect)
      gl.uniform2f(loc.offset, 0, opts.offset || 0)
      const depth = opts.depth ?? 1
      gl.uniform4fv(loc.weather, [s.weather[0], s.weather[1] * depth, s.weather[2] * depth, s.weather[3]])
      gl.uniform4fv(loc.rect, bounds[region] || [0, 0, 1, 1])
      const windowOf = (image) =>
        streamed && image ? [image.x, image.y, image.tiles, image.size] : [0, 0, 0, 0]
      gl.uniform4fv(loc.localRect, windowOf(loaded))
      gl.uniform4fv(loc.oldRect, windowOf(previous))
      gl.uniform1f(loc.transition, fade * fade * (3 - 2 * fade))
      let detail = 0
      if (maps.tile) {
        const [w, b, e, n] = bounds[region]
        const center = footprint(cam)
        const dx = Math.abs(((center.lon * 180) / Math.PI - w) / (e - w) - 0.5)
        const dy = Math.abs(((center.lat * 180) / Math.PI - b) / (n - b) - 0.5)
        detail = clamp((1.1 - Math.max(dx, dy)) / 0.6, 0, 1)
      }
      const [ev, air, width, spec, sat] = s.film
      const distance = clamp((cam[2] - 480) / 4000, 0, 1)
      gl.uniform3fv(
        loc.balance,
        s.response.slice(0, 3).map((v) => v * (1 - distance) + distance),
      )
      gl.uniform1f(loc.contrast, s.response[3] * (1 - distance) + distance)
      const params = {
        controls: maps.field ? (opts.guidance ?? 1) : 0,
        detail,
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
      gl.uniform1f(loc.stride, grid.stride)
    }
    // The distant shell has no volumetric shadows to share.
    const shadows = cam[2] < 4000 && (opts.clouds ?? 1) > 0 && (opts.shadows ?? 1) > 0
    if (shadows) {
      const active = gl.TEXTURE0 + slots.indexOf('occlusion')
      gl.activeTexture(active)
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, null)
      apply(shade)
      gl.bindFramebuffer(gl.FRAMEBUFFER, grid.fbo)
      gl.viewport(0, 0, grid.w, grid.h)
      const pixel = (sensorWidth / w) * cam[2]
      const passes = pixel < 0.12 ? 2 : 1
      for (let pass = 0; pass < passes; pass++) {
        for (let i = 0; i < 8; i++)
          gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, maps.occlusion, 0, pass * 8 + i)
        gl.drawBuffers(Array.from({ length: 8 }, (_, i) => gl.COLOR_ATTACHMENT0 + i))
        gl.uniform1f(shade.loc.firstSlice, pass * 32)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.activeTexture(active)
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, maps.occlusion)
    }
    apply(beauty)
    if (!shadows) gl.uniform1f(beauty.loc.stride, 0)
    gl.viewport(0, 0, w, h)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    return fade < 1
  }
  const debug = gl.getExtension('WEBGL_debug_renderer_info')
  const software =
    debug && /swiftshader|llvmpipe|software/i.test(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL))
  return { gl, render, prepare, regionAt, stream, software }
}
