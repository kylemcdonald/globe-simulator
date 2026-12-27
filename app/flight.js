// Trajectory and weather recovered from the reference flight. The first ten
// seconds were bundle-adjusted from tracked clouds and the curved limb, the
// rest triangulated from towers, the horizon and the sandbar.
export const R = 6371
export const LENGTH = 25.98
export const FOCAL = 869 // px in the 1280 × 720 reference
const HALF = 360 / FOCAL
const deg = Math.PI / 180

// Once per second: height (km), track position (km from the end), lateral offset (km), pitch and yaw (deg).
const HEIGHT = [487, 375, 278, 206, 151, 111, 83, 62, 45, 32, 24, 17.2, 11.2, 6.7, 4.7, 3, 1.75, 0.78, 0.31, 0.12, 0.024, 0.0095, 0.0082, 0.008, 0.008, 0.008, 0.008]
const TRACK = [-1820, -1497, -1215, -1003, -809, -649, -518, -411, -316, -233, -161, -104, -62, -35, -26.5, -18, -12.3, -7.6, -3.4, -1.38, -0.18, -0.02, -0.004, -0.001, 0, 0, 0]
const SIDE = [36, 4, -7, -3, -2, -1, -0.5, 0, 0.5, 0.5, 0, 0, 0, 0, 0, 0, 0, 0, -0.03, -0.08, -0.01, 0, 0, 0, 0, 0, 0]
const PITCH = [22.76, 20.44, 18.08, 15.97, 14.04, 12.5, 11.2, 10.18, 9.27, 8.85, 8.75, 8.8, 8.8, 8.1, 7.8, 7.4, 6.9, 6.4, 6.08, 5.9, 5.65, 5.52, 5.5, 5.5, 5.5, 5.5, 5.5]
const YAW = [-1.0, -0.1, 0.3, 0.2, 0.15, 0.06, -0.1, -0.3, -0.45, -0.5, -0.35, -0.15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
// The Sun's center in reference pixels. It drops behind the horizon at the end.
const SUN = [[174, -8], [203, 23], [245, 55], [279, 80], [310, 102], [338, 118], [366, 133], [391, 144], [411, 157], [432, 172], [453, 181], [470, 191], [486, 203], [503, 211], [514, 219], [525, 226], [536, 233], [547, 240], [557, 246], [566, 250], [573, 253], [579, 257], [581, 264], [582, 275], [583, 288], [583, 303], [583, 318]]
const HAZE = [0.55, 0.55, 0.55, 0.55, 0.56, 0.58, 0.62, 0.68, 0.76, 0.86, 1.05, 1.2, 1.4, 1.6, 1.8, 1.9, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2]
const EXPOSURE = [-1.75, -1.75, -1.75, -1.75, -1.75, -1.75, -1.7, -1.65, -1.55, -1.45, -1.3, -1.15, -0.95, -0.8, -0.7, -0.65, -0.6, -0.6, -0.55, -0.5, -0.4, -0.3, -0.15, 0.05, 0.2, 0.3, 0.3]

function spline(v, t) {
  const n = v.length - 1
  const i = Math.max(0, Math.min(n - 1, Math.floor(t)))
  const u = Math.max(0, Math.min(1, t - i))
  const at = (k) => v[Math.max(0, Math.min(n, k))]
  // Monotone tangents keep the descent from overshooting.
  const slope = (k) => {
    const a = at(k) - at(k - 1), b = at(k + 1) - at(k)
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b)
  }
  const a = at(i), b = at(i + 1), m = slope(i), n1 = slope(i + 1)
  const u2 = u * u, u3 = u2 * u
  return (2 * u3 - 3 * u2 + 1) * a + (u3 - 2 * u2 + u) * m + (3 * u2 - 2 * u3) * b + (u3 - u2) * n1
}
const logHeight = HEIGHT.map(Math.log)

export function camera(x, z, height, pitch, yaw) {
  const a = x / R, b = z / R
  const up = [Math.sin(a), Math.cos(a) * Math.cos(b), Math.cos(a) * Math.sin(b)]
  const ahead = [0, -Math.sin(b), Math.cos(b)]
  const cross = (p, q) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]]
  const side = cross(up, ahead)
  const mix = (p, s, q, r) => p.map((v, i) => v * s + q[i] * r)
  const level = mix(ahead, Math.cos(yaw * deg), side, Math.sin(yaw * deg))
  const right = mix(side, Math.cos(yaw * deg), ahead, -Math.sin(yaw * deg))
  const forward = mix(level, Math.cos(pitch * deg), up, -Math.sin(pitch * deg))
  const top = mix(up, Math.cos(pitch * deg), level, Math.sin(pitch * deg))
  // Subtract Earth's radius analytically to keep wave-scale precision.
  const drop = -2 * R * (Math.sin(a / 2) ** 2 + Math.cos(a) * Math.sin(b / 2) ** 2)
  return { eye: [(R + height) * up[0], drop + height * up[1], (R + height) * up[2]], axes: [...right, ...top, ...forward], x, z, height }
}
const path = (t) => [spline(SIDE, t), spline(TRACK, t), Math.exp(spline(logHeight, t)), spline(PITCH, t), spline(YAW, t)]
const suns = SUN.map(([px, py], t) => {
  const { axes: m } = camera(...path(t))
  const x = (px - 640) / FOCAL, y = (360 - py) / FOCAL
  const d = [0, 1, 2].map((i) => m[i] * x + m[3 + i] * y + m[6 + i])
  const n = Math.hypot(...d)
  return [Math.asin(d[1] / n) / deg, Math.atan2(d[0], d[2]) / deg]
})
// Linear display response fitted to block averages of the reference at 26 instants.
const ORBIT = [0.97, 0.08, 0.1, 0, 0.94, 0.05, 0.02, -0.03, 0.74]
const SURFACE = [0.99, 0.11, 0.04, 0, 0.935, 0.05, -0.025, -0.065, 0.7]
// Exposure after the film curve, in stops, from the same fit.
const GAIN = [0.44, 0.38, 0.35, 0.35, 0.36, 0.38, 0.36, 0.3, 0.28, 0.32, 0.3, 0.32, 0.35, 0.1, -0.05, -0.3, -0.25, 0, 0.3, 0.33, 0.12, -0.05, 0.05, 0.5, 0.8, 1.1, 1.1]
function response(h, t) {
  const gain = 2 ** spline(GAIN, t)
  const u = Math.max(0, Math.min(1, Math.log(h / 9) / Math.log(24 / 9)))
  const s = u * u * (3 - 2 * u)
  return SURFACE.map((v, i) => gain * (v + (ORBIT[i] - v) * s))
}
export function flight(t, look = [0, 0]) {
  t = Math.max(0, Math.min(LENGTH, t))
  const [x, z, h, pitch, yaw] = path(t)
  const el = spline(suns.map((s) => s[0]), t) * deg, az = spline(suns.map((s) => s[1]), t) * deg
  return {
    ...camera(x, z, h, pitch + look[1], yaw + look[0]),
    yaw: (yaw + look[0]) * deg,
    sun: [Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)],
    exposure: spline(EXPOSURE, t),
    haze: spline(HAZE, t),
    response: response(h, t),
    lens: HALF,
  }
}

// Deterministic world. Every cloud exists at every altitude of the flight.
function random(seed) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) | 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const DOME = 0, ANVIL = 1, VEIL = 2
export const BASE = 0.75

// x, z, radius, top height, anvil radius (0 for none). Triangulated between 8 and 17 s.
const towers = [
  // The pair ahead of the flight from the first frame, which fills the left side at 13 s.
  [-6.3, -30.4, 2.9, 9.4, 0], [-3.8, -29.4, 1.8, 8.4, 0], [-4.6, -29.4, 1.8, 6.6, 0], [-2.2, -29.4, 1.2, 4.3, 0], [-0.9, -29.2, 0.9, 2.9, 0],
  // Bank on the right at 11 and 12 s.
  [9.6, -33, 4, 10.3, 0], [7.6, -35, 2.2, 8.2, 0], [5.4, -36.6, 1.7, 5.6, 0], [12.8, -35.5, 2.6, 6.2, 0], [17.5, -32, 3.4, 9.6, 0],
  [41, -24, 6.4, 11.8, 12], [33, -20, 5, 9.4, 0], [30, -28, 3.4, 6.4, 0],
  // Passed on the right at 14 and 15 s.
  [3.1, -13, 1.35, 6.4, 0], [7.9, -13, 1.9, 6.8, 0], [4.9, -13.5, 0.95, 4.5, 0], [11.2, -13, 2, 6.5, 0], [6.1, -12.8, 1.3, 4.9, 0], [3.7, -14.5, 0.8, 2.9, 0],
  // Storms with ice shelves seen from 7 to 10 s.
  [-46, -64, 3.2, 10.4, 6.5], [-42, -61, 3, 7.5, 0], [-42, -167, 4.2, 10.4, 7.5], [-33, -174, 3.6, 8.2, 0], [-28, -180, 2.6, 6.2, 0],
  [50, -234, 3, 5.6, 0], [44, -228, 2.6, 5, 0], [57, -230, 2.8, 5.2, 0], [40, -215, 2.4, 4.6, 0], [34, -205, 2.2, 4.2, 0], [28, -196, 2, 4, 0], [62, -222, 2.4, 4.6, 0], [-13, -200, 2.5, 6, 0], [-7, -205, 2.2, 5.4, 0], [-18, -206, 2, 5, 0],
  [-10.5, -176, 2.5, 7.4, 0], [-8, -171, 1.6, 5.6, 0], [-20, -157, 1.1, 4.1, 0], [-14.6, -157, 1, 4, 0],
  [20, -40, 3.6, 7.4, 0], [26, -47, 3.2, 6.6, 0], [15, -36, 2.6, 6.6, 0], [55, -85, 5, 7.5, 0], [70, -95, 4.6, 7, 0], [88, -100, 5.4, 7.2, 0], [-59, 30, 3.6, 7, 0], [-52, 88, 6, 9.4, 11], [-42, 92, 4, 7.6, 0], [-135, 95, 8, 9.4, 12], [62, 110, 7, 9.2, 13],
  // Skyline beyond the sandbar, from left to right.
  [-25.5, 35, 2.6, 5.4, 0], [-21, 33, 2.4, 5.9, 0], [-16, 34, 2.5, 6.4, 0], [-10.2, 36, 2.1, 8.4, 0], [-12.6, 35, 1.8, 6.8, 0], [-7.3, 35, 2, 6.6, 0], [-3.4, 36, 1.9, 7.7, 0], [-0.9, 35, 2.1, 6.4, 0],
  [2.2, 34, 1.7, 5.4, 0], [4.9, 34, 1.5, 6.9, 0], [7.9, 34.5, 1.9, 9.3, 0], [9.6, 34, 1.7, 6.6, 0], [12, 34, 1.9, 4.2, 0], [15.3, 35, 1.8, 3.4, 0], [18.8, 33, 1.9, 3.9, 0], [20, 28, 1.6, 6, 0], [22.4, 29, 2.2, 6.6, 0], [26, 30, 2.6, 5.6, 0],
]
// Shallow cumulus fields: x, z, half width, half length, count, largest radius, tallest top.
const fields = [
  [4, -45, 17, 10, 330, 0.75, 2.5], [-13, -41, 9, 6, 90, 0.7, 2.3], [3, -118, 22, 22, 520, 0.8, 1.9], [44, -135, 28, 12, 340, 0.85, 1.9], [22, -70, 14, 14, 150, 0.6, 1.8], [-4, -66, 9, 12, 170, 0.55, 1.6],
  [4.5, -15, 4.5, 2.2, 90, 0.42, 1.7], [-2.2, -15.6, 3.4, 1.3, 90, 0.5, 2.2], [9, -22, 7, 3, 60, 0.45, 1.7], [0, 36, 34, 6, 420, 2, 4], [-12, -238, 24, 13, 170, 1.8, 4], [20, -235, 28, 15, 230, 1.5, 3.2], [-60, -250, 24, 20, 120, 2, 4], [-20, 190, 200, 120, 700, 3, 4], [0, 30, 110, 90, 260, 1.6, 2.6],
]

export function clouds(map) {
  const out = [], rnd = random(72)
  const puff = (x, z, r, top, base = BASE, kind = DOME, strength = 1, squash = 0.5) => out.push(x, z, r, top, base, kind, strength, squash)
  function tower(x, z, r, top, anvil = 0) {
    puff(x, z, r, top, BASE, DOME, 1, 0.47)
    // Turrets climb the flanks. They get smaller and more numerous downward.
    const n = Math.round(14 + r * 5)
    for (let i = 0; i < n; i++) {
      const u = Math.sqrt((i + 0.6) / n), a = i * 2.39996 + rnd() * 0.8
      const s = r * (0.62 - 0.26 * u) * (0.75 + 0.5 * rnd())
      puff(x + Math.cos(a) * r * u * 1.35, z + Math.sin(a) * r * u * 1.35, s, BASE + (top - BASE) * (0.97 - 0.6 * u ** 1.6) * (0.84 + 0.2 * rnd()), BASE, DOME, 1, 0.55)
    }
    if (anvil) {
      for (let i = 0; i < 16; i++) {
        // Shelves stream downwind of the updraft in overlapping lobes.
        const a = rnd() * 6.283, d = anvil * 0.72 * Math.sqrt(rnd())
        puff(x + Math.cos(a) * d + anvil * 0.22, z + Math.sin(a) * d * 0.62, anvil * (0.16 + 0.26 * rnd()), top + 0.2 + 0.7 * rnd(), top - 1.1 - 0.7 * rnd(), ANVIL)
      }
      for (let i = 0; i < 4; i++) puff(x + anvil * (0.4 + rnd()), z + anvil * (rnd() - 0.5), anvil * (0.7 + 0.5 * rnd()), 0, 0, VEIL, 0.2)
    }
  }
  for (const v of towers) tower(...v)
  for (const [x, z, w, l, n, big, tall] of fields)
    for (let i = 0; i < n; i++) {
      // Group the cells into irregular streets.
      const a = rnd() * 6.283, d = Math.sqrt(rnd())
      const px = x + Math.cos(a) * d * w, pz = z + Math.sin(a) * d * l
      const patch = Math.sin(px * 0.63 / big + pz * 0.21) + Math.sin(pz * 0.71 / big - px * 0.33 + 2)
      if (patch < -0.25) continue
      const s = big * (0.3 + 0.7 * rnd() ** 1.8)
      puff(px, pz, s, BASE + (tall - BASE) * (0.2 + 0.6 * (s / big) * (0.7 + 0.5 * rnd())))
      for (let k = 0; k < 3; k++) puff(px + (rnd() - 0.5) * s * 2.4, pz + (rnd() - 0.5) * s * 2.4, s * (0.45 + 0.4 * rnd()), BASE + (tall - BASE) * (0.15 + 0.4 * rnd()) * (s / big))
    }

  // Coverage map: 300 × 384 cells of 6 × 5.99 km. Beyond it, use broad statistics.
  const { width, height, data } = map
  const read = (x, z) => {
    const i = Math.floor(((x + 900) / 1800) * width), j = Math.floor(((537 - z) / 2300) * height)
    return i < 0 || j < 0 || i >= width || j >= height ? -1 : data[(j * width + i) * 4] / 255
  }
  const wave = (x, z) => 0.5 + 0.2 * (Math.sin(x * 0.0071 + 1.3 * Math.sin(z * 0.0043)) + Math.sin(z * 0.0093 + 1.7 * Math.sin(x * 0.0051 + 2)) + 0.6 * Math.sin(x * 0.021 - z * 0.017))
  const local = (x, z, s) => {
    let sum = 0, n = 0
    for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) { const v = read(x + i * s, z + j * s); if (v >= 0) { sum += v; n++ } }
    return n ? sum / n : -1
  }
  for (let z = -2300; z < 900; z += 12)
    for (let x = -1500; x < 1500; x += 12) {
      // Explicit towers and fields describe the final approach.
      const near = Math.hypot(x / 1.2, z + 70)
      if (near < 150) continue
      const wide = local(x, z, 11), smear = z > -330 ? 0.75 : 1
      const known = wide >= 0 && !(z < -1650)
      const mean = known ? wide * smear : Math.max(0, wave(x, z) - 0.52) * 1.1
      if (mean < 0.015) continue
      const deep = mean > 0.22 && rnd() < (mean - 0.14) * 0.36
      if (deep) {
        const r = 2.4 + 5 * rnd() ** 1.5
        const top = 5.5 + 5.5 * rnd() * Math.min(1, mean * 1.6)
        tower(x + rnd() * 12, z + rnd() * 12, r, top, top > 8.6 && rnd() < 0.55 ? r * (1.5 + rnd()) : 0)
      }
      if (mean > 0.22 && rnd() < 0.05) puff(x + rnd() * 12, z + rnd() * 12, 18 + 40 * rnd(), 0, 0, VEIL, 0.1 + 0.4 * rnd() * mean)
      for (let i = 0; i < 26; i++) {
        const px = x + rnd() * 12, pz = z + rnd() * 12
        const c = known ? read(px, pz) * smear : mean
        if (rnd() > c * 0.62 - 0.05) continue
        const s = 0.55 + 2.3 * rnd() ** 2.6 * (0.6 + c)
        puff(px, pz, s, BASE + 0.45 + s * (0.7 + 1.1 * rnd()))
      }
    }
  return new Float32Array(out)
}
