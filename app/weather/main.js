import { comparisons } from './compare.js?v=4'
import { basis, clamp, D, dot, engine, R } from './engine.js?v=4'

const $ = (id) => document.getElementById(id)
const canvas = $('atlas'),
  controls = $('controls')
const { sin, cos, asin, atan2, sqrt, hypot, exp, log, min, max } = Math
const wrap = (x) => ((((x + 180) % 360) + 360) % 360) - 180
const ease = (x) => x * x * (3 - 2 * x)
const blend = (a, b, x) => a + (b - a) * x
const calm = matchMedia('(prefers-reduced-motion: reduce)')
const clampLat = (x) => clamp(x, -89.9999, 89.9999)
const globeSpan = () => 15900 * max(1, innerHeight / innerWidth)
const minimum = 2
const places = [
  ['Pacific overview', -128, 9, 0, 'GOES-18'],
  ['Trade cumulus', -151.6, -9.4, 24, 'Line Islands'],
  ['North Pacific spiral', -126.18, 31.36, 1800, 'Off California'],
  ['Tropical towers', -155.4, -10.5, 240, 'South Pacific'],
  ['Southern curl', -111.55, -30.29, 1550, 'West of Chile'],
  ['Across the date line', 178.6, 39.3, 2600, 'North Pacific'],
  ['Earth at night', 19, 23, 12300, 'Africa & Europe'],
  ['The Arctic', -33, 85.5, 4500, 'Polar forecast'],
  ['Hawaiʻi', -154.28, 19.35, 150, 'East of the Big Island'],
]
const params = new URLSearchParams(location.search)
function read(name, fallback) {
  const v = Number(params.get(name))
  return params.has(name) && Number.isFinite(v) ? v : fallback
}
const camera = {
  lon: wrap(read('lon', -128)),
  lat: clampLat(read('lat', 9)),
  span: clamp(read('km', globeSpan()), minimum, globeSpan()),
  mode: clamp(Math.floor(read('layer', 0)), 0, 2),
  detail: read('detail', 1) ? 1 : 0,
  seed: clamp(Math.floor(read('seed', 1)), 1, 999),
}
let weather,
  scheduled = false,
  flight,
  zoom,
  saveTimer,
  spaceDown = false
const pair = comparisons({ canvas, camera, fly, schedule, stop: input, leave: resize })
const touches = new Map()
const layers = $('layers').querySelectorAll('button')
const detailPanel = document.querySelector('.detailActions')
const coord = (v, positive, negative) =>
  Math.abs(v).toFixed(camera.span < 140 ? 4 : 2) + '° ' + (v < 0 ? negative : positive)
function updateURL() {
  const url = new URL(location.href)
  url.search = ''
  for (const [k, v] of Object.entries(
    pair.active
      ? pair.params()
      : {
          lon: camera.lon.toFixed(6),
          lat: camera.lat.toFixed(6),
          km: camera.span.toFixed(3),
          layer: camera.mode,
          detail: camera.detail,
          seed: camera.seed,
        },
  ))
    url.searchParams.set(k, v)
  history.replaceState(null, '', url)
}
function schedule() {
  if (!scheduled && weather) {
    scheduled = true
    requestAnimationFrame(draw)
  }
}
function input() {
  $('hint').classList.add('faded')
  zoom = flight = null
  schedule()
}
function resize(event) {
  if (pair.active) {
    schedule()
    return
  }
  const full = event && Number($('range').value) === 0 && weather
  const ratio = min(devicePixelRatio, 2600 / max(innerWidth, innerHeight))
  canvas.width = Math.round(innerWidth * ratio)
  canvas.height = Math.round(innerHeight * ratio)
  camera.span = full ? globeSpan() : min(camera.span, globeSpan())
  schedule()
}
function readout(status) {
  const { mode, span, lat, lon } = camera
  const { px, mu, g, coverage } = status
  const edge = g > 0.2 && g < 0.37
  const source =
    g >= 0.37
      ? 'GOES-18'
      : edge
        ? coverage > 0.6
          ? 'GOES + GridSat'
          : 'GOES + GFS'
        : coverage > 0.6
          ? 'GridSat-B1'
          : coverage > 0.05
            ? 'GridSat + GFS'
            : 'GFS forecast'
  $('sensor').textContent = source
  $('time').textContent =
    '10 Mar 2025 · ' +
    (g >= 0.37 ? '20:20' : edge ? '20–21' : coverage > 0.6 ? '21:00' : '20:00') +
    ' UTC'
  $('where').textContent = coord(lat, 'N', 'S') + '  ' + coord(lon, 'E', 'W')
  const fraction = 1 - ease(clamp((px - 0.095) / 0.415, 0, 1))
  const fine = mode === 0 && px < 0.51
  const active = camera.detail && !spaceDown
  let kind =
    mode === 1 && g > 0.2
      ? mu > 0.12
        ? 'B02 · Visible red'
        : 'B02 · No daylight'
      : mode !== 0
        ? g > 0.2
          ? 'B13 · Clean infrared'
          : coverage > 0.6
            ? 'Thermal infrared'
            : 'Modeled cloud field'
        : fine && active
          ? 'Procedural detail'
          : px < 1.97
            ? 'Modeled cloud field'
            : g > 0.2 && mu > 0.36
              ? 'Visible composite'
              : coverage < 0.05 && g < 0.2
                ? 'Forecast composite'
                : 'Infrared composite'
  if (status.missing) kind += ' · overview only'
  $('kind').textContent = kind
  $('activity').classList.toggle('loading', status.busy)
  $('activity').title = status.busy ? 'Loading nearby GOES tiles' : 'Local data ready'
  $('range').value = (1000 * log(globeSpan() / span)) / log(globeSpan() / minimum)
  $('range').setAttribute('aria-valuetext', span.toFixed(1) + ' km across the center vertically')
  $('in').disabled = span <= minimum
  $('out').disabled = span >= globeSpan()
  $('dive').textContent = span <= 180 ? 'Return to orbit' : 'Dive into clouds'
  pair.locate()
  const km = span / innerHeight
  const ideal = (innerWidth > 600 ? 140 : 86) * km
  const magnitude = 10 ** Math.floor(Math.log10(ideal))
  const length = magnitude * (ideal / magnitude > 5 ? 5 : ideal / magnitude > 2 ? 2 : 1)
  $('scale').firstElementChild.textContent =
    length < 1 ? Math.round(1000 * length) + ' m' : length.toLocaleString('en-US') + ' km'
  $('scale').lastElementChild.style.width = length / km + 'px'
  detailPanel.hidden = !fine
  $('generate').setAttribute('aria-pressed', Boolean(active))
  $('shuffle').disabled = !active
  $('blend').textContent = active ? Math.round(fraction * 100) + '%' : 'off'
  for (const b of layers) b.setAttribute('aria-pressed', Number(b.value) === mode)
}
function draw(now) {
  scheduled = false
  if (flight) {
    const { from, to, start, time, peak } = flight
    const t = clamp((now - start) / time, 0, 1)
    const k = ease(t)
    camera.lon = wrap(from.lon + wrap(to.lon - from.lon) * k)
    camera.lat = blend(from.lat, to.lat, k)
    const altitude = peak
      ? t < 0.45
        ? blend(log(from.span), log(peak), ease(t / 0.45))
        : blend(log(peak), log(to.span), ease((t - 0.45) / 0.55))
      : blend(log(from.span), log(to.span), k)
    camera.span = clamp(exp(altitude), minimum, globeSpan())
    if (t >= 1) {
      Object.assign(camera, to)
      const arrived = flight.arrived
      flight = null
      arrived?.()
    } else schedule()
  }
  if (zoom) {
    const { from, to, anchor, x, y, start } = zoom
    const t = clamp((now - start) / 200, 0, 1)
    camera.span = t === 1 ? to : exp(blend(log(from), log(to), 1 - (1 - t) ** 3))
    if (anchor) pin(anchor, x, y)
    if (t === 1) zoom = null
    else schedule()
  }
  if (pair.active) pair.draw(weather, spaceDown)
  else readout(weather.draw({ ...camera, detail: spaceDown ? 0 : camera.detail }))
  if (!flight && !zoom && !touches.size) {
    clearTimeout(saveTimer)
    saveTimer = setTimeout(updateURL, 300)
  }
}
function fly(lon, lat, km, duration = 1850, arrived) {
  input()
  canvas.focus({ preventScroll: true })
  const target = {
    lon: wrap(lon),
    lat: clampLat(lat),
    span: clamp(km || globeSpan(), minimum, globeSpan()),
  }
  const distance = R * Math.acos(clamp(dot(basis(camera.lon, camera.lat)[2], basis(lon, lat)[2]), -1, 1))
  const peak = distance > 0.8 * max(camera.span, target.span) ? min(globeSpan(), distance * 1.5) : 0
  if (calm.matches) {
    Object.assign(camera, target)
    arrived?.()
  } else
    flight = { to: target, from: { ...camera }, start: performance.now(), time: duration, peak, arrived }
  schedule()
}
function home() {
  fly(-128, 9, 0, 1350)
}
function dive() {
  if (camera.span <= 180) {
    fly(camera.lon, camera.lat, 0, 2500)
    return
  }
  camera.mode = 0
  camera.detail = 1
  const overview =
    camera.span > 0.87 * globeSpan() &&
    Math.abs(camera.lat - 9) < 2 &&
    Math.abs(wrap(camera.lon + 128)) < 2
  if (overview) fly(-151.6, -9.4, 24, 4700)
  else fly(camera.lon, camera.lat, 20, camera.span > 2500 ? 3600 : 2100)
}
// Invert the orthographic view. Pinning the picked point rather than a
// screen delta keeps a cloud under the pointer even near the disk's limb.
function plane(x, y) {
  const s = camera.span / innerHeight / R
  return [(x - innerWidth / 2) * s, (innerHeight / 2 - y) * s]
}
function pick(x, y) {
  const [a, b] = plane(x, y)
  if (a * a + b * b >= 1) return null
  const c = sqrt(1 - a * a - b * b)
  const [u, v, w] = basis(camera.lon, camera.lat)
  const p = u.map((n, i) => a * n + b * v[i] + c * w[i])
  return { lon: atan2(p[1], p[0]) / D, lat: asin(clamp(p[2], -1, 1)) / D }
}
function pin(anchor, x, y) {
  let [a, b] = plane(x, y)
  const distance = max(1, hypot(a, b) / 0.9999)
  a /= distance
  b /= distance
  const c = sqrt(max(0, 1 - a * a - b * b))
  const h = asin(clamp(sin(anchor.lat * D) / hypot(b, c), -1, 1))
  const offset = atan2(b, c)
  const options = [h, Math.PI - h, -Math.PI - h]
    .map((p) => p - offset)
    .filter((p) => Math.abs(p) <= Math.PI / 2 + 0.00001)
  const latitude =
    options.sort((m, n) => Math.abs(m - camera.lat * D) - Math.abs(n - camera.lat * D))[0] ?? h - offset
  camera.lat = clampLat(latitude / D)
  camera.lon = wrap(anchor.lon - atan2(a, c * cos(latitude) - b * sin(latitude)) / D)
}
function scale(factor, x = innerWidth / 2, y = innerHeight / 2) {
  const to = clamp((zoom?.to ?? camera.span) * factor, minimum, globeSpan())
  const anchor = pick(x, y)
  input()
  if (calm.matches) {
    camera.span = to
    if (anchor) pin(anchor, x, y)
  } else zoom = { from: camera.span, to, anchor, x, y, start: performance.now() }
}
function drag() {
  const points = [...touches.values()]
  if (points.length === 0) return
  const [a, b] = points
  const x = b ? (a.x + b.x) * 0.5 : a.x,
    y = b ? (a.y + b.y) * 0.5 : a.y
  const distance = b ? max(1, hypot(a.x - b.x, a.y - b.y)) : 1
  return { x, y, distance }
}
canvas.onpointerdown = (e) => {
  if (e.button !== 0 || !weather) return
  canvas.setPointerCapture(e.pointerId)
  input()
  touches.set(e.pointerId, { x: e.clientX, y: e.clientY })
}
canvas.onpointermove = (e) => {
  if (!touches.has(e.pointerId)) return
  const was = drag()
  const anchor = pick(was.x, was.y)
  touches.set(e.pointerId, { x: e.clientX, y: e.clientY })
  const point = drag()
  camera.span = clamp((camera.span * was.distance) / point.distance, minimum, globeSpan())
  if (anchor && Math.abs(anchor.lat) < 86) pin(anchor, point.x, point.y)
  else {
    const a = camera.span / (innerHeight * R * D)
    camera.lon = wrap(camera.lon + ((was.x - point.x) * a) / max(0.13, cos(camera.lat * D)))
    camera.lat = clampLat(camera.lat + (point.y - was.y) * a)
  }
  schedule()
}
canvas.onpointerup =
  canvas.onpointercancel =
  canvas.onlostpointercapture =
    (e) => {
      touches.delete(e.pointerId)
      schedule()
    }
canvas.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault()
    const delta = e.deltaY * (e.deltaMode === 1 ? 17 : e.deltaMode === 2 ? 360 : 1)
    scale(exp(clamp(delta * (e.ctrlKey ? 0.013 : 0.0038), -1, 1)), e.clientX, e.clientY)
  },
  { passive: false },
)
canvas.ondblclick = (e) => {
  const pt = pick(e.clientX, e.clientY)
  if (pt) fly(pt.lon, pt.lat, camera.span * (e.shiftKey ? 3 : 0.225), 750)
}
$('range').oninput = (e) => {
  input()
  camera.span = globeSpan() * (minimum / globeSpan()) ** (Number(e.target.value) / 1000)
}
$('in').onclick = () => scale(0.5)
$('out').onclick = () => scale(2)
$('home').onclick = home
$('dive').onclick = dive
$('generate').onclick = () => {
  camera.detail = 1 - camera.detail
  schedule()
}
$('shuffle').onclick = () => {
  camera.seed = (camera.seed % 999) + 1
  schedule()
}
for (const b of layers)
  b.onclick = () => {
    camera.mode = Number(b.value)
    schedule()
  }
$('about').onclick = () => $('help').showModal()
$('places').onclick = () => {
  $('lon').value = camera.lon.toFixed(5)
  $('lat').value = camera.lat.toFixed(5)
  $('fly').showModal()
}
for (const [label, lon, lat, km, location] of places) {
  const button = document.createElement('button')
  button.textContent = label
  const caption = document.createElement('small')
  caption.textContent = location
  button.append(caption)
  button.onclick = () => {
    $('fly').close()
    fly(lon, lat, km, km < 300 ? 3200 : 1800)
  }
  $('destinations').append(button)
}
$('coords').onsubmit = (e) => {
  e.preventDefault()
  $('fly').close()
  fly(Number($('lon').value), Number($('lat').value), min(120, camera.span))
}
for (const dialog of document.querySelectorAll('dialog')) {
  dialog.querySelector('.close').onclick = () => dialog.close()
  dialog.onclick = (e) => {
    if (e.target === dialog) {
      const r = dialog.getBoundingClientRect()
      if (e.clientX < r.left || e.clientY < r.top || e.clientX > r.right || e.clientY > r.bottom)
        dialog.close()
    }
  }
}
function toggle() {
  controls.hidden = !controls.hidden
  $('restore').hidden = !controls.hidden
}
$('restore').onclick = toggle
window.onkeydown = (e) => {
  if (
    !weather ||
    document.querySelector('dialog[open]') ||
    e.target.matches('input') ||
    e.ctrlKey ||
    e.metaKey ||
    e.altKey
  )
    return
  const key = e.key.toLowerCase()
  if (pair.active && key !== ' ') {
    if (key.startsWith('arrow')) e.preventDefault()
    pair.key(key)
    return
  }
  if (key === 'h') toggle()
  if (key === '0' || key === 'home') home()
  if (key === '+' || key === '=') scale(0.57)
  if (key === '-') scale(1.75)
  if (key === ' ' && !e.target.matches('button,a')) {
    e.preventDefault()
    spaceDown = true
    schedule()
  }
  if (key.startsWith('arrow')) {
    e.preventDefault()
    input()
    const step = min(8, (camera.span / (R * D)) * 0.08)
    camera.lon = wrap(
      camera.lon +
        (step * ((key === 'arrowright') - (key === 'arrowleft'))) / max(0.12, cos(camera.lat * D)),
    )
    camera.lat = clampLat(camera.lat + step * ((key === 'arrowup') - (key === 'arrowdown')))
  }
}
window.onkeyup = (e) => {
  if (e.key === ' ') {
    spaceDown = false
    schedule()
  }
}
window.onblur = () => {
  spaceDown = false
  touches.clear()
  schedule()
}
window.onresize = resize
canvas.addEventListener('webglcontextrestored', () => location.reload())
async function init() {
  resize()
  weather = await engine(canvas, schedule, (n) => {
    $('progress').value = n
    $('message').textContent =
      n > 4 ? 'Preparing the cloud fields…' : 'Loading the Earth and satellite maps…'
  })
  controls.hidden = false
  if (params.has('compare'))
    await pair.restore(params.get('compare'), read('km', 48), read('x', 0), read('y', 0))
  $('loading').hidden = true
  schedule()
  setTimeout(() => $('hint').classList.add('faded'), 6500)
}
init().catch((e) => {
  $('message').textContent = e.message
  $('progress').hidden = true
  console.error(e)
})
