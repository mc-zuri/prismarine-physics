// Climbing: ladders, vines and scaffolding before the move, pushing into a climbable after it, and climbing out of a
// liquid onto a block.
import { Box } from '../math/box.ts'
import { f } from '../math/float.ts'
import { climbSpeed, SCAFFOLDING_CLIMB_SPEED } from '../movement/jump.ts'
import type { Ctx, Simulated } from '../types.ts'
import { collisionBoxes } from '../world/blocks.ts'
import { climbableAt, exitingScaffolding, senseClimbBlocks } from '../world/climbables.ts'
import { containsLiquid } from '../world/liquids.ts'
import type { TickState } from './state.ts'

// Before the move. The sneak key over a block the player can climb by jumping (scaffolding, powder snow in leather
// boots: the flags the last move sensed, or the server restated) descends through it at 0.15, without gravity in or
// over scaffolding. On a ladder, vine or powder snow the fall is clamped to the climb speed (and on a ladder or vine
// held while the sneak key is down, whatever the pose) -- on foot or in the air, not in water or lava. A held jump
// climbs at the climb speed (0.2, scaffolding 0.15), unless it is leaving the scaffolding sideways.
export function climbBeforeMove (ctx: Ctx, entity: Simulated, _tick: TickState): void {
  const st = entity.bedrock
  const vel = entity.vel
  const kind = climbableAt(ctx.world, entity.pos, st.aabb!, !!entity.leatherBoots)
  st.climbable = kind
  st.descendThroughBlock = !!st.input!.sneaking && !!st.overDescendableBlock
  st.scaffoldDescend = st.descendThroughBlock && !!(st.inScaffolding || st.overScaffolding)
  if (st.descendThroughBlock) {
    vel.y = f(-SCAFFOLDING_CLIMB_SPEED)
    st.fallDistance = 0
  }
  if (!kind) return
  const speed = climbSpeed(kind)
  if (kind !== 'scaffolding' && !entity.isInWater && !entity.isInLava) {
    if (st.keys!.sneakDown && vel.y < 0 && kind !== 'powder_snow') vel.y = 0
    if (vel.y < -speed) vel.y = f(-speed)
  }
  const exiting = kind === 'scaffolding' && exitingScaffolding(ctx.world, entity.pos, vel, !!entity.isCollidedVertically)
  if (!exiting && (st.input!.jumping || entity.jumpQueued)) vel.y = speed
}

// After the move: a ladder or vine at the feet while pushing against a block climbs at the climb speed, and the tick
// then skips gravity and the vertical drag -- on foot or in the air, not in water or lava. Returns whether it climbed.
export function climbOnPush (ctx: Ctx, entity: Simulated): boolean {
  if (entity.isInWater || entity.isInLava) return false
  const kind = climbableAt(ctx.world, entity.pos, entity.bedrock.aabb!, !!entity.leatherBoots)
  if (!kind || kind === 'scaffolding' || !entity.isCollidedHorizontally) return false
  entity.vel.y = climbSpeed(kind)
  return true
}

// Pushing against a block while in a liquid, with room for the box raised by 0.6 (plus the fall) and moved on by the
// velocity -- no liquid in it and no collision -- boosts the player up and out.
export function climbOutOfLiquid (ctx: Ctx, entity: Simulated, preMoveY: number): void {
  if (!(entity.isInWater || entity.isInLava) || !entity.isCollidedHorizontally) return
  const vel = entity.vel
  const aabb = entity.bedrock.aabb!
  const dy = f(f(f(preMoveY - entity.pos.y) + f(0.60000002)) + vel.y)
  const probe = new Box(f(aabb.minX + vel.x), f(aabb.minY + dy), f(aabb.minZ + vel.z), f(aabb.maxX + vel.x), f(aabb.maxY + dy), f(aabb.maxZ + vel.z))
  if (containsLiquid(ctx.world, probe) || collisionBoxes(ctx.world, probe).length > 0) return
  vel.y = f(ctx.settings.outOfLiquidImpulse)
}

// After the move, the scaffolding and powder snow flags the next tick reads, sensed on the moved box; any of them ends
// the fall, unless the block below is powder snow.
export function senseClimbers (ctx: Ctx, entity: Simulated): void {
  const st = entity.bedrock
  const { overPowderSnow, ...flags } = senseClimbBlocks(ctx.world, st.aabb!, !!entity.leatherBoots)
  Object.assign(st, flags)
  if (!overPowderSnow && (flags.inAscendableBlock || flags.overDescendableBlock || flags.inScaffolding || flags.overScaffolding)) st.fallDistance = 0
}
