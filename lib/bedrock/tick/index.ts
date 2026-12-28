// One tick of a Bedrock player, as a sequence of steps. Each step lives in its own module with its own tests; this
// file only fixes their order.
import { mt19937NextFloat } from '../math/mt19937.ts'
import { f } from '../math/float.ts'
import { closestSpaceReach, pushTowardsClosestSpace } from '../movement/closest-space.ts'
import { nextFallDistance } from '../movement/fall-distance.ts'
import { storePreviousInput } from '../movement/sprint.ts'
import type { Ctx, Player, Simulated } from '../types.ts'
import { senseLiquids } from '../world/liquids.ts'
import { collisionBoxes } from '../world/blocks.ts'
import { slowdownBlocksIn } from '../world/slowdown-blocks.ts'
import { bubbleColumns, honeyBlocks, legacyBubbleColumns, pendingStandOn, standOnSticky, velocityAfterMove } from './after-move.ts'
import { beginTick } from './begin.ts'
import { climbBeforeMove, climbOnPush, climbOutOfLiquid, senseClimbers } from './climb.ts'
import { dolphinBoost, tickMovementEffects } from './dolphin.ts'
import { decidePose, decideRiderSprint, decideSprint, readInput } from './intent.ts'
import { requestMove, settleCollisions, slowDown, sweepMove } from './move.ts'
import type { TickState } from './state.ts'
import { spinAttack } from './spin.ts'
import { takePose } from './take-pose.ts'
import { rocketPush } from '../movement/glide.ts'
import { pitchOf, viewOf, yawOf } from '../math/rotation.ts'
import { autoJump, autoJumpInWater, checkNeedAutoJump, flightControls, glideTick, hasRocket, isGliding, jump, travel, useFirework } from './travel.ts'
import { seatPosition, simulateBoat } from './vehicle.ts'
import { isHorse, riderSeat, simulateHorse } from '../vehicle/horse.ts'

// The fall distance after the move, with the water sensed on the moved box.
function trackFall (ctx: Ctx, entity: Simulated, tick: TickState): void {
  const st = entity.bedrock
  st.fallDistance = nextFallDistance(st.fallDistance || 0, {
    onGround: !!entity.onGround,
    inWater: senseLiquids(ctx.world, st.aabb!).isInWater,
    climbing: !!st.climbable,
    flying: tick.flying,
    slowed: slowdownBlocksIn(ctx.world, st.aabb!, ctx.youngBushesIdle).size > 0,
    movedY: tick.applied.y
  })
}

// The input the next tick compares with.
function endInput (entity: Simulated): void {
  storePreviousInput(entity.bedrock, entity.bedrock.input!)
}

// An immobile player (no AI, sleeping, dead) does not move: its velocity and jump are dropped.
function holdStill (entity: Simulated): void {
  entity.vel.set(0, 0, 0)
  entity.bedrock.jumpingFlag = false
  entity.jumpQueued = false
  endInput(entity)
}

// The blocks the player is in act on it: bubble columns, then honey. A spectator is in none.
function insideBlocks (ctx: Ctx, entity: Simulated): void {
  if (entity.gameMode === 'spectator') return
  bubbleColumns(ctx, entity)
  honeyBlocks(ctx, entity)
}

// A move that ended inside blocks, while the server asks for the push toward free space, pushes the player out of
// them (the blocks' boxes only).
function moveTowardsClosestSpace (ctx: Ctx, entity: Simulated, tick: TickState): void {
  if (!tick.penetrated || !entity.bedrock.pushTowardsClosestSpace) return
  // (nor while a server move is still interpolating: a piston's push carries the player into its arm)
  if (entity.bedrock.interpolation && entity.bedrock.interpolation.steps !== 0) return
  const box = entity.bedrock.aabb!
  pushTowardsClosestSpace(box, collisionBoxes({ getBlock: ctx.world.getBlock.bind(ctx.world) }, closestSpaceReach(box)), entity.vel, ctx.freesByInverse)
}

// A teleport tick ends after the jump: the travel, the move and what follows are skipped (the blocks the player is
// in still act).
function endTeleportTick (ctx: Ctx, entity: Simulated): void {
  entity.jumpQueued = false
  insideBlocks(ctx, entity)
  senseClimbers(ctx, entity)
  endInput(entity)
}

// The travel: a glide, or the fly controls, the jump and the input's push. Returns false when the tick ends here.
function travelPhase (ctx: Ctx, entity: Simulated, tick: TickState): boolean {
  useFirework(entity)
  tick.gliding = isGliding(entity)
  if (tick.gliding && !tick.teleported) {
    tick.rocket = hasRocket(entity)
    glideTick(entity, ctx.trig.table, !!ctx.glideFastMath, ctx.rocketAfterMove ? 'after' : ctx.rocketBeforeGlide ? 'before' : 'within')
  } else {
    entity.fireworkRocketDuration = 0
    if (tick.flyIntent) flightControls(ctx, entity)
    if (!tick.flying) jump(ctx, entity, tick)
    if (tick.teleported) {
      endTeleportTick(ctx, entity)
      return false
    }
    travel(ctx, entity, tick)
  }
  entity.jumpQueued = false
  return true
}

// A tick in a vehicle: the rider's input steers a boat or horse it controls (as the client predicts it), and the rider
// sits in its seat; it neither walks nor collides itself.
function rideTick (ctx: Ctx, entity: Simulated, { look, ...last }: Pick<Simulated['bedrock'], 'input' | 'keys' | 'look'>): void {
  const vehicle = entity.vehicle!
  decideRiderSprint(ctx, entity)
  const { input: now, keys, wasJumping, wasJumpingBefore } = entity.bedrock
  if (ctx.rideLagsInput && last.input) Object.assign(entity.bedrock, { ...last, wasJumping: wasJumpingBefore })
  // where the rider was at the start of the tick: its box stands there until the next
  entity.bedrock.seatedAt = (entity.bedrock.riding && entity.bedrock.boxedAt) || { x: entity.pos.x, y: entity.pos.y, z: entity.pos.z }
  // on the first tick ridden the rider's input has not reached the boat yet: its paddles row with nothing pressed (each
  // still pulling half its last force)
  const input = entity.bedrock.riding ? { move: entity.bedrock.input!.move, up: !!entity.bedrock.keys!.up } : { move: entity.bedrock.input!.move, up: false, rowing: [false, false] as [boolean, boolean] }
  if (vehicle.predicted && isHorse(vehicle.kind)) simulateHorse(ctx, vehicle, entity, ctx.vehiclesFirst ? look : undefined)
  else if (vehicle.predicted) simulateBoat(ctx, vehicle, input, bigWaveRoll(entity))
  Object.assign(entity.bedrock, { input: now, keys, wasJumping })
  const seat = riderSeat(vehicle, seatPosition(vehicle, true), ctx.trig.table)
  entity.pos.set(seat.x, f(seat.y - f(ctx.settings.eyeHeight)), seat.z)
  // the box of a boat's rider is on the seat as the boat's yaw turns it, not as the frames draw it
  const box = vehicle.kind.endsWith('boat') ? seatPosition(vehicle) : undefined
  entity.bedrock.boxedAt = box && { x: box.x, y: entity.pos.y, z: box.z }
  // the first tick ridden still reports the velocity the rider had; it stops from the next
  if (entity.bedrock.riding) entity.vel.set(0, 0, 0)
  entity.bedrock.riding = true
  // the rider's own ground and collision flags stay as its last move left them: no move of its own changes them
  entity.jumpQueued = false
  // the one-tick inputs are spent riding (they would otherwise act on the first tick after the dismount)
  entity.riptideLaunch = 0
  entity.spinHits = 0
  entity.fireworkUsed = false
  entity.itemUseStarted = false
  endInput(entity)
}

// The big-wave roll a boat the player steers draws: the caller's, else one from the client's random state, else none
// given (the vehicle tick's own).
function bigWaveRoll (entity: Simulated): (() => number) | undefined {
  if (entity.bigWaveRoll) return entity.bigWaveRoll
  const state = entity.randomState
  return state ? () => mt19937NextFloat(state) : undefined
}

// Simulates one tick of the player in place and returns it.
export function simulatePlayer (ctx: Ctx, player: Player): Player {
  const { tick, entity } = beginTick(ctx, player)
  const last = { input: entity.bedrock.input, keys: entity.bedrock.keys, look: entity.bedrock.look }, lastMove = last.input?.move ?? { x: 0, z: 0 }
  entity.bedrock.look = { yaw: yawOf(entity), pitch: pitchOf(entity) }
  readInput(entity, tick, !!ctx.waterKeepsSneak, !!ctx.sneakFactorFresh)
  if (!ctx.autoJumpAnyStep) autoJumpInWater(ctx, entity, tick, lastMove)
  // (the auto jump the last move asked for is this tick's: taken by readInput; a tick that does not move asks for none)
  entity.bedrock.autoJumpNext = false
  if (entity.vehicle) {
    entity.bedrock.actions = new Set()
    rideTick(ctx, entity, last)
    return entity
  }
  entity.bedrock.riding = false
  const sprint = decideSprint(ctx, entity, tick)
  spinAttack(entity, tick, ctx.trig.table, !!ctx.riptideYawByDegrees, !!ctx.riptidePitchByDegrees, !!ctx.riptideScalesOnce)
  decidePose(ctx, entity, tick, sprint)
  dolphinBoost(ctx, entity, tick)
  climbBeforeMove(ctx, entity, tick)
  takePose(ctx, entity, tick)
  if (entity.immobile && !tick.teleported) {
    holdStill(entity)
    tickMovementEffects(entity)
    return entity
  }
  // (the velocity the tick starts its travel with: auto jump looks ahead by it)
  pendingStandOn(entity)
  const startVelocity = { x: entity.vel.x, z: entity.vel.z }
  if (!travelPhase(ctx, entity, tick)) {
    tickMovementEffects(entity)
    return entity
  }

  legacyBubbleColumns(ctx, entity)
  slowDown(ctx, entity, tick)
  requestMove(ctx, entity, tick)
  if (ctx.autoJumpAnyStep && autoJump(ctx, entity, tick, startVelocity)) requestMove(ctx, entity, tick)
  sweepMove(ctx, entity, tick)
  settleCollisions(ctx, entity, tick)
  trackFall(ctx, entity, tick)
  senseClimbers(ctx, entity)

  tick.autoClimb = climbOnPush(ctx, entity)
  velocityAfterMove(ctx, entity, tick)
  if (ctx.rocketAfterMove && tick.gliding && tick.rocket) rocketPush(entity.vel, viewOf(entity, ctx.trig.table))
  climbOutOfLiquid(ctx, entity, tick.preMoveY)
  insideBlocks(ctx, entity)
  moveTowardsClosestSpace(ctx, entity, tick)

  entity.bedrock.pendingSlowdowns = entity.gameMode === 'spectator' ? new Set() : slowdownBlocksIn(ctx.world, entity.bedrock.aabb!, ctx.youngBushesIdle)
  endInput(entity)
  standOnSticky(ctx, entity, tick)
  tickMovementEffects(entity)
  if (!ctx.autoJumpAnyStep) entity.bedrock.autoJumpNext = checkNeedAutoJump(ctx, entity)
  return entity
}
