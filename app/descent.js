import { clouds, flight, LENGTH } from './flight.js'
import * as passes from './descent-passes.js'

const LEVELS = 5
const SIZES = [16, 64, 256, 1024, 4096]
const PEAK = 256
const DISTANCE = 0.36 // Level centers sit ahead of the viewer, as a fraction of their width.

// One continuous flight. All passes draw into the viewer's WebGL context and
// restore the default framebuffer, so either renderer can follow the other.
export async function createDescent(gl, get, image) {
  if (!gl.getExtension('EXT_color_buffer_float')) throw Error('This view needs floating-point render targets.')
  gl.getExtension('OES_texture_float_linear')
  const small = matchMedia('(pointer: coarse)').matches || navigator.deviceMemory <= 4
  const FIELD = small ? 1024 : 2048
  const SHADE = small ? 512 : 1024
  const [common, frag, bitmap] = await Promise.all([
    get('descent.glsl').then((r) => r.text()),
    get('descent.frag').then((r) => r.text()),
    image('assets/descent.png'),
  ])
  const canvas = document.createElement('canvas')
  canvas.width = bitmap.width
  canvas.height = bitmap.height
  const context = canvas.getContext('2d')
  context.drawImage(bitmap, 0, 0)
  const puffs = clouds(context.getImageData(0, 0, bitmap.width, bitmap.height))
  bitmap.close()

  const head = '#version 300 es\n' + common + '\n'
  const lit = /* A visible Sun drives lens scatter. Evaluate it once per frame. */ `
uniform vec3 eye;uniform float height;
flat out float solarDisk;
void main(){
  vec2 m=ground(eye),s=vec2(-1.,0.);
  for(int l=0;l<LEVELS;l++){
    vec2 q=(m-levels[l].xy)/levels[l].z+.5;
    if(max(abs(q.x-.5),abs(q.y-.5))<.49||l==LEVELS-1){s=textureLod(shadeMap,vec3(q,float(l)),0.).xy;break;}
  }
  float w=.12+.006*s.y;
  solarDisk=smoothstep(-w,w,height-s.x);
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
  const samplers = ['fieldMap', 'peakMap', 'shadeMap', 'transMap', 'bounceMap', 'noiseMap', 'veilMap', 'wave0', 'wave1', 'wave2', 'rawMap', 'previous']
  const programs = {
    noise: start(passes.noise),
    transmittance: start(passes.transmittance),
    bounce: start(passes.bounce),
    puff: start(passes.puffFragment, passes.puffVertex),
    slope: start(passes.slope),
    shade: start(passes.shade),
    waves: start(passes.waves),
    image: start(frag, lit),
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
    samplers.forEach((s, i) => loc[s] && gl.uniform1i(loc[s], i))
    programs[name] = { program, loc }
  }

  const maps = {}
  function texture(name, target, format, size, { layers = 0, mip = false, wrap = false, linear = true } = {}) {
    const tex = (maps[name] = { tex: gl.createTexture(), target })
    const [w, h = w] = [].concat(size)
    gl.activeTexture(gl.TEXTURE0 + samplers.indexOf(name))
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
  const array = gl.TEXTURE_2D_ARRAY
  texture('noiseMap', gl.TEXTURE_3D, gl.RGBA8, 128, { layers: 128, mip: true, wrap: true })
  texture('transMap', gl.TEXTURE_2D, gl.RGBA16F, [512, 128])
  texture('bounceMap', gl.TEXTURE_2D, gl.RGBA16F, [64, 32])
  const exact = gl.getExtension('EXT_float_blend')
  texture('rawMap', array, exact ? gl.RGBA32F : gl.RGBA16F, FIELD, { layers: 1, linear: false })
  texture('fieldMap', array, gl.RGBA16F, FIELD, { layers: LEVELS })
  texture('veilMap', array, gl.R16F, FIELD, { layers: LEVELS })
  texture('peakMap', array, gl.RG16F, PEAK, { layers: LEVELS, linear: false })
  texture('shadeMap', array, gl.RG16F, SHADE, { layers: LEVELS })
  texture('previous', array, gl.RG16F, SHADE, { layers: LEVELS })
  maps.scratch = maps.previous
  for (let i = 0; i < 3; i++) texture('wave' + i, gl.TEXTURE_2D, gl.RGBA16F, 512, { mip: true, wrap: true })

  const fbo = gl.createFramebuffer()
  const empty = gl.createVertexArray()
  const domes = gl.createVertexArray()
  gl.bindVertexArray(domes)
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
  gl.bufferData(gl.ARRAY_BUFFER, puffs, gl.STATIC_DRAW)
  for (const i of [0, 1]) {
    gl.enableVertexAttribArray(i)
    gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 32, 16 * i)
    gl.vertexAttribDivisor(i, 1)
  }
  gl.bindVertexArray(null)

  const windows = SIZES.map((size) => [1e9, 1e9, size, size / FIELD])
  const state = { haze: 1 }
  function bind() {
    samplers.forEach((name, i) => {
      gl.activeTexture(gl.TEXTURE0 + i)
      // A program may not sample a texture of another type from its unit.
      for (const target of [gl.TEXTURE_2D, array, gl.TEXTURE_3D])
        gl.bindTexture(target, maps[name]?.target === target ? maps[name].tex : null)
    })
  }
  function use(name) {
    const { program, loc } = programs[name]
    gl.useProgram(program)
    if (loc.levels) gl.uniform4fv(loc.levels, windows.flat())
    if (loc.sun) gl.uniform3fv(loc.sun, state.sun)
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
    gl.activeTexture(gl.TEXTURE0 + samplers.indexOf(unit))
    gl.bindTexture(maps[unit].target, null)
  }
  const attach = (unit, map = maps[unit]) => {
    gl.activeTexture(gl.TEXTURE0 + samplers.indexOf(unit))
    gl.bindTexture(map.target, map.tex)
  }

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

  function splat(level) {
    const [x, z, size, texel] = windows[level]
    detach('rawMap')
    detach('peakMap')
    const { puff } = programs
    gl.useProgram(puff.program)
    gl.bindVertexArray(domes)
    gl.enable(gl.BLEND)
    gl.blendEquation(gl.MAX)
    gl.blendFunc(gl.ONE, gl.ONE)
    gl.uniform4f(puff.loc.window, x, z, size, texel)
    gl.uniform1f(puff.loc.grow, 0)
    target(FIELD, [[maps.rawMap, 0]])
    gl.clearBufferfv(gl.COLOR, 0, [-1, -30, -30, 0])
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, puffs.length / 8)
    gl.uniform4f(puff.loc.window, x, z, size, size / PEAK)
    gl.uniform1f(puff.loc.grow, 1.6)
    target(PEAK, [[maps.peakMap, level]])
    gl.clearBufferfv(gl.COLOR, 0, [-1, 0, 0, 0])
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, puffs.length / 8)
    gl.disable(gl.BLEND)
    gl.blendEquation(gl.FUNC_ADD)
    gl.bindVertexArray(empty)
    attach('rawMap')
    attach('peakMap')
    detach('fieldMap')
    detach('veilMap')
    const l = use('slope')
    gl.uniform1f(l.layer, level)
    // The raw target has one layer and is reused by every level.
    target(FIELD, [[maps.fieldMap, level], [maps.veilMap, level]])
    triangle()
    attach('fieldMap')
    attach('veilMap')
  }
  function shadows() {
    const l = use('shade')
    const length = Math.hypot(state.sun[0], state.sun[2])
    gl.uniform2f(l.course, state.sun[0] / length, state.sun[2] / length)
    gl.uniform1f(l.reach, state.reach)
    const steps = Math.log2(SHADE)
    for (let level = LEVELS - 1; level >= 0; level--) {
      gl.uniform1f(l.layer, level)
      let from = maps.scratch, to = maps.shadeMap
      for (let i = -1; i <= steps; i++) {
        // Ping-pong so that the final pass lands in shadeMap. It also reads
        // the finished next level, which is why that level lives in both.
        const last = i === steps
        attach('previous', from)
        attach('shadeMap', last || i < 0 ? from : from)
        gl.uniform1f(l.first, i < 0 ? 1 : 0)
        gl.uniform1f(l.final, last ? 1 : 0)
        gl.uniform1f(l.stride, 2 ** Math.max(0, i))
        target(SHADE, [[to, level]])
        triangle()
        ;[from, to] = [to, from]
      }
      // Passes = steps + 2. Copy the result so both arrays hold it.
      gl.readBuffer(gl.COLOR_ATTACHMENT0)
      attach('previous', to)
      gl.copyTexSubImage3D(array, 0, 0, 0, level, 0, 0, SHADE, SHADE)
    }
    attach('previous', maps.scratch)
    attach('shadeMap')
  }

  let ready = false, shaded = '', lastHaze
  function prepare(view, haze) {
    state.haze = haze
    if (haze !== lastHaze) air()
    lastHaze = haze
    let moved = false
    windows.forEach((w, level) => {
      const size = w[2]
      const x = view.x + Math.sin(view.yaw) * size * DISTANCE, z = view.z + Math.cos(view.yaw) * size * DISTANCE
      // A view that cannot resolve a level leaves it where it is.
      if (ready && view.height > size * 1.6) return
      if (Math.max(Math.abs(x - w[0]), Math.abs(z - w[1])) < size * 0.07) return
      const snap = (size / FIELD) * 32
      w[0] = Math.round(x / snap) * snap
      w[1] = Math.round(z / snap) * snap
      splat(level)
      moved = true
    })
    // Shadows reach 44 km below the cloud tops and 4,000 km from above them.
    const u = Math.max(0, Math.min(1, (view.height - 8) / 9))
    state.reach = 44 * (4000 / 44) ** (u * u * (3 - 2 * u))
    const key = [...view.sun.map((v) => v.toFixed(5)), state.reach.toFixed(1)].join()
    if (moved || key !== shaded) shadows()
    shaded = key
    ready = true
  }
  function render(t, opts = {}) {
    const { width: w, height: h } = gl.canvas
    const view = opts.view || flight(t, opts.look)
    state.sun = view.sun
    bind()
    gl.bindVertexArray(empty)
    prepare(view, view.haze * (opts.haze ?? 1))
    if (view.height < 60) {
      for (let i = 0; i < 3; i++) detach('wave' + i)
      const l = use('waves')
      gl.uniform1f(l.time, opts.time ?? t)
      target(512, [[maps.wave0], [maps.wave1], [maps.wave2]])
      triangle()
      for (let i = 0; i < 3; i++) {
        attach('wave' + i)
        gl.generateMipmap(gl.TEXTURE_2D)
      }
    }
    target(1, [])
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, w, h)
    const l = use('image')
    gl.uniform3fv(l.eye, view.eye)
    gl.uniformMatrix3fv(l.axes, false, view.axes)
    gl.uniform2f(l.resolution, w, h)
    // Match the reference frame. Taller windows see more sky and sea.
    const aspect = w / h
    const half = view.lens * Math.max(1, 16 / 9 / aspect * 0.8)
    gl.uniform2f(l.lens, half * aspect, half)
    gl.uniform1f(l.height, view.height)
    gl.uniform1f(l.exposure, view.exposure + (opts.exposure ?? 0))
    gl.uniformMatrix3fv(l.response, false, view.response)
    gl.uniform1f(l.seaTime, opts.time ?? t)
    triangle()
    gl.bindVertexArray(null)
    return view
  }
  return { render, length: LENGTH, count: puffs.length / 8 }
}
