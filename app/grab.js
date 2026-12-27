import { Matrix4, Quaternion, Vector3, PerspectiveCamera, MathUtils } from 'three'
import { GrabPointCameraControls } from './vendor/GrabPointCameraControls.js'
import { R, rad, pose, clamp } from './scenes.js'
import { layout } from './camera.js'

const LOWEST = 0.008
const HIGHEST = 40000
const TURN = 0.0042 // Radians per pixel, as in the library.
const Y = new Vector3(0, 1, 0)
const smooth = (x, a, b) => MathUtils.smoothstep(x, a, b)

// three-grab-camera for a globe. The library picks the point under the pointer, keeps
// its depth when the pointer leaves the Earth, and reads every gesture. A globe differs
// from a room in three ways: up depends on the place, a pan has to follow the curve of
// the ground, and the camera may not pass through it.
class GlobeControls extends GrabPointCameraControls {
  constructor(options) {
    super(options)
    this.owner = options.owner
  }
  // Rotate about the grabbed point. Near the ground up is the local vertical. Far out it
  // is the axis of the Earth, so a drag spins the globe.
  orbit(dx, dy) {
    const { camera, grabPoint, owner } = this
    const up = owner.upAt(grabPoint)
    const before = camera.position.clone(),
      facing = camera.quaternion.clone()
    const turn = (axis, angle) => {
      const q = new Quaternion().setFromAxisAngle(axis, angle)
      camera.position.sub(grabPoint).applyQuaternion(q).add(grabPoint)
      camera.quaternion.premultiply(q).normalize()
    }
    const axis = (x, y, z) => new Vector3(x, y, z).applyQuaternion(camera.quaternion)
    const blocked = () => owner.altitude() < LOWEST
    turn(up, -dx * TURN)
    if (blocked()) {
      camera.position.copy(before)
      camera.quaternion.copy(facing)
    }
    const level = camera.position.clone(),
      leveled = camera.quaternion.clone()
    const pitch = Math.asin(clamp(axis(0, 0, -1).dot(up), -1, 1))
    const next = clamp(pitch - dy * TURN, -Math.PI / 2 + 0.002, Math.max(pitch, 1.2))
    turn(axis(1, 0, 0), next - pitch)
    if (blocked()) {
      camera.position.copy(level)
      camera.quaternion.copy(leveled)
    }
    // Photographs from orbit are often rolled. Level the horizon while dragging. Turning
    // about the ray to the grabbed point holds that point under the pointer.
    const side = axis(1, 0, 0),
      ray = grabPoint.clone().sub(camera.position).normalize()
    const c = ray.dot(side) * ray.dot(up),
      a = side.dot(up) - c,
      b = ray.clone().cross(side).dot(up),
      n = Math.hypot(a, b)
    if (n > 1e-6 && Math.abs(c) < n) {
      const middle = Math.atan2(b, a),
        spread = Math.acos(-c / n)
      const crown = axis(0, 1, 0)
      const best = [middle + spread, middle - spread]
        .map((t) => Math.atan2(Math.sin(t), Math.cos(t)))
        .filter((t) => crown.clone().applyAxisAngle(ray, t).dot(up) > 0)
        .sort((p, q) => Math.abs(p) - Math.abs(q))[0]
      const sure = smooth(Math.abs(Math.cos(next)), 0.05, 0.4)
      if (best !== undefined)
        camera.quaternion.premultiply(
          new Quaternion().setFromAxisAngle(ray, best * sure * (1 - Math.exp(-Math.hypot(dx, dy) / 70))),
        )
    }
    this.settle(grabPoint)
  }
  zoomByScale(scale, anchor = this.grabPoint) {
    const { camera, owner } = this
    const at = anchor.clone()
    const spot = at.clone().project(camera)
    const start = camera.position.clone()
    const least = owner.altitude() * scale
    camera.position.sub(at).multiplyScalar(scale).add(at)
    if (scale > 1 && owner.altitude() < least) {
      // Backing away from the sky would run into the ground. Rise instead.
      const up = camera.position.clone().sub(owner.center()).normalize()
      camera.position.addScaledVector(up, Math.min(least, HIGHEST) - owner.altitude())
      this.settle(at)
      return
    }
    const height = owner.altitude()
    if (height > HIGHEST || height < LOWEST) {
      // Stop on the way, where the limit is reached.
      let lo = 0,
        hi = 1
      const end = camera.position.clone()
      for (let i = 0; i < 24; i++) {
        const k = (lo + hi) / 2
        const h = owner.altitude(camera.position.lerpVectors(start, end, k))
        if (h > HIGHEST || h < LOWEST) hi = k
        else lo = k
      }
      camera.position.lerpVectors(start, end, lo)
    }
    this.settle(at, spot)
  }
  // Carry the grabbed point along its own sphere, at a constant height.
  pan(dx, dy) {
    const { camera, grabPoint, owner } = this
    const rect = this.domElement.getBoundingClientRect()
    const spot = grabPoint.clone().project(camera)
    spot.x += (2 * dx) / rect.width
    spot.y -= (2 * dy) / rect.height
    const center = owner.center()
    const from = grabPoint.clone().sub(center)
    const ray = spot.clone().unproject(camera).sub(camera.position).normalize()
    const to = owner.meet(ray, from.length())
    if (to) to.sub(center)
    const angle = to ? to.angleTo(from) : Infinity
    // Near the horizon a pixel spans a long way. Move no faster than a flat pan would.
    const flat = (camera.position.distanceTo(grabPoint) * Math.hypot(dx, dy) * camera.tangent) / rect.height
    const limit = (flat * 8) / R
    if (angle < 0.6 && angle > 0) {
      const q = new Quaternion().setFromAxisAngle(to.clone().cross(from).normalize(), Math.min(angle, limit))
      camera.position.sub(center).applyQuaternion(q).add(center)
      camera.quaternion.premultiply(q).normalize()
      this.settle(grabPoint)
      return
    }
    if (to) return
    const start = camera.position.clone()
    const right = new Vector3(1, 0, 0).applyQuaternion(camera.quaternion)
    const top = new Vector3(0, 1, 0).applyQuaternion(camera.quaternion)
    const size = (2 * camera.position.distanceTo(grabPoint) * camera.tangent) / rect.height
    camera.position.addScaledVector(right, -dx * size).addScaledVector(top, dy * size)
    if (owner.altitude() < LOWEST) camera.position.copy(start)
    this.settle(grabPoint)
  }
  // The lens follows the altitude. Turn the camera so the anchor keeps its pixel.
  settle(anchor, spot) {
    const { camera, owner } = this
    if (!spot) {
      camera.updateMatrixWorld(true)
      spot = anchor.clone().project(camera)
    }
    owner.fit()
    camera.updateMatrixWorld(true)
    const inverse = camera.quaternion.clone().invert()
    const want = spot.clone().unproject(camera).sub(camera.position).normalize().applyQuaternion(inverse)
    const have = anchor.clone().sub(camera.position).normalize().applyQuaternion(inverse)
    if (want.dot(have) > 0) camera.quaternion.multiply(new Quaternion().setFromUnitVectors(want, have)).normalize()
    camera.updateMatrixWorld(true)
    this.focusPoint.copy(anchor)
    this.lastProjectedDepth = this.projectedDepth(anchor)
    this.onChange?.()
  }
}

// Holds the camera of a view. Outside it is a tuple: latitude, longitude, altitude,
// off-nadir angle, bearing, roll and lens. Inside, a Three.js camera works in a frame
// that is moved to the grabbed point, with y as the local vertical.
export class GrabCamera {
  constructor({ canvas, probe = () => 0, onStart, onChange }) {
    this.canvas = canvas
    this.probe = probe
    this.eye = new PerspectiveCamera(40, 1.5, 0.001, 300000)
    this.origin = new Vector3()
    this.axes = new Quaternion()
    this.controls = new GlobeControls({
      owner: this,
      camera: this.eye,
      domElement: canvas,
      minDistance: 0.002,
      maxDistance: 1e6,
      onInteractionStart: onStart,
      pickSurface: (x, y) => this.pick(x, y),
      onChange: () => {
        this.read()
        onChange?.()
      },
    })
  }
  open(scene, at = scene.camera, lens) {
    this.scene = scene
    this.base = at.slice()
    this.lens = lens
    this.set(at)
    this.moved = false
  }
  set(at) {
    const { eye, axes } = pose(at)
    const place = new Vector3(...eye)
    this.rebase(place.clone().setLength(R))
    const m = new Matrix4().makeBasis(
      new Vector3(...axes.slice(0, 3)),
      new Vector3(...axes.slice(3, 6)),
      new Vector3(...axes.slice(6)).negate(),
    )
    const inverse = this.axes.clone().invert()
    this.eye.position.copy(place).sub(this.origin).applyQuaternion(inverse)
    this.eye.quaternion.setFromRotationMatrix(m).premultiply(inverse)
    this.at = at.slice()
    this.moved = true
    this.fit()
    this.eye.updateMatrixWorld(true)
    const { controls } = this
    controls.hasGrabPoint = false
    controls.focusPoint.set(0, 0, 0)
    controls.syncFallbackDepth()
  }
  // Turn one angle of the tuple in place.
  turn(index, value) {
    const at = this.at.slice()
    at[index] = value
    this.set(at)
  }
  fit() {
    const { innerWidth: w, innerHeight: h } = globalThis
    const { sensor, offset } = this.layout(w / h)
    const { eye } = this
    eye.aspect = w / h
    eye.tangent = (sensor / 2 / w) * h
    eye.fov = (2 * Math.atan(eye.tangent)) / rad
    eye.setViewOffset(w, h, 0, offset * h, w, h)
  }
  layout(aspect) {
    return this.lens
      ? { sensor: this.lens(aspect), offset: 0 }
      : layout(this.scene, this.base, this.altitude(), aspect)
  }
  center() {
    return this.origin.clone().negate().applyQuaternion(this.axes.clone().invert())
  }
  altitude(position = this.eye.position) {
    // Avoid subtracting two large numbers near the ground.
    const o = this.origin.length() - R
    const { x, y, z } = position
    const up = R + o
    return (x * x + y * y + z * z + 2 * up * y) / (Math.sqrt(x * x + (up + y) ** 2 + z * z) + up) + o
  }
  upAt(point) {
    const zenith = point.clone().sub(this.center()).normalize()
    const pole = Y.clone().applyQuaternion(this.axes.clone().invert())
    const far = smooth(Math.log(Math.max(1, this.altitude())), Math.log(1500), Math.log(9000))
    if (far <= 0 || zenith.dot(pole) < -0.98) return zenith
    return zenith.lerp(pole, far).normalize()
  }
  // First crossing of a ray from the camera with a sphere around the Earth's center.
  meet(ray, radius) {
    const p = this.eye.position,
      o = p.clone().sub(this.center())
    const b = o.dot(ray)
    const h = this.altitude(),
      s = radius - R
    const c = (h - s) * (2 * R + h + s)
    const q = b * b - c
    if (q < 0) return
    const near = -b - Math.sqrt(q)
    const t = near > 0 ? c / (-b + Math.sqrt(q)) : -b + Math.sqrt(q)
    if (!(t > 0) || (near <= 0 && c > 0)) return
    return p.clone().addScaledVector(ray, t)
  }
  // The visible surface under the pointer: a cloud when close to one, else sea level.
  pick(x, y) {
    const { eye, controls } = this
    const spot = controls.clientToNdc(x, y)
    const ray = new Vector3(spot.x, spot.y, 0.5).unproject(eye).sub(eye.position).normalize()
    let hit = this.meet(ray, R)
    if (this.altitude() < 60) {
      // Within a few hundred meters of a cloud, reach through it so the way stays open.
      const t = this.probe(this.at, this.layout(eye.aspect), spot.x, spot.y)
      if (t > 0.35 && (!hit || t < hit.distanceTo(eye.position))) hit = eye.position.clone().addScaledVector(ray, t)
    }
    if (!hit) return null
    const globe = hit.applyQuaternion(this.axes).add(this.origin)
    const ground = globe.clone().setLength(R)
    const position = eye.position.clone().applyQuaternion(this.axes).add(this.origin)
    const facing = eye.quaternion.clone().premultiply(this.axes)
    this.rebase(ground)
    const inverse = this.axes.clone().invert()
    eye.position.copy(position).sub(this.origin).applyQuaternion(inverse)
    eye.quaternion.copy(facing).premultiply(inverse).normalize()
    eye.updateMatrixWorld(true)
    return { point: globe.sub(this.origin).applyQuaternion(inverse) }
  }
  rebase(ground) {
    this.origin.copy(ground)
    const up = ground.clone().normalize()
    const east = Y.clone().cross(up)
    if (east.lengthSq() < 1e-10) east.set(1, 0, 0)
    east.normalize()
    this.axes.setFromRotationMatrix(new Matrix4().makeBasis(east, up, east.clone().cross(up)))
  }
  // Express the Three.js camera as the tuple that the renderer uses.
  read() {
    const { eye } = this
    const place = eye.position.clone().applyQuaternion(this.axes).add(this.origin)
    const facing = eye.quaternion.clone().premultiply(this.axes)
    const axis = (x, y, z) => new Vector3(x, y, z).applyQuaternion(facing)
    const n = place.clone().normalize()
    const lat = Math.asin(clamp(n.y, -1, 1)),
      lon = Math.atan2(n.x, n.z)
    const east = new Vector3(Math.cos(lon), 0, -Math.sin(lon)),
      north = n.clone().cross(east)
    const ahead = axis(0, 0, -1),
      right = axis(1, 0, 0)
    const flat = ahead.clone().addScaledVector(n, -ahead.dot(n))
    const tilt = Math.atan2(flat.length(), -ahead.dot(n))
    const heading = flat.length() > 1e-7 ? flat.normalize() : axis(0, 1, 0)
    const bearing = Math.atan2(heading.dot(east), heading.dot(north))
    const side = east.clone().multiplyScalar(Math.cos(bearing)).addScaledVector(north, -Math.sin(bearing))
    const top = heading.clone().multiplyScalar(Math.cos(tilt)).addScaledVector(n, Math.sin(tilt))
    const roll = Math.atan2(right.dot(top), right.dot(side))
    const next = [lat / rad, lon / rad, this.altitude(), tilt / rad, bearing / rad, roll / rad, this.base[6]]
    if (next.some((v, i) => Math.abs(v - this.at[i]) > 1e-9)) this.moved = true
    this.at = next
  }
  // Buttons and keys zoom like a wheel over the middle of the view.
  zoom(delta, x = innerWidth / 2, y = innerHeight / 2) {
    const { controls } = this
    controls.zoomByScale(Math.exp(-delta), controls.grabAt(x, y).clone())
  }
}
