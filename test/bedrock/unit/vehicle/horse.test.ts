import assert from 'node:assert'
import { Vec3 } from 'vec3'
import { buildPlayerAuthInput } from '../../../../lib/bedrock/network/input-packet.ts'
import { simulatePlayer } from '../../../../lib/bedrock/tick/index.ts'
import { dismount, seatPosition, type Vehicle } from '../../../../lib/bedrock/tick/vehicle.ts'
import { groundSpeed, horseBox, isHorse, jumpPendingScale, newHorseState, riderJumpCharge, riderSeat, steer } from '../../../../lib/bedrock/vehicle/horse.ts'
import type { BedrockState, Player } from '../../../../lib/bedrock/types.ts'
import { ctx, FLAT, player, worldOf } from '../helpers.ts'

const f = Math.fround
// a horse's attributes and seat as a 1.26.20 server sends them (java_vehicles v_horse_*)
const SPEED = f(0.27457302808761597)
const STRENGTH = f(0.998311042785645)

function horse (fields: Partial<Vehicle> = {}): Vehicle {
  return { id: 7n, kind: 'horse', pos: new Vec3(0.5, 0, 0.5), vel: new Vec3(0, 0, 0), yaw: -90, pitch: 0, predicted: true, seat: { x: 0, y: f(2.32001), z: f(-0.2) }, onGround: true, width: f(1.4), height: f(1.6), movementSpeed: SPEED, jumpStrength: STRENGTH, canPowerJump: true, ...fields }
}

function rider (vehicle: Vehicle, fields: Partial<Player> = {}): Player {
  return player([0.5, 0, 0.5], { vehicle, bedrockYaw: -90, bedrockPitch: f(29.999526977539062), isCollidedVertically: true, ...fields })
}

describe('bedrock vehicle/horse', () => {
  it('knows the horse family', () => {
    assert.deepStrictEqual(['horse', 'donkey', 'mule', 'skeleton_horse', 'zombie_horse', 'boat', 'camel'].map(isHorse), [true, true, true, true, true, false, false])
  })

  it('charges the rider’s jump from the tick after it is pressed, and lets it go as an amount', () => {
    const st: BedrockState = {}
    const scales: number[] = []
    st.wasJumping = false
    assert.strictEqual(riderJumpCharge(st, true), -1, 'the press itself charges nothing')
    st.wasJumping = true
    for (let i = 0; i < 11; i++) {
      riderJumpCharge(st, true)
      scales.push(st.jumpRidingScale!)
    }
    assert.deepStrictEqual(scales.slice(0, 9), [1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => f(n * f(0.1))))
    assert.deepStrictEqual(scales.slice(9), [1, f(f(f(1) * f(0.1)) + f(0.8))], 'tops 1.0 on the tenth, then eases back')
    assert.strictEqual(riderJumpCharge(st, false), 90)
    assert.strictEqual(st.jumpRidingTicks, -10)
    st.wasJumping = false
    for (let i = 0; i < 9; i++) riderJumpCharge(st, false)
    assert.strictEqual(st.jumpRidingScale, scales[10], 'kept while the counter climbs back')
    riderJumpCharge(st, false)
    assert.deepStrictEqual([st.jumpRidingTicks, st.jumpRidingScale], [0, 0], 'dropped as it reaches 0')
  })

  it('turns a jump amount into the leap it sets off', () => {
    assert.deepStrictEqual([jumpPendingScale(90), jumpPendingScale(89), jumpPendingScale(0), jumpPendingScale(-90)], [1, f(f(f(89 * f(0.4)) / 90) + f(0.4)), f(0.4), f(0.4)])
  })

  it('turns toward the rider’s yaw (0.35 of a small turn, 0.126 of a wide one) and halves its pitch', () => {
    const v = horse({ yaw: 0 })
    steer(v, -0.0055084228515625, f(29.999526977539062))
    assert.deepStrictEqual([v.yaw, v.pitch], [-0.001922607421875, 14.999755859375], 'wrapped through +180 and back, as the client')
    const wide = horse({ yaw: 0 })
    steer(wide, 90, 0)
    assert.ok(Math.abs(wide.yaw - 90 * 0.18 * 0.7) < 1e-4)
  })

  it('walks by its movement speed on the ground, keeping 0.546 of the velocity', () => {
    const v = horse()
    const p = rider(v, { control: { forward: true } })
    simulatePlayer(ctx(FLAT), p)
    assert.ok(Math.abs(v.pos.x - (0.5 + SPEED)) < 1e-6)
    assert.deepStrictEqual([v.vel.x, v.vel.y], [0.1499168872833252, -0.07840000092983246], 'the recorded first tick')
    assert.strictEqual(v.yaw, -90)
    assert.ok(Math.abs(p.pos.x - (v.pos.x - 0.2)) < 1e-6, 'the rider in its seat, behind the centre')
    assert.strictEqual(p.pos.y, f(f(2.32001) - f(1.6200100183486938)))
    assert.strictEqual(groundSpeed(worldOf({ '0,-1,0': 'ice' }), new Vec3(0.5, 0, 0.5), horseBox(v), SPEED) < SPEED, true, 'ice slows the push')
  })

  it('strafes at half speed and backs up at a quarter', () => {
    const left = horse()
    simulatePlayer(ctx(FLAT), rider(left, { control: { left: true } }))
    const back = horse()
    simulatePlayer(ctx(FLAT), rider(back, { control: { back: true } }))
    assert.ok(Math.abs(Math.abs(left.vel.z) - 0.5 * SPEED * 0.546) < 1e-6)
    assert.ok(Math.abs(-back.vel.x - 0.25 * SPEED * 0.546) < 1e-6)
  })

  it('leaps with the whole jump strength after a full charge, rears, and lands', () => {
    const v = horse()
    const p = rider(v)
    p.control = { jump: true }
    for (let i = 0; i < 12; i++) simulatePlayer(ctx(FLAT), p)
    assert.strictEqual(v.pos.y, 0, 'charging on the ground')
    p.control = {}
    simulatePlayer(ctx(FLAT), p)
    assert.deepStrictEqual([v.pos.y, v.vel.y], [STRENGTH, f(f(STRENGTH - f(0.08)) * f(0.98))])
    assert.deepStrictEqual([v.horse!.standing, v.horse!.jumpPendingScale], [true, 0])
    for (let i = 0; i < 30 && !v.onGround; i++) simulatePlayer(ctx(FLAT), p)
    assert.deepStrictEqual([v.pos.y, v.onGround, v.horse!.standing], [0, true, false])
  })

  it('before 1.20.60 rears on after it has landed, and its rider gets off from where that has moved it', () => {
    const c = { ...ctx(FLAT), seatRears: true }, v = horse(), p = rider(v)
    p.control = { jump: true }
    for (let i = 0; i < 12; i++) simulatePlayer(c, p)
    p.control = {}
    for (let i = 0; i < 40; i++) simulatePlayer(c, p)
    assert.deepStrictEqual([v.pos.y, v.onGround, v.horse!.standing], [0, true, true])
    const lands = (seatRears: boolean): number => {
      const off = rider(horse({ horse: { ...newHorseState(), standAnimO: 1 } }))
      dismount({ ...ctx(FLAT), seatRears }, off)
      return Math.hypot(off.pos.x - 0.5, off.pos.z - 0.5)
    }
    assert.notStrictEqual(lands(true), lands(false))
  })

  it('steps up a block when ridden', () => {
    const v = horse({ vel: new Vec3(0.3, 0, 0) })
    for (let i = 0; i < 6; i++) simulatePlayer(ctx(worldOf({ '2,0,0': 'stone', '2,0,1': 'stone', '2,0,-1': 'stone' })), rider(v, { control: { forward: true } }))
    assert.strictEqual(v.pos.y, 1)
  })

  it('seats the rider of a rearing horse back and up from its centre', () => {
    const v = horse({ yaw: 0, horse: { ...newHorseState(), standAnimO: 1 } })
    const seat = riderSeat(v, seatPosition(v))
    assert.deepStrictEqual([seat.x, seat.y, seat.z], [0.5, f(f(2.32001) + f(0.15)), f(0.5 - f(0.7))])
    // one step of the wire's angles: an index of -1 into the sine table
    const turned = horse({ yaw: 0, renderYaw: -0.0054931640625, horse: { ...newHorseState(), standAnimO: 1 } })
    turned.pos.x = -20.49759292602539
    assert.strictEqual(riderSeat(turned, seatPosition(turned)).x, -20.49765968322754)
    const undrawn = horse({ yaw: 90, undrawn: true, horse: { ...newHorseState(), standAnimO: 1 } })
    assert.strictEqual(riderSeat(undrawn, seatPosition(undrawn)).z, f(0.5 - f(0.7)))
    const calm = horse({ yaw: 0 })
    assert.deepStrictEqual(riderSeat(calm, seatPosition(calm)), seatPosition(calm))
  })

  it('reports the horse it predicts, its rotation the horse’s, with no paddles', () => {
    const v = horse({ pitch: 14.999755859375 })
    const packet = buildPlayerAuthInput(rider(v, { bedrock: { keys: { left: true, right: true } } as any })) as Record<string, any>
    assert.deepStrictEqual([packet.position, packet.vehicle_rotation, packet.predicted_vehicle], [{ x: 0.5, y: 0, z: 0.5 }, { x: 14.999755859375, z: -90 }, 7n])
    assert.deepStrictEqual([packet.input_data.includes('paddling_left'), packet.input_data.includes('paddling_right')], [false, false])
  })
})
