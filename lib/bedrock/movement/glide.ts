// Elytra gliding, operation for operation: lift from the pitch, fall speed traded for forward speed while descending,
// the nose-down dive, steering a tenth of the way toward the entry speed along the look direction, the firework
// boost, then the drag.
import { f } from '../math/float.ts'
import { DEG_TO_RAD, tableCosRad, tableSinRad, type Vec3Like } from '../math/rotation.ts'

const DRAG_XZ = f(0.99000001)
const DRAG_Y = f(0.98000002)
const GRAVITY = f(-0.079999998)
const SLOW_FALLING_GRAVITY = f(-0.0099999998)

// One glide tick of `vel` (in place). `look` is the unit look direction, `pitchDeg` the pitch in degrees, `table` the
// build's sine table. `fastMath`: the fast-math builds before 1.26.20 (the 1.21.132 recordings) divide by the
// horizontal length as a product with its reciprocal, and take the lift's pull as lift x (0.75 x gravity) - gravity.
export function glide (vel: Vec3Like, pitchDeg: number, look: Vec3Like, slowFalling: boolean, fireworkBoost: boolean, table?: Float32Array, fastMath = false): void {
  let dx = vel.x
  let dy = vel.y
  let dz = vel.z
  const entrySpeedXZ = f(Math.sqrt(f(f(dx * dx) + f(dz * dz))))
  const radPitch = f(pitchDeg * DEG_TO_RAD)
  const horizontalSquared = f(f(look.x * look.x) + f(look.z * look.z))
  const lenXZ = f(Math.sqrt(horizontalSquared))
  const len = f(Math.sqrt(f(f(f(look.x * look.x) + f(look.y * look.y)) + f(look.z * look.z))))
  const cosPitch = tableCosRad(radPitch, table)
  const lift = f(f(Math.min(f(1.0), f(len / f(0.40000001))) * cosPitch) * cosPitch)
  const gravity = slowFalling ? SLOW_FALLING_GRAVITY : GRAVITY
  dy = fastMath ? f(dy - f(f(lift * f(f(0.75) * gravity)) - gravity)) : f(dy - f(f(f(f(0.75) * lift) + f(-1.0)) * gravity))
  // (a value over the horizontal length)
  const inverseXZ = f(1 / lenXZ)
  const overXZ = (value: number): number => (fastMath ? f(value * inverseXZ) : f(value / lenXZ))
  // fall speed traded for forward speed, only while descending
  if (horizontalSquared > 0 && dy < 0) {
    const traded = f(lift * f(f(-0.1) * dy))
    dx = f(overXZ(f(look.x * traded)) + dx)
    dz = f(overXZ(f(look.z * traded)) + dz)
    dy = f(dy + traded)
  }
  // nose-down dive: `dive` is negative for a negative pitch, so the add on y costs height
  if (radPitch < 0) {
    const dive = f(f(tableSinRad(radPitch, table) * entrySpeedXZ) * f(-0.039999999))
    dx = f(dx - overXZ(f(look.x * dive)))
    dz = f(dz - overXZ(f(dive * look.z)))
    dy = f(f(f(3.2) * dive) + dy)
  }
  // steering toward the entry speed along the look direction
  if (horizontalSquared > 0) {
    const priorZ = dz
    dx = f(f(f(f(overXZ(look.x) * entrySpeedXZ) - dx) * f(0.1)) + dx)
    dz = f(f(f(f(overXZ(look.z) * entrySpeedXZ) - priorZ) * f(0.1)) + priorZ)
  }
  vel.x = dx
  vel.y = dy
  vel.z = dz
  if (fireworkBoost) rocketPush(vel, look)
  vel.x = f(vel.x * DRAG_XZ)
  vel.y = f(vel.y * DRAG_Y)
  vel.z = f(vel.z * DRAG_XZ)
}

// The push of a firework rocket: half the way to one and a half times the look, and a tenth of the look.
export function rocketPush (vel: Vec3Like, look: Vec3Like): void {
  const push = (v: number, along: number): number => f(f(f(f(f(1.5) * along) - v) * f(0.5)) + f(along * f(0.1)))
  vel.x = f(push(vel.x, look.x) + vel.x)
  vel.y = f(vel.y + push(vel.y, look.y))
  vel.z = f(push(vel.z, look.z) + vel.z)
}
