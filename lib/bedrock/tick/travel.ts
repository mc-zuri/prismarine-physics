// The travel of the tick: gliding, or the fly controls, the jump and the input's push for the travel type.
import { Box } from '../math/box.ts'
import { f } from '../math/float.ts'
import { directionFromRotation, pitchOf, viewOf, yawOf } from '../math/rotation.ts'
import { flyingSpeed, verticalFlightControl } from '../movement/flight.ts'
import { glide, rocketPush } from '../movement/glide.ts'
import { climbSpeed, jumpReduced, jumpVelocity, liquidJump, SCAFFOLDING_CLIMB_SPEED, sprintJumpBoost, swimPoseHold, waterSink } from '../movement/jump.ts'
import { boostedWaterSpeed } from '../movement/dolphin.ts'
import { fireworkBoost, GLIDE_BOOST_RATE } from '../movement/movement-effects.ts'
import { depthStriderLevel, depthStriderSpeed, frictionInfluencedSpeed, movementSpeed, moveRelative, walkSpeed, walkSpeedParts } from '../movement/travel.ts'
import type { Ctx, Simulated } from '../types.ts'
import { blockAt, blockBounds, blockName, collisionBoxes, standingOnBlock, worldShapes } from '../world/blocks.ts'
import { isLavaName, liquidInInnerBox } from '../world/liquids.ts'
import type { TickState } from './state.ts'

const SWIM_STEER_STEEP = f(-0.2)
const SWIM_STEER_FAST = f(0.085)
const SWIM_STEER = f(0.06)

// Gliding this tick: the glide flag, out of water, lava and climbables.
export function isGliding (entity: Simulated): boolean {
  return !!entity.elytraFlying && !entity.isInWater && !entity.isInLava && !entity.bedrock.climbable
}

// A firework rocket used this tick (consumed) while gliding gives the glide boost its client length.
export function useFirework (entity: Simulated): void {
  const used = !!entity.fireworkUsed
  entity.fireworkUsed = false
  if (used) entity.fireworkRocketDuration = fireworkBoost(entity.fireworkRocketDuration || 0, !!entity.elytraFlying)
}

export function hasRocket (entity: Simulated): boolean {
  return entity.fireworkRocketDuration! > 0 || entity.fireworkRocketDuration === -1
}

// One glide tick; a firework rocket boosts along the look while its duration lasts (-1: without end), which counts
// down two a tick.
export function glideTick (entity: Simulated, table?: Float32Array, fastMath = false, push: 'before' | 'within' | 'after' = 'within'): void {
  const boost = hasRocket(entity)
  if (entity.fireworkRocketDuration! > 0) entity.fireworkRocketDuration = Math.max(entity.fireworkRocketDuration! - GLIDE_BOOST_RATE, 0)
  const look = viewOf(entity, table)
  if (boost && push === 'before') rocketPush(entity.vel, look)
  glide(entity.vel, pitchOf(entity), look, entity.slowFalling! > 0, boost && push === 'within', table, fastMath)
}

// The vertical fly controls on the fly intent: up is the jump / ascend key, down the sneak / descend key. The hover is
// creative's in creative (and in an unknown game mode).
export function flightControls (ctx: Ctx, entity: Simulated): void {
  const st = entity.bedrock
  const control = verticalFlightControl(entity.vel.y, {
    stick: { x: st.input!.direction.x, z: st.input!.direction.z },
    creative: entity.gameMode === undefined || entity.gameMode === 'creative',
    up: !!(st.input!.wantUp || entity.jumpQueued),
    down: !!st.input!.wantDown,
    upSlow: !!st.keys!.wantUpSlow,
    downSlow: !!st.keys!.wantDownSlow,
    speed: typeof entity.verticalFlySpeed === 'number' ? entity.verticalFlySpeed : ctx.settings.verticalFlySpeed
  })
  entity.vel.y = control.y
  st.flightFrictionOverride = control.override
}

// A jump from the ground, when the cooldown allows: the cooldown restarts, then -- unless the player stands on powder
// snow -- the impulse (only ever raising the vertical velocity), the start-jumping action, and, while sprinting, the
// push along the facing.
export function jumpFromGround (ctx: Ctx, entity: Simulated, tick: TickState): void {
  const st = entity.bedrock
  const vel = entity.vel
  const aabb = st.aabb!
  const feetY = Math.floor(aabb.minY)
  const feet = blockAt(ctx.world, entity.pos.x, feetY, entity.pos.z)
  const below = blockAt(ctx.world, entity.pos.x, feetY - 1, entity.pos.z)
  entity.jumpTicks = ctx.settings.autojumpCooldown
  if (blockName(standingOnBlock(ctx.world, aabb, entity.pos)) === 'powder_snow') return
  const jumpY = jumpVelocity(ctx.settings.jumpVelocity, entity.jumpBoost, jumpReduced(feet, below, !(feetY < aabb.minY)))
  if (jumpY > vel.y) vel.y = jumpY
  st.actions!.add('startJumping')
  if (tick.sprinting) sprintJumpBoost(vel, yawOf(entity), ctx.settings.sprintJumpBoost, ctx.trig.table, !!ctx.jumpCosineByDegrees)
}

// The jump of the tick, in the client's order: a held jump in the swim pose holds still; on a ladder or vine it climbs
// at 0.2 (in water too: the sink on the sneak key runs first and the climb replaces it), and a fresh press in
// scaffolding climbs; in a liquid it rises (and the sneak key sinks in water); on the ground it jumps.
export function jump (ctx: Ctx, entity: Simulated, tick: TickState): void {
  const st = entity.bedrock
  const vel = entity.vel
  const keyHeld = !!(st.input!.jumping || entity.jumpQueued)
  // (before 1.19.80, with auto jump on, a move forward in water or lava swims up as a held jump does, and is flagged with the
  // jump key held too)
  const move = st.input!.move
  // (from 1.21.0 the input update decides it: autoJumpInWater)
  const autoInLiquid = (!!ctx.autoJumpInLiquid && !!entity.autoJump && !!(st.wasInWater || st.wasInLava) && !st.swimming && move.z > 0) || !!st.autoJumpingInWater
  if (autoInLiquid) st.actions!.add('autoJumpingInWater')
  const held = keyHeld || autoInLiquid
  const pressed = held && !st.jumpHeld
  st.jumpHeld = held
  // flying as the client holds it (its own toggle), not the server's flag it has not restated yet
  const sink = { down: st.input!.wantDown, downSlow: st.keys!.wantDownSlow, flying: !!st.flying }
  if (held && st.climbable && !swimPoseHold(st)) {
    if (st.wasInWater) vel.y = waterSink(vel.y, sink)
    // (powder snow the player can climb by jumping rises at scaffolding's speed, as a block it ascends; climbing in
    // scaffolding or such a block restarts the jump cooldown)
    const ascends = st.climbable === 'powder_snow' && st.inAscendableBlock && !st.descendThroughBlock
    if ((st.inScaffolding || st.inAscendableBlock) && !st.descendThroughBlock) entity.jumpTicks = ctx.settings.autojumpCooldown
    if (ascends) vel.y = SCAFFOLDING_CLIMB_SPEED
    else if (st.climbable !== 'scaffolding') vel.y = climbSpeed(st.climbable)
    else if (pressed) vel.y = Math.max(vel.y, climbSpeed(st.climbable))
    return
  }
  const inLiquid = liquidJump(vel.y, {
    jump: held,
    wasInWater: st.wasInWater,
    wasInLava: st.wasInLava,
    swimming: st.swimming,
    headInWater: st.headInWater,
    poseAmount: st.poseAmount,
    wantDown: sink.down,
    wantDownSlow: sink.downSlow,
    flying: sink.flying
  })
  if (inLiquid !== null) {
    vel.y = inLiquid
    return
  }
  if (held && !st.climbable && entity.onGround && !entity.jumpTicks) jumpFromGround(ctx, entity, tick)
}

// The travel speed for the travel type: flying, or on foot (the ground's friction -- soul sand's only without Soul
// Speed --, the air, a liquid), with Depth Strider in water, or a dolphin's boost swimming.
export function travelSpeed (ctx: Ctx, entity: Simulated, tick: TickState): number {
  if (tick.flying) return flyingSpeed(typeof entity.flySpeed === 'number' ? entity.flySpeed : ctx.settings.flySpeed, tick.sprinting)
  const parts = walkSpeedParts(entity, ctx.settings)
  // (1.20.60 to 1.20.80: a sprint started this tick speeds the ground travel from the next; in the air it accelerates
  // at once)
  const boostLags = !!ctx.sprintLags && tick.startsSprint
  const walk = parts.boost && boostLags ? parts.walk : walkSpeed(entity, ctx.settings)
  const { speed: speedLevel, slowness: slownessLevel } = entity.bedrock.effectsForgotten ? { speed: 0, slowness: 0 } : entity
  const speed = frictionInfluencedSpeed({
    walkSpeed: parts.walk,
    sprintBoost: parts.boost && !boostLags,
    speedLevel,
    slownessLevel,
    // (before 1.20.60 the air acceleration follows the sprint of the tick before: a sprint started in the air speeds
    // it from the next tick)
    sprinting: ctx.airSprintLags ? tick.wasSprinting : tick.sprinting,
    inWater: entity.isInWater,
    inLava: entity.isInLava,
    onGround: tick.startedOnGround,
    slipperiness: tick.groundFriction,
    soulSand: blockName(tick.groundBlock) === 'soul_sand' && !(entity.soulSpeed! > 0),
    airSprintAcceleration: ctx.airSprintAcceleration,
    cubedInDouble: ctx.groundSpeedCubedInDouble
  })
  if (!entity.isInWater) return speed
  if (tick.swimSpeedMultiplier > 1) return boostedWaterSpeed(speed, tick.swimSpeedMultiplier, entity.depthStrider!)
  return depthStriderSpeed(speed, movementSpeed(walk, speedLevel! | 0, slownessLevel! | 0), depthStriderLevel(entity.depthStrider, tick.startedOnGround))
}

// A swimmer's vertical velocity follows the look (faster when looking steeply down), unless jump is held; with the
// head out of the water and looking up it stops.
export function swimSteering (entity: Simulated): void {
  const st = entity.bedrock
  if (!st.swimming || !entity.isInWater || st.input!.jumping || entity.jumpQueued) return
  const view = st.view!
  const rate = view.y < SWIM_STEER_STEEP ? SWIM_STEER_FAST : SWIM_STEER
  entity.vel.y = view.y <= 0 || st.headInWater ? f(entity.vel.y + f(f(view.y - entity.vel.y) * rate)) : 0
}

// The input pushed along the yaw at the travel speed, then the swim steering.
export function travel (ctx: Ctx, entity: Simulated, tick: TickState): void {
  moveRelative(entity.vel, yawOf(entity), tick.travel.x, tick.travel.z, travelSpeed(ctx, entity, tick), ctx.trig)
  swimSteering(entity)
}

// How high above the feet an obstacle may reach for auto jump to climb it.
const AUTO_JUMP_REACH = 1.25
const AUTO_JUMP_EPSILON = 0.0001
const AUTO_JUMP_MIN_SPEED = 0.01

// Auto jump from 1.21.0, the client's Player::checkNeedAutoJump: after the move, a player standing, not sneaking, not
// swimming and not riding, with a move input and the option on, looks ahead along the way it is going (its velocity,
// or barely moving, its input turned by the yaw), at least seven times its speed. With room above its head, the first
// block two rays at knee height cross (half a width either side), topped by what stands in the two cells above that
// block's centre, asks for a jump when it rises more than 0.5 and at most 1.2 above the feet. The jump is the next
// tick's: it holds the jump key then.
const AUTO_JUMP_STEP = f(1.2)
const AUTO_JUMP_LOWEST = f(0.5)
const AUTO_JUMP_KNEE = f(0.50999999)
const AUTO_JUMP_STILL = f(0.001)
const AUTO_JUMP_FACING = f(-0.15)
const SEGMENT_EPSILON = f(9.9999997e-5)

// Whether the segment from `a` to `b` touches the box: the separating axis test, in the client's operand order.
function segmentIntersects (box: Box, ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
  const halfX = f(f(bx - ax) * 0.5)
  const halfY = f(f(by - ay) * 0.5)
  const midX = f(f(ax + halfX) - f(f(box.maxX + box.minX) * 0.5))
  const midY = f(f(ay + halfY) - f(f(box.maxY + box.minY) * 0.5))
  const extentX = f(f(box.maxX - box.minX) * 0.5)
  const extentY = f(f(box.maxY - box.minY) * 0.5)
  const absX = Math.abs(halfX)
  const absY = Math.abs(halfY)
  if (Math.abs(midX) > f(absX + extentX)) return false
  if (Math.abs(midY) > f(absY + extentY)) return false
  const halfZ = f(f(bz - az) * 0.5)
  const extentZ = f(f(box.maxZ - box.minZ) * 0.5)
  const midZ = f(f(az + halfZ) - f(f(box.maxZ + box.minZ) * 0.5))
  const absZ = Math.abs(halfZ)
  if (Math.abs(midZ) > f(absZ + extentZ)) return false
  if (Math.abs(f(f(halfY * midZ) - f(midY * halfZ))) > f(f(f(absY * extentZ) + f(extentY * absZ)) + SEGMENT_EPSILON)) return false
  if (Math.abs(f(f(halfZ * midX) - f(halfX * midZ))) > f(f(f(absZ * extentX) + f(absX * extentZ)) + SEGMENT_EPSILON)) return false
  return !(Math.abs(f(f(halfX * midY) - f(halfY * midX))) > f(f(f(absX * extentY) + f(absY * extentX)) + SEGMENT_EPSILON))
}

// The collision boxes in a box as the client's fetchAABBs lists them: x, then z, then y, from a cell beyond every face.
function fetchBoxes (ctx: Ctx, query: Box): Box[] {
  const boxes: Box[] = []
  for (let x = Math.floor(query.minX) - 1; x <= Math.floor(query.maxX) + 1; x++) {
    for (let z = Math.floor(query.minZ) - 1; z <= Math.floor(query.maxZ) + 1; z++) {
      for (let y = Math.floor(query.minY) - 1; y <= Math.floor(query.maxY) + 1; y++) {
        for (const shape of worldShapes(ctx.world, blockAt(ctx.world, x, y, z), x, y, z)) {
          const box = new Box(f(shape[0] + x), f(shape[1] + y), f(shape[2] + z), f(shape[3] + x), f(shape[4] + y), f(shape[5] + z))
          if (box.intersects(query)) boxes.push(box)
        }
      }
    }
  }
  return boxes
}

const minF = (a: number, b: number): number => (a < b ? a : b)
const maxF = (a: number, b: number): number => (a > b ? a : b)

export function checkNeedAutoJump (ctx: Ctx, entity: Simulated): boolean {
  const st = entity.bedrock
  if (!entity.autoJump || entity.vehicle || !entity.onGround || st.sneaking || st.swimming) return false
  const move = st.input?.move
  if (!move || (move.x === 0 && move.z === 0)) return false
  return autoJumpLookAhead(ctx, entity, move)
}

// Auto jump in water or lava from 1.21.0, as the client's input update decides it at the start of the tick: with the up
// key held or the stick at least half forward, the option on and not flying, a player in water or lava, not swimming
// and not riding, auto jumps -- a held jump, flagged autoJumpingInWater -- when the look ahead of checkNeedAutoJump
// (with the last tick's move) asks for a jump, or while one it started goes on. Each tick it does not, a hold of 20 set
// when one starts counts down.
const AUTO_JUMP_IN_WATER_HOLD = 20
const STICK_EPSILON = f(9.9999997e-5)
export function autoJumpInWater (ctx: Ctx, entity: Simulated, tick: TickState, lastMove: { x: number, z: number }): void {
  const st = entity.bedrock
  const was = !!st.autoJumpingInWater
  st.autoJumpingInWater = false
  if (!(st.keys!.up || stickForward(st.input!.analog) >= 0.5) || tick.flying || !entity.autoJump) return
  const hold = st.autoJumpInWaterHold || 0
  const inLava = liquidInInnerBox(ctx.world, st.aabb!, isLavaName, 0.1, 0.4)
  if (!entity.vehicle && (entity.isInWater || inLava) && !st.swimming && (autoJumpLookAhead(ctx, entity, lastMove) || (was && hold !== 0))) {
    if (!was) st.autoJumpInWaterHold = AUTO_JUMP_IN_WATER_HOLD
    st.autoJumpingInWater = true
  } else if (hold !== 0) {
    st.autoJumpInWaterHold = hold - 1
  }
}

// How far forward the stick points: its normalised forward part (none for a centred stick).
function stickForward (analog: { x: number, z: number }): number {
  if (analog.x === 0 && analog.z === 0) return 0
  const length = f(Math.sqrt(f(f(analog.z * analog.z) + f(analog.x * analog.x))))
  return length >= STICK_EPSILON ? f(analog.z / length) : 0
}

// The look ahead of Player::checkNeedAutoJump: whether a step 0.5 to 1.2 high stands in the way.
function autoJumpLookAhead (ctx: Ctx, entity: Simulated, move: { x: number, z: number }): boolean {
  const aabb = entity.bedrock.aabb!
  const pos = entity.pos
  const minY = aabb.minY
  const speed = walkSpeed(entity, ctx.settings)
  const toX = f(entity.vel.x + pos.x)
  const toZ = f(entity.vel.z + pos.z)
  let dirX = f(toX - pos.x)
  let dirZ = f(toZ - pos.z)
  let lengthSquared = f(f(dirX * dirX) + f(dirZ * dirZ))
  if (!(lengthSquared > AUTO_JUMP_STILL)) {
    // barely moving: the move input, by the speed, turned by the yaw (libm sinf / cosf)
    const inputX = f(move.x * speed)
    const inputZ = f(move.z * speed)
    const radians = f(yawOf(entity) * f(0.017453292))
    const sin = f(Math.sin(radians))
    const cos = f(Math.cos(radians))
    dirX = f(f(inputX * cos) - f(inputZ * sin))
    dirZ = f(f(inputX * sin) + f(inputZ * cos))
    lengthSquared = f(f(dirZ * dirZ) + f(dirX * dirX))
    if (!(lengthSquared > AUTO_JUMP_STILL)) return false
  }
  const length = f(Math.sqrt(lengthSquared))
  const inverse = f(1 / length)
  const normalX = f(dirX * inverse)
  const normalZ = f(inverse * dirZ)
  const forward = directionFromRotation(pitchOf(entity), yawOf(entity), ctx.trig.table)
  if (AUTO_JUMP_FACING > f(f(forward.z * normalZ) + f(forward.x * normalX))) return false
  const headX = Math.floor(pos.x)
  const headY = Math.floor(aabb.maxY)
  const headZ = Math.floor(pos.z)
  if (blockBounds(blockAt(ctx.world, headX, headY, headZ), headX, headY, headZ)) return false
  if (blockBounds(blockAt(ctx.world, headX, headY + 1, headZ), headX, headY + 1, headZ)) return false
  const slow = f(speed * 7)
  const reach = length > slow ? length : slow
  const aheadZ = f(toZ + f(normalZ * reach))
  const aheadX = f(toX + f(normalX * reach))
  const aheadY = minY
  const width = f(aabb.maxX - aabb.minX)
  const height = f(aabb.maxY - aabb.minY)
  const lowX = minF(aheadX, pos.x)
  const highX = maxF(aheadX, pos.x)
  const lowZ = minF(aheadZ, pos.z)
  const highZ = maxF(aheadZ, pos.z)
  const sweep = new Box(f(minF(highX, lowX) - width), minY, f(minF(highZ, lowZ) - width), f(width + maxF(highX, lowX)), f(height + aheadY), f(width + maxF(highZ, lowZ)))
  const startY = f(minY + AUTO_JUMP_KNEE)
  const endY = f(aheadY + AUTO_JUMP_KNEE)
  const halfWidth = f(width * 0.5)
  const sideZ = f(normalX * halfWidth)
  const sideX = f(halfWidth * f(0 - normalZ))
  for (const box of fetchBoxes(ctx, sweep)) {
    const left = segmentIntersects(box, f(pos.x - sideX), startY, f(pos.z - sideZ), f(aheadX - sideX), endY, f(aheadZ - sideZ))
    const right = segmentIntersects(box, f(pos.x + sideX), startY, f(pos.z + sideZ), f(aheadX + sideX), endY, f(sideZ + aheadZ))
    if (!left && !right) continue
    let top = box.maxY
    const cellX = Math.floor(f(box.minX + f(f(box.maxX - box.minX) * 0.5)))
    const cellY = Math.floor(f(box.minY + f(f(box.maxY - box.minY) * 0.5)))
    const cellZ = Math.floor(f(f(f(box.maxZ - box.minZ) * 0.5) + box.minZ))
    for (let up = 1; up <= 2; up++) {
      const above = blockBounds(blockAt(ctx.world, cellX, cellY + up, cellZ), cellX, cellY + up, cellZ)
      if (!above) continue
      top = above.maxY
      if (f(top - minY) > AUTO_JUMP_STEP) return false
    }
    const rise = f(top - minY)
    return !(AUTO_JUMP_STEP < rise) && !(rise <= AUTO_JUMP_LOWEST)
  }
  return false
}

// Auto jump before 1.21.0 (the client option): standing and not sneaking, a player whose box, carried by the velocity it
// started the tick with (and touching counts), runs into a block reaching to the top of the cell the feet are in or
// above it (a slab's upper half, a stair's upper step, a block a step's height is too low for), within reach, with
// room above it, jumps -- the jump of the jump key, which a step may then take in (the stairs: the step lifts the
// rising box onto the stair). `start` is the velocity the tick started with. Returns whether it jumped.
export function autoJump (ctx: Ctx, entity: Simulated, tick: TickState, start: { x: number, z: number }): boolean {
  const st = entity.bedrock
  const requested = tick.requested
  if (!entity.autoJump || !tick.startedOnGround || tick.sneaking || tick.flying || entity.jumpTicks) return false
  if (entity.isInWater || entity.isInLava || st.climbable) return false
  if (requested.x === 0 && requested.z === 0) return false
  const aabb = st.aabb!
  const feet = aabb.minY
  // (pressed against a block, touching it counts; else a player slower than 0.01 does not look ahead)
  const pressed = !!entity.isCollidedHorizontally
  if (!pressed && Math.hypot(start.x, start.z) < AUTO_JUMP_MIN_SPEED) return false
  const reachX = pressed ? Math.sign(requested.x) * AUTO_JUMP_EPSILON : start.x
  const reachZ = pressed ? Math.sign(requested.z) * AUTO_JUMP_EPSILON : start.z
  const moved = new Box(aabb.minX + reachX, feet + AUTO_JUMP_EPSILON, aabb.minZ + reachZ, aabb.maxX + reachX, aabb.maxY, aabb.maxZ + reachZ)
  const cellTop = Math.floor(feet + AUTO_JUMP_EPSILON) + 1
  // (the box starts just above the feet: the ground under them is not in its way; nor is a block that the player is
  // stuck in, and pushed out of)
  const within = new Box(aabb.minX + AUTO_JUMP_EPSILON, feet + AUTO_JUMP_EPSILON, aabb.minZ + AUTO_JUMP_EPSILON, aabb.maxX - AUTO_JUMP_EPSILON, aabb.maxY, aabb.maxZ - AUTO_JUMP_EPSILON)
  let top = -Infinity
  for (const box of collisionBoxes(ctx.world, moved)) if (!within.intersects(box)) top = Math.max(top, box.maxY)
  // (before 1.21.0 any block above the feet within reach: a stair's lower step too)
  const lowest = ctx.autoJumpAnyStep ? feet + AUTO_JUMP_EPSILON : cellTop - AUTO_JUMP_EPSILON
  if (top < lowest || top - feet > AUTO_JUMP_REACH) return false
  const raised = moved.clone().offset(0, top - feet, 0)
  if (collisionBoxes(ctx.world, raised).length) return false
  st.input!.jumping = true
  // (before 1.17.0 a block low enough to step onto takes the jump: the step lifts the player, who leaves the ground
  // without rising; the jump's start is reported)
  if (ctx.stepSlides && top - feet <= ctx.settings.stepHeight) {
    st.slideJump = true
    st.actions!.add('startJumping')
    return false
  }
  jumpFromGround(ctx, entity, tick)
  return true
}
