import { scenes, descent, clamp } from './scenes.js'
import { createRenderer } from './renderer.js'
import { LENGTH } from './flight.js'
import { GrabCamera } from './grab.js'
import { plan } from './travel.js'
import { layout } from './camera.js'
import { places } from './places.js'
import { icon } from './icons.js'

const $ = (id) => document.getElementById(id)
const canvas = document.querySelector('canvas')
const page = document.body
const strip = $('strip')
const link = new URLSearchParams(location.search)
const views = [...scenes, descent]
const linkedFlight = link.get('view') === 'descent'
const start = linkedFlight
  ? views.indexOf(descent)
  : Math.max(
      0,
      scenes.findIndex((s) => s.id === Number(link.get('frame'))),
    )
const initialCity = !link.has('frame') && !linkedFlight && places.find((place) => place.city === link.get('city'))
for (const place of places) $('places').add(new Option(place.title, place.city))
$('places').onchange = () => {
  const place = places.find((item) => item.city === $('places').value)
  editor(false)
  select(0, false, place)
}
const pad = (n) => String(n).padStart(2, '0')
const date = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
})
const buttons = views.map((s, i) => {
  const el = document.createElement('button')
  el.title = el.ariaLabel = s.id ? s.title + ' · ISS072-E-' + s.id : s.title
  el.innerHTML = '<img alt="" draggable="false" src="thumbs/' + (s.thumb || s.id) + '.jpg">'
  el.onclick = () => select(i)
  strip.append(el)
  return el
})
let first = true
let engine,
  scene = views[start],
  index = start
let playing = false,
  elapsed = 0,
  lastTime = 0,
  sequence = 0,
  redraw = false,
  loadingRegion = ''
let opts = {}
// The flight uses elapsed as its position in time. Grabbing the view leaves its path.
let free = false,
  tour = true
// A flight between views, the Sun it has reached, and whether it was left on the way.
let travel,
  sun = views[start].sun,
  astray = false
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
const initialPlay =
  link.get('demo') === '1' ||
  (!initialCity &&
    !link.has('frame') &&
    link.get('demo') !== '0' &&
    !calm)
const controls = [
  ['moment', 'Flight time', 0, 25.98, 0.01, 0, ' s'],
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
    if (key === 'moment') {
      elapsed = v * 1000
      open()
    } else if (key === 'tilt') camera.turn(3, v)
    else if (key === 'roll') camera.turn(5, v)
    else opts[key] = v
    updateControls()
    requestDraw()
  }
}
// How the clouds are made: what the satellite saw, the volume with its light, and the detail.
const stages = [
  ['picture', { picture: true }],
  ['volume', { finer: 0 }],
  ['detail', {}],
]
const stage = (settings = opts) => (settings.picture ? 'picture' : settings.finer === 0 ? 'volume' : 'detail')
for (const [key, change] of stages)
  $(key).onclick = () => {
    pauseForInput()
    delete opts.picture
    delete opts.finer
    Object.assign(opts, change)
    updateControls()
    requestDraw()
  }
function updateControls() {
  $('stages').hidden = !engine?.sky.current
  if (engine?.sky.current) $('scan').textContent = engine.sky.current.info.satellite
  for (const [key] of stages) $(key).setAttribute('aria-pressed', stage() === key)
  for (const [key, , , max, , base, unit] of controls) {
    const v =
      key === 'moment' ? Math.min(elapsed / 1000, max) : key === 'tilt' ? camera.at[3] : key === 'roll' ? camera.at[5] : (opts[key] ?? base)
    const el = $(key)
    if (key === 'tilt')
      el.max = camera.at[2] < 60 ? 150 : Math.min(max, (Math.asin(6371 / (6371 + camera.at[2])) * 180) / Math.PI + 6)
    el.value = v
    el.closest('.control').hidden = scene.flight
      ? !['moment', 'haze', 'exposure'].includes(key)
      : key === 'moment' || (key === 'depth' && camera.at[2] >= 4000)
    el.style.setProperty(
      '--track',
      ((v - Number(el.min)) / (Number(el.max) - Number(el.min))) * 100 + '%',
    )
    el.previousElementSibling.value = (unit === '%' ? Math.round(100 * v) : +v.toFixed(2)) + unit
  }
}
function updateCaption() {
  const isWhole = !index && !scene.city
  $('places').value = scene.city || ''
  $('number').textContent = scene.flight ? 'Flight' : scene.city ? 'Explore' : pad(index) + ' / 13'
  $('code').textContent = scene.flight ? 'Space to sea level' : scene.city ? 'City view' : isWhole ? 'Overview' : 'ISS072-E-' + scene.id
  document.querySelector('h1').textContent = scene.title
  $('date').hidden = $('compare').hidden = !scene.id
  $('drag').hidden = $('scroll').hidden = !isWhole && !scene.flight
  document.querySelector('.expedition').textContent = scene.flight ? 'Simulated flight' : 'ISS Expedition 72'
  $('lens').hidden = isWhole
  if (scene.utc) $('date').querySelector('span').textContent = date.format(new Date(scene.utc))
  $('lens').querySelector('span').textContent = (scene.lens || 24) + ' mm'
  for (const [i, el] of buttons.entries()) {
    if (!scene.city && index === i) el.setAttribute('aria-current', 'true')
    else el.removeAttribute('aria-current')
  }
  const b = buttons[index]
  strip.scrollTo({
    left: b.offsetLeft - strip.offsetLeft - (strip.clientWidth - b.offsetWidth) / 2,
    behavior: 'smooth',
  })
  $('frame-info').hidden = !index
  $('frame-info').innerHTML = scene.flight
    ? 'The descent crosses the central Pacific to a sandbar placed near Caroline Island, from 487 km down to 8 m. The clouds are the ones that the weather of 10 March 2025 grows there. The path and the sandbar were reconstructed from a reference video.'
    : !index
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
const degrees = (x, positive, negative) =>
  Math.abs(x).toFixed(2) + '° ' + (x < 0 ? negative : positive)
const altitude = (km) =>
  km < 1 ? Math.round(km * 1000) + ' m' : km < 20 ? km.toFixed(1) + ' km' : Math.round(km).toLocaleString('en-US') + ' km'
// Keep the last visible pose. A gesture can already be changing the next frame.
let displayed
function draw(output = false) {
  if (!engine) return
  const w = innerWidth,
    h = innerHeight
  const flying = scene.flight && !travel && !astray
  const region = !flying && engine.regionAt(scene, camera.at)
  if (region && loadingRegion !== region) {
    loadingRegion = region
    engine
      .prepare(scene, region)
      .then(() => requestDraw())
      .catch(fail)
  }
  const mobile = matchMedia('(pointer: coarse)').matches
  // A device has a single interactive resolution and light integration path.
  const pixels = output ? 4200000 : engine.software ? 650000 : mobile ? 1500000 : 3200000
  const scale = Math.min(Math.max(output ? 1.6 : 1, devicePixelRatio), Math.sqrt(pixels / (w * h)))
  const width = Math.round(w * scale),
    height = Math.round(h * scale)
  if (canvas.width !== width) canvas.width = width
  if (canvas.height !== height) canvas.height = height
  const settings = { ...opts, live: !output }
  if (flying) {
    canvas.style.clipPath = ''
    const time = elapsed / 1000
    const view = engine.fly(time, { ...settings, camera: free && camera.at })
    const at = free ? camera.at : engine.flightCamera(time)
    if (!output) displayed = {
      scene, at: at.slice(), time, flight: free ? 'free' : 'path',
      settings, size: [width, height], stops: engine.stops,
    }
    $('position').textContent = degrees(at[0], 'N', 'S') + '   ' + degrees(at[1], 'E', 'W')
    if (view.changing && !output) requestDraw()
    $('height').querySelector('span').textContent =
      altitude(view.height)
    strip.style.setProperty('--progress', elapsed / duration())
    return
  }
  const view = travel?.view ?? camera.layout(w / h)
  $('position').textContent = degrees(camera.at[0], 'N', 'S') + '   ' + degrees(camera.at[1], 'E', 'W')
  if (!$('comparison').hidden) {
    canvas.style.clipPath =
      'inset(' +
      Math.max(0, (1 - w / h / scene.aspect) * 50) +
      '% ' +
      Math.max(0, (1 - (h / w) * scene.aspect) * 50) +
      '%)'
  } else canvas.style.clipPath = ''
  if (!travel && !scene.flight && (index || scene.city))
    $('lens').querySelector('span').textContent =
      (camera.moved ? Math.round((36 * Math.max(1, w / h / scene.aspect)) / view.sensor) : scene.lens) + ' mm'
  engine.stream(!playing && !travel && camera.moved ? camera.at : null, view.sensor, requestDraw)
  const blending = engine.render({ ...scene, sun }, camera.at, { ...settings, ...view }, region)
  if (!output) displayed = {
    scene, at: camera.at.slice(), sun, region, ...view,
    settings, size: [width, height], stops: engine.stops,
  }
  if (blending && !output) requestDraw()
  $('height').querySelector('span').textContent =
    altitude(camera.at[2])
}
function requestDraw() {
  if (redraw) return
  redraw = requestAnimationFrame(() => {
    redraw = false
    draw()
  })
}
function setCompare(value) {
  value = !!value && !!scene.id
  if (value) {
    setPlaying(false)
    open()
    $('original').src = 'photos/' + scene.id + '.jpg'
    $('wipe').value = 500
    $('wipe').oninput()
    updateControls()
    requestDraw()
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
    if (elapsed >= duration() - 300 || (scene.flight && elapsed >= LENGTH * 1000)) elapsed = 0
  }
  icon($('play'), value ? 'pause' : 'play')
  const label = (value ? 'Pause ' : 'Play ') + (scene.flight ? 'descent' : 'demo')
  $('play').querySelector('span').textContent = label
  $('play').setAttribute('aria-label', label)
  if (!value) requestDraw()
}
function reset() {
  pauseForInput()
  setCompare(false)
  const from = present()
  if (scene.flight) elapsed = 0
  depart(from)
}
// Put the camera of the open scene in place at once.
function open() {
  free = astray = false
  travel = undefined
  if (!scene.flight) sun = scene.sun
  camera.open(scene)
}
// What the camera shows now, as the start of a flight.
function present() {
  const onPath = scene.flight && !free && !travel && !astray
  const aspect = innerWidth / innerHeight
  if (onPath) return { at: engine.flightCamera(elapsed / 1000), sun: engine.flightSun(elapsed / 1000), sensor: () => engine.across(aspect) }
  const { scene: s, base, lens, start } = camera
  const held = travel?.view.sensor
  return {
    at: camera.at.slice(),
    sun: scene.flight && !travel && !astray ? engine.flightSun(elapsed / 1000) : sun,
    sensor: (height) => held ?? (lens ? lens(aspect) : layout(s, base, height, aspect, start).sensor),
  }
}
// Fly from the present view to the open scene.
function depart(from = present(), arrive = () => {}) {
  if (calm) {
    open()
    updateControls()
    draw()
    return arrive()
  }
  const aspect = innerWidth / innerHeight
  const to = scene.flight
    ? { at: engine.flightCamera(elapsed / 1000), sun: engine.flightSun(elapsed / 1000), sensor: () => engine.across(aspect) }
    : { at: scene.camera, sun: scene.sun, sensor: (height) => layout(scene, scene.camera, height, aspect).sensor }
  free = astray = false
  travel = { ...plan(from, to), start: performance.now(), arrive }
  advance(travel.start)
  updateControls()
}
function advance(now) {
  const k = (now - travel.start) / travel.duration
  if (k >= 1) {
    const { arrive } = travel
    open()
    updateControls()
    requestDraw()
    arrive()
    return
  }
  const step = travel.at(k)
  sun = step.sun
  camera.open(scene, step.camera, { start: step.sensor })
  travel.view = { sensor: step.sensor, offset: layout(scene, step.camera, step.camera[2], innerWidth / innerHeight).offset }
  draw()
}
// Runs before each drag, wheel step or pinch.
function grab() {
  if (!$('editor').hidden && innerWidth < 760) editor(false)
  setCompare(false)
  pauseForInput()
  if (travel) {
    // Stay where the flight was interrupted, with its light.
    travel = undefined
    astray = true
    camera.moved = true
  } else if (scene.flight && !free && !astray) {
    camera.open(scene, engine.flightCamera(elapsed / 1000), { lens: engine.across })
    free = true
  }
}
function pauseForInput() {
  if (playing) setPlaying(false)
  if (scene.flight) return
  elapsed = 0
  strip.style.setProperty('--progress', 0)
}
async function select(i, auto = false, place) {
  if (!engine) return
  if (!auto) pauseForInput()
  const cut = !scene || first || !$('comparison').hidden
  const token = ++sequence
  const compare = !$('comparison').hidden
  const next = (i + views.length) % views.length
  const s = place || views[next]
  try {
    const ready = s.flight ? undefined : engine.prepare(s, engine.regionAt(s, s.camera))
    if (cut) await ready
    else ready?.then(requestDraw, fail)
    if (token !== sequence) return
    const from = cut ? undefined : present()
    if (from) from.sun = [from.sun[0], from.sun[1] + (opts.sun || 0)]
    elapsed = 0
    tour = auto
    index = next
    scene = s
    opts = {}
    loadingRegion = scene.region || ''
    const settle = () => {
      lastTime = performance.now()
      if (s.flight && !auto) setPlaying(!calm)
    }
    if (cut) {
      open()
      engine.forget()
      setCompare(compare)
      updateCaption()
      draw()
      settle()
      setPlaying(playing)
    } else {
      updateCaption()
      setPlaying(playing)
      depart(from, settle)
    }
    first = false
  } catch (error) {
    fail(error)
  }
}
function duration() {
  // The final view holds for a moment before the tour moves on.
  return scene.flight ? LENGTH * 1000 + 2600 : index === 0 ? 15000 : 9500
}
function animate(time) {
  if (travel) advance(time)
  else if (playing && !document.hidden) {
    const dt = clamp(time - lastTime, 0, 150)
    elapsed += dt
    strip.style.setProperty('--progress', elapsed / duration())
    if (elapsed >= duration()) {
      if (scene.flight && !tour) {
        elapsed = LENGTH * 1000
        setPlaying(false)
      } else select(index + 1, true)
    } else if (scene.flight) draw()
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
    !scene.flight &&
    !playing &&
    (camera.moved || Object.keys(opts).length)
  ) {
    select(0, true)
  }
  if (scene.flight && !playing && (free || astray)) {
    // Return to the path before continuing along it.
    depart(undefined, () => setPlaying(true))
    return
  }
  setPlaying(!playing)
}
function zoom(delta, x, y) {
  grab()
  camera.zoom(delta, x, y)
}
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
$('adjust').onclick = () => editor($('editor').hidden)
$('close').onclick = () => editor(false)
$('info').onclick = () => {
  editor(false)
  setPlaying(false)
  if ($('weather-link').hidden) {
    fetch('weather/maps/info.json', { method: 'HEAD' })
      .then((response) => { if (response.ok) $('weather-link').hidden = false })
      .catch(() => {})
  }
  $('about').showModal()
}
$('dismiss').onclick = () => $('about').close()
$('show').onclick = () => clean(false)
$('restore').onclick = () => {
  opts = {}
  reset()
}
const fileName = (s) => 'orbital-' + (s.city || s.thumb || s.id || 'earth')
function download(blob, name) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 10000)
}
$('save').onclick = () => {
  draw(true)
  const name = fileName(scene) + '.png'
  canvas.toBlob((blob) => {
    download(blob, name)
    requestDraw()
  })
}
function viewJSON() {
  const { scene: s, at, settings, flight, time, size, stops, region } = displayed
  const [latitudeDeg, longitudeDeg, altitudeKm, offNadirDeg, bearingDeg, rollDeg, lensMm] = at
  const [lat, lon] = flight ? engine.flightSun(time) : displayed.sun
  const sensor = flight ? engine.across(size[0] / size[1]) : displayed.sensor
  const { mapOrigin, ...data } = engine.describe()
  const options = { sensor, offset: displayed.offset ?? 0, stops, mapOrigin }
  for (const [key, , , , , base] of controls) {
    if (!['moment', 'sun', 'tilt', 'roll'].includes(key)) options[key] = settings[key] ?? base
  }
  const mode = stage(settings)
  Object.assign(options, stages.find(([key]) => key === mode)[1])
  return JSON.stringify({
    name: fileName(s),
    title: s.title,
    id: s.id,
    city: s.city,
    utc: s.utc,
    camera: { latitudeDeg, longitudeDeg, altitudeKm, offNadirDeg, bearingDeg, rollDeg, lensMm },
    horizontalFovDeg: 2 * Math.atan(sensor / 2) * 180 / Math.PI,
    size,
    flight,
    time,
    sun: { latitudeDeg: lat, longitudeDeg: lon + (settings.sun ?? 0) },
    sunOffsetDeg: settings.sun ?? 0,
    stage: mode,
    options,
    data: { region, ...data },
    comparison: $('comparison').hidden ? undefined : {
      difference: $('viewer').classList.contains('diff'),
      divider: Number($('wipe').value) / 1000,
    },
  }, null, 2)
}
let copyTimer
async function copyView() {
  if (!displayed) return
  clearTimeout(copyTimer)
  $('copy-status').textContent = ''
  const text = viewJSON()
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    // Local HTTP often has no Clipboard API. Keep the text selected if copy is blocked.
    const dialog = $('view-json')
    const field = dialog.querySelector('textarea')
    field.value = text
    dialog.showModal()
    field.focus()
    field.select()
    field.setSelectionRange(0, text.length, 'backward')
    field.scrollTop = 0
    try {
      if (!document.execCommand('copy')) return
    } catch {
      return
    }
    dialog.close()
  }
  $('copy-status').textContent = 'View JSON copied'
  copyTimer = setTimeout(() => { $('copy-status').textContent = '' }, 2000)
}
$('close-view').onclick = () => $('view-json').close()
$('copy-view').onclick = copyView
$('download-view').onclick = () => {
  if (displayed) download(new Blob([viewJSON()], { type: 'application/json' }), fileName(displayed.scene) + '.json')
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
  if (
    e.metaKey ||
    e.ctrlKey ||
    e.altKey ||
    $('about').open ||
    $('view-json').open ||
    (e.target.tagName === 'SELECT' && e.key !== 'Escape')
  )
    return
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
      if (scene.id) {
        if ($('comparison').hidden) setCompare(true)
        $('difference').click()
      }
    },
    c: () => $('compare').click(),
    s: () => $('adjust').click(),
    j: () => { if (!e.repeat) copyView() },
    h: () => clean($('show').hidden),
    f: () => $('full').click(),
    g: () => {
      if (!engine.sky.current) return
      const next = stages.findIndex(([key]) => key === stage()) + 1
      $(stages[next % stages.length][0]).click()
    },
    '?': () => $('info').click(),
  }
  const fn = actions[e.key.toLowerCase()]
  if (fn) {
    e.preventDefault()
    fn()
  }
})
addEventListener('resize', () => {
  camera.fit()
  requestDraw()
})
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
// Dragging the view clears the screen. The controls return when the pointer comes to an
// edge, where they live, or when the keyboard reaches one of them.
let pressed
const quiet = (value) => page.classList.toggle('quiet', value)
const atEdge = ({ clientX: x, clientY: y }) => {
  const near = clamp(Math.min(innerWidth, innerHeight) * 0.11, 56, 110)
  return x < near || y < near || x > innerWidth - near || y > innerHeight - near
}
canvas.addEventListener('pointerdown', (e) => (pressed = [e.clientX, e.clientY, e.pointerId]))
addEventListener(
  'pointermove',
  (e) => {
    if (pressed && e.buttons) {
      if (e.pointerId === pressed[2] && Math.hypot(e.clientX - pressed[0], e.clientY - pressed[1]) > 4) quiet(true)
    } else if (e.pointerType !== 'touch' && atEdge(e)) quiet(false)
  },
  true,
)
addEventListener(
  'pointerup',
  (e) => {
    // A finger cannot hover. A tap brings the controls back instead.
    const still = pressed && Math.hypot(e.clientX - pressed[0], e.clientY - pressed[1]) < 5
    if (e.pointerType === 'touch' && still) quiet(false)
    pressed = undefined
  },
  true,
)
addEventListener('pointercancel', () => (pressed = undefined), true)
page.addEventListener('focusin', (e) => e.target.matches(':focus-visible') && quiet(false))
const camera = new GrabCamera({
  canvas,
  probe: (...args) => engine?.probe(...args) ?? -1,
  onStart: grab,
  onChange() {
    if (!$('editor').hidden) updateControls()
    requestDraw()
  },
})
camera.open(scene)
try {
  engine = await createRenderer(canvas, () => $('loader').querySelector('progress').value++)
  // Parts of a satellite scan arrive while the view is open.
  engine.sky.wake = requestDraw
  await select(start, true, initialPlay ? null : initialCity)
  if ($('loader').querySelector('progress').hidden)
    throw Error($('loader').querySelector('span').textContent)
  if (linkedFlight) {
    tour = false
    elapsed = clamp(Number(link.get('t')) || 0, 0, 25.98) * 1000
  }
  setPlaying(linkedFlight ? !calm && !link.has('t') && link.get('demo') !== '0' : initialPlay)
  $('loader').hidden = true
  page.classList.remove('loading')
  requestAnimationFrame(animate)
} catch (error) {
  fail(error)
}
