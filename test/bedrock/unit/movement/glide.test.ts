import assert from 'node:assert'
import { glide, rocketPush } from '../../../../lib/bedrock/movement/glide.ts'
import { directionFromRotation } from '../../../../lib/bedrock/math/rotation.ts'
import { paired } from '../../../../lib/bedrock/math/crt.ts'

const f = Math.fround

describe('bedrock movement/glide', () => {
  it('falls a quarter of gravity with the full lift of a level look', () => {
    const vel = { x: 0, y: 0, z: 0 }
    const look = directionFromRotation(0, 0)
    glide(vel, 0, look, false, false)
    // lift 1: dy = 0 - (0.75 - 1) * -0.08 = -0.02, then a tenth traded forward, then the drags
    assert.ok(vel.y < 0 && vel.y > -0.02, `${vel.y}`)
    assert.ok(vel.z > 0, 'the fall is traded for forward speed')
    assert.ok(Math.abs(vel.x) < 1e-6, 'straight ahead')
  })

  it('is pushed by a firework rocket before the glide on 1.20.80 and after it on 1.19.80', () => {
    // two recorded ticks of pf_elytra_glide
    const look = (yaw: number) => directionFromRotation(14.941741943359375, yaw, paired.table)
    const before = { x: 0.000537554849870503, y: -0.19771839678287506, z: 0.8008435368537903 }
    rocketPush(before, look(-0.0384521484375))
    glide(before, 14.941741943359375, look(-0.0384521484375), false, false, paired.table, true)
    assert.strictEqual(before.z, 1.2378922700881958)
    const after = { x: 0.0007937592454254627, y: -0.1974731683731079, z: 0.7526542544364929 }
    glide(after, 14.941741943359375, look(-0.0604248046875), false, false, paired.table, true)
    rocketPush(after, look(-0.0604248046875))
    assert.ok(Math.abs(after.z - 1.2030141353607178) < 2e-7 && Math.abs(after.y - -0.3175421357154846) < 1e-6, `${after.y} ${after.z}`)
  })

  it('glides the fast-math way before 1.26.20 (two 1.21.132 ticks)', () => {
    const tick = (vel: { x: number, y: number, z: number }, pitch: number, fastMath: boolean) => {
      const out = { ...vel }
      glide(out, pitch, directionFromRotation(pitch, -0.0054931640625, paired.table), false, false, paired.table, fastMath)
      return out
    }
    // the trade's and the steering's division by the horizontal length is a product with its reciprocal
    const first = { x: 0, y: -0.585008978843689, z: 0 }
    assert.deepStrictEqual(tick(first, 14.9967041015625, true), { x: 0.000004857114163314691, y: -0.5411574244499207, z: 0.05063096433877945 })
    assert.strictEqual(tick(first, 14.9967041015625, false).z, 0.05063096806406975, 'the division rounds a step higher')
    // the lift's pull is lift x (0.75 x gravity) - gravity
    const later = { x: 0.00016109674470499158, y: -0.16735215485095978, z: 1.6792857646942139 }
    assert.deepStrictEqual(tick(later, 1.0434417724609375, true), { x: 0.00016108682029880583, y: -0.16526801884174347, z: 1.6791821718215942 })
    assert.strictEqual(tick(later, 1.0434417724609375, false).y, -0.16526800394058228, '(0.75 x lift - 1) x gravity rounds a step apart')
  })

  it('falls straight down, dragged, when looking straight down', () => {
    const vel = { x: 0, y: -0.5, z: 0 }
    glide(vel, 90, { x: 0, y: -1, z: 0 }, false, false)
    // lift is 0 at pitch 90 (cos 90 = 0): dy = -0.5 - (0 - 1) * -0.08 = -0.58, times 0.98
    assert.strictEqual(vel.y, f(f(-0.5 - f(f(f(f(0.75) * 0) + f(-1)) * f(-0.079999998))) * f(0.98000002)))
    assert.deepStrictEqual([vel.x, vel.z], [0, 0])
  })

  it('falls slower with slow falling', () => {
    const normal = { x: 0, y: -0.5, z: 0 }
    const slow = { x: 0, y: -0.5, z: 0 }
    glide(normal, 90, { x: 0, y: -1, z: 0 }, false, false)
    glide(slow, 90, { x: 0, y: -1, z: 0 }, true, false)
    assert.ok(slow.y > normal.y)
  })

  it('dives when pitched up (a negative pitch), costing height for speed', () => {
    const level = { x: 0, y: 0, z: 1 }
    const dive = { x: 0, y: 0, z: 1 }
    glide(level, 0, directionFromRotation(0, 0), false, false)
    glide(dive, -30, directionFromRotation(-30, 0), false, false)
    assert.ok(dive.y > level.y, `${dive.y} vs ${level.y}`)
  })

  it('steers the horizontal speed toward the look direction', () => {
    const vel = { x: 1, y: 0, z: 0 }
    glide(vel, 0, directionFromRotation(0, 0), false, false)
    assert.ok(vel.z > 0.09, 'turns toward +z')
    assert.ok(vel.x < 1)
  })

  it('boosts along the look with a firework', () => {
    const plain = { x: 0, y: 0, z: 0.5 }
    const boosted = { x: 0, y: 0, z: 0.5 }
    const look = directionFromRotation(-20, 0)
    glide(plain, -20, look, false, false)
    glide(boosted, -20, look, false, true)
    assert.ok(boosted.z > plain.z)
    assert.ok(boosted.y > plain.y)
  })
})
