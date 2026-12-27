import { R, rad, pose, clamp, unit } from './scenes.js'

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const norm = (a) => a.map((x) => x / Math.hypot(...a))
const radius = R / Math.sqrt(18900 * (2 * R + 18900))

// Find the surface normal under the cursor, continuing smoothly onto the
// tangent plane beyond the silhouette so the globe can be grabbed in space.
function point(camera, x, y) {
  const { eye, axes } = pose(camera)
  const dir = norm([0, 1, 2].map((i) => axes[6 + i] + x * axes[i] + y * axes[3 + i]))
  const t = -dot(eye, dir)
  const d = t * t - camera[2] * (2 * R + camera[2])
  const dist = Math.max(1, t - Math.sqrt(Math.max(0, d)))
  return norm(eye.map((a, i) => a + dir[i] * dist))
}

function align(camera, from, to) {
  const k = cross(from, to),
    c = dot(from, to)
  if (c < -0.9999) return
  function rotate(vector) {
    const a = cross(k, vector),
      b = cross(k, a)
    return vector.map((v, i) => v + a[i] + b[i] / (1 + c))
  }
  const [lat, lon, , , az] = camera
  const n = rotate(unit(lat, lon))
  const east = unit(0, lon + 90),
    north = unit(lat + 90, lon)
  const heading = rotate(north.map((v, i) => v * Math.cos(az * rad) + east[i] * Math.sin(az * rad)))
  camera[0] = Math.asin(clamp(n[1], -1, 1)) / rad
  camera[1] = Math.atan2(n[0], n[2]) / rad
  camera[4] =
    Math.atan2(dot(heading, unit(0, camera[1] + 90)), dot(heading, unit(90 + camera[0], camera[1]))) /
    rad
}

export function lookAt(lat, lon, height, tilt, bearing, lens) {
  const camera = [lat, lon, height, tilt, bearing, 0, lens]
  align(camera, point(camera, 0, 0), unit(lat, lon))
  return camera
}

// Width of the image plane and vertical offset for a view at some height. Each scene
// starts with its own lens and eases into a wide one as the camera travels.
export function layout(scene, base, height, aspect, start) {
  const step = (x) => x * x * (3 - 2 * x)
  const own = scene.id || scene.city
  const whole = 2 * radius * Math.max(aspect / 0.777, 1 / 0.92)
  const wide = Math.min(whole, 0.95 * Math.max(1, aspect / 1.5))
  const lens = start ?? (own ? (36 / base[6]) * Math.max(1, aspect / scene.aspect) : whole)
  const away = Math.log(height / base[2])
  const k = step(clamp(Math.abs(away) / 1.5, 0, 1))
  const sensor = lens ** (1 - k) * (away > 0 ? whole : wide) ** k
  // Raise the globe above the caption.
  const far = step(clamp(Math.log(height / 3000) / Math.log(18900 / 3000), 0, 1))
  return { sensor, offset: far * (aspect < 0.85 ? 0.068 : 0.061) }
}
