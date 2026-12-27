import { scenes, clamp } from './scenes.js'
import { createRenderer } from './renderer.js'
import { Camera } from './camera.js'
import { icon } from './icons.js'

const $ = (id) => document.getElementById(id)
const canvas = document.querySelector('canvas')
const page = document.body
const strip = $('strip')
const link = new URLSearchParams(location.search)
const start = Math.max(
  0,
  scenes.findIndex((s) => s.id === Number(link.get('frame'))),
)
const pad = (n) => String(n).padStart(2, '0')
const date = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
})
const buttons = scenes.map((s, i) => {
  const el = document.createElement('button')
  el.title = el.ariaLabel = s.id ? s.title + ' · ISS072-E-' + s.id : s.title
  el.innerHTML = '<img alt="" draggable="false" src="thumbs/' + s.id + '.jpg">'
  el.onclick = () => select(i)
  strip.append(el)
  return el
})
let engine,
  scene = scenes[start],
  index = start,
  camera = new Camera(scene)
let playing = false,
  elapsed = 0,
  lastTime = 0,
  sequence = 0,
  redraw = false,
  idleTimer,
  loadingRegion = ''
let opts = {},
  tileTimer
const touch = new Map()
const initialPlay =
  link.get('demo') === '1' ||
  (!link.has('frame') &&
    link.get('demo') !== '0' &&
    !matchMedia('(prefers-reduced-motion: reduce)').matches)
const controls = [
  ['sun', 'Sun longitude offset', -180, 180, 1, 0, '°'],
  ['clouds', 'Cloud amount', 0, 1.65, 0.01, 1, '%'],
  ['depth', 'Cloud depth', 0.3, 1.6, 0.01, 1, '%'],
  ['shadows', 'Cloud shadows', 0, 1, 0.01, 1, '%'],
  ['haze', 'Haze', 0, 3, 0.01, 1, '%'],
  ['glint', 'Water glint', 0, 3, 0.01, 1, '%'],
  ['exposure', 'Exposure', -3, 3, 0.05, 0, ' EV'],
  ['tilt', 'Camera tilt', 0, 78, 0.1, 0, '°'],
  ['roll', 'Camera roll', -180, 180, 0.1, 0, '°'],
]
for (const [key, name, min, max, step, value, unit] of controls) {
  const el = document.createElement('label')
  el.className = 'control'
  el.innerHTML =
    name +
    '<output></output><input type="range" id="' +
    key +
    '" min="' +
    min +
    '" max="' +
    max +
    '" step="' +
    step +
    '" value="' +
    value +
    '">'
  $('sliders').append(el)
  $(key).oninput = () => {
    pauseForInput()
    const v = Number($(key).value)
    if (key === 'tilt') camera.at[3] = v
    else if (key === 'roll') camera.at[5] = v
    else opts[key] = v
    updateControls()
    requestDraw()
  }
}
function updateControls() {
  for (const [key, , , max, , base, unit] of controls) {
    const v = key === 'tilt' ? camera.at[3] : key === 'roll' ? camera.at[5] : (opts[key] ?? base)
    const el = $(key)
    if (key === 'tilt')
      el.max = Math.min(max, (Math.asin(6371 / (6371 + camera.at[2])) * 180) / Math.PI + 6)
    el.value = v
    el.closest('.control').hidden = key === 'depth' && camera.at[2] >= 1350
    el.style.setProperty(
      '--track',
      ((v - Number(el.min)) / (Number(el.max) - Number(el.min))) * 100 + '%',
    )
    el.previousElementSibling.value = (unit === '%' ? Math.round(100 * v) : +v.toFixed(2)) + unit
  }
  $('observed').closest('label').hidden = !scene.field || camera.at[2] >= 1350
  $('observed').checked = opts.guidance !== 0
}
function updateCaption() {
  const isWhole = !index
  $('number').textContent = pad(index) + ' / 13'
  $('code').textContent = isWhole ? 'Overview' : 'ISS072-E-' + scene.id
  document.querySelector('h1').textContent = scene.title
  for (const id of ['date', 'lens', 'compare']) $(id).hidden = isWhole
  $('drag').hidden = $('scroll').hidden = !isWhole
  $('date').querySelector('span').textContent = date.format(new Date(scene.utc))
  $('lens').querySelector('span').textContent = scene.lens + ' mm'
  for (const [i, el] of buttons.entries()) {
    if (index === i) el.setAttribute('aria-current', 'true')
    else el.removeAttribute('aria-current')
  }
  const b = buttons[index]
  strip.scrollTo({
    left: b.offsetLeft - strip.offsetLeft - (strip.clientWidth - b.offsetWidth) / 2,
    behavior: 'smooth',
  })
  $('frame-info').hidden = isWhole
  $('frame-info').innerHTML = isWhole
    ? ''
    : scene.caption +
      ' · <a target="_blank" rel="noreferrer" href="https://eol.jsc.nasa.gov/SearchPhotos/photo.pl?mission=ISS072&amp;roll=E&amp;frame=' +
      scene.id +
      '">ISS072-E-' +
      scene.id +
      '</a><br>' +
      scene.utc.replace('T', ' ').replace('Z', ' UTC') +
      ' · ' +
      scene.lens +
      ' mm' +
      (scene.id === 617674
        ? '<br>The location follows NASA’s cataloged position over the South Pacific.'
        : '')
  updateControls()
}
function draw(q = 2, output = false) {
  if (!engine) return
  const w = innerWidth,
    h = innerHeight
  const region = engine.regionAt(scene, camera.at)
  if (region && loadingRegion !== region) {
    loadingRegion = region
    engine
      .prepare(scene, region)
      .then(() => requestDraw(false))
      .catch(fail)
  }
  const mobile = matchMedia('(pointer: coarse)').matches
  let pixels = output
    ? 4200000
    : q === 0
      ? camera.at[2] > 1350
        ? 920000
        : 340000
      : mobile
        ? 1300000
        : 2500000
  if (engine.software && !output) {
    pixels = q === 0 ? 86000 : camera.at[2] > 1350 ? 1280000 : 650000
    q = Math.min(q, 1)
  }
  const scale = Math.min(Math.max(output ? 1.6 : 1, devicePixelRatio), Math.sqrt(pixels / (w * h)))
  const width = Math.round(w * scale),
    height = Math.round(h * scale)
  if (canvas.width !== width) canvas.width = width
  if (canvas.height !== height) canvas.height = height
  const view = camera.layout(w / h)
  const degrees = (x, positive, negative) =>
    Math.abs(x).toFixed(2) + '° ' + (x < 0 ? negative : positive)
  $('position').textContent = degrees(camera.at[0], 'N', 'S') + '   ' + degrees(camera.at[1], 'E', 'W')
  if (!$('comparison').hidden) {
    canvas.style.clipPath =
      'inset(' +
      Math.max(0, (1 - w / h / scene.aspect) * 50) +
      '% ' +
      Math.max(0, (1 - (h / w) * scene.aspect) * 50) +
      '%)'
  } else canvas.style.clipPath = ''
  const zoomed = Math.abs(camera.zoom) > 0.0001
  if (index)
    $('lens').querySelector('span').textContent =
      (zoomed ? Math.round((36 * Math.max(1, w / h / scene.aspect)) / view.sensor) : scene.lens) + ' mm'
  const explore =
    !playing &&
    !region &&
    (camera.zoom !== 0 || camera.at[0] !== camera.base[0] || camera.at[1] !== camera.base[1])
  clearTimeout(tileTimer)
  if (!explore) engine.stream(null)
  else if (q !== 0)
    tileTimer = setTimeout(() => engine.stream(camera.at, view.sensor, () => requestDraw(false)), 370)
  engine.render(scene, camera.at, { ...opts, ...view, explore }, q, region)
  $('height').querySelector('span').textContent =
    Math.round(camera.at[2]).toLocaleString('en-US') + ' km'
}
function requestDraw(moving = true) {
  clearTimeout(tileTimer)
  clearTimeout(idleTimer)
  if (moving) idleTimer = setTimeout(() => requestDraw(false), 150)
  if (redraw) cancelAnimationFrame(redraw)
  redraw = requestAnimationFrame(() => {
    redraw = false
    draw(moving ? 0 : 2)
  })
}
function setCompare(value) {
  value = !!value && !!scene.id
  if (value) {
    setPlaying(false)
    camera = new Camera(scene)
    $('original').src = 'photos/' + scene.id + '.jpg'
    $('wipe').value = 500
    $('wipe').oninput()
    updateControls()
    requestDraw(false)
  }
  if (!value) {
    showDifference(false)
    canvas.style.clipPath = ''
  }
  $('original').hidden = !value
  $('compare').setAttribute('aria-pressed', value)
  $('comparison').hidden = !value
  page.classList.toggle('comparing', value)
}
function showDifference(value) {
  $('viewer').classList.toggle('diff', value)
  $('difference').setAttribute('aria-pressed', value)
  $('difference').textContent = value ? 'Split view' : 'Difference'
}
function setPlaying(value) {
  playing = value
  if (value) {
    setCompare(false)
    editor(false)
    lastTime = performance.now()
    if (elapsed >= duration() - 300) elapsed = 0
  }
  icon($('play'), value ? 'pause' : 'play')
  $('play').querySelector('span').textContent = value ? 'Pause demo' : 'Play demo'
  $('play').setAttribute('aria-label', value ? 'Pause demo' : 'Play demo')
  if (!value) requestDraw(false)
}
function reset() {
  pauseForInput()
  setCompare(false)
  camera = new Camera(scene)
  updateControls()
  requestDraw(false)
}
function pauseForInput() {
  if (playing) setPlaying(false)
  elapsed = 0
  strip.style.setProperty('--progress', 0)
}
async function select(i, auto = false) {
  if (!engine) return
  if (!auto) pauseForInput()
  const token = ++sequence
  const compare = !$('comparison').hidden
  const next = (i + scenes.length) % scenes.length
  const s = scenes[next]
  elapsed = 0
  try {
    await engine.prepare(s, engine.regionAt(s, s.camera))
    if (token !== sequence) return
    index = next
    scene = s
    camera = new Camera(scene)
    loadingRegion = scene.region || ''
    opts = {}
    setCompare(compare)
    updateCaption()
    draw()
    lastTime = performance.now()
  } catch (error) {
    fail(error)
  }
}
function duration() {
  return index === 0 ? 15000 : 9500
}
function animate(time) {
  if (playing && !document.hidden) {
    const dt = clamp(time - lastTime, 0, 150)
    elapsed += dt
    strip.style.setProperty('--progress', elapsed / duration())
    if (elapsed >= duration()) select(index + 1, true)
  }
  lastTime = time
  requestAnimationFrame(animate)
}
function editor(value) {
  $('adjust').setAttribute('aria-expanded', value)
  $('editor').hidden = !value
  if (value) {
    pauseForInput()
    updateControls()
  }
}
function clean(value) {
  page.classList.toggle('clean', value)
  $('show').hidden = !value
}
function togglePlay() {
  if (
    !playing &&
    (camera.zoom !== 0 || camera.at.some((x, i) => x !== scene.camera[i]) || Object.keys(opts).length)
  ) {
    select(0, true)
  }
  setPlaying(!playing)
}
function zoom(delta, x, y) {
  setCompare(false)
  pauseForInput()
  camera.scale(delta, x, y)
  updateControls()
  requestDraw()
}
function pinch() {
  const [a, b] = touch.values()
  return [(a.x + b.x) * 0.5, (a.y + b.y) * 0.5, Math.hypot(a.x - b.x, a.y - b.y)]
}
canvas.addEventListener('pointerdown', (e) => {
  if (!$('editor').hidden && innerWidth < 760) editor(false)
  pauseForInput()
  canvas.setPointerCapture(e.pointerId)
  touch.set(e.pointerId, { x: e.clientX, y: e.clientY })
})
canvas.addEventListener('pointermove', (e) => {
  const old = touch.get(e.pointerId)
  if (!old) return
  const x = e.clientX,
    y = e.clientY
  const before = touch.size === 2 && pinch()
  touch.set(e.pointerId, { x, y })
  if (before) {
    const [a, b, d] = pinch()
    if (d > 0 && before[2] > 0) camera.scale(Math.log(d / before[2]), a, b)
    camera.drag(before[0], before[1], a, b)
  } else if (e.shiftKey || e.buttons === 2) camera.orbit(x - old.x, y - old.y)
  else camera.drag(old.x, old.y, x, y)
  updateControls()
  requestDraw()
})
canvas.addEventListener('lostpointercapture', (e) => touch.delete(e.pointerId))
canvas.addEventListener('contextmenu', (e) => e.preventDefault())
canvas.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault()
    zoom(
      clamp(-e.deltaY * (e.deltaMode === 1 ? 0.045 : e.ctrlKey ? 0.012 : 0.0019), -0.45, 0.45),
      e.clientX,
      e.clientY,
    )
  },
  { passive: false },
)
canvas.ondblclick = (e) => zoom(0.82, e.clientX, e.clientY)
$('in').onclick = () => zoom(0.44)
$('out').onclick = () => zoom(-0.44)
$('reset').onclick = reset
$('play').onclick = togglePlay
$('back').onclick = () => select(index - 1)
$('forward').onclick = () => select(index + 1)
$('compare').onclick = () => setCompare($('comparison').hidden)
$('difference').onclick = () => showDifference(!$('viewer').classList.contains('diff'))
$('wipe').oninput = () => $('viewer').style.setProperty('--wipe', $('wipe').value / 10 + '%')
$('observed').onchange = () => {
  opts.guidance = +$('observed').checked
  requestDraw(false)
}
$('adjust').onclick = () => editor($('editor').hidden)
$('close').onclick = () => editor(false)
$('info').onclick = () => {
  editor(false)
  setPlaying(false)
  $('about').showModal()
}
$('dismiss').onclick = () => $('about').close()
$('show').onclick = () => clean(false)
$('restore').onclick = () => {
  opts = {}
  reset()
}
$('save').onclick = () => {
  draw(2, true)
  canvas.toBlob((blob) => {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = 'orbital-' + (scene.id || 'earth') + '.png'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 10000)
    requestDraw(false)
  })
}
$('full').hidden = !document.fullscreenEnabled
$('full').onclick = () =>
  document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()
document.onfullscreenchange = () => {
  icon($('full'), document.fullscreenElement ? 'shrink' : 'expand')
  $('full').setAttribute(
    'aria-label',
    document.fullscreenElement ? 'Exit full screen' : 'Enter full screen',
  )
}
document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || $('about').open) return
  if (e.key === 'Escape') {
    editor(false)
    clean(false)
    setCompare(false)
    return
  }
  if (
    e.target.tagName === 'INPUT' &&
    ['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown', ' '].includes(e.key)
  )
    return
  const actions = {
    ' ': togglePlay,
    arrowleft: () => select(index - 1),
    arrowright: () => select(index + 1),
    '+': () => zoom(0.31),
    '=': () => zoom(0.31),
    '-': () => zoom(-0.31),
    r: reset,
    0: () => select(0),
    d: () => {
      if (index) {
        if ($('comparison').hidden) setCompare(true)
        $('difference').click()
      }
    },
    c: () => $('compare').click(),
    s: () => $('adjust').click(),
    h: () => clean($('show').hidden),
    f: () => $('full').click(),
    '?': () => $('info').click(),
  }
  const fn = actions[e.key.toLowerCase()]
  if (fn) {
    e.preventDefault()
    fn()
  }
})
addEventListener('resize', () => requestDraw())
canvas.addEventListener('webglcontextlost', (e) => {
  e.preventDefault()
  fail(Error('Graphics context lost. Restoring the scene…'))
})
canvas.addEventListener('webglcontextrestored', () => location.reload())
function fail(error) {
  console.error(error)
  $('loader').hidden = false
  $('loader').querySelector('progress').hidden = true
  $('loader').querySelector('span').textContent = error.message
}
try {
  engine = await createRenderer(canvas, () => $('loader').querySelector('progress').value++)
  await select(start, true)
  if ($('loader').querySelector('progress').hidden)
    throw Error($('loader').querySelector('span').textContent)
  setPlaying(initialPlay)
  $('loader').hidden = true
  page.classList.remove('loading')
  requestAnimationFrame(animate)
} catch (error) {
  fail(error)
}
