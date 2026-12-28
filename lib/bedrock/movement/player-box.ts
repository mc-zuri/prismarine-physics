// The player's collision box. The float32 box is the source of truth and the position is derived from it: the feet
// are its floor, x and z its centre. The box is kept on the player's state and rebuilt when something else moved the
// player (a new PlayerState, a teleport, a correction).
import { Vec3 } from 'vec3'
import { Box, type BoxLike } from '../math/box.ts'
import { f } from '../math/float.ts'
import type { BedrockState, Player, Vec3Like, World } from '../types.ts'
import { scaffoldingUnder } from '../world/climbables.ts'

// An entity's box size: width, height, and the offset of its floor below the position.
export interface Dimensions { width: number, height: number, offset?: number }

// The box of an entity at `position`: centred on x and z, its floor the position less the vertical offset and its
// ceiling that floor plus the height (not the position plus the height less the offset, a different float32).
export function boxAround (position: Vec3Like, dimensions: Dimensions): BoxLike {
  const half = f(f(dimensions.width) * 0.5)
  const minY = f(f(position.y) - f(dimensions.offset || 0))
  return {
    minX: f(f(position.x) - half),
    minY,
    minZ: f(f(position.z) - half),
    maxX: f(f(position.x) + half),
    maxY: f(minY + f(dimensions.height)),
    maxZ: f(f(position.z) + half)
  }
}

// Whether there is a box, last built or moved at the player's current position.
export function boxIsCurrent (st: BedrockState | undefined, pos: Vec3Like): boolean {
  return !!(st && st.aabb && st.anchor && st.anchor.x === pos.x && st.anchor.y === pos.y && st.anchor.z === pos.z)
}

// The box at `height`: resized around the position on a pose change (the feet stay, x and z rebuilt in float32 from
// the position, not the box's centre, which a box rebuilt around a position can miss by a float32 step; before 1.20.40
// only the top moves, `heightOnly`, and from 1.20.10 x and z are rebuilt around the position on the next tick,
// `recentreLate`), or rebuilt around the position when something else moved the player. Returns the player's state.
export function ensureBox (entity: Player, size: number, halfWidth: number, heightOnly = false, recentreLate = false): BedrockState {
  const st = entity.bedrock
  const pos = entity.pos
  const w = f(halfWidth)
  const height = f(size)
  if (st && boxIsCurrent(st, pos)) {
    if (st.recentrePending && st.height === height) {
      st.recentrePending = false
      const aabb = st.aabb!
      aabb.minX = f(pos.x - w)
      aabb.maxX = f(pos.x + w)
      aabb.minZ = f(pos.z - w)
      aabb.maxZ = f(pos.z + w)
    }
    if (st.height !== height && heightOnly) {
      st.aabb!.maxY = f(st.aabb!.minY + f(height))
      st.height = height
      st.recentrePending = recentreLate
    } else if (st.height !== height) {
      const aabb = st.aabb!
      aabb.minX = f(pos.x - w)
      aabb.maxX = f(pos.x + w)
      aabb.minZ = f(pos.z - w)
      aabb.maxZ = f(pos.z + w)
      aabb.maxY = f(aabb.minY + f(height))
      st.height = height
      pos.x = f((aabb.minX + aabb.maxX) * 0.5)
      pos.z = f((aabb.minZ + aabb.maxZ) * 0.5)
      st.anchor!.set(pos.x, pos.y, pos.z)
    }
    return st
  }
  const state = st || (entity.bedrock = {})
  state.aabb = Box.from(boxAround(pos, { width: f(w * 2), height, offset: 0 }))
  state.height = height
  state.anchor = new Vec3(pos.x, pos.y, pos.z)
  return state
}

// Forgets the box, so the next tick rebuilds it around the position.
export function dropBox (st: BedrockState): void {
  st.aabb = undefined
  st.anchor = new Vec3(NaN, NaN, NaN)
}

// Moves the box by the applied movement (each axis that moved) and the position with it: the feet are the box's
// floor, and x and z its centre even on an axis that did not move (a box rebuilt around a position, as after a
// teleport, can centre a float32 step off it). `moved`, where given, is the box the move left (the client's step sets
// the box its sweeps took, not one moved by the sum of their parts).
export function applyMovementToBox (entity: Player, applied: Vec3Like, moved?: BoxLike): void {
  const st = entity.bedrock!
  const aabb = st.aabb!
  const pos = entity.pos
  if (applied.x !== 0) {
    aabb.minX = moved ? moved.minX : f(aabb.minX + applied.x)
    aabb.maxX = moved ? moved.maxX : f(aabb.maxX + applied.x)
  }
  if (applied.y !== 0) {
    aabb.minY = moved ? moved.minY : f(aabb.minY + applied.y)
    aabb.maxY = moved ? moved.maxY : f(aabb.maxY + applied.y)
    pos.y = aabb.minY
  }
  if (applied.z !== 0) {
    aabb.minZ = moved ? moved.minZ : f(aabb.minZ + applied.z)
    aabb.maxZ = moved ? moved.maxZ : f(aabb.maxZ + applied.z)
  }
  pos.x = f((aabb.minX + aabb.maxX) * 0.5)
  pos.z = f((aabb.minZ + aabb.maxZ) * 0.5)
  st.anchor!.set(pos.x, pos.y, pos.z)
}

// The facts of the move a scaffolding catch reads.
export interface CatchFacts {
  requested: Vec3Like
  applied: Vec3Like
  preMoveY: number
  startedOnGround: boolean
  sneaking: boolean
  jumping: boolean
}

// Scaffolding has no collision, but a player falling past the top of a scaffolding column is caught on it: the fall
// crossed a whole-block height with scaffolding under the whole footprint below it, and the player was falling from
// above (or stood on the column's second layer). Moves the box onto the top and returns true when caught.
export function catchOnScaffolding (world: World, entity: Player, facts: CatchFacts): boolean {
  const { requested, applied, preMoveY } = facts
  if (applied.y !== requested.y || requested.y >= 0 || facts.sneaking || facts.jumping) return false
  const candidate = Math.floor(preMoveY + 1e-5)
  if (!(candidate > entity.pos.y && candidate <= preMoveY + 1e-5)) return false
  const st = entity.bedrock!
  const aabb = st.aabb!
  if (!scaffoldingUnder(world, aabb, candidate - 1)) return false
  const caught = candidate < preMoveY || !scaffoldingUnder(world, aabb, candidate - 2) || facts.startedOnGround
  if (!caught) return false
  const top = f(candidate)
  aabb.minY = top
  aabb.maxY = f(top + f(st.height!))
  entity.pos.y = top
  st.anchor!.y = top
  return true
}
