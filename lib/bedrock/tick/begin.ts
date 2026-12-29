// The start of a tick: the state it begins from, the box in the pose the player is in, the ground under it, and the
// liquids it is in.
import { f } from '../math/float.ts'
import { poseHeightOf } from '../movement/pose.ts'
import { ensureBox } from '../movement/player-box.ts'
import type { BedrockState, Ctx, Player, Simulated, Vec3Like } from '../types.ts'
import { blockAt, blockFriction, worldShapes } from '../world/blocks.ts'
import { applyLiquidFlow, senseLiquids } from '../world/liquids.ts'
import { newTick, type TickState } from './state.ts'

// The jump cooldown counts down while jump is held, and is gone once it is released.
export function stepJumpCooldown (entity: Player, jumpHeld: boolean): void {
  if (entity.jumpTicks! > 0) entity.jumpTicks!--
  if (!jumpHeld) entity.jumpTicks = 0
}

// The box height the tick starts with: the pose's kept height, else the pose the controls and flags say.
export function startingPoseHeight (entity: Player, standHeight: number): number {
  const st = entity.bedrock
  if (st && typeof st.poseHeight === 'number') return st.poseHeight
  const horizontal = !!(st && st.swimming) || (!!entity.elytraFlying && !!entity.elytraEquipped)
  return poseHeightOf(!!(entity.control && entity.control.sneak), horizontal, standHeight)
}

// The glide flag: the engine's own, unless the caller changed entity.elytraFlying since the engine last wrote it.
export function syncGlideFlag (entity: Simulated): void {
  const st = entity.bedrock
  if (st.glideMirror !== undefined && !!entity.elytraFlying !== st.glideMirror) st.gliding = !!entity.elytraFlying
  else if (st.gliding === undefined) st.gliding = !!entity.elytraFlying
}

// The flying ability as the client holds it: its own toggle (the double tap sets it at once), until the server's flag
// changes and restates it.
export function clientFlying (st: BedrockState, serverFlying: boolean): boolean {
  if (st.serverFlying !== serverFlying) {
    st.serverFlying = serverFlying
    st.flying = serverFlying
  }
  return !!st.flying
}

// A block replaced in the world: when it was farmland or mud (whose removal the client queues), the cell is looked at
// the start of the next tick.
export function blockReplaced (entity: Player, pos: Vec3Like, previousName: string): void {
  if (previousName !== 'farmland' && previousName !== 'mud') return
  const st = entity.bedrock || (entity.bedrock = {})
  ;(st.replacedBlocks ??= []).push({ x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) })
}

// The client's block collisions (BlockCollisions, BlockCollisionsAddActorSetPosRequestSystem): a player whose box
// overlaps the collision box of what took a queued cell's place (the union of its shapes) is moved up onto that box's
// top -- the first such cell only -- and its box is rebuilt at the new position.
export function liftOutOfReplacedBlocks (ctx: Ctx, entity: Player): void {
  const st = entity.bedrock
  const queued = st && st.replacedBlocks
  if (!queued) return
  st.replacedBlocks = undefined
  const aabb = st.aabb
  if (!aabb) return
  for (const cell of queued) {
    const shapes = worldShapes(ctx.world, blockAt(ctx.world, cell.x, cell.y, cell.z), cell.x, cell.y, cell.z)
    if (!shapes.length) continue
    const box = {
      minX: f(cell.x + Math.min(...shapes.map(s => s[0]))),
      minY: f(cell.y + Math.min(...shapes.map(s => s[1]))),
      minZ: f(cell.z + Math.min(...shapes.map(s => s[2]))),
      maxX: f(cell.x + Math.max(...shapes.map(s => s[3]))),
      maxY: f(cell.y + Math.max(...shapes.map(s => s[4]))),
      maxZ: f(cell.z + Math.max(...shapes.map(s => s[5])))
    }
    if (!(aabb.maxX > box.minX && aabb.minX < box.maxX && aabb.maxY > box.minY && aabb.minY < box.maxY && aabb.maxZ > box.minZ && aabb.minZ < box.maxZ)) continue
    entity.pos.y = f(entity.pos.y + f(box.maxY - aabb.minY))
    return
  }
}

// The interpolation of a server move (MovementInterpolatorSystem tickClient, then handleQueuedMovementInterpolation):
// while ticks are left the velocity is dropped and the eye moves a 1/ticks share of the way to the target (z, x, then
// y; the whole way on the last), and the box is rebuilt around the new position; a queued target then starts once the
// current one may be replaced, else it waits a tick (down to a step of 1).
export function stepInterpolation (entity: Player, eyeHeight: number): void {
  const st = entity.bedrock
  const it = st && st.interpolation
  if (!it) return
  const pos = entity.pos
  const eyeOffset = f(eyeHeight)
  if (it.steps > 0) {
    entity.vel.set(0, 0, 0)
    const eye = f(eyeOffset + pos.y)
    let x = pos.x
    let y = eye
    let z = pos.z
    if (it.steps === 1) {
      x = it.x
      y = it.y
      z = it.z
    } else {
      const t = f(1 / it.steps)
      z = f(f(f(it.z - pos.z) * t) + pos.z)
      x = f(f(f(it.x - pos.x) * t) + pos.x)
      y = f(f(f(it.y - eye) * t) + eye)
    }
    it.steps--
    if (x !== pos.x || y !== eye || z !== pos.z) pos.set(x, f(y - eyeOffset), z)
  }
  if (it.queued) {
    if (!it.mustBeCompleted || it.steps === 0) st.interpolation = { ...it.queued, mustBeCompleted: false }
    else it.queued.steps = (it.queued.steps >= 3 ? it.queued.steps : 2) - 1
  } else if (it.steps === 0) {
    st.interpolation = undefined
  }
}

// Begins a tick: float32 velocity, the jump cooldown, the box, the ground block and its friction, the flying ability
// and fly intent (the caller's own toggle when it tracks one, else the ability), and the liquids on the box -- with
// the flowing water's push.
export function beginTick (ctx: Ctx, entity: Player): { tick: TickState, entity: Simulated } {
  const control = entity.control || {}
  const tick = newTick(control)
  const vel = entity.vel
  vel.set(f(vel.x), f(vel.y), f(vel.z))
  tick.startedOnGround = !!entity.onGround
  stepJumpCooldown(entity, !!(control.jump || control.raw?.jumpDown || entity.jumpQueued))
  liftOutOfReplacedBlocks(ctx, entity)
  stepInterpolation(entity, ctx.settings.eyeHeight)

  const st = ensureBox(entity, startingPoseHeight(entity, ctx.settings.playerHeight), ctx.settings.playerHalfWidth, ctx.poseResizesHeight, ctx.poseRecentresLate)
  const simulated = entity as Simulated
  const aabb = st.aabb!
  tick.groundBlock = blockAt(ctx.world, entity.pos.x, aabb.minY - 0.1, entity.pos.z)
  tick.groundFriction = blockFriction(tick.groundBlock, ctx.settings.defaultSlipperiness)

  tick.flying = clientFlying(st, !!entity.flying)
  st.flewBefore = tick.flying
  tick.swamBefore = !!st.swimming
  tick.flyIntent = entity.flyIntent === undefined ? tick.flying : !!entity.flyIntent
  syncGlideFlag(simulated)
  st.flightFrictionOverride = undefined

  const liquids = senseLiquids(ctx.world, aabb)
  entity.isInWater = liquids.isInWater
  entity.isInLava = liquids.isInLava
  if (!tick.flying) applyLiquidFlow(ctx.world, aabb, vel, ctx.flowFastMath)
  return { tick, entity: simulated }
}
