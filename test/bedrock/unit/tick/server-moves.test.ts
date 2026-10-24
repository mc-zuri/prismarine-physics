import assert from 'node:assert'
import { Vec3 } from 'vec3'
import { Box } from '../../../../lib/bedrock/math/box.ts'
import { setInterpolationTarget } from '../../../../lib/bedrock/network/corrections.ts'
import { blockReplaced, liftOutOfReplacedBlocks, stepInterpolation } from '../../../../lib/bedrock/tick/begin.ts'
import { simulatePlayer } from '../../../../lib/bedrock/tick/index.ts'
import { ctx, FLAT, player, worldOf } from '../helpers.ts'

const f = Math.fround
const EYE = 1.6200100183486938

describe('bedrock tick: what the server moves', () => {
  it('lifts a player standing in what replaced farmland or mud onto its top, the next tick', () => {
    // farmland (0.9375 high) under the feet turned to dirt: the box sinks 0.0625 into it
    const p = player([0.5, 0.9375, 0.5], { bedrock: { aabb: new Box(0.2, 0.9375, 0.2, 0.8, 2.7375, 0.8) } })
    blockReplaced(p, { x: 0, y: 0, z: 0 }, 'stone')
    assert.strictEqual(p.bedrock!.replacedBlocks, undefined, 'only farmland and mud are watched')
    blockReplaced(p, { x: 0.5, y: 0.2, z: 0.5 }, 'farmland')
    liftOutOfReplacedBlocks(ctx(worldOf({ '0,0,0': 'stone' })), p)
    assert.strictEqual(p.pos.y, 1)
    assert.strictEqual(p.bedrock!.replacedBlocks, undefined)
  })

  it('leaves a player clear of the new block where it is', () => {
    const p = player([3.5, 1, 0.5], { bedrock: { aabb: new Box(3.2, 1, 0.2, 3.8, 2.8, 0.8) } })
    blockReplaced(p, { x: 0, y: 0, z: 0 }, 'mud')
    liftOutOfReplacedBlocks(ctx(worldOf({ '0,0,0': 'stone' })), p)
    assert.strictEqual(p.pos.y, 1)
  })

  it('moves the player a third, a half and the rest of the way to a server move, without velocity', () => {
    const p = player([0.5, 12, 0.5], { vel: new Vec3(0, f(-0.0784), 0) })
    setInterpolationTarget(p, { x: 0.800000011920929, y: f(f(12) + f(EYE)), z: 0.5 }, false)
    stepInterpolation(p, EYE)
    assert.strictEqual(p.pos.x, 0.6000000238418579)
    assert.deepStrictEqual([p.vel.x, p.vel.y, p.vel.z], [0, 0, 0])
    // a new target restarts the three ticks from where the player is
    setInterpolationTarget(p, { x: 1.2999999523162842, y: f(f(12) + f(EYE)), z: 0.5 }, false)
    stepInterpolation(p, EYE)
    assert.strictEqual(p.pos.x, 0.8333333730697632)
    stepInterpolation(p, EYE)
    assert.strictEqual(p.pos.x, 1.066666603088379)
    stepInterpolation(p, EYE)
    assert.strictEqual(p.pos.x, 1.2999999523162842)
    assert.strictEqual(p.bedrock!.interpolation, undefined, 'done')
  })

  it('queues a target behind one the server marked to be completed', () => {
    const p = player([0, 0, 0])
    setInterpolationTarget(p, { x: 3, y: f(EYE), z: 0 }, true)
    setInterpolationTarget(p, { x: 9, y: f(EYE), z: 0 }, false)
    assert.deepStrictEqual(p.bedrock!.interpolation!.queued, { x: 9, y: f(EYE), z: 0, steps: 3 })
    stepInterpolation(p, EYE)
    stepInterpolation(p, EYE)
    stepInterpolation(p, EYE)
    assert.strictEqual(p.pos.x, 3)
    assert.strictEqual(p.bedrock!.interpolation!.x, 9, 'the queued one starts once the first is complete')
  })

  it('moves at the plain sneak scale for the first two ticks of a sneak with Swift Sneak', () => {
    const p = player([0.5, 0, 0.5], { swiftSneak: 3, control: { sneak: true, forward: true } })
    const scales: number[] = []
    for (let i = 0; i < 4; i++) {
      simulatePlayer(ctx(FLAT), p)
      scales.push(p.bedrock!.input!.move.z)
    }
    assert.deepStrictEqual(scales, [f(0.3), f(0.3), 0.75, 0.75])
  })
})
