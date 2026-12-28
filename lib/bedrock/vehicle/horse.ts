// A horse the player rides and steers (a horse, donkey, mule, skeleton horse or zombie horse that is tamed and saddled,
// the player in the controlling seat), as the client predicts it. The rider's held jump charges a leap the horse takes
// from the ground when the jump is let go (the horse rears until it lands); the horse turns toward the rider's look,
// walks by its own movement speed (a tenth of it in the air), steps up to 1.0625, and falls, drags and slows as any mob
// on land.
import { Vec3 } from 'vec3'
import { Box } from '../math/box.ts'
import { f } from '../math/float.ts'
import { DEG_TO_RAD, lerpRotation, pitchOf, tableCosRad, tableSinDeg, tableSinRad, wrapDegrees, yawOf } from '../math/rotation.ts'
import { moveWithCollisions } from '../movement/auto-step.ts'
import type { SweepReport } from '../movement/collision.ts'
import { moveRelative } from '../movement/travel.ts'
import { applyFriction, applyGravity, verticalDecay } from '../tick/after-move.ts'
import { capMoveSpeed, clampMoveLength } from '../tick/move.ts'
import type { Vehicle } from '../tick/vehicle.ts'
import type { BedrockState, Ctx, Simulated, Vec3Like, World } from '../types.ts'
import { blockAt, blockFriction, blockName, isAir } from '../world/blocks.ts'

// The entity kinds of the horse family (one class in the client: they share its components and systems).
const HORSE_KINDS = new Set(['horse', 'donkey', 'mule', 'skeleton_horse', 'zombie_horse'])

// Whether a vehicle kind is one of the horse family.
export function isHorse (kind: string): boolean {
  return HORSE_KINDS.has(kind)
}

// A horse's box when the entity data gives none.
const HORSE_WIDTH = f(1.4)
const HORSE_HEIGHT = f(1.6)
// The step a ridden horse takes (its variable max auto step's controlled value; 0.5625 where the ground prevents
// jumping).
const CONTROLLED_STEP = f(1.0625)
const JUMP_PREVENTED_STEP = f(0.5625)
// The friction the ground speed is normalised to (and the one air below the horse counts as): 0.6 x 0.91.
const NORMAL_FRICTION = f(0.546000063)
const SOUL_SAND_FRICTION_MUL = f(1.225)
const XZ_FRICTION = f(0.91)
const GRAVITY = f(0.08)
// A jump the ground prevents (honey) keeps this much of its impulse.
const PREVENTED_JUMP = f(0.60000002)
const JUMP_PUSH = f(0.40000001)
// The rider's jump charge: let go, the counter parks here and counts back up to 0, where the charge is dropped.
const JUMP_COOLDOWN = -10
// The blocks that prevent a jump from them.
const PREVENTS_JUMPING = new Set(['honey_block'])
// A rearing horse moves its rider back by this much (and up by STAND_RISE), scaled by how far it has reared.
const STAND_BACK = f(0.7)
const STAND_RISE = f(0.15)

// A horse's state between ticks.
export interface HorseState {
  // the leap a released jump set the horse to take from the ground (0: none)
  jumpPendingScale: number
  // rearing (the standing flag): from a released jump until the horse lands; and allowed to slide on while it rears
  standing: boolean
  standSliding: boolean
  // the movement speed it last travelled with (a tenth of it is the next tick's air speed)
  movementSpeed: number
  // how far it has reared (0..1), and the same the tick before (what the rider's place follows)
  standAnim: number
  standAnimO: number
}

export function newHorseState (): HorseState {
  return { jumpPendingScale: 0, standing: false, standSliding: false, movementSpeed: 0, standAnim: 0, standAnimO: 0 }
}

// The rider's jump charge this tick (the counter and the charge are the rider's own, kept on its state), when the jump
// was held on the tick before: still held, the charge ramps 0.1 a tick to 0.9, tops 1.0 on the tenth tick and eases
// back toward 0.8; let go, its hundredths (floored) are the jump amount and the counter parks at -10. A parked counter
// first counts back up to 0, where the charge is dropped. Returns the jump amount, or -1 for none.
export function riderJumpCharge (st: BedrockState, jumping: boolean): number {
  let ticks = st.jumpRidingTicks || 0
  if (ticks < 0) {
    ticks++
    if (ticks === 0) st.jumpRidingScale = 0
  }
  let amount = -1
  if (st.wasJumping) {
    const scale = st.jumpRidingScale || 0
    if (!jumping) {
      ticks = JUMP_COOLDOWN
      amount = Math.floor(f(scale * 100))
    } else {
      st.jumpRidingScale = ticks > 8 ? f(f(f(2 / (ticks - 8)) * f(0.1)) + f(0.8)) : f((ticks + 1) * f(0.1))
      ticks++
    }
  }
  st.jumpRidingTicks = ticks
  return amount
}

// The leap a jump amount sets the horse to take: the whole jump strength from 90 up, else 0.4 plus 0.4 x amount / 90.
export function jumpPendingScale (amount: number): number {
  const held = amount < 0 ? 0 : amount
  if (held > 89) return 1
  return f(f(f(held * f(0.4)) / 90) + f(0.4))
}

// The horse's turn toward the rider's yaw: faster for a small turn (0.35 of it), at least 0.126 of a turn of 45 degrees
// or more. The pitch is half the rider's; both are wrapped.
export function steer (vehicle: Vehicle, riderYaw: number, riderPitch: number): void {
  const wide = Math.abs(wrapDegrees(f(f(riderYaw) - f(vehicle.yaw))))
  const t = f(Math.max(f(0.18), f(f(45 - Math.min(45, wide)) / 90)) * f(0.7))
  vehicle.yaw = wrapDegrees(lerpRotation(f(vehicle.yaw), f(riderYaw), t))
  vehicle.pitch = wrapDegrees(f(f(riderPitch) * 0.5))
}

// Whether the ground prevents the horse's jump: the block below its feet does, unless the one at its feet does too (or
// the feet are above that cell's floor on anything but a carpet).
export function jumpPrevented (world: World, pos: Vec3Like): boolean {
  const y = Math.floor(f(pos.y))
  const here = blockName(blockAt(world, pos.x, y, pos.z))
  if (PREVENTS_JUMPING.has(here)) return false
  if (y < f(pos.y) && !here.endsWith('carpet')) return false
  return PREVENTS_JUMPING.has(blockName(blockAt(world, pos.x, y - 1, pos.z)))
}

// Whether the horse stands in or on a block that prevents jumping (it then steps up only 0.5625): the block at its feet,
// or the one below when its feet are on that cell's floor (or on a carpet).
export function standsOnJumpPreventing (world: World, pos: Vec3Like, box: Box): boolean {
  const y = Math.floor(box.minY)
  const here = blockName(blockAt(world, pos.x, y, pos.z))
  if (PREVENTS_JUMPING.has(here)) return true
  if (y < box.minY && !here.endsWith('carpet')) return false
  return PREVENTS_JUMPING.has(blockName(blockAt(world, pos.x, y - 1, pos.z)))
}

// The leap from the ground: the jump strength times the pending scale (times 0.6 where the ground prevents jumping), and
// with the forward input a push of 0.4 x the scale along the yaw (the sine table's: the sine's index from the degrees,
// the cosine's from the radians, as the sprint jump's).
export function powerJump (vel: Vec3Like, yaw: number, strength: number, pending: number, prevented: boolean, forward: boolean, table?: Float32Array): void {
  const slip = prevented ? PREVENTED_JUMP : 1
  vel.y = f(f(f(f(strength) * pending) * slip) + f(0 * slip))
  if (!forward) return
  vel.x = f(vel.x - f(f(tableSinDeg(yaw, table) * JUMP_PUSH) * pending))
  vel.z = f(f(f(tableCosRad(f(yaw * DEG_TO_RAD), table) * JUMP_PUSH) * pending) + vel.z)
}

// The horse's ground speed: its movement speed, scaled by the cube of 0.546 over the friction of the block under it
// (soul sand's times 1.225; air counts as 0.546).
export function groundSpeed (world: World, pos: Vec3Like, box: Box, speed: number): number {
  const below = blockAt(world, pos.x, f(box.minY + f(-0.1)), pos.z)
  let friction = NORMAL_FRICTION
  if (!isAir(below)) {
    let raw = f(blockFriction(below, 0.6))
    if (blockName(below) === 'soul_sand') raw = f(raw * SOUL_SAND_FRICTION_MUL)
    const product = f(raw * XZ_FRICTION)
    friction = product !== 0 ? product : NORMAL_FRICTION
  }
  const ratio = f(NORMAL_FRICTION / friction)
  return f(speed * f(f(ratio * ratio) * ratio))
}

// The horse's box around its position (the feet, centred on x and z).
export function horseBox (vehicle: Vehicle): Box {
  const half = f(f(vehicle.width ?? HORSE_WIDTH) * 0.5)
  const minY = f(vehicle.pos.y)
  return new Box(f(vehicle.pos.x - half), minY, f(vehicle.pos.z - half), f(vehicle.pos.x + half), f(minY + f(vehicle.height ?? HORSE_HEIGHT)), f(vehicle.pos.z + half))
}

// Where the rider sits: on a rearing horse, moved back from the horse's centre (not the seat) by 0.7 and up by 0.15,
// times how far it had reared, back along the rotation the client drew it at (Horse::getNewPassengerPos; the sine and
// the cosine from the table by the radians); else the seat. (A dismount still looks for its spot around the seat.)
export function riderSeat (vehicle: Vehicle, seat: Vec3, table?: Float32Array): Vec3 {
  const anim = vehicle.horse?.standAnimO ?? 0
  if (!(anim > 0)) return seat
  const horizontal = f(STAND_BACK * anim)
  const yaw = vehicle.undrawn ? 0 : vehicle.renderYaw ?? vehicle.yaw
  return new Vec3(f(vehicle.pos.x + f(tableSinRad(f(yaw * DEG_TO_RAD), table) * horizontal)), f(seat.y + f(STAND_RISE * anim)), f(vehicle.pos.z + f(-horizontal * tableCosRad(f(yaw * DEG_TO_RAD), table))))
}

// How far a horse has reared, each tick: toward 1 while it rears, else back toward 0 (and it may no longer slide on).
function standAnimation (horse: HorseState): void {
  const s = horse.standAnim
  horse.standAnimO = s
  if (horse.standing) {
    const v = f(f(f(f(1 - s) * f(0.40000001)) + f(0.050000001)) + s)
    horse.standAnim = v > 1 ? 1 : v
  } else {
    horse.standSliding = false
    const v = f(f(f(f(f(f(f(f(0.80000001) * s) * s) * s) - s) * f(0.60000002)) + f(-0.050000001)) + s)
    horse.standAnim = v < 0 ? 0 : v
  }
}

// The move through the blocks (only): capped, clamped to 16 and swept, stepping up as far as the horse may; a blocked
// axis stops, a vertical collision lands it.
function moveHorse (ctx: Ctx, vehicle: Vehicle, stepHeight: number): void {
  const requested = clampMoveLength(capMoveSpeed(vehicle.vel))
  const box = vehicle.box ? vehicle.box.clone() : horseBox(vehicle)
  const blocks = { getBlock: ctx.world.getBlock.bind(ctx.world) }
  const report: SweepReport = { totalClip: 0 }
  const startedOnGround = !!vehicle.onGround
  const applied = moveWithCollisions(blocks, box, requested, startedOnGround, stepHeight, false, undefined, report, {}, { client: ctx.clientStep })
  const moved = report.steppedBox
    ? report.steppedBox.clone()
    : new Box(applied.x !== 0 ? f(box.minX + applied.x) : box.minX, applied.y !== 0 ? f(box.minY + applied.y) : box.minY, applied.z !== 0 ? f(box.minZ + applied.z) : box.minZ,
      applied.x !== 0 ? f(box.maxX + applied.x) : box.maxX, applied.y !== 0 ? f(box.maxY + applied.y) : box.maxY, applied.z !== 0 ? f(box.maxZ + applied.z) : box.maxZ)
  vehicle.box = moved
  vehicle.pos.set(f(f(moved.minX + moved.maxX) * 0.5), moved.minY, f(f(moved.minZ + moved.maxZ) * 0.5))
  const xCollided = applied.x !== f(requested.x)
  const yCollided = applied.y !== f(requested.y)
  const zCollided = applied.z !== f(requested.z)
  if (xCollided) vehicle.vel.x = 0
  if (zCollided) vehicle.vel.z = 0
  if (yCollided) vehicle.vel.y = 0
  vehicle.isCollidedHorizontally = xCollided || zCollided
  vehicle.isCollidedVertically = yCollided
  vehicle.onGround = yCollided ? requested.y < 0 : (startedOnGround && requested.y === 0)
}

// One tick of a horse the player steers. `rider` is the player: its jump, its rotation and its move vector this tick;
// `look` is the rotation it goes by when that is not this tick's.
export function simulateHorse (ctx: Ctx, vehicle: Vehicle, rider: Simulated, look = { yaw: yawOf(rider), pitch: pitchOf(rider) }): void {
  const horse = vehicle.horse ?? (vehicle.horse = newHorseState())
  const st = rider.bedrock
  const input = st.input!
  // the rider's charge, let go, sets the leap and the horse rears
  const amount = riderJumpCharge(st, !!input.jumping)
  if (amount >= 0) {
    horse.standSliding = true
    horse.standing = true
    horse.jumpPendingScale = jumpPendingScale(amount)
  }
  const wasOnGround = !!vehicle.onGround
  vehicle.posPrev = { x: vehicle.pos.x, y: vehicle.pos.y, z: vehicle.pos.z }
  steer(vehicle, look.yaw, look.pitch)
  // the rider's move: the strafe halved, a backward move quartered
  const move = input.move
  let strafe = f(0.5 * move.x)
  let forward = move.z > 0 ? f(move.z) : f(0.25 * move.z)
  // a horse rearing on the ground with no leap pending, not sliding, stands still
  if (wasOnGround && !horse.standSliding && horse.jumpPendingScale === 0 && horse.standing) {
    strafe = 0
    forward = 0
  }
  const box = vehicle.box ?? horseBox(vehicle)
  if (horse.jumpPendingScale > 0 && vehicle.jumpStrength !== undefined && vehicle.canPowerJump !== false && wasOnGround) {
    powerJump(vehicle.vel, vehicle.yaw, vehicle.jumpStrength, horse.jumpPendingScale, jumpPrevented(ctx.world, vehicle.pos), forward > 0, ctx.trig.table)
    horse.jumpPendingScale = 0
  }
  // the speeds: a tenth of the last tick's in the air, the movement attribute on the ground
  const airSpeed = f(horse.movementSpeed * f(0.1))
  horse.movementSpeed = f(vehicle.movementSpeed ?? 0)
  const speed = wasOnGround ? groundSpeed(ctx.world, vehicle.pos, box, horse.movementSpeed) : airSpeed
  moveRelative(vehicle.vel, vehicle.yaw, strafe, forward, speed, ctx.trig)
  // the friction of the block under it (0.6 for air), on the ground
  const friction = wasOnGround ? f(blockFriction(blockAt(ctx.world, vehicle.pos.x, f(box.minY + f(-0.1)), vehicle.pos.z), 0.6)) : 1
  const stepHeight = wasOnGround && standsOnJumpPreventing(ctx.world, vehicle.pos, box) ? JUMP_PREVENTED_STEP : CONTROLLED_STEP
  moveHorse(ctx, vehicle, stepHeight)
  vehicle.vel.y = verticalDecay(applyGravity(vehicle.vel.y, GRAVITY))
  const k = f(friction * XZ_FRICTION)
  vehicle.vel.x = applyFriction(vehicle.vel.x, k)
  vehicle.vel.z = applyFriction(vehicle.vel.z, k)
  // landing ends the leap and the rearing
  if (vehicle.onGround && !wasOnGround) {
    horse.jumpPendingScale = 0
    // (before 1.20.60 the server ends the rearing)
    if (!ctx.seatRears) horse.standing = false
  }
  standAnimation(horse)
}
