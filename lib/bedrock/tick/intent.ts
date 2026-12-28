// What the player wants this tick: the input, the sprint, and the pose (swimming, flying, gliding, sneaking,
// crawling), each decided from the input and the previous tick's state.
import { Box } from '../math/box.ts'
import { f } from '../math/float.ts'
import { viewOf } from '../math/rotation.ts'
import { creativeGlideBoost, flyToggleApplied, flyTrigger, glideTriggers } from '../movement/flight.ts'
import { cook, sneakFactor, travelInput, usingItemMove } from '../movement/input.ts'
import { applyPoseActions, eyeOffsetTarget, poseIntent, raisePoseActions, SNEAK_HEIGHT, stepEyeOffset, stepSwimAmount, swimAction, updatePoseClearance, type Room } from '../movement/pose.ts'
import { hungerLimited, sprintPermission, sprintTrigger, tickTriggerTimers, type SprintRequest } from '../movement/sprint.ts'
import { setSprintBoost } from '../movement/travel.ts'
import type { Ctx, Simulated } from '../types.ts'
import { blockAt, blockName, collisionBoxes } from '../world/blocks.ts'
import { climbableAt } from '../world/climbables.ts'
import { pointInWater } from '../world/liquids.ts'
import type { TickState } from './state.ts'

// The sneak factor the client's sneaking system stores for the next tick's input: Swift Sneak's only while the
// player already sneaks or crawls (the flags as the last tick left them), else 0.3. So the first two ticks of a sneak
// still move at 0.3.
function storedSneakingFactor (entity: Simulated): number {
  const st = entity.bedrock
  return sneakFactor({ swiftSneak: st.sneaking || st.crawling ? entity.swiftSneak : 0 })
}

// Cooks the control state into the tick's input.
export function readInput (entity: Simulated, tick: TickState, waterKeepsSneak = false, sneakFactorFresh = false): void {
  const st = entity.bedrock
  // The client's gameplay input mode (spectator, flying, swimming, in water, else normal; the scaffolding mode, between
  // swimming and in water, is not told apart). A change to spectator, flying or in water clears the logical sneak key
  // only: a sneak key held then does not set it again until it is let go and pressed anew, though its raw level and
  // edges carry on (ClientInputUpdateSystem; bedrock-engine-v4). From 1.26.60 in water no longer does (1.26.60.5's
  // b_land_sneak_water: the player lands in the pool still sneaking).
  const mode = entity.gameMode === 'spectator' ? 'spectator' : tick.flying ? 'flying' : st.swimming ? 'swimming' : entity.isInWater ? 'inWater' : 'normal'
  if (st.inputMode !== undefined && mode !== st.inputMode && (mode === 'spectator' || mode === 'flying' || (mode === 'inWater' && !waterKeepsSneak))) st.sneakCleared = true
  st.inputMode = mode
  // a screen takes the sneak key in the same way, and leaves the input's own sneaking flag as it was until it is gone
  if (tick.control.screen) st.sneakCleared = true
  const input = cook(tick.control, st.keys, {
    flying: tick.flying,
    wasInWater: entity.isInWater,
    swimming: !!st.swimming,
    sneaking: !!st.sneaking,
    crawling: !!st.crawling,
    sneakingFactor: (sneakFactorFresh ? undefined : st.sneakingFactor) ?? storedSneakingFactor(entity)
  }, !!st.sneakCleared)
  // (until the sneak key is let go)
  if (st.sneakCleared && !input.keys.sneakCurrent) st.sneakCleared = false
  if (entity.usingItem && !entity.vehicle) input.move = usingItemMove(input.move)
  // (from 1.21.0, an auto jump the last move asked for holds the jump key this tick)
  if (st.autoJumpNext) input.jumping = true
  if (tick.control.screen) input.sneaking = !!st.input?.sneaking
  st.keys = input.keys
  st.input = input
  tick.travel = travelInput(input)
}

// The sprint decision, the sprint boost on the movement attribute, and the jumping flag the next tick's sprint
// decision reads. Starts the tick's action set.
export function decideSprint (ctx: Ctx, entity: Simulated, tick: TickState): SprintRequest {
  const st = entity.bedrock
  // (the sprint the client's own decision left last tick, whatever the server restated since: the air acceleration of
  // older versions reads it)
  tick.wasSprinting = !!st.decidedSprinting
  st.actions = new Set()
  st.entrySpeed = undefined
  if (entity.itemUseStarted) st.actions.add('startUsingItem')
  entity.itemUseStarted = false
  tickTriggerTimers(st)
  const request = sprintTrigger(st, {
    move: st.input!.move,
    sprintDown: st.keys!.sprintDown,
    usingItem: !!entity.usingItem,
    blindness: entity.blindness! > 0,
    food: entity.food,
    mayFly: !!entity.mayFly,
    onGround: tick.startedOnGround,
    wasInWater: entity.isInWater,
    flying: tick.flying,
    swimming: !!st.swimming || !!st.swimAsked,
    pos: entity.pos,
    touch: false,
    swimStopsOnMove: ctx.swimSprintStopsOnMove,
    wallKeepsSprint: ctx.wallKeepsSprint
  })
  if (request.start) setSprintBoost(entity, ctx.settings, true)
  if (request.stop) setSprintBoost(entity, ctx.settings, false)
  tick.startsSprint = request.start
  tick.sprinting = !!st.sprinting
  st.decidedSprinting = tick.sprinting
  st.jumpingFlag = (st.input!.jumping || st.keys!.ascendBlock || !!st.autoJumpingInWater) && !tick.flying
  return request
}

// The vehicles a rider may sprint on (the client's CanVehicleSprintFlagComponent): the camels.
const SPRINTING_VEHICLES = new Set(['camel', 'camel_husk'])

// A rider's sprint decision (SetRequestSprintTriggerSystem, IntentSprintTriggerSystem): allowed only from the
// controlling seat of a vehicle that can sprint, never limited by hunger; it starts and stops as on foot.
export function decideRiderSprint (ctx: Ctx, entity: Simulated): void {
  const st = entity.bedrock
  const vehicle = entity.vehicle!
  const permission = sprintPermission({ ride: { controlling: vehicle.controlling !== false, canSprint: SPRINTING_VEHICLES.has(vehicle.kind) } })
  const request = sprintTrigger(st, {
    move: st.input!.move,
    sprintDown: st.keys!.sprintDown,
    usingItem: !!entity.usingItem,
    blindness: entity.blindness! > 0,
    onGround: entity.onGround,
    wasInWater: entity.isInWater,
    flying: !!st.flying,
    swimming: !!st.swimming,
    pos: entity.pos,
    allowed: permission.allowed,
    hungerLimited: permission.hungerLimited
  })
  if (request.start) setSprintBoost(entity, ctx.settings, true)
  if (request.stop) setSprintBoost(entity, ctx.settings, false)
}

// The room the box has to stand, sneak and crawl, among the blocks only (PlayerBoundingBoxStateUpdateSystem asks the
// block source's collision shapes: a boat over the player's head does not make it sneak).
export function poseRoom (ctx: Ctx, entity: Simulated): Room {
  const blocks = { getBlock: ctx.world.getBlock.bind(ctx.world) }
  return updatePoseClearance(entity.bedrock.aabb!, { stand: true, sneak: true, crawl: true }, SNEAK_HEIGHT,
    (box) => collisionBoxes(blocks, Box.from(box)))
}

// The fly toggle, the glide start / stop and the creative glide lift; returns the intents the sneak decision reads.
export function decideFlight (ctx: Ctx, entity: Simulated, tick: TickState): { flyIntent: boolean, glideIntent: boolean } {
  const st = entity.bedrock
  const actions = st.actions!
  tick.flyIntent = flyTrigger(st, st.keys!, tick.flyIntent, !!entity.mayFly, actions)
  flyToggleApplied(st, actions, !!entity.mayFly)
  // the toggle sets the client's flying ability from the next tick (the server confirms it later)
  if (actions.has('startFlying')) st.flying = true
  else if (actions.has('stopFlying')) st.flying = false
  const glideTicks = st.fallFlyTicks || 0
  const glideIntent = glideTriggers(st, {
    jumping: st.input!.jumping,
    elytra: !!entity.elytraEquipped,
    onGround: tick.startedOnGround,
    wasInWater: !!entity.isInWater,
    flyIntent: tick.flyIntent,
    instabuild: !!entity.instabuild,
    climbable: !!climbableAt(ctx.world, entity.pos, st.aabb!, !!entity.leatherBoots)
  }, actions)
  creativeGlideBoost(entity.vel, { gliding: !!st.gliding, jumping: st.input!.jumping, instabuild: !!entity.instabuild, glideTicks })
  return { flyIntent: tick.flyIntent, glideIntent }
}

// Whether the player is in a horizontal pose: swimming, crawling, gliding or in a spin attack.
function horizontalPose (st: Simulated['bedrock']): boolean {
  return !!(st.swimming || st.crawling || st.gliding || st.spinning)
}

// The pose of the tick, in order: the swim pose amount steps from the previous tick's flags; the swim starts or stops;
// the fly and glide triggers run; the sneak / crawl / swim intent is decided and applied to the flags.
export function decidePose (ctx: Ctx, entity: Simulated, tick: TickState, sprint: SprintRequest): void {
  const st = entity.bedrock
  const pos = entity.pos
  const actions = st.actions!
  const swimming = !!st.swimming
  // the head: the standing eye less the camera's eye offset as it stood a tick before (swimming, it eases down to 0.4)
  if (st.eyeOffset === undefined) st.eyeOffset = st.eyeOffsetPrev = eyeOffsetTarget(horizontalPose(st), !!st.sneaking)
  const eyeY = f(f(pos.y + ctx.settings.eyeHeight) - st.eyeOffsetPrev!)
  // the head in water: the cell's liquid at the head (a waterlogged block's water counts), below its surface
  const eyeInWater = pointInWater(ctx.world, pos.x, eyeY, pos.z)

  st.poseAmount = st.poseAmount === undefined ? (st.swimming ? 1 : 0) : stepSwimAmount(st.poseAmount, !!(st.swimming || st.crawling))

  const view = viewOf(entity, ctx.trig.table)
  const room = poseRoom(ctx, entity)
  const aabb = st.aabb!
  const centreY = f(f(f(aabb.maxY - aabb.minY) * 0.5) + aabb.minY)
  const swim = swimAction({
    swimming,
    eyeInWater,
    flying: tick.flying,
    breathingInAir: blockName(blockAt(ctx.world, pos.x, eyeY, pos.z)) === 'air',
    aboveCentreIsAir: blockName(blockAt(ctx.world, pos.x, Math.floor(centreY) + 1, pos.z)) === 'air',
    inWater: !!entity.isInWater,
    view,
    move: st.input!.move,
    sprint,
    hungerLimited: hungerLimited(entity.food, entity.mayFly),
    room
  })
  if (swim) actions.add(swim)

  const { flyIntent, glideIntent } = decideFlight(ctx, entity, tick)
  const changes = poseIntent(st, {
    sneakDown: st.keys!.sneakDown,
    flyIntent: flyIntent && !ctx.sneaksFlying,
    glideIntent,
    spectator: entity.gameMode === 'spectator',
    spinAttack: !!st.spinning,
    unblockedToStand: room.stand,
    unblockedToSneak: room.sneak,
    unblockedToCrawl: room.crawl,
    crawlSupported: !ctx.noCrawl,
    wasInWater: entity.isInWater,
    move: st.input!.move
  })
  raisePoseActions(st, changes, actions)
  st.sneakingFactor = storedSneakingFactor(entity)
  applyPoseActions(st, actions, ctx.swimAwaitsServer)
  st.swimAsked = !!ctx.swimAwaitsServer && actions.has('startSwimming')
  st.eyeOffsetPrev = st.eyeOffset
  st.eyeOffset = stepEyeOffset(st.eyeOffset, eyeOffsetTarget(horizontalPose(st), !!st.sneaking))

  st.headInWater = eyeInWater
  st.view = view
  entity.isSwimming = !!st.swimming
  tick.sneaking = !!st.sneaking
}
