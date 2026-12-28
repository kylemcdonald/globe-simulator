import { detailField, source } from './detail.js'
// Everything passed to this renderer is a coarse ABI field, camera geometry or a seed.
// The reference is a separate HTML image and is never uploaded to WebGL.
const vertex = `#version 300 es
out vec2 uv;
void main(){
  vec2 pos=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
  gl_Position=vec4(pos*2.-1.,0.,1.);
  uv=vec2(pos.x,1.-pos.y);
}`

// Pool the 250 m controls into 2 km cells before smoothing. Treat cloud
// types separately so gaps in one deck never pull its top toward the other.
function topSurfaces(raw, low, high) {
  const pooled = new Float32Array(20 * 20 * 4)
  const stride = 160 * 160 * 4
  for (let y = 0; y < 160; y++)
    for (let x = 0; x < 160; x++) {
      const i = (160 * y + x) * 4
      const height = (raw[stride + i] * 18) / 255
      const ice = raw[stride + i + 2] / 255
      const band = raw[3 * stride + i]
      const j = 4 * (20 * (y >> 3) + (x >> 3))
      if (height < 3.1 && ice < 0.2 && band < 4 && raw[i] > 50) {
        pooled[j] += height
        pooled[j + 1]++
      }
      if (height > 5.4 && ice > 0.25 && band > 3) {
        pooled[j + 2] += height
        pooled[j + 3]++
      }
    }
  const tops = new Uint8Array(20 * 20 * 2)
  for (let y = 0; y < 20; y++)
    for (let x = 0; x < 20; x++) {
      let a = 64 * low,
        b = 64,
        c = 64 * high,
        d = 64
      for (let j = Math.max(0, y - 4); j <= Math.min(19, y + 4); j++)
        for (let i = Math.max(0, x - 4); i <= Math.min(19, x + 4); i++) {
          const w = Math.exp(-((x - i) ** 2 + (y - j) ** 2) / 4.5)
          const k = 4 * (20 * j + i)
          a += w * pooled[k]
          b += w * pooled[k + 1]
          c += w * pooled[k + 2]
          d += w * pooled[k + 3]
        }
      const k = 2 * (20 * y + x)
      tops[k] = Math.round((255 * a) / (3.1 * b))
      tops[k + 1] = Math.round((255 * c) / (18 * d))
    }
  return tops
}

export async function renderer(canvas) {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, preserveDrawingBuffer: true })
  if (!gl) throw Error('Cloud lab needs WebGL 2.')
  const volume = !!gl.getExtension('EXT_color_buffer_float')
  const program = gl.createProgram()
  function attach(type, source) {
    const shader = gl.createShader(type)
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader))
    gl.attachShader(program, shader)
  }
  attach(gl.VERTEX_SHADER, vertex)
  attach(gl.FRAGMENT_SHADER, await source(new URL('clouds.frag', import.meta.url)))
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program))
  gl.useProgram(program)
  gl.disable(gl.DITHER)
  const loc = Object.fromEntries(
    [
      'iceFlow',
      'lowProfile',
      'iceProfile',
      'pass',
      'channel',
      'seed',
      'center',
      'angles',
      'widthKm',
      'pixelKm',
      'seconds',
      'focusZ',
      'ceiling',
      'light',
      'detail',
    ].map((name) => [name, gl.getUniformLocation(program, name)]),
  )
  function texture(name, index, target, wrap) {
    const tex = gl.createTexture()
    gl.activeTexture(gl.TEXTURE0 + index)
    gl.bindTexture(target, tex)
    for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER])
      gl.texParameteri(target, p, gl.LINEAR)
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R])
      gl.texParameteri(target, p, wrap)
    gl.uniform1i(gl.getUniformLocation(program, name), index)
    return tex
  }
  texture('controls', 0, gl.TEXTURE_2D_ARRAY, gl.CLAMP_TO_EDGE)
  texture('field', 1, gl.TEXTURE_3D, gl.REPEAT)
  const data = new Uint8Array(64 ** 3 * 4)
  let state = 1234567
  for (let i = 0; i < data.length; i++) {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    data[i] = state >>> 24
  }
  gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, 64, 64, 64, 0, gl.RGBA, gl.UNSIGNED_BYTE, data)
  const layer = texture('columns', 2, gl.TEXTURE_2D, gl.CLAMP_TO_EDGE)
  const size = 1536
  gl.texStorage2D(gl.TEXTURE_2D, 1, volume ? gl.RGBA16F : gl.RGBA8, size, size)
  const lower = texture('lowerColumns', 5, gl.TEXTURE_2D, gl.CLAMP_TO_EDGE)
  gl.texStorage2D(gl.TEXTURE_2D, 1, volume ? gl.RGBA16F : gl.RGBA8, size, size)
  const surfaces = texture('topSurfaces', 6, gl.TEXTURE_2D, gl.CLAMP_TO_EDGE)
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RG8, 20, 20)
  const fb = gl.createFramebuffer()
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb)
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, layer, 0)
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, lower, 0)
  gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1])
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
    throw Error('Incomplete cloud surface buffer')
  gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  const correctionSize = 1280
  const field = texture('residual', 3, gl.TEXTURE_2D, gl.CLAMP_TO_EDGE)
  gl.texStorage2D(gl.TEXTURE_2D, 6, gl.RGBA8, correctionSize, correctionSize)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
  const biasBuffer = gl.createFramebuffer()
  gl.bindFramebuffer(gl.FRAMEBUFFER, biasBuffer)
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, field, 0)
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
    throw Error('Incomplete bias correction buffer')
  gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  await detailField(gl, program, 4)
  let corrected = '',
    baked = ''
  function set(scene, bytes) {
    if (bytes.byteLength !== 160 * 160 * 20) throw Error('Incomplete control maps')
    gl.activeTexture(gl.TEXTURE0)
    gl.texImage3D(
      gl.TEXTURE_2D_ARRAY,
      0,
      gl.RGBA8,
      160,
      160,
      5,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      new Uint8Array(bytes),
    )
    // Aggregate doubled-angle orientations with a preference for high, thin ice.
    const raw = new Uint8Array(bytes)
    const stride = 160 * 160 * 4
    let xx = 0,
      xy = 0,
      total = 0
    for (let i = 0; i < stride; i += 4) {
      const w = raw[stride + i + 2] * raw[3 * stride + i] * Math.max(0, Math.min(1, (102 - raw[i]) / 38))
      xx += (raw[2 * stride + i] - 127.5) * w
      xy += (raw[2 * stride + i + 1] - 127.5) * w
      total += w * 127.5
    }
    const angle = 0.5 * Math.atan2(xy, xx)
    gl.uniform3f(loc.iceFlow, Math.cos(angle), Math.sin(angle), Math.hypot(xx, xy) / Math.max(1, total))
    const r = Math.PI / 180,
      a = scene.sun * r,
      e = scene.elevation * r
    gl.uniform3f(loc.light, Math.sin(a) * Math.cos(e), -Math.cos(a) * Math.cos(e), Math.sin(e))
    gl.uniform1f(loc.focusZ, scene.height)
    const heights = new Uint8Array(bytes, 160 * 160 * 4, 160 * 160 * 4)
    let highest = 0
    for (let i = 0; i < heights.length; i += 4) highest = Math.max(highest, heights[i])
    const { lowKm, lowMps, iceKm, iceMps } = scene.profile ?? {}
    function profile(location, height, velocity) {
      gl.uniform4f(location, height ?? 0, ...(velocity ?? [0, 0]), velocity ? 1 : 0)
    }
    profile(loc.lowProfile, lowKm, lowMps)
    profile(loc.iceProfile, iceKm, iceMps)
    gl.activeTexture(gl.TEXTURE6)
    gl.bindTexture(gl.TEXTURE_2D, surfaces)
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      20,
      20,
      gl.RG,
      gl.UNSIGNED_BYTE,
      topSurfaces(raw, lowKm ?? 1.45, iceKm ?? 7.6),
    )
    const top = (highest * 18) / 255 + 1.4
    gl.uniform1f(loc.ceiling, total > 0 ? Math.max(top, (iceKm ?? 7.6) + 0.6) : top)
    corrected = baked = ''
  }
  function draw({
    pixels = 512,
    width = 32,
    x = 0,
    y = 0,
    seed = 1,
    detail = 1,
    mode = 0,
    channel = 0,
    yaw = 0,
    tilt = 0.76,
    seconds = 0,
  } = {}) {
    if (canvas.width !== pixels || canvas.height !== pixels) canvas.width = canvas.height = pixels
    gl.uniform3f(loc.seed, seed * 13.4, seed * 3.7, seed * 7.3)
    gl.uniform1f(loc.detail, detail)
    gl.uniform1f(loc.seconds, seconds)
    if (mode !== 1 && corrected !== [seed, detail].join()) {
      gl.activeTexture(gl.TEXTURE3)
      gl.bindTexture(gl.TEXTURE_2D, null)
      gl.bindFramebuffer(gl.FRAMEBUFFER, biasBuffer)
      gl.uniform1i(loc.pass, 4)
      gl.viewport(0, 0, correctionSize, correctionSize)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.bindTexture(gl.TEXTURE_2D, field)
      gl.generateMipmap(gl.TEXTURE_2D)
      corrected = [seed, detail].join()
    }
    if (mode === 3 && baked !== [seed, detail].join()) {
      if (!volume) throw Error('The angled view requires EXT_color_buffer_float.')
      gl.activeTexture(gl.TEXTURE5)
      gl.bindTexture(gl.TEXTURE_2D, null)
      gl.activeTexture(gl.TEXTURE2)
      gl.bindTexture(gl.TEXTURE_2D, null)
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb)
      gl.uniform1i(loc.pass, 2)
      gl.viewport(0, 0, size, size)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.bindTexture(gl.TEXTURE_2D, layer)
      gl.activeTexture(gl.TEXTURE5)
      gl.bindTexture(gl.TEXTURE_2D, lower)
      baked = [seed, detail].join()
    }
    gl.uniform1i(loc.pass, mode)
    gl.uniform1i(loc.channel, channel)
    gl.uniform1f(loc.pixelKm, width / pixels)
    gl.uniform1f(loc.widthKm, width)
    gl.uniform2f(loc.center, x, y)
    gl.uniform2f(loc.angles, yaw, tilt)
    gl.viewport(0, 0, pixels, pixels)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }
  return { gl, draw, set, volume }
}
