// Camera path, Sun and film recovered from the reference flight. The weather along it
// is part of the shared control maps, built by scripts/controls.py. The first ten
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
