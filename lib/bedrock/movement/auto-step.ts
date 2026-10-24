// The move with collisions, and the step up onto a block the horizontal move ran into.
import { Vec3 } from 'vec3'
import { Box } from '../math/box.ts'
import { f } from '../math/float.ts'
import type { Vec3Like, World } from '../types.ts'
import { collisionBoxes, type Mover } from '../world/blocks.ts'
import { collide, FULL_DEPENETRATION, sweepSteps, type SweepReport } from './collision.ts'

function horizontalLengthSq (v: Vec3Like): number { return v.x * v.x + v.z * v.z }

// The step candidate: up by the step height then across, and, when the stretched box cannot rise that high, up only
// as far as it can then across; the longer horizontal path wins, and settles back down. Returns `plain` when stepping
// gets no further.
export function tryStep (world: World, box: Box, requested: Vec3Like, plain: Vec3, stepHeight: number, mover: Mover, limit: Vec3Like = FULL_DEPENETRATION): Vec3 {
  let step = collide(world, box.clone(), requested.x, stepHeight, requested.z, mover, limit)
  const stretched = box.clone().extend(requested.x, 0, requested.z)
  const maxStepUp = collide(world, stretched, 0, stepHeight, 0, mover, limit).y
  if (maxStepUp < stepHeight) {
    const raised = box.clone().offset(0, maxStepUp, 0)
    const horizontal = collide(world, raised, requested.x, 0, requested.z, mover, limit)
    if (horizontalLengthSq(horizontal) > horizontalLengthSq(step)) step = new Vec3(horizontal.x, horizontal.y + maxStepUp, horizontal.z)
  }
  if (horizontalLengthSq(step) <= horizontalLengthSq(plain)) return plain
  const stepped = box.clone().offset(step.x, step.y, step.z)
  const remainingY = collide(world, stepped, 0, requested.y - step.y, 0, mover, limit).y
  return new Vec3(step.x, step.y + remainingY, step.z)
}

// The client's step (from 1.21.130): the clipped move is swept again from the box it started at, raised by the step
// height (up, then x, then z), through the shapes whose floor is below the top of the box (one at or above the head
// is not stepped onto, nor bumped into), then straight back down by what the rise moved. It does not count when the
// box ends inside any shape (the ones left out too), or gets no further across than the clipped move. Returns the
// movement and the box it leaves, or null.
export function clientStep (world: World, box: Box, requested: Vec3Like, plain: Vec3Like, stepHeight: number, mover: Mover, limit: Vec3Like = FULL_DEPENETRATION): { moved: Vec3, box: Box } | null {
  // (the shapes in float32, as the client holds them: a step onto a 0.1825 high trapdoor ends exactly on its top)
  const shapes = collisionBoxes(world, box.clone().extend(requested.x, stepHeight, requested.z).extend(0, Math.min(requested.y, 0), 0), mover)
    .map(shape => new Box(f(shape.minX), f(shape.minY), f(shape.minZ), f(shape.maxX), f(shape.maxY), f(shape.maxZ)))
  const below = shapes.filter(shape => !(shape.minY >= box.maxY))
  const stepped = box.clone()
  const up = sweepSteps(stepped, [[0, stepHeight, 0], [requested.x, 0, 0], [0, 0, requested.z]], below, limit)
  const down = sweepSteps(stepped, [[0, f(-up.y), 0]], below, limit)
  if (shapes.some(shape => stepped.intersects(shape))) return null
  const moved = new Vec3(f(up.x + down.x), f(up.y + down.y), f(up.z + down.z))
  if (f(f(moved.x * moved.x) + f(moved.z * moved.z)) <= f(f(plain.x * plain.x) + f(plain.z * plain.z))) return null
  return { moved, box: stepped }
}

// Whether a step is tried: the horizontal move was clipped, and the player is on the ground or its fall was stopped
// (with the client's step, also while flying).
export function mayStep (onGround: boolean, requested: Vec3Like, applied: Vec3Like, flying = false): boolean {
  const verticalCollision = applied.y !== requested.y
  const horizontalCollision = applied.x !== requested.x || applied.z !== requested.z
  return (flying || onGround || (verticalCollision && requested.y < 0)) && horizontalCollision
}

// The step rules of a move: the client's step (`client`, from 1.21.130), and whether the player flies.
export interface StepRules { client?: boolean | undefined, flying?: boolean | undefined }

// The movement the box can make of `requested`, stepping up where that gets further. `limit` is the depenetration
// limit; `report` receives the plain move's summed clip depths, and the box a client step leaves.
export function moveWithCollisions (world: World, box: Box, requested: Vec3Like, onGround: boolean, stepHeight: number, descending: boolean, limit: Vec3Like = FULL_DEPENETRATION, report?: SweepReport, moverFacts: Partial<Mover> = {}, rules: StepRules = {}): Vec3 {
  const mover: Mover = { ...moverFacts, aabb: box.clone(), descend: descending }
  const applied = collide(world, box.clone(), requested.x, requested.y, requested.z, mover, limit, report)
  if (rules.client) {
    if (!(stepHeight > 0) || !mayStep(onGround, requested, applied, !!rules.flying)) return applied
    const step = clientStep(world, box, requested, applied, stepHeight, mover, limit)
    if (!step) return applied
    if (report) {
      report.stepUp = f(step.moved.y - applied.y)
      report.steppedBox = step.box
    }
    return step.moved
  }
  if (!mayStep(onGround, requested, applied)) return applied
  const stepped = tryStep(world, box, requested, applied, stepHeight, mover, limit)
  if (!(horizontalLengthSq(stepped) > horizontalLengthSq(applied))) return applied
  if (report) report.stepUp = stepped.y - applied.y
  return stepped
}
