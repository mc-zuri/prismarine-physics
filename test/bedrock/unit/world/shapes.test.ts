import assert from 'node:assert'
import type { Vec3 } from 'vec3'
import { collisionBoxes, worldShapes } from '../../../../lib/bedrock/world/blocks.ts'
import { Box } from '../../../../lib/bedrock/math/box.ts'
import type { Block, Shape, World } from '../../../../lib/bedrock/types.ts'

const f = Math.fround
const AIR: Block = { name: 'air', type: 0, boundingBox: 'empty' }
const POST: Shape[] = [[0.4375, 0, 0.4375, 0.5625, 1, 0.5625]]
const FULL: Shape[] = [[0, 0, 0, 1, 1, 1]]
const pane: Block = { name: 'glass_pane', boundingBox: 'block', shapes: POST }
const bars: Block = { name: 'iron_bars', boundingBox: 'block', shapes: POST }
const stone: Block = { name: 'stone', boundingBox: 'block', shapes: FULL }
const glass: Block = { name: 'glass', boundingBox: 'block', shapes: FULL }

function world (cells: Record<string, Block>, extra: Partial<World> = {}): World {
  return { getBlock: (p: Vec3) => cells[`${p.x},${p.y},${p.z}`] ?? AIR, ...extra }
}

function door (state: Record<string, unknown>): Block {
  return { name: 'wooden_door', boundingBox: 'block', shapes: [[0, 0, 0, f(0.1825), 1, 1]], _properties: { door_hinge_bit: 0, open_bit: 0, ...state } } as Block
}

describe('bedrock world/blocks: the shapes from the neighbours and the position', () => {
  it('joins a pane or bars to a pane, bars or a solid face on each side, one box per axis', () => {
    assert.deepStrictEqual(worldShapes(world({}), pane, 0, 0, 0), POST, 'alone, the post')
    const w = world({ '0,0,1': bars, '1,0,0': stone, '-1,0,0': glass })
    assert.deepStrictEqual(worldShapes(w, pane, 0, 0, 0), [[0.5, 0, 0.4375, 1, 1, 0.5625], [0.4375, 0, 0.5, 0.5625, 1, 1]], 'east to stone, south to bars, not west to glass')
    assert.deepStrictEqual(worldShapes(world({ '0,0,-1': pane, '0,0,1': pane }), bars, 0, 0, 0), [[0.4375, 0, 0, 0.5625, 1, 1]])
  })

  it('places a door as one slab from its lower half, whatever half is asked', () => {
    const lower = door({ 'minecraft:cardinal_direction': 'west', upper_block_bit: 0 })
    const upper = door({ 'minecraft:cardinal_direction': 'west', upper_block_bit: 1 })
    const w = world({ '0,0,0': lower, '0,1,0': upper })
    const westShut: Shape[] = [[0, 0, 0, 1, 1, f(0.1825)]]
    assert.deepStrictEqual(worldShapes(w, lower, 0, 0, 0), westShut)
    assert.deepStrictEqual(worldShapes(w, upper, 0, 1, 0), westShut)
    const open = world({ '0,0,0': door({ 'minecraft:cardinal_direction': 'west', upper_block_bit: 0, open_bit: 1 }), '0,1,0': upper })
    assert.deepStrictEqual(worldShapes(open, open.getBlock({ x: 0, y: 0, z: 0 } as Vec3), 0, 0, 0), [[f(0.8175), 0, 0, 1, 1, 1]])
    const southShut = world({ '0,0,0': door({ 'minecraft:cardinal_direction': 'south', upper_block_bit: 0 }) })
    assert.deepStrictEqual(worldShapes(southShut, southShut.getBlock({ x: 0, y: 0, z: 0 } as Vec3), 0, 0, 0), [[0, 0, 0, f(0.1825), 1, 1]], 'no upper half: direction 0, shut')
  })

  it('moves pointed dripstone by the random offset of its column (the data carries column 0, 0)', () => {
    const tip: Block = { name: 'pointed_dripstone', boundingBox: 'block', shapes: [[0.22083333, 0, 0.25416666, 0.5958333, 0.6875, 0.62916666]] }
    const [atOrigin] = worldShapes(world({}), tip, 0, 5, 0)
    assert.deepStrictEqual(atOrigin!.map(v => Math.round(v * 1e6) / 1e6), [0.220833, 0, 0.254167, 0.595833, 0.6875, 0.629167])
    // the java_geometry recording's walk into the tip at 3, 12, 1012 stops at x 3.1208334 (its west face at 3.4208334)
    const [moved] = worldShapes(world({}), tip, 3, 12, 1012)
    assert.strictEqual(f(f(moved![0] + 3) - f(0.3)), 3.120833396911621)
  })

  it('places a piston arm by the progress of the piston behind it, and nothing without one', () => {
    const arm: Block = { name: 'piston_arm_collision', boundingBox: 'empty', shapes: [], _properties: { facing_direction: 4 } } as Block
    assert.deepStrictEqual(worldShapes(world({}), arm, 0, 0, 0), [])
    const extended = world({}, { pistonProgress: (x, y, z) => (x === -1 && y === 0 && z === 0 ? 1 : undefined) })
    const shapes = worldShapes(extended, arm, 0, 0, 0)
    assert.deepStrictEqual(shapes[2], [0.75, 0, 0, 1, 1, 1], 'the head plate at the far face')
    const half = world({}, { pistonProgress: () => 0.5 })
    assert.deepStrictEqual(worldShapes(half, arm, 0, 0, 0)[2], [0.25, 0, 0, 0.5, 1, 1])
    // (and the world's boxes take them)
    const boxes = collisionBoxes(world({ '0,0,0': arm }, { pistonProgress: () => 1 }), new Box(0, 0, 0, 1, 1, 1))
    assert.ok(boxes.some(b => b.minX === 0.75 && b.maxY === 1))
  })
})
