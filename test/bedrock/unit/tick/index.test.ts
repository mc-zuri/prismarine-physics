import assert from 'node:assert'
import type { Ctx } from '../../../../lib/bedrock/types.ts'
import { Vec3 } from 'vec3'
import { buildPlayerAuthInput } from '../../../../lib/bedrock/network/input-packet.ts'
import { simulatePlayer } from '../../../../lib/bedrock/tick/index.ts'
import type { Player, Simulated } from '../../../../lib/bedrock/types.ts'
import { ctx, FLAT, player, worldOf } from '../helpers.ts'

const f = Math.fround

describe('bedrock tick/index (the tick sequence)', () => {
  it('walks forward on flat ground and keeps the ground flag', () => {
    const p = player(undefined, { control: { forward: true } })
    simulatePlayer(ctx(FLAT), p)
    assert.ok(p.vel.z > 0 && p.pos.z > 0.5)
    assert.strictEqual(p.pos.y, 0)
    assert.strictEqual(p.onGround, true)
    assert.ok(p.bedrock!.pendingSlowdowns)
    assert.strictEqual(p.bedrock!.wasRunning, true)
  })

  it('falls from the air with gravity', () => {
    const p = player([0.5, 10, 0.5], { onGround: false })
    simulatePlayer(ctx(FLAT), p)
    assert.strictEqual(p.vel.y, f(f(-f(0.08)) * f(0.98)))
    assert.strictEqual(p.onGround, false)
  })

  it('pushes a player the server asks to push out of the blocks its move ended in, and no other', () => {
    const inStone = worldOf({ '0,0,0': 'stone' })
    const asked = player([0.7, 0, 0.5], { bedrock: { depenetrationBits: 16, pushTowardsClosestSpace: true } })
    simulatePlayer(ctx(inStone), asked)
    assert.deepStrictEqual([asked.vel.x, asked.vel.z], [f(0.1), 0])
    const unasked = player([0.7, 0, 0.5], { bedrock: { depenetrationBits: 16 } })
    simulatePlayer(ctx(inStone), unasked)
    assert.deepStrictEqual([unasked.vel.x, unasked.vel.z], [0, 0])
  })

  it('holds an immobile player still, dropping its jump', () => {
    const p = player(undefined, { immobile: true, vel: new Vec3(0.3, 0.3, 0.3), jumpQueued: true, control: { jump: true } })
    simulatePlayer(ctx(FLAT), p)
    assert.deepStrictEqual([p.vel.x, p.vel.y, p.vel.z, p.jumpQueued], [0, 0, 0, false])
    assert.strictEqual((p as Simulated).bedrock.jumpingFlag, false)
    assert.deepStrictEqual([p.pos.x, p.pos.y, p.pos.z], [0.5, 0, 0.5])
  })

  it('ends a teleport tick after the jump, still pushed by bubble columns', () => {
    const p = player(undefined, { control: { forward: true, jump: true }, jumpQueued: true, bedrock: { teleported: true } })
    simulatePlayer(ctx(FLAT), p)
    assert.strictEqual(p.vel.y, f(0.42), 'the jump runs')
    assert.strictEqual(p.vel.z, 0, 'no travel')
    assert.deepStrictEqual([p.pos.y, p.jumpQueued], [0, false], 'no move')
    assert.ok(p.bedrock!.actions!.has('handledTeleport'))
  })

  it('moves a no-clip player through blocks, without landing', () => {
    const p = player([0.5, 0.2, 0.5], { noClip: true, onGround: false, vel: new Vec3(0, -0.5, 0) })
    simulatePlayer(ctx(FLAT), p)
    assert.ok(p.pos.y < 0, 'through the floor')
    assert.deepStrictEqual([p.onGround, p.isCollidedVertically], [false, false])
  })

  it('leaves a spectator untouched by the blocks it is in', () => {
    const honey = worldOf({ '0,0,0': 'honey_block', '0,1,0': 'honey_block' }, null)
    const spectator = player([0.5, 0.5, 0.5], { gameMode: 'spectator', noClip: true, onGround: false, vel: new Vec3(0, -0.5, 0) })
    simulatePlayer(ctx(honey), spectator)
    assert.ok(spectator.vel.y < f(-0.12), 'no honey slide')
    assert.strictEqual(spectator.bedrock!.pendingSlowdowns!.size, 0)
    const web = player([0.5, 0, 0.5], { gameMode: 'spectator', bedrock: { teleported: true } })
    simulatePlayer(ctx(worldOf({ '0,0,0': 'cobweb' })), web)
    const walker = player([0.5, 0.5, 0.5], { onGround: false, vel: new Vec3(0, -0.5, 0) })
    simulatePlayer(ctx(honey), walker)
    assert.strictEqual(walker.vel.y > spectator.vel.y, true)
  })

  it('moves an immobile player on its teleport tick like any teleport', () => {
    const p = player(undefined, { immobile: true, control: { jump: true }, bedrock: { teleported: true } })
    simulatePlayer(ctx(FLAT), p)
    assert.strictEqual(p.vel.y, f(0.42))
  })

  it('glides with the glide flag, and drops the firework off the glide', () => {
    const glider = player([0.5, 20, 0.5], { onGround: false, elytraFlying: true, elytraEquipped: true, vel: new Vec3(0, 0, 0.5), fireworkRocketDuration: 3 })
    simulatePlayer(ctx(worldOf({}, null)), glider)
    assert.strictEqual(glider.fireworkRocketDuration, 1)
    assert.ok(glider.vel.z > 0.4)
    const walker = player(undefined, { fireworkRocketDuration: 3 })
    simulatePlayer(ctx(FLAT), walker)
    assert.strictEqual(walker.fireworkRocketDuration, 0)
  })

  it('boosts a glide from the tick a firework is used, and only gliding', () => {
    const glider = player([0.5, 20, 0.5], { onGround: false, elytraFlying: true, elytraEquipped: true, vel: new Vec3(0, 0, 0.5), fireworkUsed: true })
    simulatePlayer(ctx(worldOf({}, null)), glider)
    assert.deepStrictEqual([glider.fireworkRocketDuration, glider.fireworkUsed], [18, false])
    const walker = player(undefined, { fireworkUsed: true })
    simulatePlayer(ctx(FLAT), walker)
    assert.deepStrictEqual([walker.fireworkRocketDuration, walker.fireworkUsed], [0, false])
  })

  it('flies with the fly controls and without the jump', () => {
    const p = player(undefined, { flying: true, control: { jump: true } })
    simulatePlayer(ctx(FLAT), p)
    assert.ok(p.vel.y > 0)
    assert.ok(!p.bedrock!.actions!.has('startJumping'))
  })

  it('climbs a ladder pushed against', () => {
    const p = player([0.5, 0, 0.5], { control: { forward: true } })
    const world = worldOf({ '0,0,0': 'ladder', '0,1,0': 'ladder', '0,0,1': 'stone', '0,1,1': 'stone' })
    for (let i = 0; i < 5; i++) simulatePlayer(ctx(world), p)
    assert.ok(p.pos.y > 0.3, `${p.pos.y}`)
  })

  describe('auto jump (the client option)', () => {
    // walking +z toward a block one cell ahead, at `z` with `vz` of velocity
    const walker = (z: number, vz: number, fields = {}) => player([0.5, 0, z], { autoJump: true, vel: new Vec3(0, 0, vz), control: { forward: true }, ...fields })
    const jumped = (p: Player) => !!p.bedrock!.actions!.has('startJumping')
    // (from 1.21.0 the move asks for the jump, and the next tick takes it)
    const asked = (p: Player) => !!p.bedrock!.autoJumpNext

    it('asks after the move for a jump onto a block rising more than 0.5 and at most 1.2, and takes it the next tick as the jump key', () => {
      const world = worldOf({ '0,0,1': 'top_slab' })
      const p = walker(0.5, 0.25)
      simulatePlayer(ctx(world), p)
      assert.deepStrictEqual([asked(p), jumped(p)], [true, false])
      simulatePlayer(ctx(world), p)
      assert.ok(jumped(p))
      assert.ok(p.bedrock!.input!.jumping)
      const off = walker(0.5, 0.25, { autoJump: false })
      simulatePlayer(ctx(world), off)
      assert.ok(!asked(off))
      const low = walker(0.5, 0.25)
      simulatePlayer(ctx(worldOf({ '0,0,1': 'bottom_slab' })), low)
      assert.ok(!asked(low), 'half a block is stepped onto')
    })

    it('jumps in the tick onto a block reaching to the top of the feet\'s cell before 1.21.0', () => {
      const p = walker(0.5, 0.25)
      simulatePlayer(ctx(worldOf({ '0,0,1': 'top_slab' }), { rules: { autoJumpAnyStep: true } }), p)
      assert.ok(jumped(p))
      assert.ok(p.bedrock!.input!.jumping)
    })

    it('leaves the ground without rising onto a block a step climbs before 1.17.0, reporting the start', () => {
      const rules = { autoJumpAnyStep: true, stepSlides: true }
      const p = walker(0.5, 0.25)
      simulatePlayer(ctx(worldOf({ '0,0,1': 'bottom_slab' }), { rules }), p)
      assert.ok(jumped(p))
      assert.ok(p.bedrock!.input!.jumping)
      assert.deepStrictEqual([p.vel.y < 0.1, p.onGround], [true, false], 'no rise, off the ground')
      const block = walker(0.5, 0.25)
      simulatePlayer(ctx(worldOf({ '0,0,1': 'stone' }), { rules }), block)
      assert.ok(jumped(block))
      assert.ok(block.vel.y > 0.3, 'a full block is jumped')
    })

    it('climbs a lower step by stepping, from 1.21.0; before, jumps onto any block above the feet', () => {
      const modern = walker(0.5, 0.25)
      simulatePlayer(ctx(worldOf({ '0,0,1': 'bottom_slab' })), modern)
      assert.ok(!jumped(modern))
      const older = walker(0.5, 0.25)
      simulatePlayer(ctx(worldOf({ '0,0,1': 'bottom_slab' }), { rules: { autoJumpAnyStep: true } }), older)
      assert.ok(jumped(older))
    })

    it('looks ahead seven times its speed, or by its velocity when that is further', () => {
      const near = walker(0.5, 0.005)
      simulatePlayer(ctx(worldOf({ '0,0,1': 'top_slab' })), near)
      assert.ok(asked(near), 'barely moving, by its input')
      const far = walker(0.5, 0.25)
      simulatePlayer(ctx(worldOf({ '0,0,2': 'top_slab' })), far)
      assert.ok(!asked(far), 'a block beyond the reach')
      // (a slow walker: seven times its speed falls short of where its velocity takes it)
      const slow = { attributes: { 'minecraft:movement': { base: 0.01, current: 0.01 } } }
      const byVelocity = walker(0.5, 1, slow)
      simulatePlayer(ctx(worldOf({ '0,0,2': 'top_slab' })), byVelocity)
      assert.ok(asked(byVelocity), 'its velocity reaches further')
      const beyond = walker(0.5, 1, slow)
      simulatePlayer(ctx(worldOf({ '0,0,3': 'top_slab' })), beyond)
      assert.ok(!asked(beyond), 'a block beyond the velocity')
    })

    it('looks ahead by the velocity before 1.21.0, from 0.01 a tick, or touching a block it is pressed against', () => {
      const rules = { rules: { autoJumpAnyStep: true } }
      const slow = walker(0.5, 0.005)
      simulatePlayer(ctx(worldOf({ '0,0,1': 'top_slab' }), rules), slow)
      assert.ok(!jumped(slow))
      const short = walker(0.5, 0.1)
      simulatePlayer(ctx(worldOf({ '0,0,1': 'top_slab' }), rules), short)
      assert.ok(!jumped(short), 'the velocity does not reach the block')
      const pressed = walker(0.7, 0, { isCollidedHorizontally: true })
      simulatePlayer(ctx(worldOf({ '0,0,1': 'top_slab' }), rules), pressed)
      assert.ok(jumped(pressed))
    })

    it('does not jump before 1.21.0 at a block that it is stuck in', () => {
      const p = player([0.5, 0, 0.9], { autoJump: true, vel: new Vec3(0, 0, -0.1), isCollidedHorizontally: false })
      simulatePlayer(ctx(worldOf({ '0,0,1': 'stone' }), { rules: { autoJumpAnyStep: true } }), p)
      assert.ok(!jumped(p))
    })

    it('does not ask with a block above the one ahead, at a block too high, off the ground or sneaking', () => {
      const roofed = walker(0.5, 0.25)
      simulatePlayer(ctx(worldOf({ '0,0,1': 'top_slab', '0,2,1': 'stone' })), roofed)
      assert.ok(!asked(roofed))
      const fence = walker(0.5, 0.25)
      simulatePlayer(ctx(worldOf({ '0,0,1': 'fence' })), fence)
      assert.ok(!asked(fence))
      const falling = walker(0.5, 0.25, { onGround: false })
      simulatePlayer(ctx(worldOf({ '0,0,1': 'top_slab' })), falling)
      assert.ok(!asked(falling))
      const sneaking = walker(0.5, 0.25, { control: { forward: true, sneak: true } })
      simulatePlayer(ctx(worldOf({ '0,0,1': 'top_slab' })), sneaking)
      assert.ok(!asked(sneaking))
    })

    it('does not jump before 1.21.0 without room above the block, at a block beyond reach, off the ground or in water', () => {
      const rules = { rules: { autoJumpAnyStep: true } }
      const roofed = walker(0.5, 0.25)
      simulatePlayer(ctx(worldOf({ '0,0,1': 'top_slab', '0,2,1': 'stone' }), rules), roofed)
      assert.ok(!jumped(roofed))
      const fence = walker(0.5, 0.25)
      simulatePlayer(ctx(worldOf({ '0,0,1': 'fence' }), rules), fence)
      assert.ok(!jumped(fence))
      const falling = walker(0.5, 0.25, { onGround: false })
      simulatePlayer(ctx(worldOf({ '0,0,1': 'top_slab' }), rules), falling)
      assert.ok(!jumped(falling))
      const wet = walker(0.5, 0.25)
      simulatePlayer(ctx(worldOf({ '0,0,0': 'water', '0,1,0': 'water', '0,0,1': 'top_slab' }), rules), wet)
      assert.ok(!jumped(wet))
    })

    it('does not ask standing still, and passes the blocks beside the way and the ground under it', () => {
      const still = player(undefined, { autoJump: true })
      simulatePlayer(ctx(worldOf({ '0,0,1': 'top_slab' })), still)
      assert.ok(!asked(still))
      const beside = walker(0.5, 0.25)
      simulatePlayer(ctx(worldOf({ '2,0,1': 'top_slab', '0,0,1': 'top_slab', '2,1,1': 'stone' })), beside)
      assert.ok(asked(beside), 'the blocks beside the box and its jump are not in the way')
    })

    it('swims up in lava too, flagged with the jump key held too, but not swimming or without a move', () => {
      const rules = { rules: { autoJumpInLiquid: true } }
      const lava = worldOf({ '0,0,0': 'lava', '0,1,0': 'lava' })
      const flagged = (fields: Record<string, unknown>, world = lava) => {
        const p = player([0.5, 0.2, 0.5], { autoJump: true, onGround: false, control: { forward: true }, ...fields })
        simulatePlayer(ctx(world, rules), p)
        simulatePlayer(ctx(world, rules), p)
        return p.bedrock!.actions!.has('autoJumpingInWater')
      }
      assert.ok(flagged({}))
      assert.ok(!flagged({ control: {} }))
      assert.ok(flagged({ control: { forward: true, jump: true } }))
      assert.ok(!flagged({ bedrock: { swimming: true } }, worldOf({ '0,0,0': 'water', '0,1,0': 'water' })))
    })

    it('swims a moving player up in water before 1.19.80, flagging auto_jumping_in_water', () => {
      const pool = worldOf({ '0,0,0': 'water', '0,1,0': 'water' })
      const older = player([0.5, 0.2, 0.5], { autoJump: true, onGround: false, control: { forward: true } })
      const later = player([0.5, 0.2, 0.5], { autoJump: true, onGround: false, control: { forward: true } })
      simulatePlayer(ctx(pool), older)
      simulatePlayer(ctx(pool), later)
      simulatePlayer(ctx(pool, { rules: { autoJumpInLiquid: true } }), older)
      simulatePlayer(ctx(pool), later)
      assert.ok(older.bedrock!.actions!.has('autoJumpingInWater'))
      assert.ok(!later.bedrock!.actions!.has('autoJumpingInWater'))
      assert.ok(older.vel.y > later.vel.y)
    })
  })

  describe('a step\'s reported height', () => {
    // walking into a bottom slab one cell ahead: the move steps up 0.5
    const stepper = () => player([0.5, 0, 0.65], { vel: new Vec3(0, 0, 0.2), control: { forward: true } })

    it('reports the height the tick started from on the step\'s tick, from 1.17.0 to 1.20.70', () => {
      const p = stepper()
      simulatePlayer(ctx(worldOf({ '0,0,1': 'bottom_slab' }), { rules: { stepReportLags: true } }), p)
      assert.strictEqual(p.pos.y, 0.5)
      assert.strictEqual(p.bedrock!.reportedY, 0)
      const now = stepper()
      simulatePlayer(ctx(worldOf({ '0,0,1': 'bottom_slab' })), now)
      assert.strictEqual(now.bedrock!.reportedY, undefined)
    })

    it('slides up to the step before 1.17.0: the height before it, then 0.4 of what is left a tick, without end', () => {
      const p = stepper()
      const c = ctx(worldOf({ '0,0,1': 'bottom_slab', '0,0,2': 'bottom_slab' }), { rules: { stepSlides: true } })
      const eye = 1.6200100183486938
      const reported = () => (buildPlayerAuthInput(p, eye).position as { y: number }).y
      simulatePlayer(c, p)
      assert.deepStrictEqual([p.pos.y, p.bedrock!.stepSlide, p.bedrock!.reportedY], [0.5, 0.5, undefined])
      assert.strictEqual(reported(), f(f(f(0.5) + f(eye)) - 0.5), 'the eyes, less the slide')
      simulatePlayer(c, p)
      assert.strictEqual(p.bedrock!.stepSlide, f(f(0.5) * f(0.4)))
      for (let i = 0; i < 30; i++) simulatePlayer(c, p)
      assert.ok(p.bedrock!.stepSlide! > 0 && p.bedrock!.stepSlide! < 1e-12, 'it slides on, too little to show')
      assert.strictEqual(reported(), f(f(p.pos.y) + f(eye)))
    })
  })

  describe('the sprint of older clients', () => {
    const air = (fields = {}) => player([0.5, 10, 0.5], { onGround: false, control: { forward: true, sprint: true }, ...fields })

    it('accelerates a sprint started in the air from the next tick before 1.20.60, at 0.026', () => {
      const older = air()
      simulatePlayer(ctx(FLAT, { rules: { airSprintLags: true, airSprintAcceleration: f(0.026) } }), older)
      const now = air()
      simulatePlayer(ctx(FLAT), now)
      assert.ok(older.vel.z < now.vel.z, 'the walking acceleration on the start tick')
      const next = air()
      const c = ctx(FLAT, { rules: { airSprintLags: true, airSprintAcceleration: f(0.026) } })
      simulatePlayer(c, next)
      const before = next.vel.z
      simulatePlayer(c, next)
      assert.ok(next.vel.z > before)
    })

    it('speeds a sprint started on the ground from the next tick, 1.20.60 to 1.20.80', () => {
      const older = player(undefined, { control: { forward: true, sprint: true } })
      simulatePlayer(ctx(FLAT, { rules: { sprintLags: true } }), older)
      const now = player(undefined, { control: { forward: true, sprint: true } })
      simulatePlayer(ctx(FLAT), now)
      assert.ok(older.vel.z < now.vel.z)
      const air = (rules = {}) => {
        const p = player([0.5, 10, 0.5], { onGround: false, control: { forward: true, sprint: true } })
        simulatePlayer(ctx(FLAT, { rules }), p)
        return p.vel.z
      }
      assert.strictEqual(air({ sprintLags: true }), air(), 'not in the air')
    })
  })
})

describe('bedrock tick: the rules of older clients', () => {
  const step = (rules: Partial<Ctx>, fields: Parameters<typeof player>[1], ticks = 1, at: [number, number, number] = [0.5, 0, 0.5]) => {
    const p = player(at, fields)
    for (let t = 0; t < ticks; t++) simulatePlayer(ctx(FLAT, { rules }), p)
    return p
  }

  it('sneaks with the sneak key while flying before 1.19.30', () => {
    const flying = { flying: true, mayFly: true, onGround: false, control: { sneak: true } }
    assert.ok(step({ sneaksFlying: true }, flying, 2, [0.5, 9, 0.5]).bedrock!.sneaking)
    assert.ok(!step({}, flying, 2, [0.5, 9, 0.5]).bedrock!.sneaking)
  })

  it('counts swift sneak from the second tick of a sneak before 1.21.0', () => {
    const sneaks = { swiftSneak: 3, control: { sneak: true, forward: true } }
    assert.ok(step({ sneakFactorFresh: true }, sneaks, 2).pos.z > step({}, sneaks, 2).pos.z + 0.04)
  })

  it('walks without the speed effect while it is forgotten', () => {
    const speed = (effectsForgotten: boolean) => step({}, { speed: 3, control: { forward: true }, bedrock: { effectsForgotten } }).pos.z - 0.5
    assert.ok(Math.abs(speed(false) / speed(true) - 1.6) < 1e-4)
  })

  it('is pushed by a rocket after the move in 1.19', () => {
    const glides = () => ({ elytraFlying: true, elytraEquipped: true, onGround: false, fireworkRocketDuration: -1, vel: new Vec3(0, -0.2, 0.7), bedrock: { gliding: true } })
    const after = step({ rocketBeforeGlide: true, rocketAfterMove: true }, glides(), 1, [0.5, 30, 0.5])
    const before = step({ rocketBeforeGlide: true }, glides(), 1, [0.5, 30, 0.5])
    assert.ok(after.pos.z - 0.5 < 0.75 && after.vel.z > 1.1, `${after.pos.z} ${after.vel.z}`)
    assert.ok(before.pos.z - 0.5 > 1.1)
  })
})
