// The demo film. scripts/film.py opens this page, asks for one frame at a time and encodes
// what comes back. Time is virtual, so a frame may take as long as it needs.
const clock = { ms: 1e6 }
Object.defineProperty(performance, 'now', { value: () => clock.ms })

const { scenes, clamp, rad, unit, pose, frame: localFrame, toLocal, R } = await import('./scenes.js')
const { createRenderer } = await import('./renderer.js')

const FPS = 60
const SHUTTER = 0.5 // Share of each frame that the shutter stays open.
const query = new URLSearchParams(location.search)
const size = Number(query.get('size') || 1080)
const samples = Number(query.get('samples') || 1)

// ---------------------------------------------------------------- helpers
const mix = (a, b, k) => a + (b - a) * k
const smooth = (x) => ((x = clamp(x, 0, 1)), x * x * (3 - 2 * x))
const smoother = (x) => ((x = clamp(x, 0, 1)), x * x * x * (x * (6 * x - 15) + 10))
const between = (t, a, b) => clamp((t - a) / (b - a), 0, 1)
// Interpolate [time, value] pairs with monotone tangents, so nothing overshoots.
function keys(list, t) {
  let i = 0
  while (i < list.length - 2 && t > list[i + 1][0]) i++
  const slope = (k) => (k < 0 || k > list.length - 2 ? undefined : (list[k + 1][1] - list[k][1]) / (list[k + 1][0] - list[k][0]))
  const tangent = (k) => {
    const a = slope(k - 1), b = slope(k)
    if (a === undefined || b === undefined) return a ?? b
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b)
  }
  const [t0, a] = list[i], [t1, b] = list[i + 1], h = t1 - t0
  // A held edge must stay exactly at 1. Rounding the cubic down by even
  // one rounding step would bring the divider back after it has left the frame.
  if (a === b) return a
  const u = clamp((t - t0) / h, 0, 1), v = 1 - u
  return a * (1 + 2 * u) * v * v + b * u * u * (3 - 2 * u) + h * (tangent(i) * u * v * v - tangent(i + 1) * u * u * v)
}
// Follow a great circle from a place, in degrees.
function along(lat, lon, bearing, degrees) {
  const a = lat * rad, b = bearing * rad, d = degrees * rad
  const y = Math.asin(Math.sin(a) * Math.cos(d) + Math.cos(a) * Math.sin(d) * Math.cos(b))
  const x = Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(a), Math.cos(d) - Math.sin(a) * Math.sin(y))
  return [y / rad, lon + x / rad]
}
// The point below a Sun that stands at this bearing and elevation over a place.
const sunOver = (lat, lon, bearing, elevation) => along(lat, lon, bearing, 90 - elevation)
function elevation(sun, lat, lon) {
  const a = unit(...sun), b = unit(lat, lon)
  return Math.asin(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / rad
}
// A camera whose axis meets the ground at a place.
function look(lat, lon, height, tilt, bearing, lens) {
  const reach = Math.asin(((R + height) / R) * Math.sin(tilt * rad)) / rad - tilt
  return [...along(lat, lon, bearing + 180, reach), height, tilt, bearing, 0, lens]
}

// ---------------------------------------------------------------- film
// Averages several exposures of a canvas in linear light. Each has its own moment and
// subpixel offset, which gives motion blur and smooth edges.
function camera(canvas) {
  const gl = canvas.getContext('webgl2')
  const unit0 = gl.getParameter(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS) - 3
  const build = (fs) => {
    const p = gl.createProgram()
    const vs = `#version 300 es
void main(){gl_Position=vec4(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.,0.,1.);}`
    for (const [type, text] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, '#version 300 es\nprecision highp float;precision highp sampler2D;out vec4 frag;\n' + fs]]) {
      const s = gl.createShader(type)
      gl.shaderSource(s, text)
      gl.compileShader(s)
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(s))
      gl.attachShader(p, s)
    }
    gl.linkProgram(p)
    // Asking for a location stalls until the GPU process replies, so ask once.
    const found = new Map()
    return { p, loc: (n) => found.get(n) ?? (found.set(n, gl.getUniformLocation(p, n)), found.get(n)) }
  }
  const adding = build(`uniform sampler2D shot;uniform float weight;
void main(){frag=vec4(pow(texelFetch(shot,ivec2(gl_FragCoord.xy),0).rgb,vec3(2.2))*weight,1.);}`)
  // A picture that fills the frame. `crop` is the part of it to show: left, top, width, height.
  const placing = build(`uniform sampler2D shot;uniform vec4 crop;uniform float weight,side;
void main(){
  vec2 q=vec2(gl_FragCoord.x,side-gl_FragCoord.y)/side;
  frag=vec4(pow(texture(shot,crop.xy+q*crop.zw).rgb,vec3(2.2))*weight,1.);
}`)
  const printing = build(`uniform sampler2D sum,type;uniform float fade,side;
float hash(vec2 p){vec3 q=fract(vec3(p.xyx)*vec3(.1031,.1030,.0973));q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
void main(){
  ivec2 p=ivec2(gl_FragCoord.xy);
  vec3 c=pow(texelFetch(sum,ivec2(p.x,int(side)-1-p.y),0).rgb,vec3(1./2.2));
  vec4 t=texelFetch(type,p,0);
  c=(c*(1.-t.a)+t.rgb)*fade;
  frag=vec4(c+(hash(gl_FragCoord.xy)+hash(gl_FragCoord.yx+71.)-1.)/1023.,1.);
}`)
  const texture = (format, unit) => {
    const tex = gl.createTexture()
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, size, size)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    return tex
  }
  const active = gl.getParameter(gl.ACTIVE_TEXTURE)
  gl.getExtension('EXT_color_buffer_float')
  gl.getExtension('EXT_float_blend')
  // The canvases have no alpha channel, and a copy must match their format.
  const shot = texture(gl.RGB8, unit0), sum = texture(gl.RGBA16F, unit0 + 1), type = texture(gl.RGBA8, unit0 + 2)
  const out = texture(gl.RGB10_A2, unit0 + 2)
  const target = (tex) => {
    const f = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER, f)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0)
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw Error('Incomplete film buffer')
    return f
  }
  const total = target(sum), print = target(out)
  gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  gl.activeTexture(active)
  // Leave the renderer's own state as it was.
  function guard(work) {
    const program = gl.getParameter(gl.CURRENT_PROGRAM), at = gl.getParameter(gl.ACTIVE_TEXTURE), vao = gl.getParameter(gl.VERTEX_ARRAY_BINDING)
    const alignment = gl.getParameter(gl.UNPACK_ALIGNMENT)
    gl.bindVertexArray(null)
    gl.disable(gl.SCISSOR_TEST)
    gl.viewport(0, 0, size, size)
    ;[shot, sum, type].forEach((tex, i) => {
      gl.activeTexture(gl.TEXTURE0 + unit0 + i)
      gl.bindTexture(gl.TEXTURE_2D, tex)
    })
    work()
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.bindVertexArray(vao)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, alignment)
    gl.activeTexture(at)
    gl.useProgram(program)
  }
  const pixels = new Uint32Array(size * size)
  // Add light between two edges, given as shares of the width.
  function add(program, weight, from, to, destination = total) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, destination)
    gl.useProgram(program.p)
    gl.uniform1i(program.loc('shot'), unit0)
    gl.uniform1f(program.loc('weight'), weight)
    const a = Math.round(from * size), b = Math.round(to * size)
    gl.enable(gl.SCISSOR_TEST)
    gl.scissor(a, 0, Math.max(0, b - a), size)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    gl.disable(gl.BLEND)
    gl.disable(gl.SCISSOR_TEST)
  }
  return {
    gl,
    picture(bitmap) {
      const active = gl.getParameter(gl.ACTIVE_TEXTURE)
      const tex = gl.createTexture()
      gl.activeTexture(gl.TEXTURE0 + unit0)
      gl.bindTexture(gl.TEXTURE_2D, tex)
      gl.texStorage2D(gl.TEXTURE_2D, Math.floor(Math.log2(Math.max(bitmap.width, bitmap.height))) + 1, gl.RGBA8, bitmap.width, bitmap.height)
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, bitmap)
      gl.generateMipmap(gl.TEXTURE_2D)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      gl.activeTexture(active)
      return tex
    },
    lay: (tex, crop, { weight = 1, from = 0, to = 1 }) => guard(() => {
      gl.activeTexture(gl.TEXTURE0 + unit0)
      gl.bindTexture(gl.TEXTURE_2D, tex)
      gl.useProgram(placing.p)
      gl.uniform4f(placing.loc('crop'), ...crop)
      gl.uniform1f(placing.loc('side'), size)
      add(placing, weight, from, to)
    }),
    open: () => guard(() => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, total)
      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT)
    }),
    // A stationary comparison uses the same two resolved exposures throughout
    // the wipe. The masks move, but neither field has to be rebuilt per frame.
    hold() {
      let buffer
      guard(() => {
        buffer = target(texture(gl.RGBA16F, unit0))
        gl.clearColor(0, 0, 0, 0)
        gl.clear(gl.COLOR_BUFFER_BIT)
      })
      return buffer
    },
    reveal: (buffer, from, to) => guard(() => {
      const a = Math.round(from * size), b = Math.round(to * size)
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, buffer)
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, total)
      gl.blitFramebuffer(a, 0, b, size, a, 0, b, size, gl.COLOR_BUFFER_BIT, gl.NEAREST)
    }),
    expose: ({ weight = 1, from = 0, to = 1, buffer }) => guard(() => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.activeTexture(gl.TEXTURE0 + unit0)
      gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, size, size)
      add(adding, weight / samples, from, to, buffer)
    }),
    // Packed as 10 bits per channel, red lowest: x2bgr10le in FFmpeg.
    develop(fade) {
      guard(() => {
        gl.activeTexture(gl.TEXTURE0 + unit0 + 2)
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, titles.canvas)
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
        gl.bindFramebuffer(gl.FRAMEBUFFER, print)
        gl.useProgram(printing.p)
        gl.uniform1i(printing.loc('sum'), unit0 + 1)
        gl.uniform1i(printing.loc('type'), unit0 + 2)
        gl.uniform1f(printing.loc('fade'), fade)
        gl.uniform1f(printing.loc('side'), size)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
        gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_INT_2_10_10_10_REV, pixels)
      })
      const error = gl.getError()
      if (error) throw Error('GL error ' + error)
      return pixels
    },
  }
}

// ---------------------------------------------------------------- captions
const titles = Object.assign(document.createElement('canvas'), { width: size, height: size }).getContext('2d')
const font = new FontFace('Film', 'url(assets/inter.woff2)', { weight: '100 900' })
document.fonts.add(await font.load())
// Each caption has a title, a line of detail and an opacity. A wipe has an edge, as a share of
// the width, and names what lies on either side of it.
function letter(list, wipe) {
  const c = titles, u = size / 2160
  c.setTransform(1, 0, 0, 1, 0, 0)
  c.clearRect(0, 0, size, size)
  c.setTransform(u, 0, 0, u, 0, 0)
  c.textBaseline = 'alphabetic'
  c.fillStyle = '#fff'
  c.shadowBlur = 46 * u
  // A second pass deepens the soft shadow, so type stays legible over bright cloud.
  const write = (text, x, y, font, spacing) => {
    c.shadowColor = 'rgba(4,10,20,.62)'
    c.letterSpacing = spacing
    c.font = font
    for (let i = 0; i < 2; i++) c.fillText(text, x, y)
  }
  for (const { title, detail, alpha = 1 } of list) {
    if (alpha <= 0) continue
    c.globalAlpha = alpha
    c.fontVariantNumeric = 'tabular-nums'
    if (title) write(title, 132, detail ? 1936 : 2022, '600 92px Film', '-1.8px')
    c.fontFeatureSettings = '"tnum"'
    if (detail) write(detail, 134, 2022, '450 58px Film', '0px')
  }
  if (wipe) {
    // Clip the labels and draw the line at the same pixel as the two images.
    const column = Math.round(wipe.edge * size)
    const x = column / u, alpha = wipe.alpha ?? 1
    c.globalAlpha = alpha
    const side = (text, at, from, to) => {
      c.save()
      c.beginPath()
      c.rect(from, 0, to - from, 2160)
      c.clip()
      c.textAlign = at < 1080 ? 'left' : 'right'
      write(text, at, 196, '600 64px Film', '-1px')
      c.restore()
    }
    side(wipe.left, 132, 0, x)
    side(wipe.right, 2028, x, 2160)
    if (column > 0 && column < size) {
      c.globalAlpha = 1
      c.shadowColor = 'rgba(4,10,20,.5)'
      c.shadowBlur = 24 * u
      c.fillRect(x - 3, 0, 6, 2160)
    }
  }
  c.globalAlpha = 1
}
// Appear and leave within a span of seconds.
const cue = (t, from, to, ramp = 0.22) => smooth(between(t, from, from + ramp)) * (1 - smooth(between(t, to - ramp, to)))

// ---------------------------------------------------------------- the renderers
// The canvases stay off the page, which would otherwise spend time showing them.
const canvas = document.createElement('canvas')
canvas.width = canvas.height = size
const earth = await createRenderer(canvas)
const film = camera(canvas)
const overview = scenes[0]
const utc = (hour) => hour + ':00:00Z'
// Draw the shared renderer with a camera tuple. Its image plane is `sensor` wide. Every
// part of the satellite scan is in place before the frame counts.
async function shoot({ scene = overview, at, sun, hour, sensor, warm, ...opts }) {
  const s = { ...scene, utc: hour ? utc(hour) : scene.utc, sun: sun ?? scene.sun }
  const region = earth.regionAt(s, at)
  if (warm) await earth.prepare(s, region)
  await earth.complete(() => earth.render(s, at, { sensor: sensor ?? 36 / at[6], offset: 0, ...opts }, region))
}
const ready = (hours) => Promise.all(hours.map((h) => earth.prepare({ utc: utc(h) }, undefined)))
const bitmap = async (url, width) => createImageBitmap(await (await fetch(url)).blob(), width ? { resizeWidth: width, resizeQuality: 'high' } : {})

// ---------------------------------------------------------------- the film
// A shot draws a moment `t` in seconds. `f` is the time of the frame it belongs to, for
// values that rebuild the clouds and may only change once per frame. A shot with `layers`
// is put together from several drawings. Each covers the frame between two edges.
const PACIFIC = '2025-03-10T20'
const date = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })

const opening = {
  name: 'globe',
  seconds: 6.4,
  draw(t, f, opts) {
    const lon = mix(-152, -122, smooth(t / 6.4))
    return shoot({ at: [mix(4, 12, smooth(t / 6.4)), lon, 18900, 0, 0, 0, 35], sun: [-4.27, lon + mix(118, -2.4, smooth(t / 5.2))], hour: PACIFIC, sensor: 0.62, ...opts })
  },
  fade: (t) => smooth(t / 0.5),
  captions: (t) => [
    { title: 'A procedural global cloud simulator', detail: 'in WebGL2', alpha: cue(t, 0.5, 3.3, 0.4) },
    { title: 'Clouds from GOES-18', detail: '10 March 2025, 20:20 UTC', alpha: cue(t, 3.4, 99, 0.3) },
  ],
}

// How the clouds are made, over one line of cumulus near the Line Islands. The camera ends
// where Sentinel-2C was, so its picture can take the place of the simulation.
const SENTINEL = [-10.377217, -151.199442, 786, 3.674519, 71.826723, 71.826723, 590.864742]
const NOON = [-4.26537, -124.395774]
const reach = Math.asin(((R + 786) / R) * Math.sin(SENTINEL[3] * rad)) / rad - SENTINEL[3]
const LINE = along(SENTINEL[0], SENTINEL[1], SENTINEL[4], reach)
const WINDOW = 48 // Width in km of the picture from Sentinel-2C.
const FAR = 11700
const ZOOM = 4.4
function above(t) {
  const span = Math.exp(mix(Math.log(FAR), Math.log(WINDOW), smoother(t / ZOOM)))
  const k = clamp((span - WINDOW) / (FAR - WINDOW), 0, 1)
  const height = 786 * Math.exp(Math.log(18900 / 786) * smooth(Math.log(Math.max(span, 300) / 300) / Math.log(FAR / 300)))
  const at = look(mix(LINE[0], 12, k), mix(LINE[1], -122, k), height, SENTINEL[3] * (1 - k), SENTINEL[4], 35)
  at[5] = at[4]
  // The lens keeps its width at the distance of Sentinel-2C.
  return { at, sensor: (span / WINDOW) * (36 / SENTINEL[6]) * (786 / height) }
}
const START = 1.5 // The camera waits until the picture has replaced the simulation.
const toPicture = (t) => smoother(between(t, 0.15, 1.3))
const toVolume = (t) => smoother(between(t, 6.8, 8.1))
const toDetail = (t) => smoother(between(t, 9.4, 10.8))
const toPhoto = (t) => smoother(between(t, 12.7, 13.9)) - smoother(between(t, 15.4, 16.6))
let sentinel
const making = {
  name: 'making',
  seconds: 17.4,
  load: async () => (sentinel ??= film.picture(await bitmap('weather/maps/passes/line.webp'))),
  layers(t) {
    const scan = { picture: true, hold: t < START ? 'disk' : t >= START + ZOOM ? 'scan' : undefined }
    const volume = { survey: true, finer: 0, hold: 'volume' }
    const detail = { survey: true, finer: 1, hold: t < 16.6 ? 'detail' : undefined }
    const split = (edge, left, right) => [{ ...left, from: 0, to: edge }, { ...right, from: edge, to: 1 }]
    if (t < START) return split(toPicture(t), scan, { hold: 'earth' })
    if (t < 8.2) return split(toVolume(t), volume, scan)
    if (t < 11) return split(toDetail(t), detail, volume)
    return split(toPhoto(t), { image: sentinel, crop: [0, 0, 1, 1] }, detail)
  },
  draw(t, f, opts) {
    const { at, sensor } = above(t - START)
    const progress = smoother(between(t, 16.65, 17.2))
    return shoot({ at: tilt(at, progress, 0.15, at[5]), sensor, sun: NOON, hour: PACIFIC, ...opts })
  },
  // The bottom caption belongs to the revealed layer. Keep the divider clear
  // of it in both directions, including when the Sentinel image slides out.
  captions: (t) => [
    { title: 'It starts with GOES-18', detail: 'A picture from geostationary orbit. 500 m per pixel', alpha: cue(t, 1.2, 6.8, 0.3) },
    { title: 'Volume', detail: 'Height, depth and light, estimated from the scan', alpha: cue(t, 7.7, 9.4, 0.25) },
    { title: 'Procedural detail', alpha: cue(t, 10.25, 12.7, 0.3) },
    { title: 'Sentinel-2C, for comparison', detail: 'The same place within minutes. 10 m per pixel', alpha: cue(t, 13.55, 15.75, 0.3) },
  ],
  wipe(t) {
    if (t < 2) return { edge: toPicture(t), left: 'GOES-18', right: 'Simulation', alpha: cue(t, 0.1, 1.5) }
    if (t < 9) return { edge: toVolume(t), left: 'Volume', right: 'GOES-18', alpha: cue(t, 6.7, 8.3) }
    if (t < 12) return { edge: toDetail(t), left: 'Procedural detail', right: 'Volume', alpha: cue(t, 9.25, 11.05) }
    return { edge: toPhoto(t), left: 'Sentinel-2C', right: 'Simulation', alpha: cue(t, 12.6, 16.8) }
  },
}

// Down to the same line of clouds.
const SINK = [[0, 90], [2.4, 22], [4.6, 6], [7, 2.6]]
const LEAN = [[0, 38], [2.4, 62], [4.6, 76], [7, 82]]
const AWAY = [[0, 0], [2.4, 1.5], [4.6, 1.5], [7, 0]]
const dive = {
  name: 'dive',
  seconds: 7,
  draw(t, f, opts) {
    const bearing = mix(300, 335, smooth(t / 7))
    const place = along(...LINE, 150, keys(AWAY, t) / 111.2)
    const height = keys(SINK, t), tilt = keys(LEAN, t)
    const at = look(...place, height, Math.min(tilt, 68), bearing, 26)
    at[3] = tilt
    return shoot({ at, sun: sunOver(...LINE, mix(238, 246, t / 7), mix(44, 24, t / 7)), hour: PACIFIC, ...opts })
  },
  captions: (t) => [{ title: 'The same clouds, from the side', alpha: cue(t, 0.1, 99, 0.3) }],
}

// Descend on a circle centered at the first ground hit of the optical axis.
// The axis runs parallel to the horizon in oblique shots. Near overhead,
// turn it toward screen horizontal to account for the photograph's roll.
function tilt(at, progress, compression, axis = 0) {
  if (progress === 0) return at
  const [lat, lon, height, nadir, bearing, roll, lens] = at
  const { eye, axes } = pose([lat, lon, height, nadir, bearing, axis])
  const forward = axes.slice(6)
  const along = (R + height) * Math.cos(nadir * rad)
  const depth = Math.sqrt(along * along - height * (2 * R + height))
  const range = along - depth
  // Project the target's radius onto the arc plane. Its component along
  // the line of sight sets the apparent area of a small patch of ground.
  // Reduce that area by the chosen fraction without crossing the horizon.
  const side = (R + height) * Math.sin(nadir * rad) * Math.cos(axis * rad)
  const end = Math.acos((1 - compression) * depth / Math.hypot(depth, side))
  const angle = progress * (end - Math.atan2(side, depth))
  const ahead = forward.map((v, i) => v * Math.cos(angle) + axes[i + 3] * Math.sin(angle))
  // Keep eye + range * forward invariant, including in the rolled photographs.
  const next = eye.map((v, i) => v + range * (forward[i] - ahead[i]))
  const radius = Math.hypot(...next)
  const y = Math.asin(next[1] / radius) / rad, x = Math.atan2(next[0], next[2]) / rad
  const [east, up, north] = toLocal(localFrame(y, x), ahead)
  const result = [y, x, radius - R, Math.acos(clamp(-up, -1, 1)) / rad, Math.atan2(east, north) / rad, 0, lens]
  // Carry the same rotation axis through the changing local reference frame.
  const [rightX, rightY] = toLocal(pose(result).axes, axes.slice(0, 3))
  result[5] = roll - axis + Math.atan2(rightY, rightX) / rad
  return result
}

// Photographs from the Space Station, and the simulation from the same point.
const EDGE = [[0, 0], [0.6, 0], [1.5, 0.5], [2.1, 0.56], [3, 1], [9, 1]]
function photo(id, seconds, { compression = 0.23, axis = 0 } = {}) {
  const s = scenes.find((s) => s.id === id)
  const sensor = 36 / s.camera[6] / s.aspect
  let tex, stops
  // The film shows the central square of the photograph.
  const crop = [(1 - 1 / s.aspect) / 2, 0, 1 / s.aspect, 1]
  const edge = (t) => keys(EDGE, t)
  return {
    name: 'photo-' + id,
    seconds,
    load: async () => (tex ??= film.picture(await bitmap(`references/iss072e${id}.jpg`, Math.round(size * s.aspect)))),
    layers: (t) => [{ image: tex, crop, from: edge(t), to: 1 }, { from: 0, to: edge(t) }],
    async draw(t, f, opts) {
      const at = tilt(s.camera, smoother(between(t, 3.05, seconds - 0.2)), compression, axis)
      await shoot({ scene: s, at, sensor, stops, ...opts })
      // Hold the exposure of the matched photograph throughout the tilt.
      stops ??= earth.stops
    },
    captions: () => [{ title: s.title, detail: `NASA ISS072-E-${id}, ${date.format(new Date(s.utc))}` }],
    wipe: (t) => ({ edge: edge(t), left: 'Simulation', right: 'NASA photograph' }),
  }
}
const photos = [
  photo(1000000, 4.6, { axis: 30 }),
  photo(421839, 4, { axis: 30 }),
  photo(617674, 4),
  photo(394498, 4, { axis: 90 }),
  photo(420661, 4, { compression: 0.52 }), // At the target the camera starts just 3.3° above the horizon.
  photo(394484, 4),
]

// Low over the Pacific, in the clouds of GOES-18.
const low = (name, title, seconds, view, travel, sun) => ({
  name,
  seconds,
  draw(t, f, opts) {
    const at = view.slice()
    ;[at[0], at[1]] = along(view[0], view[1], view[4], (travel * t) / 111.2)
    return shoot({ at, sun: sun(t / seconds, view), hour: PACIFIC, time: t, ...opts })
  },
  captions: (t) => [{
    title,
    detail: name === 'evening' ? `Sun at ${Math.max(0, Math.round(elevation(sun(t / seconds, view), view[0], view[1])))}°` : undefined,
  }],
})
const day = () => NOON
const lows = [
  low('cyclone', 'North Pacific cyclone', 3.4, [30, -128, 420, 58, -30, 0, 24], 42, day),
  low('anvils', 'Storm anvils', 2.8, [-13, -153.2, 14, 76, 200, 0, 24], 3.4, () => [-4.27, -85]),
  low('cumulus', 'Trade cumulus', 3.2, [-9.6, -151.2, 2.2, 80, 60, 0, 24], 1.1, day),
  low('evening', 'Any time of day', 5, [-9.6, -151.2, 4, 80, 262, 0, 26], 1.3, (k, v) => sunOver(v[0], v[1], mix(280, 268, k), keys([[0, 44], [0.45, 17], [0.8, 4], [1, 0.8]], k))),
]

const FLIGHT = [[0, 0], [3.9, 11], [6.6, 15.2], [10, 19.4], [11.4, 21.4], [14.5, 25.98]]
const descent = {
  name: 'descent',
  seconds: 14.5,
  load: () => ready([PACIFIC]),
  // Detail and exposure settle at the pace of the flight.
  pace: (t) => keys(FLIGHT, t),
  draw: (t, f, { warm, ...opts }) => earth.complete(() => earth.fly(keys(FLIGHT, t), { ...opts, time: t })),
  captions: (t) => [
    { title: 'Orbit to sea level', alpha: cue(t, 0.1, 11, 0.35) },
    { detail: 'kylemcdonald.github.io/globe-simulator', alpha: cue(t, 11.3, 99, 0.5) },
  ],
  fade: (t) => 1 - smooth(between(t, 13.7, 14.4)),
}

const shots = [opening, making, dive, ...photos, ...lows, descent]
window.shots = shots.map((s) => ({ name: s.name, frames: Math.round(s.seconds * FPS) }))

// ---------------------------------------------------------------- frames
const halton = (i, b) => {
  let f = 1, r = 0
  for (; i > 0; i = Math.floor(i / b)) r += (f /= b) * (i % b)
  return r
}
// Offsets within a pixel, in an order unrelated to time.
const offsets = Array.from({ length: samples }, (_, i) => (samples > 1 ? [halton(((i * 5) % samples) + 1, 2) - 0.5, halton(((i * 5) % samples) + 1, 3) - 0.5] : [0, 0]))
let loaded, sending, drawn
const held = new Map()
window.frame = async (index, n, first) => {
  const shot = shots[index]
  const pace = shot.pace ?? ((t) => t)
  const whole = [{ from: 0, to: 1 }]
  const layersAt = shot.layers ?? (() => whole)
  if (loaded !== shot || first) {
    loaded = shot
    held.clear()
    await shot.load?.()
    // Fetch what the shot will need along its way, so that nothing arrives late.
    const last = Math.round(shot.seconds * FPS)
    for (let k = 0; n === 0 && k < last; k += 12) {
      const { from, to, image, crop, hold, ...change } = layersAt(k / FPS).find((l) => !l.image && l.to > l.from) ?? {}
      await shot.draw(k / FPS, k / FPS, { warm: true, live: false, now: clock.ms, ...change })
      if (k % 48 === 0) gc()
    }
    shot.origin = clock.ms += 1e5
    drawn = false
  }
  film.open()
  const f = n / FPS
  const layers = layersAt(f).filter((l) => l.to > l.from)
  // Two versions of the clouds in one frame cannot both ease, so each is complete at once.
  const eases = layers.filter((l) => !l.image).length === 1
  for (const { from, to, image, crop, hold, ...change } of layers) {
    if (image) {
      film.lay(image, crop, { from, to })
      continue
    }
    if (hold && held.has(hold)) {
      film.reveal(held.get(hold), from, to)
      continue
    }
    const exposure = hold ? { buffer: film.hold() } : { from, to }
    for (let i = 0; i < samples; i++) {
      const t = f + (((i + 0.5) / samples) * SHUTTER) / FPS
      clock.ms = shot.origin + 1000 * pace(t)
      // The first view of a shot is complete at once. Later ones ease, as in the app.
      await shot.draw(t, f, { live: !hold && eases && drawn, now: clock.ms, nudge: offsets[i], grain: [5 * i, 3 * i], ...change })
      drawn = true
      film.expose(exposure)
      // The exposure meter answers in a later task.
      await new Promise((r) => setTimeout(r, 0))
    }
    if (hold) {
      held.set(hold, exposure.buffer)
      film.reveal(exposure.buffer, from, to)
    }
  }
  letter(shot.captions(f), shot.wipe?.(f))
  const pixels = film.develop(shot.fade?.(f) ?? 1)
  await sending
  // Chromium uploads a blob twenty times as fast as an array.
  sending = fetch('/frame', { method: 'POST', body: new Blob([pixels]) }).then((r) => {
    if (!r.ok) throw Error('The encoder stopped')
  })
  // A blob keeps its memory until it is collected. Long shots would run out.
  if (n % 16 === 15) gc()
  return earth.stops
}
window.settled = () => sending
