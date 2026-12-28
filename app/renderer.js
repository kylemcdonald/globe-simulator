import { unit, clamp, rad, pose, frame, toLocal, localView, R, descent } from './scenes.js'
import { flight } from './flight.js'
import * as passes from './passes.js'
import { coverage, mosaic, footprint } from './tiles.js'
import { createSky, unpack } from './sky.js'
import { N, bandTiles, epochOf, spectrum, trainTile } from './vendor/nalu/spectrum.js'

// Nalu.js uses RMS slopes, lengths in meters and headings in degrees.
const ocean = {
  tiles: [64, 5.5, 512],
  waves: 0.103, peak: 5.8, waveWidth: 0.815, direction: 140, spread: 0.73, crossing: 0.13,
  swell: 0.033, wavelength: 34, swellWidth: 0.43, swellSpread: 0.305,
  ripples: 0.02, rippleLength: 0.11, rippleSpread: 2.8,
  tail: 0.036, tailTilt: 0.19, tailCut: 0.065,
}

// Width in km of the nested maps around the area in view. Each has a quarter of
// the detail of the one before. The last one spans a hemisphere.
const SIZES = [24, 96, 384, 1536, 6144, 24576]
const LEVELS = SIZES.length
const PEAK = 256
// Two more layers than levels. A level that moves is drawn into a spare one and
// dissolves in, so detail never appears or leaves at once.
const SPARE = 2
const DISSOLVE = 480
const TOP = 18.5
// Above this distance every ray can integrate cloud columns. Specialize
// the identical shader to avoid reserving registers for individual billows.
const RANGE = 240
// Exposure in stops for sunlit cloud. Aerosol density, the same everywhere.
const DAYLIGHT = -2.5
const HAZE = 0.74
const hourOf = (utc) => Math.round(Date.parse(utc) / 3600000)
const imageMaps = ['transMap', 'bounceMap', 'waveMap', 'windMap', 'oldWind', 'landMap', 'oceans', 'normals', 'tile', 'localMap', 'oldMap']
// The first sixteen are used by the image pass, the rest only by preparation.
const slots = ['fieldMap', 'shadeMap', 'peakMap', 'noiseMap', 'veilMap', ...imageMaps]
slots.push('blank', 'weatherMap', 'rawMap', 'previous', 'coverMap', 'lowMap', 'deepMap', 'cirrusMap', 'clearMap')
// What a satellite saw. See sky.js and observed.glsl.
slots.push('skyDisk', 'skyWide', 'skyNear', 'structure', 'grainMap', 'thermalMap')

async function get(path) {
  const res = await fetch(path)
  if (!res.ok) throw Error('Could not load ' + path)
  return res
}

// One Earth for every view: control maps, clouds, air, land and sea share these passes.
export async function createRenderer(canvas, progress = () => {}) {
  const gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: false,
    powerPreference: 'high-performance',
  })
  if (!gl) throw Error('WebGL 2 is unavailable. Enable graphics acceleration in your browser.')
  if (!gl.getExtension('EXT_color_buffer_float')) throw Error('This device has no floating-point render targets.')
  gl.getExtension('OES_texture_float_linear')
  const textures = new Map(),
    maps = {}
  const ready = []
  const lowMemory = matchMedia('(pointer: coarse)').matches || navigator.deviceMemory <= 4
  const max = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), lowMemory ? 4096 : 8192)
  const array = gl.TEXTURE_2D_ARRAY
  const FIELD = lowMemory ? 1024 : 2048
  const WEATHER = lowMemory ? 512 : 1024
  const SHADE = lowMemory ? 512 : 1024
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
  async function upload(path, mono = false, wrap = false, name = 'tile') {
    // Request a smaller decode up front on tablets and phones to avoid
    // allocating three full-size planetary bitmaps alongside GPU textures.
    let bitmap =
      wrap && max < 8192 && !path.startsWith('controls/')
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
    gl.activeTexture(gl.TEXTURE0 + slots.indexOf(name))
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
  function texture(name, target, format, size, { layers = 0, mip = false, wrap = false, linear = true } = {}) {
    const tex = (maps[name] = { tex: gl.createTexture(), target })
    const [w, h = w] = [].concat(size)
    gl.activeTexture(gl.TEXTURE0 + slots.indexOf(name))
    gl.bindTexture(target, tex.tex)
    const count = mip ? Math.log2(w) + 1 : 1
    if (layers) gl.texStorage3D(target, count, format, w, h, layers)
    else gl.texStorage2D(target, count, format, w, h)
    const edge = wrap ? gl.REPEAT : gl.CLAMP_TO_EDGE
    for (const axis of ['S', 'T', 'R']) gl.texParameteri(target, gl['TEXTURE_WRAP_' + axis], edge)
    const filter = linear ? gl.LINEAR : gl.NEAREST
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, filter)
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : filter)
  }
  function asset(name, promise) {
    ready.push(
      promise.then((tex) => {
        if (tex) maps[name] = { tex, target: gl.TEXTURE_2D }
        progress(name)
      }),
    )
  }
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
  const regions = Promise.all(
    ['regions', 'cities'].map((name) => get('assets/' + name + '.json').then((r) => r.json())),
  )
  asset('landMap', upload('assets/earth.jpg', false, true, 'landMap'))
  // Store water and night lights in two single-channel layers so the
  // image pass still fits the WebGL 2 minimum of sixteen texture units.
  texture('oceans', array, gl.R8, [max, max / 2], { layers: 2, mip: true })
  gl.texParameteri(array, gl.TEXTURE_WRAP_S, gl.REPEAT)
  ready.push(Promise.all(['water.png', 'lights.jpg'].map(async (file, layer) => {
    const bitmap = await createImageBitmap(await (await get('assets/' + file)).blob(), {
      colorSpaceConversion: 'none', resizeWidth: max, resizeHeight: max / 2, resizeQuality: 'high',
    })
    gl.activeTexture(gl.TEXTURE0 + slots.indexOf('oceans'))
    gl.bindTexture(array, maps.oceans.tex)
    gl.texSubImage3D(array, 0, 0, 0, layer, max, max / 2, 1, gl.RED, gl.UNSIGNED_BYTE, bitmap)
    bitmap.close()
  })).then(() => {
    gl.activeTexture(gl.TEXTURE0 + slots.indexOf('oceans'))
    gl.bindTexture(array, maps.oceans.tex)
    gl.generateMipmap(array)
    progress('oceans')
  }))
  asset('normals', upload('assets/relief.jpg', false, true, 'normals'))
  asset('cirrusMap', upload('controls/cirrus.webp', true, false, 'cirrusMap'))

  // One set of fields for the whole Earth at each UTC hour. Keep the flight's
  // hour resident so fly() can start synchronously, including from free flight.
  const analyses = new Map()
  const initial = hourOf(descent.utc)
  let active = initial, prior = initial, switched = -Infinity
  function analysis(hour) {
    if (analyses.has(hour)) return analyses.get(hour).pending
    const directory = new Date(hour * 3600000).toISOString().slice(0, 13).replace(/\D/g, '')
    const record = {}
    analyses.set(hour, record)
    record.pending = Promise.all(['cover', 'low', 'deep', 'wind', 'thermal'].map(async (name) => {
      const slot = name + 'Map'
      const path = 'controls/' + directory + '/' + name + '.webp'
      // Older collections have just the forecast. Never reuse a different hour's infrared map.
      const tex = await upload(path, name === 'thermal', true, slot).catch((error) => {
        if (name !== 'thermal') throw error
        console.warn(error.message)
      })
      if (!tex) return [slot, undefined]
      return [slot, { tex, target: gl.TEXTURE_2D }]
    })).then((entries) => { record.fields = Object.fromEntries(entries) })
    return record.pending
  }
  function useWeather(hour, opts, id) {
    sky.select(hour, id)
    Object.assign(maps, sky.maps)
    // Keep the previous weather until all fields are ready. Waves respond
    // over the same interval as the cloud maps, even when the anchor moves.
    const now = opts.now ?? performance.now()
    if (active !== hour && analyses.get(hour)?.fields) {
      prior = active
      active = hour
      switched = now
    }
    if (!opts.live || now - switched >= DISSOLVE) prior = active
    const k = prior === active ? 1 : clamp((now - switched) / DISSOLVE, 0, 1)
    state.windMix = k * k * (3 - 2 * k)
    maps.oldWind = analyses.get(prior).fields.windMap
    const record = analyses.get(active)
    Object.assign(maps, record.fields)
    analyses.delete(active)
    analyses.set(active, record)
    for (const [key, old] of analyses) {
      if (analyses.size <= 3) break
      if (!old.fields || key === initial || key === active || key === prior || key === hour) continue
      for (const map of Object.values(old.fields)) if (map) gl.deleteTexture(map.tex)
      analyses.delete(key)
    }
  }
  ready.push(analysis(initial).then(() => progress('weather')))
  asset(
    'structure',
    upload('sky/detail.png', false, true, 'structure').then(
      (tex) => {
        gl.activeTexture(gl.TEXTURE0 + slots.indexOf('structure'))
        gl.bindTexture(gl.TEXTURE_2D, tex)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT)
        return tex
      },
      // Without the high-resolution scans the infrared and forecast maps still work.
      () => {},
    ),
  )

  const shaders = [
    'earth.glsl', 'earth.frag', 'observed.glsl', 'cloud-lab/detail.glsl', 'deck.glsl',
    'vendor/nalu/evolve.glsl', 'vendor/nalu/fft.glsl',
  ]
  const [common, imageSource, observed, detail, deck, evolve, fft] = await Promise.all(
    shaders.map((f) => get(f).then((r) => r.text())),
  )
  const bands = `const int N=${N}; const vec3 tiles=vec3(${bandTiles(ocean).join(',')});\n`
  const frag = bands + imageSource.replace('#include <deck>', () => deck)
  const seen = '#define OBSERVED\n' + observed.replace('#include <detail>', () => detail)
  const head = '#version 300 es\n' + common + '\n'
  const lit = /* A visible Sun drives lens scatter. Evaluate it once per frame. */ `
uniform vec3 eye;uniform float height,shift;
uniform mat3 axes;
uniform vec2 lens;
flat out float solarFlux;
flat out vec3 solarDisk;
void main(){
  vec2 m=ground(eye);vec4 s=vec4(-1.,0.,-1.,30.);
  for(int l=0;l<LEVELS;l++){
    vec2 q=(m-levels[l].xy)/levels[l].z+.5;
    if(max(abs(q.x-.5),abs(q.y-.5))<.49||l==LEVELS-1){s=textureLod(shadeMap,vec3(q,layers[l]),0.);break;}
  }
  float w=.12+.006*s.y;
  float up=dot(zenith(eye),sun);
  solarDisk=solar(height,up)*mix(smoothstep(-w,w,height-s.x)*(1.-smoothstep(-w,w,s.z-height)*smoothstep(-w,w,height-s.w)*step(s.w,s.z)),1.,smoothstep(12.,20.,height));
  if(height>AIR){
    // From space the light passes the air twice around its lowest point.
    float low=length(cross(eye+vec3(0.,R,0.),sun))-R;
    solarDisk=vec3(1.);
    if(up<0.)solarDisk=low<0.?vec3(0.):pow(solar(low,0.),vec3(2.));
    if(up<0.)solarDisk*=smoothstep(-28.,28.,low-12.);
  }
  // Integrate the Sun over the angular field of the lens. A sparse meter
  // would miss it or count one whole pixel each time it crossed a sample.
  vec3 d=sun*axes;
  vec2 edge=lens*d.z-abs(d.xy+vec2(0.,shift*lens.y*d.z));
  vec2 fraction=smoothstep(vec2(-SUN_RADIUS),vec2(SUN_RADIUS),edge);
  float field=4.*lens.x*lens.y;
  solarFlux=dot(solarDisk,vec3(.25,.60,.15))*fraction.x*fraction.y*sq(sq(max(d.z,0.)))/field;
  vec2 p=vec2(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.);
  gl_Position=vec4(p,0.,1.);
}`
  function start(fs, vs = passes.quad) {
    const program = gl.createProgram()
    for (const [kind, text] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(kind)
      gl.shaderSource(s, head + text)
      gl.compileShader(s)
      gl.attachShader(program, s)
    }
    gl.linkProgram(program)
    return program
  }
  const programs = {
    noise: start(passes.noise),
    transmittance: start(passes.transmittance),
    bounce: start(passes.bounce),
    weather: start(passes.weather),
    field: start(passes.field),
    peak: start(passes.peak),
    clear: start(passes.clear),
    slope: start(passes.slope),
    veil: start(passes.veil),
    // The same passes where a satellite scan tells which clouds there are.
    weatherSeen: start(seen + passes.weather),
    fieldSeen: start(seen + passes.field),
    veilSeen: start(seen + passes.veil),
    unpack: start(unpack),
    shade: start(passes.shade),
    evolve: start(bands + `const float trainTile=${trainTile}.,capillaryStrength=0.;\n` + passes.waveClock + evolve),
    fft: start(bands + fft),
    waves: start(bands + passes.waves),
    image: start(frag, lit),
    distant: start('#define DISTANT\n' + frag, lit),
    changing: start('#define DISTANT\n#define FADING\n' + frag, lit),
    // Dissolves and the pointer cost time in every pixel, so they have their own programs.
    fading: start('#define FADING\n' + frag, lit),
    probe: start('#define FADING\n#define PROBE\n' + frag, lit),
  }
  for (const [name, program] of Object.entries(programs)) {
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      if (gl.isContextLost()) throw Error('Graphics context lost during startup. Reload to try again.')
      const logs = (gl.getAttachedShaders(program) || []).map((s) => gl.getShaderInfoLog(s))
      throw Error(name + ': ' + [gl.getProgramInfoLog(program), ...logs].join('\n'))
    }
    const loc = {}
    gl.useProgram(program)
    for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i++) {
      const u = gl.getActiveUniform(program, i).name.replace('[0]', '')
      loc[u] = gl.getUniformLocation(program, u)
    }
    slots.forEach((s, i) => loc[s] && gl.uniform1i(loc[s], i))
    programs[name] = { program, loc }
  }

  texture('noiseMap', gl.TEXTURE_3D, gl.RGBA8, 128, { layers: 128, mip: true, wrap: true })
  texture('transMap', gl.TEXTURE_2D, gl.RGBA16F, [512, 128])
  texture('bounceMap', gl.TEXTURE_2D, gl.RGBA16F, [64, 32])
  texture('rawMap', array, gl.RGBA16F, FIELD, { layers: 1, linear: false })
  const LAYERS = LEVELS + SPARE
  texture('fieldMap', array, gl.RGBA16F, FIELD, { layers: LAYERS })
  texture('weatherMap', array, gl.RGBA16F, WEATHER, { layers: 2, mip: true })
  texture('veilMap', array, gl.RGBA16F, WEATHER, { layers: LAYERS })
  texture('peakMap', array, gl.RGBA16F, PEAK, { layers: 1, linear: false })
  const strips = [maps.peakMap]
  texture('peakMap', array, gl.RGBA16F, PEAK, { layers: 1, linear: false })
  strips.push(maps.peakMap)
  texture('peakMap', array, gl.RGBA16F, PEAK, { layers: LAYERS, linear: false })
  texture('clearMap', array, gl.R16F, 512, { layers: 1, linear: false })
  const gaps = [maps.clearMap]
  texture('clearMap', array, gl.R16F, 512, { layers: 1, linear: false })
  gaps.push(maps.clearMap)
  texture('shadeMap', array, gl.RGBA16F, SHADE, { layers: LAYERS })
  texture('previous', array, gl.RGBA16F, SHADE, { layers: LAYERS })
  const scratch = maps.previous
  texture('waveMap', array, gl.RGBA16F, N, { layers: 3, mip: true, wrap: true })
  // All three bands share the FFT. Borrow the scratch unit while computing
  // waves so the final image still fits on a 16-sampler WebGL2 device.
  const fftSize = [N, 3 * N]
  const waveBuffer = () => {
    texture('blank', gl.TEXTURE_2D, gl.RGBA32F, fftSize, { linear: false })
    return maps.blank
  }
  const waveSeed = waveBuffer()
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, ...fftSize, gl.RGBA, gl.FLOAT, spectrum(ocean))
  const swap = [waveBuffer(), waveBuffer()]
  texture('blank', gl.TEXTURE_2D, gl.RGBA8, 1)

  // White noise for the detail of observed clouds, and the texture learned from Sentinel-2.
  {
    const bytes = new Uint8Array(64 ** 3)
    let seed = 56894327
    for (let i = 0; i < bytes.length; i++) {
      seed ^= seed << 13
      seed ^= seed >>> 17
      seed ^= seed << 5
      bytes[i] = seed >>> 24
    }
    texture('grainMap', gl.TEXTURE_3D, gl.R8, 64, { layers: 64, wrap: true })
    gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, 0, 64, 64, 64, gl.RED, gl.UNSIGNED_BYTE, bytes)
  }

  const fbo = gl.createFramebuffer()
  const empty = gl.createVertexArray()
  const windows = SIZES.map((size) => [1e9, 1e9, size, size / FIELD])
  const hours = SIZES.map(() => undefined)
  const older = windows.map((w) => w.slice())
  const layers = SIZES.map((_, i) => i),
    oldLayers = SIZES.map(() => -1),
    started = SIZES.map(() => -1e9),
    fades = SIZES.map(() => 1)
  const spare = Array.from({ length: SPARE }, (_, i) => LEVELS + i)
  const state = { haze: 1, world: frame(0, 0) }
  function bind() {
    slots.forEach((name, i) => {
      gl.activeTexture(gl.TEXTURE0 + i)
      const map = maps[name] || maps.blank
      // A program may not sample a texture of another type from its unit.
      for (const target of [gl.TEXTURE_2D, array, gl.TEXTURE_3D])
        gl.bindTexture(target, map.target === target ? map.tex : null)
    })
  }
  function use(name) {
    const { program, loc } = programs[name]
    gl.useProgram(program)
    if (loc.levels) gl.uniform4fv(loc.levels, windows.flat())
    if (loc.layers) gl.uniform1fv(loc.layers, layers)
    if (loc.fade) gl.uniform1fv(loc.fade, fades)
    if (loc.old) gl.uniform4fv(loc.old, older.flat())
    if (loc.oldLayer) gl.uniform1fv(loc.oldLayer, oldLayers)
    if (loc.sun) gl.uniform3fv(loc.sun, state.sun)
    if (loc.world) gl.uniformMatrix3fv(loc.world, false, state.world)
    if (loc.haze) gl.uniform1f(loc.haze, state.haze)
    return loc
  }
  function target(size, outputs) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    for (let i = 0; i < 3; i++) {
      const [map, layer] = outputs[i] || []
      const point = gl.COLOR_ATTACHMENT0 + i
      if (!map) gl.framebufferTexture2D(gl.FRAMEBUFFER, point, gl.TEXTURE_2D, null, 0)
      else if (map.target === gl.TEXTURE_2D) gl.framebufferTexture2D(gl.FRAMEBUFFER, point, gl.TEXTURE_2D, map.tex, 0)
      else gl.framebufferTextureLayer(gl.FRAMEBUFFER, point, map.tex, 0, layer)
    }
    gl.drawBuffers(outputs.map((_, i) => gl.COLOR_ATTACHMENT0 + i))
    const [w, h = w] = [].concat(size)
    gl.viewport(0, 0, w, h)
  }
  const triangle = () => gl.drawArrays(gl.TRIANGLES, 0, 3)
  function detach(unit) {
    gl.activeTexture(gl.TEXTURE0 + slots.indexOf(unit))
    gl.bindTexture(maps[unit].target, null)
  }
  const attach = (unit, map = maps[unit]) => {
    gl.activeTexture(gl.TEXTURE0 + slots.indexOf(unit))
    gl.bindTexture(map.target, map.tex)
  }

  const sky = createSky(gl, {
    small: lowMemory,
    unit: () => gl.activeTexture(gl.TEXTURE0 + slots.indexOf('blank')),
    use,
    target,
    triangle: () => {
      gl.bindVertexArray(empty)
      gl.disable(gl.BLEND)
      triangle()
    },
  })

  bind()
  gl.bindVertexArray(empty)
  gl.disable(gl.BLEND)
  detach('noiseMap')
  let loc = use('noise')
  for (let z = 0; z < 128; z++) {
    target(128, [[maps.noiseMap, z]])
    gl.uniform1f(loc.slice, z)
    triangle()
  }
  attach('noiseMap')
  gl.generateMipmap(gl.TEXTURE_3D)
  function air() {
    detach('transMap')
    use('transmittance')
    target([512, 128], [[maps.transMap]])
    triangle()
    attach('transMap')
    detach('bounceMap')
    use('bounce')
    target([64, 32], [[maps.bounceMap]])
    triangle()
    attach('bounceMap')
  }

  // Draw the clouds of one level from the control maps.
  function grow(level) {
    const slot = layers[level]
    const pass = (name, size, outputs, more = {}) => {
      const l = use(sky.current && name + 'Seen' in programs ? name + 'Seen' : name)
      sky.uniforms(l, state.finer)
      if (l.amount) gl.uniform1f(l.amount, state.amount)
      if (l.relief) gl.uniform1f(l.relief, state.relief)
      if (l.picture) gl.uniform1f(l.picture, state.picture)
      gl.uniform1f(l.layer, level)
      if (l.resolution) gl.uniform1f(l.resolution, size)
      if (l.drift) gl.uniform1f(l.drift, state.drift)
      for (const [k, v] of Object.entries(more)) gl.uniform1f(l[k], v)
      target(size, outputs)
      return l
    }
    pass('weather', WEATHER, [[maps.weatherMap, 0], [maps.weatherMap, 1]])
    triangle()
    attach('weatherMap')
    gl.generateMipmap(array)
    pass('field', FIELD, [[maps.rawMap, 0]])
    triangle()
    for (let axis = 0; axis < 3; axis++) {
      attach('clearMap', gaps[1 - (axis % 2)])
      pass('clear', 512, [[gaps[axis % 2], 0]], { axis })
      triangle()
    }
    attach('clearMap', gaps[0])
    pass('slope', FIELD, [[maps.fieldMap, slot]])
    triangle()
    attach('peakMap', strips[1])
    pass('peak', PEAK, [[strips[0], 0]], { axis: 0 })
    triangle()
    attach('peakMap', strips[0])
    pass('peak', PEAK, [[strips[1], 0]], { axis: 1 })
    triangle()
    attach('peakMap', strips[1])
    pass('peak', PEAK, [[maps.peakMap, slot]], { axis: 2 })
    triangle()
    attach('peakMap')
    pass('veil', WEATHER, [[maps.veilMap, slot]])
    triangle()
  }
  function shadows(only) {
    const l = use('shade')
    gl.uniform1f(l.reach, state.reach)
    const steps = Math.log2(SHADE)
    for (let level = LEVELS - 1; level >= 0; level--) {
      if (windows[level][0] > 1e8 || (only && !only.includes(level))) continue
      gl.uniform1f(l.layer, level)
      let from = scratch, to = maps.shadeMap
      for (let i = -1; i <= steps; i++) {
        // Ping-pong so that the final pass lands in shadeMap. It also reads
        // the finished next level, which is why that level lives in both.
        const last = i === steps
        attach('previous', from)
        attach('shadeMap', from)
        gl.uniform1f(l.first, i < 0 ? 1 : 0)
        gl.uniform1f(l.final, last ? 1 : 0)
        gl.uniform1f(l.stride, 2 ** Math.max(0, i))
        target(SHADE, [[to, layers[level]]])
        triangle()
        ;[from, to] = [to, from]
      }
      // Passes = steps + 2. Copy the result so both arrays hold it.
      gl.readBuffer(gl.COLOR_ATTACHMENT0)
      attach('previous', to)
      gl.copyTexSubImage3D(array, 0, 0, 0, layers[level], 0, 0, SHADE, SHADE)
    }
    attach('previous', scratch)
    attach('shadeMap')
  }


  // Reuse storage for the rays sampled every frame during flight.
  const samples = []
  // Rays through the frame tell which part of the globe needs which level of detail.
  function footprints(view) {
    const out = []
    const { eye: e, axes: m, lens, shift } = view
    for (let j = -4; j <= 4; j++)
      for (let i = -6; i <= 6; i++) {
        const x = (i / 6) * lens[0],
          y = (j / 4 - shift) * lens[1]
        const n = Math.hypot(x, y, 1)
        const dx = (m[0] * x + m[3] * y + m[6]) / n
        const dy = (m[1] * x + m[4] * y + m[7]) / n
        const dz = (m[2] * x + m[5] * y + m[8]) / n
        const b = e[0] * dx + (e[1] + R) * dy + e[2] * dz
        const shell = (h) => {
          const c = e[0] ** 2 + e[1] ** 2 + e[2] ** 2 + 2 * R * e[1] - h * (2 * R + h)
          const q = b * b - c
          return q < 0 ? undefined : [-b - Math.sqrt(q), -b + Math.sqrt(q)]
        }
        const air = shell(TOP),
          sea = shell(0)
        if (!air || air[1] < 0) continue
        const from = Math.max(air[0], 0.4)
        const to = sea && sea[0] > 0 ? sea[0] : Math.max(from, view.height > TOP ? -b : Math.min(air[1], 900))
        const steps = view.height < 60 ? 10 : 2
        for (let k = 0; k <= steps; k++) {
          const t = from * (to / from) ** (k / steps)
          const px = e[0] + dx * t, py = e[1] + R + dy * t, pz = e[2] + dz * t
          const s = (2 * R) / (Math.hypot(px, py, pz) + py)
          if (!(s > 0 && s < 4)) continue
          const g = (samples[out.length] ??= [0, 0, 0])
          g[0] = px * s
          g[1] = pz * s
          const texel = t * view.pixel * (1 + (g[0] ** 2 + g[1] ** 2) / (4 * R * R))
          g[2] = Math.log2(texel / windows[0][3]) * 0.5 + 0.25
          out.push(g)
        }
      }
    return out.sort((a, b) => a[2] - b[2])
  }
  // Directions from the center of the Earth to a grid of points in one of the nested maps.
  function within([x, z, size]) {
    if (size > 5000) return [] // The two widest levels use only the disk overview.
    const out = [], m = state.world, last = 12
    for (let j = 0; j <= last; j++)
      for (let i = 0; i <= last; i++) {
        const u = x + (i / last - 0.5) * size, v = z + (j / last - 0.5) * size
        const k = (u * u + v * v) / (4 * R * R), n = [u / R / (1 + k), (1 - k) / (1 + k), v / R / (1 + k)]
        out.push([0, 1, 2].map((r) => m[r] * n[0] + m[3 + r] * n[1] + m[6 + r] * n[2]))
      }
    return out
  }
  const lacking = SIZES.map(() => [])
  let shaded = '',
    lastHaze,
    weather = ''
  function prepareClouds(view, opts) {
    state.haze = view.haze
    state.sun = view.sun
    if (view.haze !== lastHaze) air()
    lastHaze = view.haze
    Object.assign(state, {
      amount: opts.clouds ?? 1,
      relief: opts.depth ?? 1,
      drift: opts.wind ?? 0,
      finer: opts.finer ?? 1,
      picture: opts.picture ? 1 : 0,
    })
    sky.picture = state.picture > 0
    const key = [view.world, state.amount, state.relief, state.drift, state.finer, state.picture].join()
    const fresh = key !== weather
    if (fresh) {
      state.world = view.world
      windows.forEach((w, level) => {
        w[0] = w[1] = 1e9
        if (oldLayers[level] >= 0) spare.push(oldLayers[level])
        oldLayers[level] = -1
        fades[level] = 1
      })
      weather = key
    }
    const points = footprints(view)
    const now = opts.now ?? performance.now()
    // A live view changes at most one level per frame. A still is complete at once.
    const live = opts.live && !fresh
    const moved = []
    let waiting = false
    fades.forEach((_, level) => {
      const k = live ? clamp((now - started[level]) / DISSOLVE, 0, 1) : 1
      fades[level] = k * k * (3 - 2 * k)
      if (k === 1 && oldLayers[level] >= 0) {
        spare.push(oldLayers[level])
        oldLayers[level] = -1
      }
    })
    windows.forEach((w, level) => {
      const size = w[2]
      // Take the finest areas first until the window is full.
      const box = [1e9, 1e9, -1e9, -1e9]
      for (const [x, z, want] of points) {
        if (want > level + 1) break
        const left = Math.min(box[0], x), bottom = Math.min(box[1], z)
        const right = Math.max(box[2], x), top = Math.max(box[3], z)
        if (Math.max(right - left, top - bottom) > size * 0.82) continue
        box[0] = left
        box[1] = bottom
        box[2] = right
        box[3] = top
      }
      if (level === LEVELS - 1) box.splice(0, 4, 0, 0, 0, 0)
      if (box[0] > 1e8) return
      const half = size * 0.485
      const inside = box[0] > w[0] - half && box[2] < w[0] + half && box[1] > w[1] - half && box[3] < w[1] + half
      // A change of weather uses the same map dissolve as a change of scale.
      const source = active + (sky.current?.key ?? '')
      // Tiles of the satellite scan arrive later than the overview that stands in for them.
      const arrived = lacking[level].length && !sky.missing(lacking[level])
      if (inside && hours[level] === source && !arrived) return
      if (live) {
        if (moved.length || !spare.length || fades[level] < 1) {
          waiting = true
          return
        }
        older[level] = w.slice()
        // A level that was not in use yet dissolves from the coarser one.
        const empty = w[0] > 1e8
        const slot = layers[level]
        layers[level] = spare.pop()
        if (empty) spare.push(slot)
        oldLayers[level] = empty ? -1 : slot
        started[level] = now
        fades[level] = 0
      }
      // Texels stay on a fixed grid, so a moving window never changes a cloud.
      const snap = (size / FIELD) * 32
      w[0] = Math.round((box[0] + box[2]) / 2 / snap) * snap
      w[1] = Math.round((box[1] + box[3]) / 2 / snap) * snap
      hours[level] = source
      lacking[level] = sky.request(within(w), w[3])
      grow(level)
      moved.push(level)
    })
    // Shadows reach 44 km below the cloud tops and 4,000 km from above them.
    const u = clamp((view.height - 8) / 9, 0, 1)
    state.reach = 44 * (4000 / 44) ** (u * u * (3 - 2 * u))
    const sunKey = [...view.sun.map((v) => v.toFixed(5)), state.reach.toFixed(1)].join()
    if (sunKey !== shaded || (moved.length && !live)) shadows()
    else if (moved.length) shadows(moved)
    shaded = sunKey
    return waiting || fades.some((k) => k < 1)
  }
  let sea
  function waves(time) {
    if (sea === time) return
    sea = time
    detach('waveMap')
    const { epoch, within } = epochOf(time)
    const unit = slots.indexOf('blank')
    const phase = use('evolve')
    attach('blank', waveSeed)
    gl.uniform1i(phase.seed, unit)
    gl.uniform1i(phase.epoch, epoch)
    gl.uniform1f(phase.seedTime, within)
    target(fftSize, [[swap[0]]])
    triangle()
    const transform = use('fft')
    gl.uniform1i(transform.inputMap, unit)
    let i = 0
    for (const vertical of [0, 1]) {
      gl.uniform1i(transform.vertical, vertical)
      for (let stride = 2; stride <= N; stride *= 2) {
        gl.uniform1i(transform.stride, stride)
        attach('blank', swap[i])
        i = 1 - i
        target(fftSize, [[swap[i]]])
        triangle()
      }
    }
    gl.uniform1i(use('waves').inputMap, unit)
    attach('blank', swap[i])
    target(N, [0, 1, 2].map((i) => [maps.waveMap, i]))
    triangle()
    attach('blank')
    attach('waveMap')
    gl.generateMipmap(array)
  }
  const [frames, cities] = await regions
  const bounds = { ...frames, ...cities }
  await Promise.all(ready)
  bind()
  const error = gl.getError()
  if (error) throw Error('Texture initialization failed (' + error + ')')

  // Regional maps are loaded only as needed. Limit GPU residency on smaller devices.
  function cached(path) {
    if (!textures.has(path)) {
      const record = { pending: upload(path).then((tex) => ((record.start = performance.now()), (record.tex = tex))) }
      textures.set(path, record)
    }
    const record = textures.get(path)
    textures.delete(path)
    textures.set(path, record)
    return record.pending
  }
  function prepare(s, region = s.region) {
    return Promise.all([
      analysis(hourOf(s.utc ?? descent.utc)),
      sky.ready(hourOf(s.utc ?? descent.utc), s.id),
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
  function forget() {
    for (const image of [loaded, previous]) if (image) gl.deleteTexture(image.tex)
    loaded = previous = undefined
  }
  function stream(cam, sensor, refresh) {
    const area = cam && coverage(cam, sensor, lowMemory ? 4 : 6, canvas.width / canvas.height)
    if (request && request.key !== area?.key) {
      clearTimeout(request.timer)
      request.controller.abort()
      request = undefined
    }
    if (!area || request || area.key === loaded?.key) return
    // Let one dissolve finish before the next begins.
    if (previous) return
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
  // Draw one prepared view. Photographs, cities, the globe and the flight all end here.
  function draw(view, opts = {}) {
    const { width: w, height: h } = canvas
    view.pixel = (2 * view.lens[1]) / h
    gl.bindVertexArray(empty)
    gl.disable(gl.BLEND)
    bind()
    const changing = prepareClouds(view, opts)
    // Waves are too small to see from orbit. Their statistics still set the glint.
    waves(view.height < 60 ? (view.time ?? 0) : 0)
    const fading = fades.some((k) => k < 1)
    // Clouds from a scan keep their shape up to where a pixel no longer resolves single ones.
    // Beyond the range, and sooner without a scan, whole columns are integrated.
    const range = sky.current ? Math.max(RANGE, 0.5 / view.pixel) : RANGE
    const distant = view.height >= range + TOP
    const l = use(distant ? (fading ? 'changing' : 'distant') : (fading ? 'fading' : 'image'))
    gl.uniform3fv(l.eye, view.eye)
    // Subpoint modulo the repeat length of the fine ground texture. Reduce
    // in double precision before adding the ray offset in the fragment shader.
    const [x, y, z] = view.eye
    gl.uniform3fv(l.subpoint, [0, 1, 2].map((i) =>
      ((view.world[i]*x + view.world[i+3]*(y+R) + view.world[i+6]*z) * R / (R+view.height)) % 1.28))
    gl.uniformMatrix3fv(l.axes, false, view.axes)
    gl.uniform2fv(l.lens, view.lens)
    for (const name of ['rect', 'localRect', 'oldRect']) gl.uniform4fv(l[name], view[name] || [0, 0, 0, 0])
    const values = {
      texel: view.pixel,
      range,
      height: view.height,
      seaTime: view.time ?? 0,
      shift: view.shift,
      glint: opts.glint ?? 1,
      shadows: opts.shadows ?? 1,
      bank: view.bank ?? 0,
      detail: view.detail ?? 0,
      transition: view.transition ?? 1,
      windMix: state.windMix,
      drift: state.drift,
    }
    for (const [name, value] of Object.entries(values)) gl.uniform1f(l[name], value)
    // The meter reads the light of the scene, whichever way the last view was shown.
    gl.uniform1i(l.survey, 0)
    gl.uniform1i(l.picture, 0)
    const adapting = expose(l, view, opts)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, w, h)
    gl.uniform2f(l.resolution, w, h)
    gl.uniform1f(l.exposure, stops + (opts.exposure ?? 0))
    gl.uniform1i(l.survey, opts.survey ? 1 : 0)
    gl.uniform1i(l.picture, state.picture)
    triangle()
    gl.bindVertexArray(null)
    return changing || adapting || state.windMix < 1
  }

  // Automatic exposure. A sparse image of the view is measured, and the exposure eases
  // toward it like an eye. Nothing about it depends on which view is open.
  const METER = [64, 40]
  texture('blank', gl.TEXTURE_2D, gl.RGBA16F, METER)
  const sensor_ = maps.blank
  texture('blank', gl.TEXTURE_2D, gl.RGBA8, 1)
  const readings = gl.createBuffer()
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, readings)
  gl.bufferData(gl.PIXEL_PACK_BUFFER, METER[0] * METER[1] * 16, gl.STREAM_READ)
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
  const light = new Float32Array(METER[0] * METER[1] * 4)
  const luminance = new Float64Array(METER[0] * METER[1])
  let stops,
    goal,
    fence,
    metered = 0
  // Light that falls on the scene, as the most stops a sunlit white cloud there allows.
  function incident({ eye: e, axes: m, sun }) {
    const up = (p) => (p[0] * sun[0] + (p[1] + R) * sun[1] + p[2] * sun[2]) / Math.hypot(p[0], p[1] + R, p[2])
    let mu = up(e)
    const b = e[0] * m[6] + (e[1] + R) * m[7] + e[2] * m[8]
    const q = b * b - (e[0] ** 2 + e[1] ** 2 + e[2] ** 2 + 2 * R * e[1])
    if (q > 0 && b < 0) mu = Math.max(mu, up(e.map((v, i) => v + m[6 + i] * (-b - Math.sqrt(q)))))
    return DAYLIGHT + 1 - Math.log2(clamp(mu + 0.04, 0.002, 1))
  }
  function judge(cap) {
    let count = 0
    for (let i = 0; i < light.length; i += 4)
      if (light[i + 3] > 0.5) luminance[count++] = 0.25 * light[i] + 0.6 * light[i + 1] + 0.15 * light[i + 2]
    // Direct irradiance per solid angle. Give specular highlights less
    // weight than diffuse light so the surroundings retain some detail.
    const direct = Math.max(0, Math.abs(light[3]) - 1)
    const limit = Math.log2(0.8 / Math.max(1e-6, direct * 0.34))
    if (count < 8) return Math.min(limit, goal ?? DAYLIGHT)
    const seen = luminance.subarray(0, count).sort()
    // A narrow path of reflected Sun can be brighter than the rest of
    // the scene by orders of magnitude. Keep diffuse subjects in the
    // sample even if the water occupies the whole upper percentile.
    const top = Math.min(7, seen[Math.floor(count * 0.985)])
    // The night side of the globe says nothing about its day side.
    let first = 0, sum = 0
    while (first < count && seen[first] <= top * 0.03) first++
    if (first === count) return Math.min(limit, DAYLIGHT)
    for (let i = first; i < count; ++i) sum += Math.log(seen[i])
    const diffuse = Math.min(7, seen[first + Math.floor((count - first) * 0.94)])
    const middle = Math.exp(sum / (count - first))
    // A broad reflection at sunset deserves more highlight headroom.
    // Measure its area against the whole frame, including the shaded land.
    const broad = seen[Math.floor(count * 0.94)]
    const headroom = 0.24 * Math.max(0, broad - 4) * clamp(broad / middle - 3, 0, 3)
    const high = Math.max(diffuse, Math.min(11, broad + headroom))
    // Keep bright clouds just below white, and a dim, even view from turning gray.
    // When even the brightest diffuse subjects are deep in shadow, the
    // incident-light estimate for a sunlit white cloud is too conservative.
    const shade = clamp(Math.log2(0.16 / Math.max(1e-6, high)) - cap, 0, 3)
    const want = Math.min(cap + shade, limit, Math.log2(Math.min(0.93 / high, 0.21 / middle)))
    // Dusk stays darker than noon, and deep night stays dark.
    return want < DAYLIGHT ? want : DAYLIGHT + 7 * (1 - Math.exp(-(want - DAYLIGHT) / 8.5))
  }
  function expose(l, view, opts) {
    if (opts.stops !== undefined) {
      stops = opts.stops
      return false
    }
    const now = opts.now ?? performance.now()
    const measure = () => {
      target(METER, [[sensor_]])
      gl.uniform1i(l.meter, 1)
      gl.uniform2f(l.resolution, ...METER)
      triangle()
      gl.uniform1i(l.meter, 0)
    }
    if (!opts.live || stops === undefined) {
      measure()
      gl.readPixels(0, 0, ...METER, gl.RGBA, gl.FLOAT, light)
      stops = goal = judge(incident(view))
      metered = now
      if (fence) gl.deleteSync(fence)
      fence = undefined
      return false
    }
    let fresh = false
    if (fence && gl.getSyncParameter(fence, gl.SYNC_STATUS) === gl.SIGNALED) {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, readings)
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, light)
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
      gl.deleteSync(fence)
      fence = undefined
      const next = judge(incident(view))
      fresh = Math.abs(next - goal) < 0.02
      goal = next
    }
    if (!fence) {
      measure()
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, readings)
      gl.readPixels(0, 0, ...METER, gl.RGBA, gl.FLOAT, 0)
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
      fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
    }
    // Eyes close faster than they open.
    const dt = clamp(now - metered, 0, 100)
    metered = now
    stops += (goal - stops) * (1 - Math.exp(-dt / (goal < stops ? 260 : 520)))
    return !fresh || Math.abs(goal - stops) > 0.01
  }

  // The recorded flight supplies its own camera and Sun.
  const landing = frame(descent.camera[0], descent.camera[1], descent.heading)
  // From the frame of the landing to the axes of the globe.
  const spread = (v) => [0, 1, 2].map((i) => landing[i] * v[0] + landing[3 + i] * v[1] + landing[6 + i] * v[2])
  // Where the Sun of the flight stands overhead.
  function flightSun(t) {
    const s = spread(flight(t).sun)
    return [Math.asin(s[1]) / rad, Math.atan2(s[0], s[2]) / rad]
  }
  function fly(t, opts = {}) {
    useWeather(initial, opts)
    const view = flight(t, opts.look)
    const aspect = canvas.width / canvas.height
    // Match the reference frame. Taller windows see more sky and sea.
    const half = view.lens * Math.max(1, (16 / 9 / aspect) * 0.8)
    maps.tile = maps.localMap = maps.oldMap = undefined
    // A camera that has left the path keeps the light of the moment it left.
    const cam = opts.camera
    let world = landing
    if (cam) {
      world = settle(cam, opts.mapOrigin)
      if (world !== landing) view.sun = toLocal(world, spread(view.sun))
      Object.assign(view, localView(cam, world), { height: cam[2] })
    }
    view.changing = draw(
      {
        ...view,
        world,
        haze: HAZE * (opts.haze ?? 1),
        lens: [half * aspect, half],
        shift: 0,
        bank: world === landing ? 1 : 0,
        time: opts.time ?? t,
      },
      opts,
    )
    return view
  }

  // The pose of the flight as a globe camera, to continue from by hand.
  const across = (aspect) => flight(0).lens * Math.max(1, (16 / 9 / aspect) * 0.8) * aspect * 2
  function flightCamera(t) {
    const { eye, axes, height } = flight(t)
    const n = spread([eye[0], eye[1] + R, eye[2]]).map((v) => v / (R + height))
    const [right, , ahead] = [0, 3, 6].map((i) => spread(axes.slice(i, i + 3)))
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
    const lat = Math.asin(n[1]) / rad,
      lon = Math.atan2(n[0], n[2]) / rad
    const down = -dot(ahead, n)
    const bearing = Math.atan2(dot(ahead, unit(0, lon + 90)), dot(ahead, unit(lat + 90, lon))) / rad
    const at = [lat, lon, height, Math.acos(clamp(down, -1, 1)) / rad, bearing, 0, 24.4]
    const level = pose(at).axes
    at[5] = Math.atan2(dot(right, level.slice(3, 6)), dot(right, level.slice(0, 3))) / rad
    return at
  }

  // Distance to the cloud or ground along one ray, in km, or -1 for open sky.
  const one = gl.createTexture()
  gl.activeTexture(gl.TEXTURE0)
  gl.bindTexture(gl.TEXTURE_2D, one)
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, 1, 1)
  function probe(cam, { sensor, offset }, x, y) {
    if (!state.sun || !maps.fieldMap) return -1
    gl.bindVertexArray(empty)
    bind()
    target(1, [[{ target: gl.TEXTURE_2D, tex: one }]])
    const l = use('probe')
    const { eye, axes } = localView(cam, state.world)
    gl.uniform3fv(l.eye, eye)
    gl.uniformMatrix3fv(l.axes, false, axes)
    gl.uniform2f(l.lens, sensor / 2, (sensor / 2) * (canvas.height / canvas.width))
    gl.uniform1f(l.shift, 2 * offset)
    gl.uniform1f(l.height, cam[2])
    gl.uniform1f(l.texel, sensor / canvas.width)
    gl.uniform1f(l.range, RANGE)
    gl.uniform3f(l.probe, x, y, 1)
    triangle()
    gl.uniform3f(l.probe, 0, 0, 0)
    const out = new Float32Array(4)
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, out)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.bindVertexArray(null)
    return out[0]
  }

  // Keep the origin of the maps near the point in view. It moves in long steps, so
  // small motions reuse the clouds already drawn.
  let anchor
  function settle(cam, mapOrigin) {
    // A saved view can start with the map origin retained from a previous pan.
    if (mapOrigin) return frame(...mapOrigin)
    const p = footprint(cam)
    const eye = unit(cam[0], cam[1])
    const target = unit(p.lat / rad, p.lon / rad)
    // The whole visible cap must fit in the outer stereographic map, even
    // when the center ray grazes the limb. Allow for clouds beyond the horizon.
    const half = 2 * Math.atan(SIZES[LEVELS - 1] / (4 * R))
    const room = half - Math.acos(R / (R + cam[2])) - Math.acos(R / (R + TOP))
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
    const fits = (n) => dot(eye, n) >= Math.cos(room)
    const spot = fits(target) ? target : eye
    const beach = landing.slice(3, 6)
    if (fits(beach) && dot(spot, beach) > Math.cos(1500 / R)) {
      anchor = undefined
      return landing
    }
    const limit = cam[2] > 3000 ? 1400 : cam[2] < 60 ? 600 : 2200
    if (!anchor || !fits(anchor.spot) || dot(spot, anchor.spot) < Math.cos(limit / R)) {
      const origin = spot === eye ? [cam[0], cam[1]] : [p.lat / rad, p.lon / rad]
      anchor = { spot, origin, world: frame(...origin) }
    }
    return anchor.world
  }
  function describe() {
    return {
      mapOrigin: state.world === landing ? undefined : anchor?.origin,
      weatherUTC: new Date(active * 3600000).toISOString(),
      satellite: sky.current?.info.satellite,
      scan: sky.current?.key,
      scanLoading: sky.busy(),
      terrainTiles: maps.localMap ? loaded?.key : undefined,
      lowMemory,
    }
  }
  function render(s, cam, opts = {}, region = regionAt(s, cam)) {
    useWeather(hourOf(s.utc ?? descent.utc), opts, s.id)
    const { width: w, height: h } = canvas
    const wrap = (tex) => tex && { tex, target: gl.TEXTURE_2D }
    maps.tile = wrap(textures.get('assets/' + region + '.webp?v=2')?.tex)
    const streamed = loaded && cam[2] < 4000
    const fade = streamed ? clamp((performance.now() - loaded.start) / 510, 0, 1) : 1
    if (fade === 1 && previous) {
      gl.deleteTexture(previous.tex)
      previous = undefined
    }
    maps.localMap = wrap(streamed && loaded.tex)
    maps.oldMap = wrap(streamed && previous?.tex)
    for (const [path, record] of textures) {
      if (textures.size <= 4) break
      if (record.tex && record.tex !== maps.tile?.tex) {
        gl.deleteTexture(record.tex)
        textures.delete(path)
      }
    }
    const aspect = w / h
    const sensor = opts.sensor ?? (36 / cam[6]) * Math.max(1, aspect / s.aspect)
    const world = settle(cam, opts.mapOrigin)
    const windowOf = (image) => (streamed && image ? [image.x, image.y, image.tiles, image.size] : [0, 0, 0, 0])
    let detail = 0,
      arriving = false
    if (maps.tile) {
      const [west, south, east, north] = bounds[region]
      const center = footprint(cam)
      const dx = Math.abs(((center.lon * 180) / Math.PI - west) / (east - west) - 0.5)
      const dy = Math.abs(((center.lat * 180) / Math.PI - south) / (north - south) - 0.5)
      detail = clamp((1.1 - Math.max(dx, dy)) / 0.6, 0, 1) * clamp((4000 - cam[2]) / 1500, 0, 1)
      const age = opts.live ? clamp((performance.now() - textures.get('assets/' + region + '.webp?v=2').start) / 600, 0, 1) : 1
      detail *= age * age * (3 - 2 * age)
      arriving = age < 1
    }
    const changing = draw(
      {
        ...localView(cam, world),
        world,
        sun: toLocal(world, unit(s.sun[0], s.sun[1] + (opts.sun || 0))),
        height: cam[2],
        haze: HAZE * (opts.haze ?? 1),
        lens: [sensor / 2, sensor / 2 / aspect],
        shift: 2 * (opts.offset || 0),
        bank: world === landing ? 1 : 0,
        time: opts.time,
        detail,
        rect: bounds[region] || [0, 0, 1, 1],
        localRect: windowOf(loaded),
        oldRect: windowOf(previous),
        transition: fade * fade * (3 - 2 * fade),
      },
      opts,
    )
    return changing || fade < 1 || arriving
  }
  const debug = gl.getExtension('WEBGL_debug_renderer_info')
  const software =
    debug && /swiftshader|llvmpipe|software/i.test(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL))
  // Repeat a drawing until all parts of the satellite scan that it needs have arrived.
  async function complete(draw) {
    for (let i = 0; i < 8; i++) {
      draw()
      if (!sky.busy()) return
      await sky.settled()
    }
  }
  return { gl, complete, describe, flightSun, get stops() { return stops }, render, fly, flightCamera, probe, across, prepare, regionAt, stream, forget, software, sky }
}
