// Camera fit uses a spherical Earth, in km. Angles are in degrees.
// The position is the sub-satellite point. The view is usually far from vertical.
// Camera tuple: latitude, longitude, altitude, off-nadir, bearing, roll, effective lens (mm).
// Weather tuple: base altitude, mean depth, additional tower height (km), optical density.
// scripts/controls.py uses it to turn a photograph into cloud controls.
const presets = [
  [
    0,
    'Whole Earth',
    '',
    '2025-04-24T15:46:00Z',
    0,
    [43, 2, 18900, 0, 0, 0, 35],
    [13, -57],
    [1.3, 2.2, 6, 1],
  ],
  [
    617674,
    'South Pacific',
    'Towering storm clouds',
    '2025-02-01T15:29:00Z',
    50,
    [-31.69, -135.06, 426.1, 60.26, 33, -0.78, 50],
    [-16.9, -48.85],
    [0.85, 1.7, 9, 1.02],
  ],
  [
    1000000,
    'Western Cuba',
    'Zapata Swamp and the Florida Strait',
    '2025-04-11T20:50:36Z',
    50,
    [25.72773, -79.66006, 420.69, 36.97748, 202.38519, -148.71418, 51.18403],
    [8.65, -132.33],
    [0.72, 0.9, 2.2, 1.15],
    'cuba',
  ],
  [
    862232,
    'Orange River',
    'Northern Cape, South Africa',
    '2025-03-28T07:48:29Z',
    210,
    [-30.62536, 16.72846, 425.84, 45.76799, 62.28405, -142.60096, 196.83719],
    [3.13, 64.23],
    [1.3, 0.76, 0.42, 0.77],
    'river',
  ],
  [
    862085,
    'Coastal Angola',
    'Namib Desert and the South Atlantic',
    '2025-03-26T09:28:48Z',
    50,
    [-15.42, 18.8, 419.7, 58.22, 254.6, -1.01, 50],
    [2.37, 39.29],
    [0.75, 1.8, 3.8, 0.92],
    'angola',
  ],
  [
    742575,
    'Bismarck Sea',
    'First light over Papua New Guinea',
    '2025-03-10T19:51:37Z',
    56,
    [-3.47, 150.295, 422.73, 63.62, 114.5, -0.09, 56],
    [-3.77, -115.38],
    [1.25, 2.2, 11.6, 1.07],
  ],
  [
    838362,
    'Indian Ocean',
    'The morning terminator',
    '2025-03-26T02:57:49Z',
    56,
    [-51.58, 33.035, 436.35, 67.32, 97.9, 0.65, 56],
    [2.27, 136.97],
    [1.1, 1.7, 4.7, 1.12],
  ],
  [
    769023,
    'Southern Indian Ocean',
    'Cloud bands southwest of Perth',
    '2025-03-10T07:56:50Z',
    24,
    [-46.46, 93.276, 431.4, 47.66, 211, -0.98, 24],
    [-3.96, 63.35],
    [0.75, 1.35, 3.6, 1.14],
  ],
  [
    487315,
    'Namibia',
    'Sunrise over the limb of Earth',
    '2025-01-16T02:59:09Z',
    420,
    [-19.74, 16.087, 422.45, 69.99, 121.54, -1.6, 420],
    [-20.9, 137.64],
    [1.6, 3.8, 7.1, 1.2],
  ],
  [
    421839,
    'Hawaiʻi',
    'Mauna Loa and Mauna Kea',
    '2024-12-28T19:28:34Z',
    65,
    [19.11022, -154.64255, 418.85, 11.2601, -58.64696, -151.53203, 65.42663],
    [-23.22, -111.66],
    [0.95, 1.4, 3.5, 1.24],
    'hawaii',
  ],
  [
    420661,
    'Cuba at dawn',
    'New Year’s Day over the Gulf of Mexico',
    '2025-01-01T13:08:47Z',
    100,
    [27.4715, -90.2404, 417.77, 69.5312, 116.9428, -2.3327, 99.843],
    [-22.95, -16.27],
    [0.7, 1.1, 3.6, 0.86],
    'caribbean',
  ],
  [
    394498,
    'Falcón',
    'Paraguaná Peninsula, Venezuela',
    '2024-12-18T18:11:24Z',
    78,
    [12.94696, -70.09483, 419.79, 16.69188, 176.89002, -89.78361, 82.47832],
    [-23.41, -93.5],
    [1.25, 1.4, 2.9, 0.88],
    'falcon',
  ],
  [
    394484,
    'New England',
    'Cape Cod to the coast of Maine',
    '2024-12-18T14:50:54Z',
    95,
    [49.2549, -74.7135, 421.94, 61.6482, 155.243, -106.5117, 93.4127],
    [-23.41, -43.38],
    [1.7, 1.4, 3.3, 0.84],
    'england',
  ],
  [
    145182,
    'Western Australia',
    'Sunset over Shark Bay',
    '2024-11-05T09:46:34Z',
    95,
    [-24.0016, 123.5661, 425.99, 65.1907, 256.6307, 1.107, 95.0352],
    [-15.88, 29.29],
    [0.62, 0.84, 2.35, 0.89],
    'australia',
  ],
]
// Exposure in stops, aerosol density, wave roughness and glint, followed by a linear
// color response (three columns). scripts/looks.py fits these to each photograph.
const looks = await (await load('looks.json')).json()
async function load(path) {
  const url = new URL(path, import.meta.url)
  if (url.protocol !== 'file:') return fetch(url)
  const { readFile } = await import('node:fs/promises')
  return { json: async () => JSON.parse(await readFile(url, 'utf8')) }
}

export const scenes = presets.map(
  ([id, title, caption, utc, lens, camera, sun, weather, region]) => ({
    id,
    title,
    caption,
    utc,
    lens,
    camera,
    sun,
    weather,
    region,
    aspect: [420661, 421839, 487315, 742575, 838362].includes(id) ? 4928 / 2768 : 1.5,
    film: looks[id].slice(0, 4),
    response: looks[id].slice(4),
    glare: { 838362: 9, 487315: 1.5 }[id],
    field: id !== 0 && id !== 487315,
  }),
)

// The flight follows a recorded path to a sandbar at a chosen place in the central
// Pacific. See flight.js. It uses the same globe, weather and renderer as the rest.
export const descent = {
  id: 0,
  flight: true,
  thumb: 'descent',
  title: 'Descent',
  camera: [-9.4, -151.6, 487, 67.2, 0, 0, 24.4],
  heading: 251,
  aspect: 16 / 9,
}

export const rad = Math.PI / 180
export const R = 6371
export const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x))
export function unit(lat, lon) {
  const a = lat * rad,
    b = lon * rad
  return [Math.cos(a) * Math.sin(b), Math.sin(a), Math.cos(a) * Math.cos(b)]
}
const rot = (a, b, t) => a.map((x, i) => x * Math.cos(t * rad) + b[i] * Math.sin(t * rad))

export function pose([lat, lon, height, tilt, az, roll]) {
  const n = unit(lat, lon),
    e = unit(0, lon + 90),
    north = unit(lat + 90, lon)
  const heading = rot(north, e, az),
    right = rot(e, north, -az)
  const top = rot(heading, n, tilt)
  return {
    eye: n.map((x) => x * (R + height)),
    axes: [...rot(right, top, roll), ...rot(top, right, -roll), ...rot(n, heading, 180 - tilt)],
  }
}

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

// Local axes at a place: right, up and ahead, as the columns of a matrix.
export function frame(lat, lon, heading = 0) {
  const east = unit(0, lon + 90),
    north = unit(lat + 90, lon)
  return [...rot(east, north, -heading), ...unit(lat, lon), ...rot(north, east, heading)]
}
const columns = (m) => [m.slice(0, 3), m.slice(3, 6), m.slice(6, 9)]
export const toLocal = (m, v) => columns(m).map((c) => dot(c, v))

// Express an orbital camera in the frame of an anchor on the ground.
export function localView(cam, anchor) {
  const { eye, axes } = pose(cam)
  const e = toLocal(anchor, eye)
  // Remove Earth's radius after the rotation, in double precision.
  return { eye: [e[0], e[1] - R, e[2]], axes: columns(axes).flatMap((c) => toLocal(anchor, c)) }
}
