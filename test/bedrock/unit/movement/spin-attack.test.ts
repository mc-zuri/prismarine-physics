import assert from 'node:assert'
import { paired } from '../../../../lib/bedrock/math/crt.ts'
import { bounceOffHits, riptideImpulse, stepSpin, type SpinState } from '../../../../lib/bedrock/movement/spin-attack.ts'

const f = Math.fround
const still = { pitch: 0, yaw: 0, level: 1, onGround: false, bodyInWater: false }

describe('bedrock movement/spin-attack', () => {
  describe('the launch', () => {
    it('launches along the look at (level + 1) * 0.75', () => {
      assert.deepStrictEqual(riptideImpulse(still), { x: -0, y: -0, z: f(1.5) })
      const up = riptideImpulse({ ...still, pitch: -90, level: 3 })
      assert.deepStrictEqual([up.y, Math.abs(up.x), Math.abs(up.z)], [3, 0, 0])
    })

    it('normalises an oblique look through the float32 grouping', () => {
      const oblique = riptideImpulse({ ...still, pitch: -30, yaw: 45 })
      const length = Math.hypot(oblique.x, oblique.y, oblique.z)
      assert.ok(Math.abs(length - 1.5) < 1e-6)
      assert.ok(oblique.x < 0 && oblique.y > 0 && oblique.z > 0)
    })

    it('looks the yaw up by the degrees before 1.26.20 (a 1.21.132 launch)', () => {
      const launch = { pitch: -29.998184204101562, yaw: -0.0164794921875, level: 3, onGround: false, bodyInWater: false, table: paired.table }
      const byDegrees = riptideImpulse({ ...launch, yawByDegrees: true })
      // the recorded velocity after the launch's water drag (0.8): x 0.00039805565, z 2.07847095
      assert.deepStrictEqual([f(byDegrees.x * f(0.8)), f(byDegrees.z * f(0.8))], [0.00039805565029382706, 2.0784709453582764])
      assert.notStrictEqual(riptideImpulse(launch).x, byDegrees.x, 'the radians index the sine a step further')
    })

    it('adds the cosine\'s quarter turn before the truncation and normalises by the reciprocal length before 1.26.20 (a steep 1.21.132 launch)', () => {
      const launch = { pitch: -80.0553207397461, yaw: -0.0164794921875, level: 3, onGround: false, bodyInWater: false, table: paired.table, yawByDegrees: true }
      const impulse = riptideImpulse(launch)
      // the recorded velocity after the water drag: x 0.000079362413, z 0.41439542 (the cosine three steps from the
      // quarter turn, not two); the rise one float32 step over the division's
      assert.deepStrictEqual([f(impulse.x * f(0.80000001)), f(impulse.z * f(0.80000001))], [0.00007936241308925673, 0.41439542174339294])
      assert.strictEqual(impulse.y, 2.954942226409912)
    })

    it('scales the look by the speed over its length before 1.21.0, the pitch by the degrees before 1.18.0', () => {
      const launch = { level: 3, onGround: false, bodyInWater: false, table: paired.table, yawByDegrees: true, scalesOnce: true }
      const after = (v: { x: number, y: number, z: number }, fell: number) => [f(v.x * f(0.8)), f(f(f(fell + v.y) * f(0.8)) - f(0.005)), f(v.z * f(0.8))]
      // the recorded velocities after the launch tick: 1.18.30.4 and 1.17.40.6 pf_riptide
      assert.deepStrictEqual(after(riptideImpulse({ ...launch, pitch: -30.009170532226562, yaw: -0.06591796875 }), -0.024881944060325623), [0.0021916895639151335, 1.17547607421875, 2.0782394409179688])
      assert.deepStrictEqual(after(riptideImpulse({ ...launch, pitch: -30.0091552734375, yaw: -0.06591796875, pitchByDegrees: true }), -0.024881944060325623), [0.002191810868680477, 1.175276756286621, 2.078354597091675])
    })

    it('lifts a launch from the ground by 0.08, or rescales it in water with the head out', () => {
      assert.strictEqual(riptideImpulse({ ...still, onGround: true }).y, f(-0 + f(0.079999998)))
      const up = riptideImpulse({ ...still, pitch: -90, onGround: true, bodyInWater: true })
      assert.strictEqual(up.y, f(f(f(1.5) / f(0.80000001)) * f(0.98000002)))
      assert.strictEqual(riptideImpulse({ ...still, bodyInWater: true }).y, -0, 'in the air, nothing')
    })
  })

  describe('the spin', () => {
    const spin = (spinTicks: number): SpinState => ({ spinning: true, spinTicks })
    const quiet = { hits: 0, horizontalCollision: false, onGround: false }

    it('holds the counter at zero while not spinning', () => {
      const state = { spinning: false, spinTicks: 7 }
      assert.strictEqual(stepSpin(state, quiet), false)
      assert.deepStrictEqual(state, { spinning: false, spinTicks: 0 })
    })

    it('counts 19 ticks in the air, then ends', () => {
      const state = spin(0)
      let ticks = 0
      while (!stepSpin(state, quiet)) ticks++
      assert.deepStrictEqual([ticks, state], [19, { spinning: false, spinTicks: 0 }])
    })

    it('ends on the ground from its sixth tick', () => {
      assert.strictEqual(stepSpin(spin(4), { ...quiet, onGround: true }), false)
      const state = spin(5)
      assert.strictEqual(stepSpin(state, { ...quiet, onGround: true }), true)
      assert.strictEqual(state.spinning, false)
    })

    it('ends on a hit or a wall, the counter restarting', () => {
      for (const facts of [{ ...quiet, hits: 2 }, { ...quiet, horizontalCollision: true }]) {
        const state = spin(3)
        assert.strictEqual(stepSpin(state, facts), true)
        assert.deepStrictEqual(state, { spinning: false, spinTicks: 1 })
      }
    })

    it('bounces the velocity back by -0.2 per hit, one hit at a time', () => {
      const vel = { x: 1, y: f(0.3), z: -2 }
      bounceOffHits(vel, 2)
      assert.deepStrictEqual(vel, { x: f(f(-0.2) * f(-0.2)), y: f(f(f(0.3) * f(-0.2)) * f(-0.2)), z: f(f(-2 * f(-0.2)) * f(-0.2)) })
      const none = { x: 1, y: 1, z: 1 }
      bounceOffHits(none, 0)
      assert.deepStrictEqual(none, { x: 1, y: 1, z: 1 })
    })
  })
})
