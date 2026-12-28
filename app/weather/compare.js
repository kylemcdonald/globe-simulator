import { basis, clamp, D, dot, R } from './engine.js?v=4'

const $ = (id) => document.getElementById(id)
const url = (name) => new URL('./maps/passes/' + name, import.meta.url)
const coordinates = ({ lon, lat }) =>
  Math.abs(lat).toFixed(3) +
  '° ' +
  (lat < 0 ? 'S' : 'N') +
  '   ' +
  Math.abs(lon).toFixed(3) +
  '° ' +
  (lon < 0 ? 'W' : 'E')
const minimum = 2

// The reference was sampled on the same orthographic plane as the globe.
// East and north offsets stay in km through every zoom, including at the poles.
function offset(site, location) {
  const [u, v] = basis(site.lon, site.lat)
  const p = basis(location.lon, location.lat)[2]
  return [R * dot(p, u), R * dot(p, v)]
}
function position(site, x, y) {
  const [u, v, w] = basis(site.lon, site.lat)
  const z = Math.sqrt(R * R - x * x - y * y)
  const p = w.map((a, i) => a * z + x * u[i] + y * v[i])
  return { lon: Math.atan2(p[1], p[0]) / D, lat: Math.asin(p[2] / R) / D }
}

export function comparisons({ canvas, camera, fly, schedule, stop, leave }) {
  const pair = $('pair'),
    picker = $('passes'),
    photograph = $('observation')
  const context = photograph.getContext('2d', { alpha: false })
  const panes = Array.from(pair.querySelectorAll('.pane'))
  const touches = new Map()
  let sites = [],
    site = null,
    matched = null,
    photo = null,
    load = 0
  let x = 0,
    y = 0,
    span = 48,
    signature = ''
  const altitudes = ['both', 'low', 'high']
  let isolation = 0
  const ready = fetch(url('index.json'))
    .then((r) => {
      if (!r.ok) throw Error('Passes unavailable')
      return r.json()
    })
    .then((list) => {
      sites = list
      for (const s of sites) {
        const b = document.createElement('button')
        b.value = s.key
        const preview = new Image()
        preview.src = url(s.key + '-small.webp')
        preview.alt = ''
        const title = document.createElement('b')
        title.textContent = s.label
        const info = document.createElement('small')
        info.textContent = coordinates(s)
        b.append(preview, title, info)
        b.onclick = () => {
          picker.close()
          if (site) open(s)
          else fly(s.lon, s.lat, s.width, 2350, () => open(s))
        }
        $('passGrid').append(b)
      }
      locate()
      if (picker.open) describe()
    })
    .catch(() => {
      $('passSummary').textContent =
        'The Sentinel windows are unavailable. Prepare the globe comparisons with passes.py.'
    })

  function locate() {
    const center = basis(camera.lon, camera.lat)[2]
    const near =
      camera.span <= 88 &&
      sites.find((s) => {
        if (dot(center, basis(s.lon, s.lat)[2]) < 0.99) return false
        return offset(s, camera).every((n) => Math.abs(n) < s.width / 2)
      })
    if (near === matched) return
    matched = near
    $('compare').classList.toggle('matched', !!matched)
    $('compare').setAttribute('aria-haspopup', matched ? 'false' : 'dialog')
    $('compare').querySelector('span').textContent = matched ? 'Compare Sentinel-2C' : 'Sentinel-2C'
    $('compare').title = matched
      ? 'Compare this view with Sentinel-2C'
      : 'Choose a location with a Sentinel-2C capture'
  }

  function describe() {
    if (sites.length) {
      $('passSummary').textContent =
        site || matched || camera.span > 88
          ? 'Choose a location to view the simulation and the satellite capture side by side.'
          : 'No saved capture at this point. Choose a location to fly there and compare.'
      for (const b of $('passGrid').children)
        b.setAttribute('aria-current', b.value === (site || matched)?.key)
    }
  }
  function browse() {
    stop()
    describe()
    picker.showModal()
  }

  function move(km, cx, cy) {
    span = clamp(km, minimum, site.width)
    const limit = (site.width - span) / 2
    x = clamp(cx, -limit, limit)
    y = clamp(cy, -limit, limit)
    schedule()
  }
  function zoom(factor, u = 0, v = 0) {
    const width = clamp(span * factor, minimum, site.width)
    move(width, x + u * (span - width), y + v * (span - width))
  }
  function open(next, km = next.width, cx = 0, cy = 0) {
    stop()
    site = next
    $('controls').hidden = true
    $('restore').hidden = true
    pair.hidden = false
    $('modelPane').prepend(canvas)
    canvas.setAttribute('aria-label', 'GOES-18 simulation. Drag either image to pan both views.')
    touches.clear()
    pair.classList.remove('tracking')
    $('pickPass').firstElementChild.textContent = site.label
    const lag = Math.round(Math.abs(site.lag))
    $('passTime').textContent = '10 Mar 2025 · Sentinel ' + site.utc.slice(11, 19) + ' UTC'
    $('passGap').textContent =
      'GOES scanned here about ' +
      Math.floor(lag / 60) +
      ' min ' +
      (lag % 60) +
      ' s ' +
      (site.lag >= 0 ? 'earlier' : 'later') +
      '.'
    $('observation').setAttribute(
      'aria-label',
      'Observed Sentinel-2C RGB, ' + site.label + ', ' + site.scene,
    )
    $('imageStatus').textContent = 'Loading Sentinel-2C…'
    photograph.hidden = true
    signature = ''
    photo = null
    const ticket = ++load
    const image = new Image()
    image.src = url(site.key + '.webp')
    image
      .decode()
      .then(() => {
        if (ticket !== load) return
        photo = image
        photograph.hidden = false
        $('imageStatus').textContent = ''
        schedule()
      })
      .catch(() => {
        if (ticket === load) $('imageStatus').textContent = 'Capture unavailable. Try another location.'
      })
    move(km, cx, cy)
    canvas.focus({ preventScroll: true })
  }
  function close() {
    Object.assign(camera, position(site, x, y), { span, mode: 0 })
    isolation = 0
    site = photo = null
    ++load
    touches.clear()
    pair.hidden = true
    $('controls').hidden = false
    canvas.setAttribute('aria-label', globeLabel)
    $('controls').before(canvas)
    canvas.focus({ preventScroll: true })
    leave()
  }
  const globeLabel = canvas.getAttribute('aria-label')
  function step(n) {
    open(sites[(sites.indexOf(site) + n + sites.length) % sites.length], span)
  }
  function draw(weather, temporaryOff) {
    const width = panes[0].clientWidth
    if (!width) return
    const res = Math.min(1950, Math.round(width * Math.max(1.5, devicePixelRatio)))
    if (canvas.width !== res || canvas.height !== res) canvas.width = canvas.height = res
    const detail = temporaryOff ? 0 : camera.detail
    const state = weather.draw({
      lon: site.lon,
      lat: site.lat,
      span,
      mode: 0,
      detail,
      seed: camera.seed,
      east: x,
      north: y,
      lag: site.lag,
      registration: site.registration,
      isolate: detail ? isolation : 0,
    })
    const key = [site.key, x, y, span, res].join()
    if (photo && key !== signature) {
      if (photograph.width !== res) photograph.width = photograph.height = res
      const scale = photo.naturalWidth / site.width
      context.imageSmoothingQuality = 'high'
      context.drawImage(
        photo,
        scale * ((site.width - span) / 2 + x),
        scale * ((site.width - span) / 2 - y),
        scale * span,
        scale * span,
        0,
        0,
        res,
        res,
      )
      signature = key
    }
    $('modelLabel').textContent = state.busy
      ? 'Loading tiles…'
      : state.missing
        ? 'Overview only'
        : detail
          ? ['Simulation', 'Low clouds', 'High ice'][isolation]
          : 'Smooth model'
    $('passPoint').textContent = coordinates(position(site, x, y))
    $('fullPass').textContent = Number(span.toFixed(1)) + ' km'
    $('wider').disabled = span >= site.width
    $('closer').disabled = span <= minimum
    $('pairDetail').setAttribute('aria-pressed', Boolean(detail))
    $('pairSeed').disabled = !detail
    for (const b of $('altitudes').children) {
      b.setAttribute('aria-pressed', detail && b.value === altitudes[isolation] ? 'true' : 'false')
    }
    const km = span >= 36 ? 10 : span >= 18 ? 5 : span >= 8 ? 2 : span >= 4 ? 1 : 0.5
    for (const ruler of pair.querySelectorAll('.ruler')) {
      ruler.style.width = (100 * km) / span + '%'
      ruler.textContent = km >= 1 ? km + ' km' : '500 m'
    }
  }

  function point(pane, e) {
    const r = pane.getBoundingClientRect()
    return { u: (e.clientX - r.left) / r.width - 0.5, v: 0.5 - (e.clientY - r.top) / r.height }
  }
  function gesture() {
    const [a, b] = touches.values()
    if (!b) return { ...a, distance: 1 }
    return {
      u: (a.u + b.u) * 0.5,
      v: (a.v + b.v) * 0.5,
      distance: Math.max(0.001, Math.hypot(a.u - b.u, a.v - b.v)),
    }
  }
  for (const pane of panes) {
    pane.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault()
        const { u, v } = point(pane, e)
        const delta = e.deltaY * (e.deltaMode === 1 ? 17 : e.deltaMode === 2 ? 360 : 1)
        zoom(Math.exp(clamp(delta * (e.ctrlKey ? 0.013 : 0.0036), -1, 1)), u, v)
      },
      { passive: false },
    )
    pane.ondblclick = (e) => {
      const { u, v } = point(pane, e)
      zoom(e.shiftKey ? 2 : 0.46, u, v)
    }
    pane.onpointerdown = (e) => {
      if (e.button !== 0) return
      pane.setPointerCapture(e.pointerId)
      touches.set(e.pointerId, point(pane, e))
    }
    pane.onpointermove = (e) => {
      const p = point(pane, e)
      if (e.pointerType === 'mouse') {
        pair.classList.add('tracking')
        pair.style.setProperty('--u', 100 * (0.5 + p.u) + '%')
        pair.style.setProperty('--v', 100 * (0.5 - p.v) + '%')
      }
      if (!touches.has(e.pointerId)) return
      const before = gesture()
      touches.set(e.pointerId, p)
      const now = gesture()
      const next = clamp((span * before.distance) / now.distance, minimum, site.width)
      move(next, x + before.u * span - now.u * next, y + before.v * span - now.v * next)
    }
    pane.onpointerleave = () => pair.classList.remove('tracking')
    pane.onpointerup =
      pane.onpointercancel =
      pane.onlostpointercapture =
        (e) => touches.delete(e.pointerId)
  }

  $('compare').onclick = () => {
    if (matched) open(matched, camera.span, ...offset(matched, camera))
    else browse()
  }
  $('browsePasses').onclick = () => {
    $('fly').close()
    browse()
  }
  $('pickPass').onclick = browse
  $('backToGlobe').onclick = close
  $('previousPass').onclick = () => step(-1)
  $('nextPass').onclick = () => step(1)
  $('closer').onclick = () => zoom(0.5)
  $('wider').onclick = () => zoom(2)
  $('fullPass').onclick = () => move(site.width, 0, 0)
  for (const b of $('altitudes').children)
    b.onclick = () => {
      isolation = altitudes.indexOf(b.value)
      camera.detail = 1
      schedule()
      canvas.focus()
    }
  $('pairDetail').onclick = () => {
    camera.detail = 1 - camera.detail
    schedule()
    canvas.focus()
  }
  $('pairSeed').onclick = () => {
    camera.seed = (camera.seed % 999) + 1
    schedule()
    canvas.focus()
  }
  function key(k) {
    if (k === 'escape') close()
    if (k === 'arrowleft') step(-1)
    if (k === 'arrowright') step(1)
    if (k === '+' || k === '=') zoom(0.5)
    if (k === '-') zoom(2)
    if (k === '0' || k === 'home') move(site.width, 0, 0)
  }
  async function restore(name, span, x, y) {
    await ready
    const s = sites.find((k) => k.key === name)
    isolation = Math.max(0, altitudes.indexOf(new URLSearchParams(location.search).get('altitude')))
    if (s) open(s, span, x, y)
    else browse()
  }
  function params() {
    return {
      compare: site.key,
      ...(isolation ? { altitude: altitudes[isolation] } : {}),
      km: span.toFixed(3),
      x: x.toFixed(4),
      y: y.toFixed(4),
      seed: camera.seed,
      detail: camera.detail,
    }
  }
  return {
    get active() {
      return !!site
    },
    draw,
    locate,
    key,
    restore,
    params,
  }
}
