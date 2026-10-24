// Block lookups and collision shapes.
import { Vec3 } from 'vec3'
import { Box, type BoxLike } from '../math/box.ts'
import { f, FLT_MAX } from '../math/float.ts'
import type { Block, Shape, Vec3Like, World } from '../types.ts'

// The ground's slipperiness by block; anything else is the default (0.6).
export const BLOCK_FRICTION: Readonly<Record<string, number>> = {
  ice: 0.98,
  packed_ice: 0.98,
  frosted_ice: 0.98,
  blue_ice: 0.989,
  slime: 0.8,
  slime_block: 0.8,
  honey_block: 0.8
}

const FULL_BLOCK: Shape[] = [[0, 0, 0, 1, 1, 1]]
const NO_SHAPE: Shape[] = []
// The collision query pads the searched cells by this much.
const QUERY_PADDING = 1e-7
// A scaffolding top counts as under the feet within this much.
const SCAFFOLDING_TOP_TOLERANCE = f(-1e-6)

// The block of the cell a point is in.
export function blockAt (world: World, x: number, y: number, z: number): Block | null | undefined {
  return world.getBlock(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z)))
}

// A block's name; air when there is none.
export function blockName (block: Block | null | undefined): string {
  return (block && block.name) || 'air'
}

// Whether a block is air (none, named air, or of type 0).
export function isAir (block: Block | null | undefined): boolean {
  return !block || block.name === 'air' || block.type === 0
}

// The ground friction of a block: its slipperiness, or the default.
export function blockFriction (block: Block | null | undefined, defaultSlipperiness: number): number {
  if (isAir(block)) return defaultSlipperiness
  const known = BLOCK_FRICTION[block!.name]
  return known !== undefined ? known : defaultSlipperiness
}

// The block's collision boxes relative to its cell. A ladder always collides as its thin plate, even where the block
// data marks it 'empty'; every other 'empty' block (vines, powder snow, cobweb) and scaffolding have no collision.
export function blockShapes (block: Block | null | undefined): Shape[] {
  if (!block || (block.boundingBox === 'empty' && block.name !== 'ladder')) return NO_SHAPE
  if (block.name === 'scaffolding') return NO_SHAPE
  if (Array.isArray(block.shapes)) return block.shapes
  if (block.boundingBox === 'block') return FULL_BLOCK
  return NO_SHAPE
}

// The mover a collision query is made for: its box before the move, whether it is descending through blocks, and for
// powder snow its leather boots and how far it has fallen.
export interface Mover {
  aabb: BoxLike
  descend: boolean
  leatherBoots?: boolean | undefined
  fallDistance?: number | undefined
}

// Powder snow's collision for a mover whose feet are at or above the cell's top and that is not descending: a mover
// that has fallen more than 2.5 lands on a 0.9 high box (and sinks in after), one in leather boots stands on the whole
// cube, anything else goes through.
const POWDER_SNOW_TOP_TOLERANCE = f(-1.1920929e-7)
const POWDER_SNOW_FALL = 2.5
const POWDER_SNOW_LANDING: Shape[] = [[0, 0, 0, 1, f(0.9), 1]]
export function powderSnowShapes (mover: Mover, y: number): Shape[] {
  if (f(f(y + 1) + POWDER_SNOW_TOP_TOLERANCE) > mover.aabb.minY || mover.descend) return NO_SHAPE
  if (mover.fallDistance! > POWDER_SNOW_FALL) return POWDER_SNOW_LANDING
  return mover.leatherBoots ? FULL_BLOCK : NO_SHAPE
}

// A scaffolding cell collides as a full cube for a mover standing on or above its top and over its footprint, unless
// the mover is descending: that is how a player stands on a scaffolding tower it can otherwise climb through.
function scaffoldingSupports (mover: Mover, x: number, y: number, z: number): boolean {
  const a = mover.aabb
  return !mover.descend && a.minY >= f(f(y + 1) + SCAFFOLDING_TOP_TOLERANCE) &&
    a.maxX > x && x + 1 > a.minX && a.maxZ > z && z + 1 > a.minZ
}

// A fence's arm toward each side, relative to its cell: 1.5 high, as its post.
const FENCE_ARMS: ReadonlyArray<[number, number, Shape]> = [
  [-1, 0, [0, 0, 0.375, 0.375, 1.5, 0.625]],
  [1, 0, [0.625, 0, 0.375, 1, 1.5, 0.625]],
  [0, -1, [0.375, 0, 0, 0.625, 1.5, 0.375]],
  [0, 1, [0.375, 0, 0.625, 0.625, 1.5, 1]]
]

function isFence (block: Block | null | undefined): boolean {
  return /_fence$/.test(blockName(block))
}

function isFullCube (block: Block | null | undefined): boolean {
  const shapes = blockShapes(block)
  return shapes.length === 1 && shapes.every(shape => shape.every((v, i) => v === (i < 3 ? 0 : 1)))
}

// ---- the shapes the client builds from the block's neighbours and position ----------------------------------------

// What a pane joins besides its own kind (BlockRegistry::IsSolidFace): a solid block -- the full cubes but glass,
// leaves, shulker boxes, copper grates and a few more, and honey, soul sand and mud --, or ice, packed ice, blue ice,
// soul soil and slime.
const SOLID_FACE_NAMES = new Set(['ice', 'packed_ice', 'blue_ice', 'soul_sand', 'soul_soil', 'slime', 'honey_block', 'mud'])
const FULL_BUT_NOT_SOLID = /glass$|leaves|shulker_box$|copper_grate$|^(sticky_)?piston$|^invisible_bedrock$|^compound_creator$|^element_constructor$|^lab_table$|^material_reducer$|^frosted_ice$|^chorus_flower$|^(flowering_)?azalea$|^mangrove_roots$|^dragon_egg$/
function isSolidFace (block: Block | null | undefined): boolean {
  const name = blockName(block)
  return SOLID_FACE_NAMES.has(name) || (isFullCube(block) && !FULL_BUT_NOT_SOLID.test(name))
}

// Glass panes and bars (ThinFenceBlock) collide as a thin post, with an arm toward each side whose neighbour is a pane
// or bars or a solid face: one box per axis in the post's 2px column (the client's pane variants, by the mask north 1,
// south 2, east 4, west 8).
function isPane (block: Block | null | undefined): boolean {
  return /_pane$|_bars$/.test(blockName(block))
}
const PANE_LOW = 0.4375
const PANE_HIGH = 0.5625
const PANE_SHAPES: Shape[][] = Array.from({ length: 16 }, (_, mask) => {
  const north = (mask & 1) !== 0
  const south = (mask & 2) !== 0
  const east = (mask & 4) !== 0
  const west = (mask & 8) !== 0
  const shapes: Shape[] = []
  if (east || west) shapes.push([west ? 0 : 0.5, 0, PANE_LOW, east ? 1 : 0.5, 1, PANE_HIGH])
  if (north || south) shapes.push([PANE_LOW, 0, north ? 0 : 0.5, PANE_HIGH, 1, south ? 1 : 0.5])
  if (!shapes.length) shapes.push([PANE_LOW, 0, PANE_LOW, PANE_HIGH, 1, PANE_HIGH])
  return shapes
})
function paneMask (world: World, x: number, y: number, z: number): number {
  const joins = (dx: number, dz: number): boolean => {
    const other = blockAt(world, x + dx, y, z + dz)
    return isPane(other) || isSolidFace(other)
  }
  return (joins(0, -1) ? 1 : 0) | (joins(0, 1) ? 2 : 0) | (joins(1, 0) ? 4 : 0) | (joins(-1, 0) ? 8 : 0)
}

// A door (DoorBlock::getCollisionShape) is one 0.1825 thick slab along a side of its cell, from the facing of its lower
// half (the client's index of minecraft:cardinal_direction: south 0, west 1, north 2, east 3), whether that half is open
// and the upper half's hinge; when the two halves are not the same door, the slab is direction 0's, shut.
const DOOR_THICKNESS = f(0.1825)
const DOOR_FAR = f(0.8175)
const DOOR_SLABS: Shape[] = [
  [0, 0, 0, DOOR_THICKNESS, 1, 1],
  [DOOR_FAR, 0, 0, 1, 1, 1],
  [0, 0, 0, 1, 1, DOOR_THICKNESS],
  [0, 0, DOOR_FAR, 1, 1, 1]
]
const DOOR_DIRECTIONS: Readonly<Record<string, number>> = { south: 0, west: 1, north: 2, east: 3 }
function isDoor (block: Block | null | undefined): boolean {
  return /_door$/.test(blockName(block))
}
function stateOf (block: Block | null | undefined, name: string): unknown {
  const props = block && ((block as { _properties?: Record<string, unknown> })._properties || (block as { getProperties?: () => Record<string, unknown> }).getProperties?.())
  return props ? props[name] : undefined
}
function bitOf (block: Block | null | undefined, name: string): boolean {
  const value = stateOf(block, name)
  return value === true || Number(value) === 1
}
function doorShape (world: World, block: Block, x: number, y: number, z: number): Shape {
  const upper = bitOf(block, 'upper_block_bit')
  const lower = upper ? blockAt(world, x, y - 1, z) : block
  const top = upper ? block : blockAt(world, x, y + 1, z)
  let dir = 0
  let open = false
  let rightHinge = false
  if (blockName(lower) === block.name && blockName(top) === block.name) {
    const legacy = stateOf(lower, 'direction')
    dir = legacy !== undefined ? Number(legacy) : (DOOR_DIRECTIONS[String(stateOf(lower, 'minecraft:cardinal_direction'))] ?? 0)
    open = bitOf(lower, 'open_bit')
    rightHinge = bitOf(top, 'door_hinge_bit')
  }
  if (!open) return DOOR_SLABS[dir === 1 ? 2 : dir === 2 ? 1 : dir === 3 ? 3 : 0]!
  // (the hinge reads the other way on directions 2 and 3)
  const flipped = dir === 2 || dir === 3 ? !rightHinge : rightHinge
  const side = (flipped ? 2 : 0) + (dir === 1 || dir === 3 ? 1 : 0)
  return DOOR_SLABS[side === 0 ? 2 : side === 1 ? 1 : side === 2 ? 3 : 0]!
}

// A piston's arm (PistonArmBlock::addCollisionShapes): the rod's two parts and the head plate for its facing, placed
// at the piston behind it moved along the facing by that piston's progress (its block actor); with no piston block
// actor known it has no collision. The directions are the piston's own table (north and south, west and east the
// other way round from the facings').
const PISTON_DIRECTIONS: ReadonlyArray<[number, number, number]> = [[0, -1, 0], [0, 1, 0], [0, 0, 1], [0, 0, -1], [1, 0, 0], [-1, 0, 0]]
const PISTON_ARM_BOXES: Shape[][] = [
  [[0.3125, 0.75, 0.3125, 0.6875, 1.25, 0.6875], [0.375, 0.25, 0.375, 0.625, 0.75, 0.625], [0, 0, 0, 1, 0.25, 1]],
  [[0.3125, -0.25, 0.3125, 0.6875, 0.25, 0.6875], [0.375, 0.25, 0.375, 0.625, 0.75, 0.625], [0, 0.75, 0, 1, 1, 1]],
  [[0.3125, 0.3125, -0.25, 0.6875, 0.6875, 0.25], [0.375, 0.375, 0.25, 0.625, 0.625, 0.75], [0, 0, 0.75, 1, 1, 1]],
  [[0.3125, 0.3125, 0.75, 0.6875, 0.6875, 1.25], [0.375, 0.375, 0.25, 0.625, 0.625, 0.75], [0, 0, 0, 1, 1, 0.25]],
  [[-0.25, 0.3125, 0.3125, 0.25, 0.6875, 0.6875], [0.25, 0.375, 0.375, 0.75, 0.625, 0.625], [0.75, 0, 0, 1, 1, 1]],
  [[0.75, 0.3125, 0.3125, 1.25, 0.6875, 0.6875], [0.25, 0.375, 0.375, 0.75, 0.625, 0.625], [0, 0, 0, 0.25, 1, 1]]
]
function isPistonArm (block: Block | null | undefined): boolean {
  return /piston_arm_collision$/.test(blockName(block))
}
function pistonArmShapes (world: World, block: Block, x: number, y: number, z: number): Shape[] {
  const facing = Number(stateOf(block, 'facing_direction'))
  const dir = PISTON_DIRECTIONS[facing]
  const boxes = PISTON_ARM_BOXES[facing]
  if (!dir || !boxes) return NO_SHAPE
  const progress = world.pistonProgress ? world.pistonProgress(x - dir[0], y - dir[1], z - dir[2]) : undefined
  if (progress === undefined) return NO_SHAPE
  // (relative to the arm's cell, one step along the facing from the piston)
  const shift = f(f(progress) - 1)
  const dx = f(dir[0] * shift)
  const dy = f(dir[1] * shift)
  const dz = f(dir[2] * shift)
  return boxes.map(b => [f(b[0] + dx), f(b[1] + dy), f(b[2] + dz), f(b[3] + dx), f(b[4] + dy), f(b[5] + dz)] as Shape)
}

// A block whose shape the client moves by a random offset of its column (BlockRandomOffsetComponent, x and z here):
// the range either way in blocks and its steps. The block data's shapes carry the offset of the column 0, 0 they were
// taken at.
interface RandomOffset { range: number, steps: number }
const RANDOM_OFFSETS: Readonly<Record<string, RandomOffset>> = {
  pointed_dripstone: { range: 0.125, steps: 16 }
}
const SILVER = 0x6A09E667F3BCC909n
const GOLDEN = 0x9E3779B97F4A7C15n
const u64 = (v: bigint): bigint => BigInt.asUintN(64, v)
const rotl = (v: bigint, k: bigint): bigint => u64((v << k) | (v >> (64n - k)))
function mixStafford13 (z: bigint): bigint {
  z = u64((z ^ (z >> 30n)) * 0xBF58476D1CE4E5B9n)
  z = u64((z ^ (z >> 27n)) * 0x94D049BB133111EBn)
  return z ^ (z >> 31n)
}
// The x, y and z draws of the column's generator: xoroshiro128++ seeded from a hash of x and z.
function offsetDraws (x: number, z: number): number[] {
  const i = u64(BigInt(x) * 3129871n) ^ u64(BigInt(z) * 116129781n)
  const seed = u64(BigInt.asIntN(32, u64(i * u64(42317861n * i + 11n)) >> 16n)) ^ SILVER
  let lo = mixStafford13(seed)
  let hi = mixStafford13(u64(seed + GOLDEN))
  if ((lo | hi) === 0n) {
    lo = GOLDEN
    hi = SILVER
  }
  const draws: number[] = []
  for (let k = 0; k < 3; k++) {
    const n = u64(rotl(u64(lo + hi), 17n) + lo)
    const m = hi ^ lo
    lo = rotl(lo, 49n) ^ m ^ u64(m << 21n)
    hi = rotl(m, 28n)
    draws.push(f(Number(n >> 40n) * 5.9604645e-8))
  }
  return draws
}
function offsetAxis (offset: RandomOffset, draw: number): number {
  const min = f(-offset.range)
  const step = f(f(offset.range - min) / (offset.steps - 1))
  return f(min + f(Math.floor(f(draw * offset.steps)) * step))
}
const offsetCache = new Map<string, [number, number]>()
function randomOffset (offset: RandomOffset, x: number, z: number): [number, number] {
  const key = `${offset.range},${offset.steps},${x},${z}`
  let value = offsetCache.get(key)
  if (!value) {
    const draws = offsetDraws(x, z)
    value = [offsetAxis(offset, draws[0]!), offsetAxis(offset, draws[2]!)]
    if (offsetCache.size > 4096) offsetCache.clear()
    offsetCache.set(key, value)
  }
  return value
}
function offsetShapes (shapes: Shape[], offset: RandomOffset, x: number, z: number): Shape[] {
  const [ox, oz] = randomOffset(offset, x, z)
  const [bx, bz] = randomOffset(offset, 0, 0)
  return shapes.map(s => [f(f(f(s[0]) - bx) + ox), s[1], f(f(f(s[2]) - bz) + oz), f(f(f(s[3]) - bx) + ox), s[4], f(f(f(s[5]) - bz) + oz)] as Shape)
}

// A block's collision boxes in the world: its own, and for a fence an arm toward each neighbouring fence or full cube
// (the connections are the neighbours', not the block's state, up to 1.26.4x; where the state carries them the arms
// repeat boxes it already has).
export function worldShapes (world: World, block: Block | null | undefined, x: number, y: number, z: number): Shape[] {
  if (isPistonArm(block)) return pistonArmShapes(world, block!, x, y, z)
  const own = blockShapes(block)
  if (!own.length) return own
  if (isPane(block)) return PANE_SHAPES[paneMask(world, x, y, z)]!
  if (isDoor(block)) return [doorShape(world, block!, x, y, z)]
  const offset = RANDOM_OFFSETS[blockName(block)]
  if (offset) return offsetShapes(own, offset, x, z)
  if (!isFence(block)) return own
  const shapes = [...own]
  for (const [dx, dz, arm] of FENCE_ARMS) {
    const other = blockAt(world, x + dx, y, z + dz)
    if (isFence(other) || isFullCube(other)) shapes.push(arm)
  }
  return shapes
}

// A shape in world coordinates as the client builds it: the cell's position plus the shape, in float32 (a trapdoor's
// 0.8175 face lands on a float32 step, which a box pushed against it shares).
function worldBox (shape: Shape, x: number, y: number, z: number): Box {
  return new Box(f(f(shape[0]) + x), f(f(shape[1]) + y), f(f(shape[2]) + z), f(f(shape[3]) + x), f(f(shape[4]) + y), f(f(shape[5]) + z))
}

// The collision boxes intersecting the query box: the blocks' and the solid entities' the world knows. The search covers
// the cells the padded box touches, starting half a block lower (a fence's collision rises above its cell).
export function collisionBoxes (world: World, query: BoxLike, mover?: Mover): Box[] {
  const boxes: Box[] = []
  const minX = Math.floor(query.minX - QUERY_PADDING)
  const minY = Math.floor(query.minY - 0.5 - QUERY_PADDING)
  const minZ = Math.floor(query.minZ - QUERY_PADDING)
  const maxX = Math.floor(query.maxX + QUERY_PADDING)
  const maxY = Math.floor(query.maxY + QUERY_PADDING)
  const maxZ = Math.floor(query.maxZ + QUERY_PADDING)
  for (let y = minY; y <= maxY; y++) {
    for (let z = minZ; z <= maxZ; z++) {
      for (let x = minX; x <= maxX; x++) {
        const block = blockAt(world, x, y, z)
        if (mover && blockName(block) === 'scaffolding') {
          if (scaffoldingSupports(mover, x, y, z)) {
            const box = new Box(x, y, z, x + 1, y + 1, z + 1)
            if (box.intersects(query)) boxes.push(box)
          }
          continue
        }
        if (mover && blockName(block) === 'powder_snow') {
          for (const shape of powderSnowShapes(mover, y)) {
            const box = worldBox(shape, x, y, z)
            if (box.intersects(query)) boxes.push(box)
          }
          continue
        }
        for (const shape of worldShapes(world, block, x, y, z)) {
          const box = worldBox(shape, x, y, z)
          if (box.intersects(query)) boxes.push(box)
        }
      }
    }
  }
  for (const solid of world.solidEntityBoxes ? world.solidEntityBoxes(query) : []) {
    const box = new Box(f(solid.minX), f(solid.minY), f(solid.minZ), f(solid.maxX), f(solid.maxY), f(solid.maxZ))
    if (box.intersects(query)) boxes.push(box)
  }
  return boxes
}

// The block the box stands on: the one whose collision shape reaches highest in the thin slab under the feet, or the
// cell at the feet when nothing collides there.
export function standingOnBlock (world: World, aabb: BoxLike, pos: { x: number, z: number }): Block | null | undefined {
  const probe = new Box(aabb.minX, aabb.minY - 0.01, aabb.minZ, aabb.maxX, aabb.minY, aabb.maxZ)
  let tallest: Block | null | undefined = null
  let top = -Infinity
  for (let y = Math.floor(probe.minY) - 1; y <= Math.floor(probe.maxY); y++) {
    for (let z = Math.floor(probe.minZ); z <= Math.floor(probe.maxZ); z++) {
      for (let x = Math.floor(probe.minX); x <= Math.floor(probe.maxX); x++) {
        const block = blockAt(world, x, y, z)
        for (const shape of blockShapes(block)) {
          const box = new Box(shape[0], shape[1], shape[2], shape[3], shape[4], shape[5]).offset(x, y, z)
          if (box.intersects(probe) && box.maxY > top) {
            top = box.maxY
            tallest = block
          }
        }
      }
    }
  }
  return tallest || blockAt(world, pos.x, aabb.minY, pos.z)
}

// The union of a block's collision boxes in world coordinates, or null when it has none.
export function blockBounds (block: Block | null | undefined, x: number, y: number, z: number): Box | null {
  const shapes = blockShapes(block)
  if (shapes.length === 0) return null
  const out = new Box(FLT_MAX, FLT_MAX, FLT_MAX, -FLT_MAX, -FLT_MAX, -FLT_MAX)
  for (const s of shapes) {
    out.minX = Math.min(f(s[0] + x), out.minX)
    out.minY = Math.min(f(s[1] + y), out.minY)
    out.minZ = Math.min(f(s[2] + z), out.minZ)
    out.maxX = Math.max(f(s[3] + x), out.maxX)
    out.maxY = Math.max(f(s[4] + y), out.maxY)
    out.maxZ = Math.max(f(s[5] + z), out.maxZ)
  }
  return out.minX < out.maxX && out.minY < out.maxY && out.minZ < out.maxZ ? out : null
}

function centreOf (box: BoxLike): Vec3Like {
  return {
    x: f(box.minX + f(f(box.maxX - box.minX) * 0.5)),
    y: f(box.minY + f(f(box.maxY - box.minY) * 0.5)),
    z: f(box.minZ + f(f(box.maxZ - box.minZ) * 0.5))
  }
}

function distanceSquared (a: Vec3Like, b: Vec3Like): number {
  return f(f(f(a.z - b.z) * f(a.z - b.z)) + f(f(f(a.y - b.y) * f(a.y - b.y)) + f(f(a.x - b.x) * f(a.x - b.x))))
}

// The cell of the block the box stands on, as the stand-on effects (slime, honey) see it: of the blocks whose
// collision bounds cross the plane 0.2 below the feet, under the box's footprint, the one reaching highest (the one
// nearest the plane's centre on a tie), else the cell at the position. Each column is searched downward from a block
// above the plane, and stops below the top of the best block found so far.
export function standingOnCell (world: World, pos: Vec3Like, aabb: BoxLike): Vec3Like {
  const planeY = f(aabb.minY + f(-0.2))
  const plane = new Box(aabb.minX, planeY, aabb.minZ, aabb.maxX, planeY, aabb.maxZ)
  const centre = centreOf(plane)
  let best: Box | null = null
  let bestDistSq = FLT_MAX
  for (let x = Math.floor(f(plane.minX - 1)); x <= Math.floor(f(plane.maxX + 1)); x++) {
    for (let z = Math.floor(f(plane.minZ - 1)); z <= Math.floor(f(plane.maxZ + 1)); z++) {
      let floorY = Math.floor(f(planeY - 1))
      for (let y = Math.floor(f(planeY + 1)); y >= floorY; y--) {
        const bounds = blockBounds(blockAt(world, x, y, z), x, y, z)
        if (!bounds || !plane.intersects(bounds)) continue
        const distSq = distanceSquared(centre, centreOf(bounds))
        if (!best || bounds.maxY > best.maxY || (bounds.maxY === best.maxY && distSq < bestDistSq)) {
          best = bounds
          bestDistSq = distSq
        }
        floorY = Math.max(best.maxY, floorY)
      }
    }
  }
  const corner = best ? { x: best.minX, y: best.minY, z: best.minZ } : pos
  return { x: Math.floor(corner.x), y: Math.floor(corner.y), z: Math.floor(corner.z) }
}

// How a block bounces a landing: slime fully, a bed three quarters; honey (-1) takes a bounce away.
export function restitutionOf (block: Block | null | undefined): number {
  const name = blockName(block)
  if (name === 'slime' || name === 'slime_block') return 1
  if (name === 'bed') return 0.75
  if (name === 'honey_block') return -1
  return 0
}

// The cell of the collision box a landing stands on, among the boxes of the move: the one whose centre is nearest
// below the plane 0.2 under the feet (the nearest to the plane's centre on a tie, the earlier one on an exact tie);
// null when none is below.
export function landedOnCell (shapes: readonly BoxLike[], aabb: BoxLike): Vec3Like | null {
  const planeY = f(aabb.minY + f(-0.2))
  const probe = centreOf(new Box(aabb.minX, planeY, aabb.minZ, aabb.maxX, planeY, aabb.maxZ))
  let best = FLT_MAX
  let won: BoxLike | null = null
  for (const shape of shapes) {
    const centre = centreOf(shape)
    const d = f(planeY - centre.y)
    if (!(d >= 0)) continue
    if (best > d) {
      best = d
      won = shape
    } else if (won && d === best && distanceSquared(centreOf(won), probe) > distanceSquared(centre, probe)) {
      won = shape
    }
  }
  if (!won || !(won.minX < won.maxX && won.minY < won.maxY && won.minZ < won.maxZ)) return null
  return { x: Math.floor(won.minX), y: Math.floor(won.minY), z: Math.floor(won.minZ) }
}

// Calls `visit(x, y, z)` for every cell the box, shrunk by `inset` on each face, overlaps; stops at the first `true`.
export function someCell (aabb: BoxLike, inset: number, visit: (x: number, y: number, z: number) => boolean): boolean {
  for (let x = Math.floor(aabb.minX + inset); x <= Math.floor(aabb.maxX - inset); x++) {
    for (let y = Math.floor(aabb.minY + inset); y <= Math.floor(aabb.maxY - inset); y++) {
      for (let z = Math.floor(aabb.minZ + inset); z <= Math.floor(aabb.maxZ - inset); z++) {
        if (visit(x, y, z)) return true
      }
    }
  }
  return false
}
