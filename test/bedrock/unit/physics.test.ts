import assert from 'node:assert'
import { Vec3 } from 'vec3'
import { Box } from '../../../lib/bedrock/math/box.ts'
import { defaultSettings, Physics, versionAtLeast, versionOf } from '../../../lib/bedrock/index.ts'
import { FLAT, player, worldOf } from './helpers.ts'

const f = Math.fround
const registry = (minecraftVersion: string) => ({ version: { minecraftVersion } })

describe('bedrock physics object', () => {
  it('reads the registry version', () => {
    assert.deepStrictEqual(versionOf(registry('1.26.20')), [1, 26, 20])
    assert.deepStrictEqual(versionOf({ version: { majorVersion: '1.21' } }), [1, 21])
    assert.deepStrictEqual(versionOf({}), [0])
    assert.deepStrictEqual(versionOf(registry('1.x.3')), [1, 0, 3])
    assert.ok(versionAtLeast(registry('1.26.20'), 1, 26, 20))
    assert.ok(versionAtLeast(registry('1.26.51'), 1, 26, 20))
    assert.ok(versionAtLeast(registry('1.27.0'), 1, 26, 20))
    assert.ok(versionAtLeast(registry('2.0.0'), 1, 26, 20))
    assert.ok(!versionAtLeast(registry('1.26.10'), 1, 26, 20))
    assert.ok(!versionAtLeast(registry('1.25.99'), 1, 26, 20))
    assert.ok(!versionAtLeast({}, 1, 26, 20))
  })

  it('gives the sine and cosine of its build', () => {
    // (an angle where the routine of 1.26.20 rounds the other way than the nearest float, from a horse ride on 1.26.51)
    const degrees = f(43.83319854736328)
    assert.strictEqual(f(Math.sin(f(degrees * f(0.017453292)))), 0.6925612092018127)
    assert.strictEqual(Physics(registry('1.26.51'), FLAT).sinCosDeg(degrees).sin, 0.6925612688064575)
    assert.deepStrictEqual(Physics(registry('1.26.10'), FLAT).sinCosDeg(0), { sin: 0, cos: 1 })
  })

  it('carries the default tunables', () => {
    const settings = defaultSettings()
    assert.deepStrictEqual([settings.gravity, settings.jumpVelocity, settings.eyeHeight, settings.movementSpeedAttribute], [0.08, f(0.42), 1.6200100183486938, 'minecraft:movement'])
  })

  it('simulates a tick with its tunables, which a caller may change', () => {
    const physics = Physics(registry('1.26.20'), FLAT)
    const p = player([0.5, 10, 0.5], { onGround: false })
    physics.gravity = 0.04
    physics.simulatePlayer(p, FLAT)
    assert.strictEqual(p.vel.y, f(f(-f(0.04)) * f(0.98)))
  })

  it('bounces slow landings on slime only before 1.26.20', () => {
    const slime = worldOf({}, 0, 'slime')
    const land = (version: string) => {
      const p = player([0.5, 0.01, 0.5], { onGround: false, vel: new Vec3(0, -0.05, 0) })
      Physics(registry(version), slime).simulatePlayer(p, slime)
      return p.vel.y
    }
    // the older build rebounds 0.05 and then falls a tick; the newer one lands dead and falls from rest
    assert.strictEqual(land('1.26.10'), f(f(f(0.05) - f(0.08)) * f(0.98)))
    assert.strictEqual(land('1.26.20'), f(f(-f(0.08)) * f(0.98)))
  })

  it('pushes up 0.3 a cell inside a column to at most 0.4, and 0.03 at its surface, from 1.19.10 to 1.19.30', () => {
    const drags = (version: string) => {
      const physics = Physics(registry(version), FLAT)
      return [physics.bubbleColumnDrag.up, physics.bubbleColumnDrag.maxUp, physics.bubbleColumnSurfaceDrag.up]
    }
    assert.deepStrictEqual(drags('1.19.10'), [f(0.3), f(0.4), f(0.03)])
    assert.deepStrictEqual(drags('1.19.30'), [f(0.3), f(0.4), f(0.03)])
    assert.deepStrictEqual(drags('1.19.40'), [0.06, 0.7, 0.1])
    assert.deepStrictEqual(drags('1.19.0'), [0.06, 0.7, 0.1])
  })

  it('slows a player standing on slime from 1.17.30 (on the next tick before 1.19.10), but not from 1.18.10 to 1.18.30', () => {
    const slime = worldOf({}, 0, 'slime')
    const ticks = (version: string) => {
      const physics = Physics(registry(version), slime)
      const p = player([0.5, 0, 0.5], { vel: new Vec3(0.1, 0, 0.1) })
      physics.simulatePlayer(p, slime)
      const first = p.vel.x
      physics.simulatePlayer(p, slime)
      return [first, p.vel.x]
    }
    const none = ticks('1.17.10')
    assert.ok(ticks('1.19.10')[0]! < none[0]!, 'on the tick')
    assert.deepStrictEqual(ticks('1.18.30'), none)
    const lagging = ticks('1.19.0')
    assert.strictEqual(lagging[0], none[0])
    assert.ok(lagging[1]! < none[1]!, 'on the next tick')
    assert.deepStrictEqual(ticks('1.17.30'), lagging)
  })

  it('cubes the friction of the ground speed partly in double from 1.17.30 to 1.19.80', () => {
    const ice = worldOf({}, 0, 'ice')
    const first = (version: string) => {
      const p = player([0.5, 0, 0.5], { control: { forward: true } })
      Physics(registry(version), ice).simulatePlayer(p, ice)
      return p.vel.z
    }
    assert.notStrictEqual(first('1.19.80'), first('1.20.0'))
    assert.strictEqual(first('1.17.30'), first('1.19.80'))
    assert.strictEqual(first('1.17.10'), first('1.20.0'))
  })

  it('rebuilds the box around the position on a restated height', () => {
    const resized = (version: string) => {
      const physics = Physics(registry(version), FLAT)
      const p = player([0.49875033, 0, 0.5], { bedrock: { aabb: new Box(0.19875031, 0, 0.2, 0.79875034, 1.8, 0.8) } })
      physics.setActorFlags(p, { height: 0.6 })
      return p.bedrock!.aabb!.minX
    }
    assert.strictEqual(resized('1.20.30'), f(f(0.49875033) - f(0.3)))
    assert.strictEqual(resized('1.26.20'), f(f(0.49875033) - f(0.3)))
  })

  it('builds the input packet with its eye height', () => {
    const physics = Physics(registry('1.26.20'), FLAT)
    const p = player([0, 64, 0])
    assert.strictEqual((physics.playerAuthInput(p).position as { y: number }).y, f(64 + f(physics.eyeHeight)))
  })

  it('applies the server packets with its eye height and attribute name', () => {
    const physics = Physics(registry('1.26.20'), FLAT)
    const p = player()
    physics.setMovementAttribute(p, { base: 0.1, current: 0.13 })
    assert.strictEqual(p.attributes!['minecraft:movement']!.current, f(0.13))
    physics.handleTeleport(p, { x: 0, y: 64 + physics.eyeHeight, z: 0 })
    assert.strictEqual(p.pos.y, f(f(64 + physics.eyeHeight) - f(physics.eyeHeight)))
    physics.applyCorrection(p, { x: 0, y: 70 + physics.eyeHeight, z: 0 })
    assert.strictEqual(p.pos.y, f(f(70 + physics.eyeHeight) - f(physics.eyeHeight)))
    physics.setActorFlags(p, { sneaking: true })
    physics.applyMotion(p, { x: 0, y: 0.5, z: 0 })
    assert.strictEqual(p.vel.y, 0.5)
    assert.strictEqual(p.bedrock!.sneaking, true)
  })

  it('stands on the block 0.2 under its feet, or on the cell of its eyes when nothing collides there', () => {
    const physics = Physics(registry('1.26.20'), worldOf({ '0,0,0': 'stone', '3,0,0': 'water' }))
    assert.deepStrictEqual(physics.standingOn(player([0.5, 1, 0.5])), { x: 0, y: 0, z: 0 })
    assert.deepStrictEqual(physics.standingOn(player([3.5, 1.01, 0.5])), { x: 3, y: 2, z: 0 })
  })

  describe('sensing the liquids of the coming tick', () => {
    const shallow = worldOf({ '0,0,0': 'water' })
    const physics = Physics(registry('1.26.20'), shallow)

    it('builds a box around the position when none is kept', () => {
      assert.deepStrictEqual(physics.senseLiquids(player(), shallow), { isInWater: true, isInLava: false })
      assert.deepStrictEqual(physics.senseLiquids(player([0.5, 5, 0.5]), shallow), { isInWater: false, isInLava: false })
      assert.deepStrictEqual(physics.senseLiquids(player(undefined, { control: { sneak: true } }), shallow).isInWater, true)
      assert.deepStrictEqual(physics.senseLiquids(player(undefined, { elytraFlying: true, elytraEquipped: true }), shallow).isInWater, true)
    })

    it('uses the kept box, resized to the pose height', () => {
      const p = player()
      physics.simulatePlayer(p, shallow)
      assert.strictEqual(physics.senseLiquids(p, shallow).isInWater, true)
      p.bedrock!.poseHeight = f(1.8)
      assert.strictEqual(physics.senseLiquids(p, shallow).isInWater, true, 'the kept box as it is')
      p.bedrock!.poseHeight = 0.6
      p.bedrock!.swimming = true
      assert.strictEqual(physics.senseLiquids(p, shallow).isInWater, true)
    })
  })

  it('drops a position onto the ground below it', () => {
    const physics = Physics(registry('1.26.20'), FLAT)
    const pos = { x: 0.5, y: 0.5, z: 0.5 }
    physics.adjustPositionHeight(pos)
    assert.strictEqual(pos.y, 0)
    const high = { x: 0.5, y: 5, z: 0.5 }
    physics.adjustPositionHeight(high)
    assert.strictEqual(high.y, 4)
  })
  it('dismounts a rider in its world', () => {
    const physics = Physics(registry('1.26.20'), FLAT)
    const rider = player([0.5, 1, 0.5], { vehicle: { id: 1n, kind: 'boat', pos: new Vec3(0.5, Math.fround(0.375), 0.5), vel: new Vec3(0, 0, 0), yaw: 0, pitch: 0, predicted: true, seat: { x: 0, y: 1, z: 0 } } })
    physics.dismount(rider)
    assert.deepStrictEqual([rider.pos.z, rider.vehicle], [-0.5, undefined])
  })
})
