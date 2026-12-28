import { mt19937FromSeed } from '../../../../lib/bedrock/math/mt19937.ts'
import assert from 'node:assert'
import { Vec3 } from 'vec3'
import { buildPlayerAuthInput } from '../../../../lib/bedrock/network/input-packet.ts'
import { simulatePlayer } from '../../../../lib/bedrock/tick/index.ts'
import { MovementType } from '../../../../lib/bedrock/vehicle/buoyancy.ts'
import { boatBubbleColumns, dismount, moveVehicle, newBoatState, paddle, seatPosition, simulateBoat, vehicleBox, type Vehicle } from '../../../../lib/bedrock/tick/vehicle.ts'
import { Box } from '../../../../lib/bedrock/math/box.ts'
import type { Block, World } from '../../../../lib/bedrock/types.ts'
import { ctx, EMPTY, FLAT, player, worldOf } from '../helpers.ts'

const f = Math.fround

function boat (fields: Partial<Vehicle> = {}): Vehicle {
  return { id: 5n, kind: 'boat', pos: new Vec3(0.5, f(0.375), 0.5), vel: new Vec3(0, 0, 0), yaw: 0, pitch: 0, predicted: true, seat: { x: 0, y: f(1.02001), z: 0 }, onGround: true, ...fields }
}

describe('bedrock tick/vehicle', () => {
  it('builds the box around the position, the floor 0.375 below it', () => {
    const box = vehicleBox(boat())
    assert.deepStrictEqual([box.minY, box.maxY, box.minX, box.maxX], [0, f(0.455), f(0.5 - f(0.7)), f(0.5 + f(0.7))])
    const wide = vehicleBox(boat({ width: 2, height: 1 }))
    assert.deepStrictEqual([wide.minX, wide.maxY], [-0.5, 1])
  })

  it('paddles with a force from the move, or with the rowing buttons, counting its ticks', () => {
    const state = newBoatState()
    state.localTick = 10
    paddle(state, { move: { x: 0, z: 1 }, up: false })
    assert.deepStrictEqual([state.paddles[0].force, state.localTick], [3, 11])
    paddle(state, { move: { x: 0, z: 0 }, up: false, rowing: [true, false] })
    assert.deepStrictEqual([state.paddles[0].force, state.paddles[1].force], [3, 1.5], 'the released paddle halves')
  })

  it('keeps the moved box from tick to tick, its corners float32', () => {
    const v = boat({ vel: new Vec3(0.0667260, 0, 0), onGround: false })
    moveVehicle(ctx(EMPTY), v)
    const kept = v.box!
    assert.strictEqual(kept.minX, f(f(0.5 - f(0.7)) + f(0.0667260)))
    v.vel.set(0.1, 0, 0)
    moveVehicle(ctx(EMPTY), v)
    assert.strictEqual(v.box!.minX, f(kept.minX + 0.1), 'moved from the kept box, not rebuilt from the position')
  })

  it('moves through the blocks, stopping a blocked axis and landing', () => {
    const v = boat({ pos: new Vec3(0.5, f(1.375), 0.5), vel: new Vec3(0.2, -1.5, 0), onGround: false })
    moveVehicle(ctx(FLAT), v)
    assert.deepStrictEqual([v.pos.y, v.vel.y, v.onGround, v.isCollidedVertically], [f(0.375), 0, true, true])
    assert.strictEqual(v.vel.x, 0.2)
    const wall = boat({ vel: new Vec3(1, 0, 0) })
    moveVehicle(ctx(worldOf({ '1,0,0': 'stone' })), wall)
    assert.deepStrictEqual([wall.vel.x, wall.isCollidedHorizontally], [0, true])
  })

  it('drives a boat on the ground: paddles, friction, control, the move and gravity', () => {
    const v = boat()
    const drive = () => simulateBoat(ctx(FLAT), v, { move: { x: 0, z: 1 }, up: false }, () => 0.5)
    for (let i = 0; i < 12; i++) drive()
    assert.ok(v.pos.x > 0.5, 'forward is +x at yaw 0')
    assert.strictEqual(v.pos.y, f(0.375))
    assert.strictEqual(v.vel.y, f(f(-0.04) * f(0.98)), 'gravity after the landing each tick')
  })

  it('floats, resets the out-of-control count; resurfacing counts it, and past 24 the paddles do nothing', () => {
    const water = worldOf({ '0,0,0': 'water', '0,-1,0': 'water', '0,1,0': 'water' })
    const floating = boat({ pos: new Vec3(0.5, 0.9, 0.5), onGround: false, boat: { ...newBoatState(), outOfControlTicks: 7 } })
    simulateBoat(ctx(worldOf({ '0,0,0': 'water' })), floating, { move: { x: 0, z: 0 }, up: false })
    assert.strictEqual(floating.boat!.outOfControlTicks, 0)
    const under = boat({ pos: new Vec3(0.5, 0.5, 0.5), onGround: false, boat: { ...newBoatState(), outOfControlTicks: 24 } })
    simulateBoat(ctx(water), under, { move: { x: 0, z: 1 }, up: false }, () => 0.5)
    assert.strictEqual(under.boat!.outOfControlTicks, 25)
    assert.strictEqual(under.yaw, 0)
    const noGravity = boat({ boat: { ...newBoatState(), buoyancy: { ...newBoatState().buoyancy, applyGravity: false } } })
    simulateBoat(ctx(FLAT), noGravity, { move: { x: 0, z: 0 }, up: false })
    assert.strictEqual(noGravity.vel.y, 0)
    const fresh = boat()
    simulateBoat(ctx(FLAT), fresh, { move: { x: 0, z: 0 }, up: false })
    assert.ok(fresh.boat, 'a boat state is made on the first tick')
    const old = boat({ age: 20 })
    simulateBoat(ctx(FLAT), old, { move: { x: 0, z: 0 }, up: false }, () => 0.5)
    const waved = old.boat!.buoyancy.timer
    assert.deepStrictEqual([old.boat!.localTick - fresh.boat!.localTick, waved > 0.9 && waved < 1.1], [20, true], 'its clocks run from its age')
  })

  it('has the speed of its floating when it is boarded, but not where the vehicles have their tick first', () => {
    const water = worldOf({ '0,0,0': 'water', '0,-1,0': 'water' })
    const heights = [false, true].map(vehiclesFirst => {
      const waiting = boat({ pos: new Vec3(0.5, 0.9, 0.5), onGround: false, age: 20 })
      simulateBoat({ ...ctx(water), vehiclesFirst }, waiting, { move: { x: 0, z: 0 }, up: false }, () => 0.5)
      return waiting.pos.y
    })
    assert.strictEqual(heights[1], f(0.9))
    assert.notStrictEqual(heights[0], heights[1])
  })

  it('reads its buoyancy settings from the entity data as it changes, the wave timer running on', () => {
    const v = boat({ buoyancyData: '{"movement_type":"none"}' })
    simulateBoat(ctx(FLAT), v, { move: { x: 0, z: 0 }, up: false }, () => 0.5)
    assert.strictEqual(v.boat!.buoyancy.movementType, MovementType.None)
    const timer = v.boat!.buoyancy.timer
    simulateBoat(ctx(FLAT), v, { move: { x: 0, z: 0 }, up: false }, () => 0.5)
    assert.ok(v.boat!.buoyancy.timer > timer, 'the same data is not read again')
    v.buoyancyData = '{"movement_type":"bobbing"}'
    const before = v.boat!.buoyancy.timer
    simulateBoat(ctx(FLAT), v, { move: { x: 0, z: 0 }, up: false }, () => 0.5)
    assert.deepStrictEqual([v.boat!.buoyancy.movementType, v.boat!.buoyancy.timer], [MovementType.Bobbing, before + 1])
  })

  it('is pulled down or lifted by a bubble column with water above it', () => {
    const column = (dragDown: boolean): Block => ({ name: 'bubble_column', boundingBox: 'empty', _properties: { drag_down: dragDown } })
    const water: Block = { name: 'water', boundingBox: 'empty' }
    const air: Block = { name: 'air', boundingBox: 'empty' }
    const worldWith = (at0: Block, at1: Block): World => ({ getBlock: (pos) => pos.x === 0 && pos.z === 0 ? (pos.y === 0 ? at0 : pos.y === 1 ? at1 : air) : air })
    const cell = new Box(0.2, 0.2, 0.2, 0.8, 0.8, 0.8)
    const down = boat({ vel: new Vec3(0, f(-0.29), 0) })
    boatBubbleColumns(ctx(worldWith(column(true), water)), down, cell)
    assert.strictEqual(down.vel.y, f(-0.30000001), 'down 0.03, to -0.3 at most')
    const up = boat({ vel: new Vec3(0, 0, 0) })
    boatBubbleColumns(ctx(worldWith(column(false), column(false))), up, cell)
    assert.strictEqual(up.vel.y, f(0.059999999))
    const top = boat({ vel: new Vec3(0, f(0.68), 0) })
    boatBubbleColumns(ctx(worldWith(column(false), water)), top, cell)
    assert.strictEqual(top.vel.y, f(0.69999999), 'up 0.06, to 0.7 at most')
    const surface = boat({ vel: new Vec3(0, 0, 0) })
    boatBubbleColumns(ctx(worldWith(column(false), air)), surface, cell)
    assert.strictEqual(surface.vel.y, 0, 'no push with air above')
  })

  it('seats the rider at the seat turned by the yaw', () => {
    const seat = seatPosition(boat({ seat: { x: 1, y: 1, z: 0 }, yaw: 90 }))
    assert.ok(Math.abs(seat.x - 0.5) < 1e-6 && Math.abs(seat.z - 1.5) < 1e-6)
    assert.strictEqual(seat.y, f(f(0.375) + 1))
  })

  it('seats the rider of a boat that no frame has shown as if it had not turned', () => {
    const seat = seatPosition(boat({ kind: 'chest_boat', seat: { x: 0.2, y: 1, z: 0 }, yaw: -90, undrawn: true }))
    assert.deepStrictEqual([seat.x, seat.z], [f(0.5 + f(0.2)), 0.5])
  })

  describe('riding', () => {
    it('steers a predicted boat and sits in it, neither walking nor colliding', () => {
      const p = player([0.5, 0, 0.5], { vehicle: boat(), control: { forward: true }, bigWaveRoll: () => 0.5, vel: new Vec3(1, 1, 1), isCollidedVertically: true })
      simulatePlayer(ctx(FLAT), p)
      assert.strictEqual(p.vel.x, 1, 'the first tick ridden keeps the velocity the rider had')
      for (let i = 0; i < 11; i++) simulatePlayer(ctx(FLAT), p)
      assert.ok(p.vehicle!.pos.x > 0.5)
      assert.deepStrictEqual([p.vel.x, p.onGround, p.isCollidedVertically], [0, true, true], 'its own ground and collision flags stay')
      assert.strictEqual(p.pos.y, f(f(f(0.375) + f(1.02001)) - f(1.6200100183486938)))
    })

    it('spends the one-tick inputs while riding, so none acts after the dismount', () => {
      const p = player([0.5, 0, 0.5], { vehicle: boat(), bigWaveRoll: () => 0.5, riptideLaunch: 3, spinHits: 1, fireworkUsed: true, itemUseStarted: true })
      simulatePlayer(ctx(FLAT), p)
      assert.deepStrictEqual([p.riptideLaunch, p.spinHits, p.fireworkUsed, p.itemUseStarted], [0, 0, false, false])
    })

    it('draws the big-wave roll from the client random state when no roll is given', () => {
      const state = mt19937FromSeed(5489)
      const p = player([0.5, 0, 0.5], { vehicle: boat(), randomState: state })
      simulatePlayer(ctx(FLAT), p)
      assert.strictEqual(new DataView(state.buffer).getInt32(4 + 624 * 4, true), 1, 'one word drawn')
      const q = player([0.5, 0, 0.5], { vehicle: boat() })
      simulatePlayer(ctx(FLAT), q)
      assert.ok(q.vehicle!.boat!.buoyancy.timer > 0, 'without a state the vehicle tick draws its own')
    })

    it('is slowed by a honey block its box reaches after the move, as any entity', () => {
      const run = (world: typeof FLAT) => {
        // the box ends 0.03 into the honey cell, short of the block's inset shape
        const p = player([0.5, 0, 0.5], { vehicle: boat({ pos: new Vec3(f(0.34), f(0.375), 0.5), vel: new Vec3(0.01, 0, 0) }), bigWaveRoll: () => 0.5 })
        simulatePlayer(ctx(world), p)
        return p.vehicle!.vel.x
      }
      const plain = run(FLAT)
      assert.strictEqual(run(worldOf({ '1,0,0': 'honey_block' })), f(plain * f(0.40000001)))
    })

    it('only sits in a vehicle the server moves', () => {
      const cart = boat({ kind: 'minecart', predicted: false, pos: new Vec3(3, 1, 3) })
      const p = player([0.5, 0, 0.5], { vehicle: cart, control: { forward: true } })
      simulatePlayer(ctx(EMPTY), p)
      assert.deepStrictEqual([p.vehicle!.pos.x, p.pos.x, p.pos.z], [3, 3, 3])
    })

    it('reports the vehicle it predicts: its position, velocity, rotation and id', () => {
      const v = boat({ vel: new Vec3(0.1, -0.04, 0), yaw: 30, pitch: 0 })
      const packet = buildPlayerAuthInput(player([0.5, 0, 0.5], { vehicle: v })) as Record<string, any>
      assert.deepStrictEqual([packet.position, packet.delta, packet.vehicle_rotation, packet.predicted_vehicle], [{ x: 0.5, y: f(0.375), z: 0.5 }, { x: f(0.1), y: f(-0.04), z: 0 }, { x: 0, z: 30 }, 5n])
      assert.ok(packet.input_data.includes('client_predicted_vehicle'))
      assert.ok(!packet.input_data.includes('vertical_collision'))
      const walkedIn = buildPlayerAuthInput(player([0.5, 0, 0.5], { vehicle: boat({ isCollidedHorizontally: true }), isCollidedVertically: true })) as Record<string, any>
      assert.deepStrictEqual([walkedIn.input_data.includes('vertical_collision'), walkedIn.input_data.includes('horizontal_collision')], [true, false], 'the rider’s own, not the vehicle’s')
      const turning = buildPlayerAuthInput(player([0.5, 0, 0.5], { vehicle: boat(), bedrock: { keys: { up: true, left: true } } as any })) as Record<string, any>
      assert.deepStrictEqual([turning.input_data.includes('paddling_left'), turning.input_data.includes('paddling_right')], [true, false], 'the left key paddles left')
      const right = buildPlayerAuthInput(player([0.5, 0, 0.5], { vehicle: boat(), bedrock: { keys: { right: true } } as any })) as Record<string, any>
      assert.ok(right.input_data.includes('paddling_right'))
      const seated = buildPlayerAuthInput(player([0.5, 0, 0.5], { vehicle: { ...v, predicted: false } })) as Record<string, any>
      assert.strictEqual(seated.predicted_vehicle, undefined)
    })
  })
  it('leaves the dismount of a server-auth-only vehicle to the server, and placed nowhere when the server takes the rider off', () => {
    const vehicle = { ...boat(), predicted: false, serverAuthOnlyDismount: true }
    const asked = player([0.5, 1, 0.5], { vehicle, vel: new Vec3(0, 0, 0) })
    dismount(ctx(FLAT), asked)
    assert.strictEqual(asked.vehicle, vehicle, 'the own dismount only asks')
    const taken = player([0.5, 1, 0.5], { vehicle, vel: new Vec3(0.1, 0, 0), bedrock: { aabb: {} } as any })
    dismount(ctx(FLAT), taken, false)
    assert.deepStrictEqual([taken.pos.x, taken.pos.y, taken.pos.z, taken.vel.x, taken.vehicle, taken.bedrock!.aabb], [0.5, 1, 0.5, 0, undefined, undefined])
    // its box was where it sits: it is rebuilt there in the next tick
    const still = player([0.5, 1, 0.5], { vehicle, bedrock: { aabb: {}, anchor: new Vec3(0.5, 1, 0.5) } as any })
    dismount(ctx(FLAT), still, false)
    simulatePlayer(ctx(FLAT), still)
    assert.strictEqual(still.bedrock!.aabb!.minY, still.pos.y)
  })

  it('dismounts beside the seat, at rest, the box rebuilt; not riding, nothing', () => {
    const rider = player([0.5, 1, 0.5], { vehicle: boat(), vel: new Vec3(0.1, 0, 0), bedrock: { aabb: {} } as any })
    dismount(ctx(FLAT), rider)
    assert.deepStrictEqual([rider.pos.x, rider.pos.y, rider.pos.z], [0.5, f(0.001), -0.5])
    assert.deepStrictEqual([rider.vel.x, rider.vehicle, rider.bedrock!.aabb, rider.onGround], [0, undefined, undefined, true], 'standing on the floor found')
    const walker = player([0.5, 0, 0.5])
    dismount(ctx(FLAT), walker)
    assert.strictEqual(walker.pos.z, 0.5)
    const bare = player([0.5, 1, 0.5], { vehicle: boat() })
    dismount(ctx(FLAT), bare)
    assert.strictEqual(bare.pos.y, f(0.001))
    const floating = player([0.5, 1, 0.5], { vehicle: boat(), onGround: false })
    dismount(ctx(EMPTY), floating)
    assert.strictEqual(floating.onGround, false, 'no floor to stand on: the ground flag it had')
    // no spot after riding: the centre of the box it had at the start of its last tick, the eye 0.001 above
    const seated = player([0.5, 1, 0.5], { vehicle: boat(), bedrock: { seatedAt: { x: 2.25, y: 3, z: -1.5 } } as any })
    dismount(ctx(EMPTY), seated)
    const eye = f(1.6200100183486938)
    assert.deepStrictEqual([seated.pos.x, seated.pos.y, seated.pos.z], [f(2.25), f(f(f(f(3 + f(0.9)) + eye) + f(0.001)) - eye), f(-1.5)])
  })

  it('before 1.19.10 goes by the input of the tick before, and leaves the rider where the last tick has put it', () => {
    const goes = (rideLagsInput: boolean): number[] => {
      const p = player([0.5, 1, 0.5], { vehicle: boat(), bigWaveRoll: () => 0.5 }), c = { ...ctx(FLAT), rideLagsInput }
      simulatePlayer(c, p)
      simulatePlayer(c, p)
      p.control!.forward = true
      return [1, 2, 3].map(() => { simulatePlayer(c, p); return p.vehicle!.vel.z })
    }
    const [now, late] = [goes(false), goes(true)]
    assert.ok(now[0] !== 0 && late[0] === 0, 'the key is not read yet')
    assert.strictEqual(late[1], now[0], 'a tick later it goes the same way')
    // the leap of a horse too
    const rider = player([0.5, 1, 0.5], { vehicle: { ...boat({ kind: 'horse', pos: new Vec3(0.5, 0, 0.5) }), movementSpeed: 0.2, jumpStrength: 0.7 } }), c = { ...ctx(FLAT), rideLagsInput: true }
    const rises: boolean[] = []
    for (let i = 0; i < 12; i++) {
      rider.control!.jump = i > 0 && i < 9
      simulatePlayer(c, rider)
      rises.push(rider.vehicle!.vel.y > 0)
    }
    assert.strictEqual(rises.indexOf(true), 10, 'let go in the ninth')
    const seated = player([0.5, 1, 0.5], { vehicle: boat(), bedrock: { seatedAt: { x: 2.25, y: 3, z: -1.5 } } as any })
    dismount({ ...ctx(EMPTY), vehiclesFirst: true }, seated)
    assert.deepStrictEqual([seated.pos.x, seated.pos.z], [0.5, 0.5])
  })

  it('turns a horse by the look of the tick before where the vehicles have their tick first', () => {
    const pitches = (vehiclesFirst: boolean): number[] => {
      const p = player([0.5, 1, 0.5], { vehicle: { ...boat({ kind: 'horse', pos: new Vec3(0.5, 0, 0.5) }), movementSpeed: 0.2 }, bedrockYaw: 0, bedrockPitch: 0 }), c = { ...ctx(FLAT), vehiclesFirst }
      simulatePlayer(c, p)
      p.bedrockPitch = -60
      return [1, 2].map(() => { simulatePlayer(c, p); return p.vehicle!.pitch })
    }
    assert.deepStrictEqual([pitches(false), pitches(true)], [[-30, -30], [0, -30]])
  })

  it('leaves the rider of a chest boat over water where its box was, on the seat turned by the yaw alone', () => {
    const v = boat({ kind: 'chest_boat', pos: new Vec3(0.5, 5, 0.5), vel: new Vec3(0, 0, -0.4), yaw: 270, seat: { x: 0.2, y: f(1.02001), z: 0 }, onGround: false })
    const rider = player([0.5, 6, 0.5], { vehicle: v })
    for (let i = 0; i < 3; i++) simulatePlayer(ctx(EMPTY), rider)
    const { x, z } = v.posPrev!
    assert.ok(Math.abs(rider.pos.x - (v.pos.x + 0.2)) < 1e-6, 'the frames draw it a quarter turn on')
    dismount(ctx(EMPTY), rider)
    assert.ok(Math.abs(rider.pos.x - x) < 1e-6 && Math.abs(rider.pos.z - (z - 0.2)) < 1e-6, `${rider.pos.x} ${rider.pos.z}`)
  })
})
