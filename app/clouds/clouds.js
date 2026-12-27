// All four images cover the same 50 km square. Keep view center in fractions of that square.
const local = document.querySelector('#local')
const widths = document.querySelectorAll('.widths button')
const rulers = document.querySelectorAll('.ruler')
let width = 50, x = 0.5, y = 0.5

function setWidth(km, u = 0.5, v = 0.5) {
  const half = km / 100
  const clamp = value => Math.min(1 - half, Math.max(half, value))
  x = clamp(x + (u - 0.5) * width / 50)
  y = clamp(y + (v - 0.5) * width / 50)
  width = km
  const zoom = 50 / width
  local.style.setProperty('--zoom', zoom)
  local.style.setProperty('--left', (50 + (0.5 - x) * 100 * zoom) + '%')
  local.style.setProperty('--top', (50 + (0.5 - y) * 100 * zoom) + '%')
  local.classList.toggle('detail', km === 5)
  widths.forEach(button => button.setAttribute('aria-pressed', Number(button.value) === km))
  rulers.forEach(ruler => ruler.textContent = km / 5 + ' km')
}
widths.forEach(button => button.addEventListener('click', () => setWidth(Number(button.value))))

function position(event) {
  const box = event.currentTarget.getBoundingClientRect()
  return [(event.clientX - box.left) / box.width, (event.clientY - box.top) / box.height]
}
for (const view of document.querySelectorAll('.window')) {
  view.addEventListener('click', event => {
    const point = event.detail ? position(event) : [0.5, 0.5]
    setWidth(width === 50 ? 20 : width === 20 ? 5 : 50, ...point)
  })
  view.addEventListener('pointermove', event => {
    if (event.pointerType === 'touch') return
    const [u, v] = position(event)
    local.style.setProperty('--x', u * 100 + '%')
    local.style.setProperty('--y', v * 100 + '%')
    local.classList.add('tracking')
  })
  view.addEventListener('pointerleave', () => local.classList.remove('tracking'))
}

const play = document.querySelector('#play')
const scan = document.querySelector('#scan')
const clock = document.querySelector('#clock')
const scans = Array.from(clock.options, option => {
  const img = new Image()
  img.src = 'views/goes-' + option.value + '.png'
  return img
})
// Seven consecutive scans, then a separate afternoon observation for comparison with VIIRS.
const last = clock.querySelector('[value="2030"]').index
let timer, paused = false
function showScan(index) {
  clock.selectedIndex = index
  scan.src = scans[index].src
}
function stop(resumable) {
  clearInterval(timer)
  timer = null
  paused = resumable
  play.setAttribute('aria-pressed', 'false')
  play.setAttribute('aria-label', paused ? 'Resume GOES scans' : 'Play one hour of GOES scans')
  play.querySelector('span').textContent = paused ? 'Resume' : 'Play 1 hour'
}
function start() {
  if (!paused) showScan(0)
  play.setAttribute('aria-pressed', 'true')
  play.setAttribute('aria-label', 'Pause GOES scans')
  play.querySelector('span').textContent = 'Pause'
  timer = setInterval(() => {
    showScan(clock.selectedIndex + 1)
    if (clock.selectedIndex === last) stop(false)
  }, 900)
}
play.addEventListener('click', () => timer ? stop(true) : start())
clock.addEventListener('pointerdown', () => stop(false))
clock.addEventListener('change', () => {
  stop(false)
  showScan(clock.selectedIndex)
})
document.addEventListener('visibilitychange', () => {
  if (document.hidden && timer) stop(true)
})

// The separate satellite experiment is available when its local data has been prepared.
fetch('../cloud-lab/samples/index.json', { method: 'HEAD' })
  .then(response => { if (response.ok) document.getElementById('cloud-lab').hidden = false })
  .catch(() => {})
