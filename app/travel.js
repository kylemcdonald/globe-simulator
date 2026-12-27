import { Quaternion, Vector3, Matrix4 } from 'three'
import { R, rad, pose, clamp, unit } from './scenes.js'

const ease = (x) => x * x * x * (x * (6 * x - 15) + 10)
const mix = (a, b, k) => a + (b - a) * k
const vector = (a) => new Vector3(...a)

function facing(axes) {
  const m = new Matrix4().makeBasis(vector(axes.slice(0, 3)), vector(axes.slice(3, 6)), vector(axes.slice(6)).negate())
  return new Quaternion().setFromRotationMatrix(m)
}

// A flight between two views. Each has a camera tuple, a Sun position and a function that
// gives the width of the image plane at an altitude. The camera follows a great circle and
// rises on long trips, so the ground never rushes past.
export function plan(from, to) {
  const a = pose(from.at),
    b = pose(to.at)
  const start = vector(unit(...from.at)),
    end = vector(unit(...to.at))
  const angle = start.angleTo(end)
  const axis = start.clone().cross(end)
  if (axis.lengthSq() < 1e-16) axis.set(0, 1, 0).cross(start)
  if (axis.lengthSq() < 1e-16) axis.set(1, 0, 0)
  axis.normalize()
  const first = facing(a.axes),
    last = facing(b.axes)
  const low = Math.log(from.at[2]),
    high = Math.log(to.at[2])
  const rise = Math.max(0, Math.log((angle * R * 0.45) / Math.max(from.at[2], to.at[2])))
  const sunrise = vector(unit(...from.sun)),
    sunset = vector(unit(...to.sun))
  const day = sunrise.angleTo(sunset)
  const noon = sunrise.clone().cross(sunset)
  if (noon.lengthSq() < 1e-16) noon.set(0, 1, 0)
  noon.normalize()
  const duration = clamp(1500 + 850 * Math.log(1 + (angle * R) / 1200) + 260 * Math.abs(high - low), 1500, 5200)

  // The view after a share of the time.
  function at(time) {
    const k = ease(clamp(time, 0, 1))
    const over = Math.sin(Math.PI * k) ** 2
    const height = Math.exp(mix(low, high, k) + rise * over)
    const n = start.clone().applyAxisAngle(axis, angle * k).normalize()
    // Carry both orientations along the path, and turn from one to the other.
    const q = new Quaternion().setFromAxisAngle(axis, angle * k).multiply(first)
    q.slerp(new Quaternion().setFromAxisAngle(axis, angle * (k - 1)).multiply(last), k)
    // From high up, look down at the Earth instead of past it.
    const ahead = new Vector3(0, 0, -1).applyQuaternion(q)
    const down = new Quaternion().setFromUnitVectors(ahead, n.clone().negate())
    q.premultiply(new Quaternion().slerp(down, 0.75 * over * (1 - Math.exp(-rise * 1.5))))
    const sensor = Math.exp(mix(Math.log(from.sensor(height)), Math.log(to.sensor(height)), k))
    const s = sunrise.clone().applyAxisAngle(noon, day * k)
    return {
      camera: tuple(n, height, q, to.at[6]),
      sensor,
      sun: [Math.asin(clamp(s.y, -1, 1)) / rad, Math.atan2(s.x, s.z) / rad],
    }
  }
  return { duration, at }
}

// Latitude, longitude, altitude, off-nadir angle, bearing and roll of an orientation.
export function tuple(n, height, q, lens) {
  const lat = Math.asin(clamp(n.y, -1, 1)),
    lon = Math.atan2(n.x, n.z)
  const east = new Vector3(Math.cos(lon), 0, -Math.sin(lon)),
    north = n.clone().cross(east)
  const ahead = new Vector3(0, 0, -1).applyQuaternion(q),
    right = new Vector3(1, 0, 0).applyQuaternion(q)
  const flat = ahead.clone().addScaledVector(n, -ahead.dot(n))
  const tilt = Math.atan2(flat.length(), -ahead.dot(n))
  const heading = flat.length() > 1e-7 ? flat.normalize() : new Vector3(0, 1, 0).applyQuaternion(q)
  const bearing = Math.atan2(heading.dot(east), heading.dot(north))
  const side = east.clone().multiplyScalar(Math.cos(bearing)).addScaledVector(north, -Math.sin(bearing))
  const top = heading.clone().multiplyScalar(Math.cos(tilt)).addScaledVector(n, Math.sin(tilt))
  const roll = Math.atan2(right.dot(top), right.dot(side))
  return [lat / rad, lon / rad, height, tilt / rad, bearing / rad, roll / rad, lens]
}
