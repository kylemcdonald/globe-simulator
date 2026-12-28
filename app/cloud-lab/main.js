import { renderer } from './renderer.js'

const $ = (id) => document.getElementById(id)
const buttons = (id) => $(id).querySelectorAll('button')
const clamp = (n, a, b) => Math.max(a, Math.min(b, n))
const names = {
  descent: 'Trade cumulus',
  trades: 'Scattered puffs',
  streamer: 'Thin streamers',
  tower: 'Bright cloud bank',
  line: 'Cumulus clusters',
  wisps: 'Wisps over cumulus',
  edge: 'Cloud front',
  cells: 'Layered cells',
  stratus: 'Parallel rolls',
  deck: 'Marine deck',
  rift: 'Split deck',
  plume: 'Cirrus streaks',
  street: 'Cloud street',
  wake: 'Narrow bands',
  anvil: 'High canopy',
  convection: 'Convective edge',
  towers: 'Broken arc',
  squall: 'Dense anvil',
  breaks: 'Broken rows',
  veil: 'High veil',
  open: 'Cellular deck',
  sheet: 'Overcast sheet',
  waves: 'Wave bands',
  front: 'Marine rolls',
  rolls: 'Crossed layers',
  ribbons: 'Striated sheet',
  lobes: 'Clear opening',
  swirl: 'High filaments',
  lines: 'Speckled cumulus',
  tropical: 'Tropical plume',
  filaments: 'Thin filaments',
  fair: 'Fair weather',
  ice: 'Long streaks',
  layer: 'Patchy stratus',
  patches: 'Mixed layers',
  fog: 'Coastal ribbons',
  south: 'Island wake',
  bands: 'Cumulus streets',
  puffs: 'Parallel rows',
  clouds: 'Cumulus line',
  fallstreak: 'Coastal veil',
  bank: 'Coastal bank',
  polynesia1: 'Clear ocean',
  polynesia2: 'Bright clusters',
  polynesia3: 'Sparse cumulus',
  polynesia4: 'Gap between veils',
  gulf1: 'Overcast cells',
  gulf2: 'High cloud bank',
  hilo: 'Trade wind rows',
  hawaii: 'Feathered edges',
  windward: 'High wisps',
}
const parts = { train: 'Training', dev: 'Validation', test: 'Held out', audit: 'New pass' }
const formsChannel = 11
const tips = [
  '500 m at nadir',
  'Height + motion',
  '1.38 µm',
  '1.61 µm',
  'Cooler → white',
  'Cooler → white',
  '0–18 km',
  'Log scale',
  'Ice → white',
  '2.24 µm',
  '−10 to 10 K',
  'Estimated',
]
const fmt = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
})
const dateOf = (s) => fmt.format(new Date(s.utc))
const clock = (t) => t.slice(11, 16)
const geo = (s) =>
  Math.abs(s.lat).toFixed(2) +
  '° ' +
  (s.lat < 0 ? 'S' : 'N') +
  '  ' +
  Math.abs(s.lon).toFixed(2) +
  '° ' +
  (s.lon < 0 ? 'W' : 'E')
const start = new URLSearchParams(location.search)
const mobile = matchMedia('(max-width: 770px)')
let canvas = $('simulation')
const stage = $('stage')
const reference = $('reference')
const earlier = $('earlier')
let versions = false,
  archived = false,
  appearance
const abi = $('abi').getContext('2d', { alpha: false })
let engine,
  scenes,
  scene,
  results,
  request = 0
let view = ['compare', 'swipe', 'volume'].includes(start.get('view'))
  ? start.get('view')
  : mobile.matches
    ? 'swipe'
    : 'compare'
let x = 0,
  y = 0,
  width = 32,
  volumeWidth = 16,
  yaw = 0,
  tilt = 41,
  seed = 1,
  detail = 1,
  channel = 0,
  seconds = 0
let playing = false,
  previous = 0,
  scheduled = false,
  subset = 'test',
  sourceKey = ''
const frameWidths = () => (view === 'volume' ? [16, 10, 4] : [32, 12, 4])
const visibleWidth = () => (view === 'volume' ? volumeWidth : width)

function selected(id, value) {
  for (const b of buttons(id)) b.setAttribute('aria-pressed', b.value === String(value))
}
function setURL() {
  const url = new URL(location.href)
  url.searchParams.set('scene', scene.key)
  url.searchParams.set('view', view)
  if (visibleWidth() !== frameWidths()[0]) url.searchParams.set('km', visibleWidth())
  else url.searchParams.delete('km')
  for (const [key, offset] of Object.entries({ x, y })) {
    if (view !== 'volume' && Math.abs(offset) >= 0.0005) url.searchParams.set(key, offset.toFixed(3))
    else url.searchParams.delete(key)
  }
  if (versions && view === 'compare') url.searchParams.set('before', '1')
  else url.searchParams.delete('before')
  if (channel === formsChannel && !versions && view === 'compare') url.searchParams.set('forms', '1')
  else url.searchParams.delete('forms')
  history.replaceState(null, '', url)
}
function repaint() {
  if (!scheduled && scene) {
    scheduled = true
    requestAnimationFrame(render)
  }
}
function render(now) {
  scheduled = false
  if (playing) {
    if (previous) seconds += Math.min(now - previous, 100) * 0.012
    previous = now
    if (seconds >= 60) {
      seconds = 60
      pause()
    } else repaint()
    showTime()
  }
  const km = visibleWidth()
  const volume = view === 'volume'
  const size = canvas.getBoundingClientRect().width
  if (!size) return
  const pixels = Math.min(
    volume ? 1152 : 1800,
    Math.round(size * Math.max(devicePixelRatio, volume ? 1 : 2)),
  )
  const pose = { pixels, width: km, x, y, seed, detail }
  if (view === 'compare' && !versions) {
    const id = [scene.key, channel, pixels, x, y, km].join()
    if (sourceKey !== id) {
      engine.draw({ ...pose, mode: 1, channel })
      if (abi.canvas.width !== pixels) abi.canvas.width = abi.canvas.height = pixels
      abi.drawImage(canvas, 0, 0)
      sourceKey = id
    }
  }
  if (volume) {
    const margin = Math.hypot(km / 2, km / 2 / Math.cos((tilt * Math.PI) / 180))
    const limit = Math.max(0, 17 - margin)
    engine.draw({
      ...pose,
      mode: tilt === 0 ? 0 : 3,
      tilt: (tilt * Math.PI) / 180,
      yaw,
      seconds,
      x: clamp(x, -limit, limit),
      y: clamp(y, -limit, limit),
    })
  } else {
    engine.draw(pose)
    for (const image of [reference, earlier]) {
      image.style.setProperty('--size', 3200 / km + '%')
      image.style.setProperty('--x', 50 - (100 * x) / km + '%')
      image.style.setProperty('--y', 50 - (100 * y) / km + '%')
    }
  }
}

function showTime() {
  const n = Math.round(seconds)
  $('offset').textContent = (n > 0 ? '+' : '') + n + ' s'
  $('time').value = n
  $('clock').textContent =
    view === 'volume' ? $('offset').textContent + '  /  ' + tilt + '°' : clock(scene.utc) + ' UTC'
}
function pause() {
  playing = false
  previous = 0
  $('play').textContent = 'Play'
}
function update() {
  if (!scene) return
  $('lab').dataset.view = view
  selected('views', view)
  const swipe = view === 'swipe',
    volume = view === 'volume'
  $('wipe').hidden = $('divider').hidden = !swipe
  $('motion').hidden = !volume
  stage.classList.toggle('zoom', width < 32)
  stage.classList.remove('tracking')
  $('heading').textContent = swipe ? 'Look for the same gaps' : 'Inside the simulation'
  $('description').textContent = swipe
    ? 'Drag the divider. The simulation is on the left and the observed Sentinel image is on the right. Look for matching bands and gaps, then zoom in to see where the cloud edges differ.'
    : 'The camera looks through a field of cloud columns. GOES constrains the tops. The thickness, bases and density inside each column are estimates.'
  const widths = frameWidths(),
    km = visibleWidth()
  buttons('widths').forEach((b, i) => {
    b.value = widths[i]
    b.textContent = widths[i] + ' km'
  })
  selected('widths', km)
  const bar = km === 32 ? 5 : km === 16 ? 3 : km >= 10 ? 2 : 1
  stage.style.setProperty('--bar', (100 * bar) / km + '%')
  for (const element of document.querySelectorAll('.bar')) element.textContent = bar + ' km'
  $('guide').textContent = volume
    ? 'Drag to orbit or tilt. Play moves the clouds at 12× speed using a two-minute window around the pass. It does not simulate cloud growth.'
    : swipe
      ? 'Drag the divider to compare. Change the seed to see which details are invented.'
      : 'Select a point to zoom all three views.' +
        (width < 32 ? ' Drag to pan.' : '') +
        ' Set detail to zero to see the smooth prediction.'
  $('tilt').value = tilt
  $('angle').textContent = tilt + '°'
  $('detail').value = Math.round(detail * 100)
  $('amount').textContent = $('detail').value + '%'
  if (engine.stills)
    $('guide').textContent = swipe
      ? 'Drag the divider to compare.'
      : 'Select a point to zoom all three views.'
  $('renderTitle').textContent = detail === 0 ? 'Smooth prediction' : 'Procedural detail'
  $('seed').disabled = !detail
  $('number').textContent = 'Seed ' + seed
  $('versions').hidden = !archived || view !== 'compare'
  $('versions').setAttribute('aria-pressed', versions)
  $('versions').textContent = versions ? 'Show GOES input' : 'Compare versions'
  abi.canvas.hidden = $('channel').hidden = versions
  earlier.hidden = $('previousTitle').hidden = !versions
  if (versions && earlier.dataset.key !== scene.key) {
    earlier.src = './samples/previous/' + scene.key + '-simulation.png'
    earlier.dataset.key = scene.key
  }
  $('inputTag').textContent = versions ? 'Previous' : 'GOES-18'
  $('formKey').hidden = versions || view !== 'compare' || channel !== formsChannel
  if (!$('formKey').hidden)
    $('guide').textContent =
      'Colors show which cloud shapes the simulation infers from GOES. Dark areas use the general cloud model. Select a point to zoom.'
  $('inputStamp').textContent = versions ? 'Seed 1' : clock(scene.goes) + ' scan start'
  earlier.parentElement.setAttribute('aria-label', $('inputTag').textContent + ', press Enter to zoom')
  $('units').textContent = versions ? '10 m grid' : tips[channel]
  showTime()
  repaint()
}

function pan(a, b) {
  const radius = 16 - width / 2
  x = clamp(a, -radius, radius)
  y = clamp(b, -radius, radius)
  repaint()
}
function zoom(km, dx = 0, dy = 0) {
  if (view === 'volume') volumeWidth = km
  else {
    const old = width
    width = km
    pan(x + old * dx, y + old * dy)
  }
  update()
  setURL()
}
function reset(nextChannel = 0) {
  pause()
  x = y = yaw = seconds = 0
  tilt = 41
  width = 32
  volumeWidth = 16
  seed = detail = 1
  $('wipe').value = 50
  stage.style.setProperty('--cut', '50%')
  $('channel').value = channel = nextChannel
  update()
  setURL()
}

function scoreTable() {
  if (!scene || !results) return
  const group = subset !== 'current'
  const scores = group ? results[subset] : results.scenes[scene.key]
  $('scores').hidden = !scores
  if (!scores) return
  selected('subset', subset)
  const body = $('scores').querySelector('tbody')
  body.replaceChildren()
  for (const [name, label] of Object.entries({
    red: 'GOES red',
    aligned: 'Aligned red',
    smooth: 'Smooth model',
    simulated: 'Simulation',
  })) {
    const s = scores[name]
    const row = body.insertRow()
    for (const value of [label, s.mae1k.toFixed(1), s.r1k.toFixed(2), s.contrast_error.toFixed(1)])
      row.insertCell().textContent = value
  }
  const heldOut = scenes.filter((s) => s.split === subset)
  const improved = heldOut.filter((s) => {
    const score = results.scenes[s.key]
    return score.simulated.mae1k < score.red.mae1k
  })
  const gain = Math.round(100 * (1 - scores.simulated.mae1k / scores.red.mae1k))
  const text =
    gain === 0 ? 'about the same as' : Math.abs(gain) + '% ' + (gain > 0 ? 'lower' : 'higher') + ' than'
  $('finding').textContent =
    (group
      ? subset === 'audit'
        ? 'Across nine new passes near Tahiti, Hawaiʻi and the Gulf of Alaska'
        : 'Across 11 scenes from three regions excluded from training'
      : 'For this ' +
        { test: 'held-out', dev: 'validation', train: 'training', audit: 'new' }[scene.split] +
        ' scene') +
    ', the simulation’s 1 km brightness error is ' +
    text +
    ' the original GOES red band’s error. ' +
    (group
      ? 'The simulation improves on the red band in ' +
        improved.length +
        ' of ' +
        heldOut.length +
        ' scenes.'
      : 'The table compares each step with the same Sentinel pass.')
  const sim = scores.simulated
  const pct = (n) => Math.round(n * 100) + '%'
  const pair = group ? appearance?.[subset] : appearance?.scenes[scene.key]
  $('appearance').hidden = !pair
  if (pair) {
    const [old, current] = pair
    $('textureResult').textContent =
      'From the earlier renderer to this version, the patch distance changed from ' +
      old[1].toFixed(2) +
      ' to ' +
      current[1].toFixed(2) +
      ' and the edge distance from ' +
      old[2].toFixed(2) +
      ' to ' +
      current[2].toFixed(2) +
      '.'
  }
  $('footprint').hidden = sim.iou == null
  if (sim.iou != null) {
    $('areaResult').textContent = group
      ? 'The average error in bright area changed from ' +
        scores.red.area_error.toFixed(1) +
        ' to ' +
        sim.area_error.toFixed(1) +
        ' percentage points. Mean overlap was ' +
        pct(scores.red.iou) +
        ' for the original red band, ' +
        pct(scores.aligned.iou) +
        ' after alignment and ' +
        pct(sim.iou) +
        ' for the simulation. Select “This scene” to see where they differ.'
      : 'Bright regions overlap by ' +
        pct(sim.iou) +
        ' in this 32 km square. The aligned red band alone reaches ' +
        pct(scores.aligned.iou) +
        '.'
    $('agreement').hidden = group || !results.diagrams
    if (!group && results.diagrams) {
      $('diagram').src = './samples/' + scene.key + '-overlap.png'
      $('fractions').textContent =
        sim.bright.toFixed(1) +
        '% bright in the simulation and ' +
        sim.reference.toFixed(1) +
        '% in Sentinel.'
    }
  }
  $('scores').hidden = false
}

function displayInfo() {
  $('location').textContent = names[scene.key] + ' · ' + scene.area
  $('date').textContent = dateOf(scene) + '  ·  ' + geo(scene)
  $('split').textContent = parts[scene.split]
  $('refStamp').textContent = clock(scene.utc) + ' UTC'
  const { lowKm, lowMps, iceKm, iceMps } = scene.profile ?? {}
  const estimate = (name, km, velocity) =>
    name +
    ' near ' +
    km.toFixed(1) +
    ' km' +
    (velocity ? ', drifting at ' + Math.hypot(...velocity).toFixed(1) + ' m/s' : '')
  const layers = []
  if (lowKm) layers.push(estimate('Low tops', lowKm, lowMps))
  if (iceKm) layers.push(estimate('Ice tops', iceKm, iceMps))
  $('speed').textContent = layers.length
    ? layers.join('. ') + '. These scene estimates guide the 3D view.'
    : 'Median apparent drift ' + scene.speed.toFixed(1) + ' m/s. The angled view is an estimate.'
  const difference = Math.round(Math.abs(scene.lag))
  const lag = (difference >= 60 ? Math.floor(difference / 60) + ' min ' : '') + (difference % 60) + ' s'
  $('readout').textContent =
    'GOES swept this area about ' +
    lag +
    ' ' +
    (scene.lag >= 0 ? 'before' : 'after') +
    ' the Sentinel pass. Here, the median modeled cloud top is ' +
    scene.height.toFixed(1) +
    ' km, including estimates where the satellite has no height retrieval.'
  $('provenance').textContent =
    scene.scene +
    ' · ' +
    geo(scene) +
    '. Full-disk scan started at ' +
    clock(scene.goes) +
    ' UTC. Sentinel scene time was ' +
    scene.utc.slice(11, 19) +
    ' UTC. Timing uses an approximate local scan schedule. The region names describe nearby landmarks and the cloud names describe visible patterns.'
  $('referenceFile').href = './samples/' + scene.key + '.webp'
  $('renderFile').href = './samples/' + scene.key + '-simulation.png'
  $('catalog').href =
    'https://earth-search.aws.element84.com/v1/collections/sentinel-2-l2a/items/' + scene.scene
  reference.alt =
    'Sentinel-2C visible image of ' + names[scene.key].toLowerCase() + ' near ' + scene.area
  for (const b of document.querySelectorAll('.preview'))
    b.setAttribute('aria-current', b.value === scene.key)
  scoreTable()
  setURL()
}

function status(message) {
  $('status').textContent = message
  $('status').hidden = !message
}
async function loadScene(key) {
  const active = ++request
  pause()
  const next = scenes.find((s) => s.key === key) || scenes[0]
  const snapshot = engine.stills ? new Image() : null
  if (snapshot) snapshot.src = './samples/' + next.key + '-simulation.png'
  const image = new Image()
  image.src = './samples/' + next.key + '.webp'
  $('lab').setAttribute('aria-busy', 'true')
  try {
    const resp = await fetch('./samples/' + next.key + '.bin')
    if (!resp.ok) throw Error('Missing control maps')
    const data = await resp.arrayBuffer()
    await Promise.all([image.decode(), snapshot?.decode()])
    if (active !== request) return
    engine.set(next, data, snapshot)
    reference.src = image.src
    if (subset !== 'current' && scene?.split !== next.split)
      subset = next.split === 'audit' ? 'audit' : 'test'
    scene = next
    sourceKey = ''
    displayInfo()
    status('')
    $('lab').hidden = false
    reset(channel === formsChannel ? formsChannel : 0)
  } catch (error) {
    if (active === request) status('Could not load ' + next.key + '. ' + error.message)
  } finally {
    if (active === request) $('lab').removeAttribute('aria-busy')
  }
}
function step(n) {
  const i = scenes.indexOf(scene)
  loadScene(scenes[(i + n + scenes.length) % scenes.length].key)
}

function thumbnail(s, compact = false) {
  const b = document.createElement('button')
  b.className = 'preview'
  b.value = s.key
  b.dataset.split = s.split
  const img = new Image()
  img.alt = ''
  img.loading = 'lazy'
  img.width = 160
  img.height = 160
  img.src = './samples/' + s.key + '-small.webp'
  const text = document.createElement('span')
  text.textContent = names[s.key]
  const note = document.createElement('small')
  note.textContent = compact ? s.area : s.area + ' · ' + dateOf(s).slice(0, -5)
  text.append(note)
  b.append(img, text)
  b.addEventListener('click', () => {
    if ($('library').open) $('library').close()
    loadScene(s.key)
  })
  return b
}
function initLibrary() {
  for (const s of scenes) $('choices').append(thumbnail(s))
  for (const k of ['descent', 'open', 'waves', 'veil', 'convection', 'breaks', 'squall'])
    $('rail').append(
      thumbnail(
        scenes.find((s) => s.key === k),
        true,
      ),
    )
  $('browse').onclick = $('pick').onclick = () => $('library').showModal()
  $('close').onclick = () => $('library').close()
  for (const b of buttons('filter'))
    b.onclick = () => {
      selected('filter', b.value)
      for (const item of buttons('choices'))
        item.hidden = b.value !== 'all' && item.dataset.split !== b.value
    }
}
function initControls() {
  $('reset').onclick = () => reset()
  $('versions').onclick = () => {
    versions = !versions
    setURL()
    update()
  }
  $('prev').onclick = () => step(-1)
  $('next').onclick = () => step(1)
  $('channel').onchange = (e) => {
    channel = Number(e.target.value)
    update()
    setURL()
  }
  $('seed').onclick = () => {
    seed = (seed % 999) + 1
    update()
  }
  $('detail').oninput = (e) => {
    detail = Number(e.target.value) / 100
    update()
  }
  $('wipe').oninput = (e) => stage.style.setProperty('--cut', e.target.value + '%')
  $('tilt').oninput = (e) => {
    tilt = Number(e.target.value)
    update()
  }
  $('time').oninput = (e) => {
    pause()
    seconds = Number(e.target.value)
    showTime()
    repaint()
  }
  $('play').onclick = () => {
    if (playing) pause()
    else {
      if (seconds === 0 || seconds >= 60) seconds = -60
      playing = true
      $('play').textContent = 'Pause'
      repaint()
    }
  }
  for (const b of buttons('views'))
    b.onclick = () => {
      pause()
      view = b.value
      setURL()
      update()
    }
  for (const b of buttons('widths')) b.onclick = () => zoom(Number(b.value))
  for (const b of buttons('subset'))
    b.onclick = () => {
      subset = b.value
      scoreTable()
    }
  document.addEventListener('keydown', (e) => {
    if (
      !scene ||
      $('library').open ||
      e.target.matches('input,select') ||
      e.altKey ||
      e.ctrlKey ||
      e.metaKey
    )
      return
    if (e.key === 'ArrowLeft') step(-1)
    if (e.key === 'ArrowRight') step(1)
    if (e.key === '0') reset()
  })
  for (const frame of document.querySelectorAll('.picture')) {
    let down
    function point(e) {
      const r = frame.getBoundingClientRect()
      return [(e.clientX - r.left) / r.width - 0.5, (e.clientY - r.top) / r.height - 0.5]
    }
    const cycle = (dx = 0, dy = 0) => {
      const choices = frameWidths()
      zoom(choices[(choices.indexOf(visibleWidth()) + 1) % choices.length], dx, dy)
    }
    frame.onkeydown = (e) => {
      if (e.key === 'Enter') cycle()
    }
    frame.onpointerdown = (e) => {
      if (!e.isPrimary || e.button !== 0) return
      down = { a: e.clientX, b: e.clientY, x, y, yaw, tilt, moved: false }
      frame.setPointerCapture(e.pointerId)
    }
    frame.onpointermove = (e) => {
      if (!e.isPrimary) return
      if (view === 'compare' && e.pointerType === 'mouse') {
        const [u, v] = point(e)
        stage.classList.add('tracking')
        stage.style.setProperty('--mx', 100 * (u + 0.5) + '%')
        stage.style.setProperty('--my', 100 * (v + 0.5) + '%')
      }
      if (!down) return
      const dx = e.clientX - down.a,
        dy = e.clientY - down.b
      if (Math.hypot(dx, dy) > 4) down.moved = true
      if (!down.moved) return
      if (view === 'volume') {
        yaw = down.yaw + (5 * dx) / frame.clientWidth
        tilt = clamp(Math.round(down.tilt + (70 * dy) / frame.clientHeight), 0, 51)
        update()
      } else pan(down.x - (width * dx) / frame.clientWidth, down.y - (width * dy) / frame.clientWidth)
    }
    frame.onpointerup = (e) => {
      if (!e.isPrimary || !down) return
      if (!down.moved && view === 'compare') cycle(...point(e))
      if (down.moved && view !== 'volume') setURL()
      down = null
    }
    frame.onpointercancel = () => {
      down = null
    }
    frame.onpointerleave = () => stage.classList.remove('tracking')
  }
  new ResizeObserver(repaint).observe(stage)
}

async function init() {
  fetch('../weather/maps/info.json', { method: 'HEAD' })
    .then((r) => {
      if (r.ok) $('worldLink').hidden = false
    })
    .catch(() => {})
  const resp = await fetch('./samples/index.json')
  if (!resp.ok)
    throw Error(
      'Run the satellite preparation steps in scripts/satellite/README.md to build the scene library.',
    )
  scenes = await resp.json()
  try {
    engine = await renderer(canvas)
  } catch (error) {
    const r = await fetch('./samples/metrics.json')
    if (!r.ok || !(await r.json()).images) throw error
    const { stills } = await import('./stills.js')
    const copy = canvas.cloneNode(false)
    canvas.replaceWith(copy)
    canvas = copy
    engine = stills(canvas)
    $('detail').parentElement.hidden = $('seed').hidden = true
    $('channel').disabled = true
    $('fallback').hidden = false
  }
  if (!engine.volume) {
    const b = $('views').querySelector('[value=volume]')
    b.disabled = true
    b.title = 'Floating-point render targets are unavailable on this device'
    if (view === 'volume') view = 'compare'
  }
  initLibrary()
  initControls()
  const distances = fetch('./samples/appearance.json')
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null)
  archived = await fetch('./samples/previous/descent-simulation.png', { method: 'HEAD' })
    .then((r) => r.ok)
    .catch(() => false)
  versions = archived && start.get('before') === '1'
  const stats = fetch('./samples/metrics.json')
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null)
  if (!engine.stills && start.get('forms') === '1') channel = formsChannel
  await loadScene(start.get('scene') || 'descent')
  const km = Number(start.get('km'))
  if (scene && frameWidths().includes(km)) {
    zoom(km)
    if (view !== 'volume') {
      pan(Number(start.get('x')) || 0, Number(start.get('y')) || 0)
      setURL()
    }
  }
  ;[results, appearance] = await Promise.all([stats, distances])
  $('images').hidden = !results?.images
  if (results) scoreTable()
  else $('metricsLink').hidden = true
}
init().catch((error) => status(error.message))
