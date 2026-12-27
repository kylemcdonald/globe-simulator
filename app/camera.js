import { R, rad, pose, clamp, unit } from './scenes.js'

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const norm = (a) => a.map((x) => x / Math.hypot(...a))
const wrap = (x) => x - Math.floor((x + 180) / 360) * 360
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

export class Camera {
  constructor(scene) {
    this.scene = scene
    this.base = scene.camera.slice()
    this.at = this.base.slice()
    this.zoom = 0
    this.wide = Math.max(0, Math.log(this.base[6] / 41))
  }
  layout(aspect) {
    const world = 2 * radius * Math.max(aspect / 0.777, 1 / 0.92)
    const lens = (36 / this.base[6]) * Math.max(1, aspect / this.scene.aspect)
    // Interpolate between an orbit camera and a 420 km optical zoom.
    const a = this.at[2]
    const b = this.base[2]
    const closeView = this.scene.id || this.scene.city
    const factor = closeView
      ? clamp(Math.log(a / b) / Math.log(18900 / b), 0, 1)
      : clamp(Math.log(a / 420) / Math.log(45), 0, 1)
    const near = closeView
      ? lens * Math.exp(clamp(-this.zoom, 0, this.wide))
      : 0.72 * Math.max(1, aspect / 1.5)
    const optical = Math.max(0, this.zoom - Math.log(b / Math.min(b, 420)))
    const sensor = near ** (1 - factor) * world ** factor * Math.exp(-optical)
    const offset = factor * (aspect < 0.85 ? 0.068 : 0.061)
    return { sensor, offset }
  }
  cursor(x, y) {
    const { sensor, offset } = this.layout(innerWidth / innerHeight)
    return point(
      this.at,
      (x / innerWidth - 0.5) * sensor,
      ((0.5 - y / innerHeight - offset) * sensor * innerHeight) / innerWidth,
    )
  }
  drag(x0, y0, x1, y1) {
    const a = this.cursor(x0, y0),
      b = this.cursor(x1, y1)
    align(this.at, b, a)
  }
  scale(delta, x = innerWidth / 2, y = innerHeight / 2) {
    const b = this.base[2],
      oldZoom = this.zoom
    const min = Math.log(b / 18900) - this.wide
    const max = Math.log(b / Math.min(b, 420)) + Math.log(1200 / (this.scene.lens || 50))
    this.zoom = clamp(this.zoom + delta, min, max)
    if (this.zoom === oldZoom) return
    const focus = this.cursor(x, y)
    const climb = (z) => (z >= 0 ? z : Math.min(0, z + this.wide))
    this.at[2] = clamp(b * Math.exp(-climb(this.zoom)), Math.min(b, 420), 18900)
    if (this.zoom <= 0 || oldZoom < 0) {
      const fraction = (z) => clamp(1 - climb(z) / (min + this.wide || -1), 0, 1)
      const offNadir = (z) =>
        Math.asin(
          clamp(
            ((Math.sin(this.base[3] * rad) * (b + R)) / (R + b * Math.exp(-climb(z)))) * fraction(z),
            0,
            1,
          ),
        ) / rad
      this.at[3] = clamp(this.at[3] + offNadir(this.zoom) - offNadir(oldZoom), 0, 90)
      this.at[5] = wrap(this.at[5] + this.base[5] * (fraction(this.zoom) - fraction(oldZoom)))
    }
    // Keep the globe in frame as its angular radius shrinks. Retain the
    // user's bearing and roll at the outer zoom limit.
    const horizon = Math.asin(R / (R + this.at[2])) / rad
    if (this.zoom < oldZoom) {
      const fade = clamp((this.zoom - min) / Math.min(1.5, oldZoom - min), 0, 1)
      this.at[3] = Math.min(this.at[3], horizon + 6) * fade
    }
    align(this.at, this.cursor(x, y), focus)
  }
  orbit(dx, dy) {
    // Zoom and pan use the same spherical constraint. Reproject after
    // changing the angles so the map center stays fixed even with roll.
    const x = innerWidth / 2,
      y = innerHeight / 2
    const center = this.cursor(x, y)
    const horizon = Math.asin(R / (R + this.at[2])) / rad
    this.at[3] = clamp(this.at[3] + (dy * 70) / innerHeight, 0, Math.max(horizon, this.at[3]))
    this.at[4] = wrap(this.at[4] - (dx * 130) / innerWidth)
    align(this.at, this.cursor(x, y), center)
  }
}
