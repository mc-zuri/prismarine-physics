// The travel of the tick: gliding, or the fly controls, the jump and the input's push for the travel type.
import { Box } from '../math/box.ts'
import { f } from '../math/float.ts'
import { pitchOf, viewOf, yawOf } from '../math/rotation.ts'
import { flyingSpeed, verticalFlightControl } from '../movement/flight.ts'
import { glide } from '../movement/glide.ts'
import { climbSpeed, jumpReduced, jumpVelocity, liquidJump, sprintJumpBoost, swimPoseHold, waterSink } from '../movement/jump.ts'
import { boostedWaterSpeed } from '../movement/dolphin.ts'
import { fireworkBoost, GLIDE_BOOST_RATE } from '../movement/movement-effects.ts'
import { depthStriderLevel, depthStriderSpeed, frictionInfluencedSpeed, movementSpeed, moveRelative, walkSpeed, walkSpeedParts } from '../movement/travel.ts'
import type { Ctx, Simulated } from '../types.ts'
import { blockAt, blockName, collisionBoxes, standingOnBlock } from '../world/blocks.ts'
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

// One glide tick; a firework rocket boosts along the look while its duration lasts (-1: without end), which counts
// down two a tick.
export function glideTick (entity: Simulated, table?: Float32Array): void {
  const boost = entity.fireworkRocketDuration! > 0 || entity.fireworkRocketDuration === -1
  if (entity.fireworkRocketDuration! > 0) entity.fireworkRocketDuration = Math.max(entity.fireworkRocketDuration! - GLIDE_BOOST_RATE, 0)
  glide(entity.vel, pitchOf(entity), viewOf(entity, table), entity.slowFalling! > 0, boost, table)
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
  const feet = blockAt(ctx.world, entity.pos.x, aabb.minY, entity.pos.z)
  const below = blockAt(ctx.world, entity.pos.x, aabb.minY - 1, entity.pos.z)
  entity.jumpTicks = ctx.settings.autojumpCooldown
  if (blockName(standingOnBlock(ctx.world, aabb, entity.pos)) === 'powder_snow') return
  const jumpY = jumpVelocity(ctx.settings.jumpVelocity, entity.jumpBoost, jumpReduced(feet, below))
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
  // (before 1.19.70, with auto jump on, a move in water or lava swims up as a held jump does, and is flagged with the
  // jump key held too)
  const move = st.input!.move
  const autoInLiquid = !!ctx.autoJumpInLiquid && !!entity.autoJump && !!(st.wasInWater || st.wasInLava) && !st.swimming && (move.x !== 0 || move.z !== 0)
  if (autoInLiquid) st.actions!.add('autoJumpingInWater')
  const held = keyHeld || autoInLiquid
  const pressed = held && !st.jumpHeld
  st.jumpHeld = held
  // flying as the client holds it (its own toggle), not the server's flag it has not restated yet
  const sink = { down: st.input!.wantDown, downSlow: st.keys!.wantDownSlow, flying: !!st.flying }
  if (held && st.climbable && !swimPoseHold(st)) {
    if (st.wasInWater) vel.y = waterSink(vel.y, sink)
    if (st.climbable !== 'scaffolding') vel.y = climbSpeed(st.climbable)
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
  const walk = walkSpeed(entity, ctx.settings)
  const parts = walkSpeedParts(entity, ctx.settings)
  // (1.20.60 to 1.20.80: a sprint started this tick speeds the ground travel from the next; in the air it accelerates
  // at once)
  const boostLags = !!ctx.sprintLags && !tick.wasSprinting
  const speed = frictionInfluencedSpeed({
    walkSpeed: parts.walk,
    sprintBoost: parts.boost && !boostLags,
    speedLevel: entity.speed,
    slownessLevel: entity.slowness,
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
  return depthStriderSpeed(speed, movementSpeed(walk, entity.speed! | 0, entity.slowness! | 0), depthStriderLevel(entity.depthStrider, tick.startedOnGround))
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

// Auto jump (the client option): standing and not sneaking, a player whose box, carried by the velocity it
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
  // (the box starts just above the feet: the ground under them is not in its way)
  let top = -Infinity
  for (const box of collisionBoxes(ctx.world, moved)) top = Math.max(top, box.maxY)
  // (before 1.21.0 any block above the feet within reach: a stair's lower step too)
  const lowest = ctx.autoJumpAnyStep ? feet + AUTO_JUMP_EPSILON : cellTop - AUTO_JUMP_EPSILON
  if (top < lowest || top - feet > AUTO_JUMP_REACH) return false
  const raised = moved.clone().offset(0, top - feet, 0)
  if (collisionBoxes(ctx.world, raised).length) return false
  st.input!.jumping = true
  // (before 1.17.0 a block low enough to step onto takes the jump: the step lifts the player, who leaves the ground
  // without rising; 1.16.201 does not report the jump's start)
  if (ctx.stepSlides && top - feet <= ctx.settings.stepHeight) {
    st.slideJump = true
    if (!ctx.slideHoldsJump) st.actions!.add('startJumping')
    return false
  }
  jumpFromGround(ctx, entity, tick)
  return true
}
