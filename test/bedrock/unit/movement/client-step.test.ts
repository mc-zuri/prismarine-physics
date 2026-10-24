import assert from 'node:assert'
import type { Vec3 } from 'vec3'
import { Box } from '../../../../lib/bedrock/math/box.ts'
import { moveWithCollisions } from '../../../../lib/bedrock/movement/auto-step.ts'
import type { Block, Shape, World } from '../../../../lib/bedrock/types.ts'

const f = Math.fround
const STEP = 0.5625
const AIR: Block = { name: 'air', type: 0, boundingBox: 'empty' }
const solid = (shapes: Shape[]): Block => ({ name: 'stone', boundingBox: 'block', shapes })
const player = (x = 0.5, y = 0, z = 0.5): Box => new Box(f(x - 0.3), y, f(z - 0.3), f(x + 0.3), f(y + 1.8), f(z + 0.3))
// a floor under y = 0, and the given cells
function world (cells: Record<string, Block>): World {
  return { getBlock: (p: Vec3) => cells[`${p.x},${p.y},${p.z}`] ?? (p.y < 0 ? solid([[0, 0, 0, 1, 1, 1]]) : AIR) }
}

describe('bedrock movement/auto-step: the client step', () => {
  it('steps onto a slab, settling back down by what it rose', () => {
    const w = world({ '1,0,0': solid([[0, 0, 0, 1, 0.5, 1]]) })
    const report = { totalClip: 0 } as { totalClip: number, stepUp?: number, steppedBox?: Box }
    const moved = moveWithCollisions(w, player(), { x: f(0.3), y: f(-0.0784), z: 0 }, true, STEP, false, undefined, report, {}, { client: true })
    assert.deepStrictEqual([moved.x, moved.y], [f(0.3), 0.5])
    assert.strictEqual(report.steppedBox!.minY, 0.5)
  })

  it('passes under what starts at or above the head, so a jump into a ceiling ahead stays on the ground', () => {
    // a ceiling 2 above the floor from x = 1: the jump's rise clears it at x 0.5, the move across does not
    const w = world({ '1,2,0': solid([[0, 0, 0, 1, 1, 1]]), '2,2,0': solid([[0, 0, 0, 1, 1, 1]]) })
    const moved = moveWithCollisions(w, player(), { x: f(0.48), y: f(0.42), z: 0 }, true, STEP, false, undefined, undefined, {}, { client: true })
    assert.deepStrictEqual([moved.x, moved.y], [f(0.48), 0], 'across in full, and back on the floor')
    const java = moveWithCollisions(w, player(), { x: f(0.48), y: f(0.42), z: 0 }, true, STEP, false)
    assert.notStrictEqual(java.y, 0, 'the older step rises under the ceiling')
  })

  it('does not count a step that ends inside a shape it passed under', () => {
    // a slab to step onto under a ledge whose underside is level with the head: stepping up would put the head in it
    const w = world({ '1,0,0': solid([[0, 0, 0, 1, 0.5, 1]]), '1,1,0': solid([[0, 0.8, 0, 1, 1, 1]]) })
    const moved = moveWithCollisions(w, player(), { x: f(0.3), y: f(-0.0784), z: 0 }, true, STEP, false, undefined, undefined, {}, { client: true })
    assert.deepStrictEqual([moved.x, moved.y], [f(f(1) - f(0.8)), 0])
  })

  it('steps while flying', () => {
    const w = world({ '1,0,0': solid([[0, 0, 0, 1, 0.5, 1]]) })
    const moved = moveWithCollisions(w, player(0.5, 0.1), { x: f(0.3), y: 0, z: 0 }, false, STEP, false, undefined, undefined, {}, { client: true, flying: true })
    assert.strictEqual(moved.x, f(0.3))
    const notFlying = moveWithCollisions(w, player(0.5, 0.1), { x: f(0.3), y: 0, z: 0 }, false, STEP, false, undefined, undefined, {}, { client: true })
    assert.strictEqual(notFlying.x, f(f(1) - f(0.8)))
  })
})
