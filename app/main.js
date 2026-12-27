import { scenes, descent, clamp } from './scenes.js'
import { createRenderer } from './renderer.js'
import { Camera } from './camera.js'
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
let engine,
  boarding,
  flight,
  scene = views[start],
  index = start,
  camera = new Camera(scene)
let playing = false,
  elapsed = 0,
  lastTime = 0,
  sequence = 0,
  redraw = false,
  loadingRegion = ''
let opts = {}
// The flight uses elapsed as its position in time. Scrolling moves a goal along it.
let goal = 0,
  look = [0, 0],
  tour = true
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
const touch = new Map()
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
    if (key === 'moment') goal = elapsed = v * 1000
    else if (key === 'tilt') camera.at[3] = v
    else if (key === 'roll') camera.at[5] = v
    else opts[key] = v
    updateControls()
    requestDraw()
  }
}
function updateControls() {
  for (const [key, , , max, , base, unit] of controls) {
    const v =
      key === 'moment' ? Math.min(elapsed / 1000, max) : key === 'tilt' ? camera.at[3] : key === 'roll' ? camera.at[5] : (opts[key] ?? base)
    const el = $(key)
    if (key === 'tilt')
      el.max = Math.min(max, (Math.asin(6371 / (6371 + camera.at[2])) * 180) / Math.PI + 6)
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
  $('observed').closest('label').hidden = !scene.field || camera.at[2] >= 4000
  $('observed').checked = opts.guidance !== 0
}
function updateCaption() {
  const isWhole = !index && !scene.city
  $('places').value = scene.city || ''
  $('number').textContent = scene.flight ? 'Flight' : scene.city ? 'Explore' : pad(index) + ' / 13'
  $('code').textContent = scene.flight ? 'Space to sea level' : scene.city ? 'City view' : isWhole ? 'Overview' : 'ISS072-E-' + scene.id
  document.querySelector('h1').textContent = scene.title
  $('date').hidden = $('compare').hidden = !scene.id
  $('drag').hidden = $('scroll').hidden = !isWhole && !scene.flight
  $('drag').querySelector('span').textContent = scene.flight ? 'Drag to look' : 'Drag to rotate'
  $('scroll').querySelector('span').textContent = scene.flight ? 'Scroll to travel' : 'Scroll to zoom'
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
    ? 'The descent is one simulated world seen from 487 km down to 8 m. Its path, weather and sandbar are illustrative, reconstructed from a reference video. They do not depict a real place.'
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
function draw(output = false) {
  if (!engine) return
  const w = innerWidth,
    h = innerHeight
  const region = !scene.flight && engine.regionAt(scene, camera.at)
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
  if (scene.flight) {
    canvas.style.clipPath = ''
    const view = flight.render(elapsed / 1000, { ...opts, look })
    $('position').textContent = 'Open ocean, no fixed location'
    $('height').querySelector('span').textContent =
      view.height < 1
        ? Math.round(view.height * 1000) + ' m'
        : view.height.toFixed(view.height < 20 ? 1 : 0) + ' km'
    strip.style.setProperty('--progress', elapsed / duration())
    return
  }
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
  if (index || scene.city)
    $('lens').querySelector('span').textContent =
      (zoomed ? Math.round((36 * Math.max(1, w / h / scene.aspect)) / view.sensor) : scene.lens) + ' mm'
  const explore = !playing && (camera.zoom !== 0 || camera.at.some((v, i) => v !== camera.base[i]))
  engine.stream(explore ? camera.at : null, view.sensor, requestDraw)
  const blending = engine.render(scene, camera.at, { ...opts, ...view, explore }, region)
  if (blending) requestDraw()
  $('height').querySelector('span').textContent =
    Math.round(camera.at[2]).toLocaleString('en-US') + ' km'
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
    camera = new Camera(scene)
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
    if (elapsed >= duration() - 300 || (scene.flight && elapsed >= flight.length * 1000)) elapsed = 0
  }
  goal = elapsed
  icon($('play'), value ? 'pause' : 'play')
  const label = (value ? 'Pause ' : 'Play ') + (scene.flight ? 'descent' : 'demo')
  $('play').querySelector('span').textContent = label
  $('play').setAttribute('aria-label', label)
  if (!value) requestDraw()
}
function reset() {
  pauseForInput()
  setCompare(false)
  camera = new Camera(scene)
  if (scene.flight) goal = elapsed = 0
  look = [0, 0]
  updateControls()
  requestDraw()
}
function pauseForInput() {
  if (playing) setPlaying(false)
  if (scene.flight) return
  elapsed = 0
  strip.style.setProperty('--progress', 0)
}
// Build the flight renderer on first use, in the same graphics context.
async function board() {
  const get = async (path) => {
    const response = await fetch(path)
    if (!response.ok) throw Error('Could not load ' + path)
    return response
  }
  const image = async (path) =>
    createImageBitmap(await (await get(path)).blob(), {
      premultiplyAlpha: 'none',
      colorSpaceConversion: 'none',
    })
  const { createDescent } = await import('./descent.js')
  return createDescent(engine.gl, get, image)
}
async function select(i, auto = false, place) {
  if (!engine) return
  if (!auto) pauseForInput()
  const token = ++sequence
  const compare = !$('comparison').hidden
  const next = (i + views.length) % views.length
  const s = place || views[next]
  elapsed = 0
  try {
    if (s.flight) {
      try {
        flight = await (boarding ||= board())
      } catch (error) {
        // The other views remain available on devices that cannot draw this one.
        console.error(error)
        buttons[next].hidden = true
        if (token === sequence) return select(i < index && i >= 0 ? i - 1 : 0, auto)
        return
      }
    } else await engine.prepare(s, engine.regionAt(s, s.camera))
    if (token !== sequence) return
    elapsed = goal = 0
    look = [0, 0]
    tour = auto
    index = next
    scene = s
    camera = new Camera(scene)
    loadingRegion = scene.region || ''
    opts = scene.city ? { clouds: scene.clouds } : {}
    setCompare(compare)
    updateCaption()
    draw()
    lastTime = performance.now()
    setPlaying(s.flight && !auto ? !calm : playing)
  } catch (error) {
    fail(error)
  }
}
function duration() {
  // The final view holds for a moment before the tour moves on.
  return scene.flight ? flight.length * 1000 + 2600 : index === 0 ? 15000 : 9500
}
function animate(time) {
  if (playing && !document.hidden) {
    const dt = clamp(time - lastTime, 0, 150)
    elapsed += dt
    strip.style.setProperty('--progress', elapsed / duration())
    if (elapsed >= duration()) {
      if (scene.flight && !tour) {
        elapsed = flight.length * 1000
        setPlaying(false)
      } else select(index + 1, true)
    } else if (scene.flight) draw()
  } else if (scene.flight && Math.abs(goal - elapsed) > 1) {
    // Glide to the scrolled position.
    elapsed += (goal - elapsed) * (1 - Math.exp(-clamp(time - lastTime, 0, 150) / 110))
    if (!$('editor').hidden) updateControls()
    draw()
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
    (camera.zoom !== 0 || camera.at.some((x, i) => x !== scene.camera[i]) || Object.keys(opts).length)
  ) {
    select(0, true)
  }
  setPlaying(!playing)
}
function zoom(delta, x, y) {
  setCompare(false)
  pauseForInput()
  if (scene.flight) {
    goal = clamp(goal + delta * 2600, 0, flight.length * 1000)
    return
  }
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
  if (!scene.flight) pauseForInput()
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
  if (scene.flight) {
    if (before) {
      const d = pinch()[2]
      if (d > 0 && before[2] > 0) zoom(Math.log(d / before[2]))
    } else {
      const degrees = 45 / innerHeight
      look = [look[0] - (x - old.x) * degrees, clamp(look[1] - (y - old.y) * degrees, -70, 80)]
      requestDraw()
    }
    return
  }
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
  requestDraw()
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
  opts = scene.city ? { clouds: scene.clouds } : {}
  reset()
}
$('save').onclick = () => {
  draw(true)
  canvas.toBlob((blob) => {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = 'orbital-' + (scene.city || scene.thumb || scene.id || 'earth') + '.png'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 10000)
    requestDraw()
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
  if (
    e.metaKey ||
    e.ctrlKey ||
    e.altKey ||
    $('about').open ||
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
  await select(start, true, initialPlay ? null : initialCity)
  if ($('loader').querySelector('progress').hidden)
    throw Error($('loader').querySelector('span').textContent)
  if (linkedFlight) {
    tour = false
    goal = elapsed = clamp(Number(link.get('t')) || 0, 0, 25.98) * 1000
  }
  setPlaying(linkedFlight ? !calm && !link.has('t') && link.get('demo') !== '0' : initialPlay)
  $('loader').hidden = true
  page.classList.remove('loading')
  requestAnimationFrame(animate)
} catch (error) {
  fail(error)
}
