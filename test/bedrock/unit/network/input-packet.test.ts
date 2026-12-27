import assert from 'node:assert'
import { buildPlayerAuthInput, camelCase, INPUT_FLAG_BITS, INPUT_FLAG_NAMES, INPUT_FLAGS, inputFlags } from '../../../../lib/bedrock/network/input-packet.ts'
import { cook } from '../../../../lib/bedrock/movement/input.ts'
import { player } from '../helpers.ts'

const f = Math.fround

describe('bedrock network/input-packet', () => {
  it('numbers the 65 input flags and names them in camelCase', () => {
    assert.strictEqual(INPUT_FLAGS.length, 65)
    assert.strictEqual(INPUT_FLAGS[37], 'handled_teleport')
    assert.strictEqual(camelCase('sneak_current_raw'), 'sneakCurrentRaw')
    assert.strictEqual(INPUT_FLAG_NAMES[64], 'sneakCurrentRaw')
    assert.strictEqual(INPUT_FLAG_BITS.get('startSprinting'), 25)
  })

  it('reports the key bits, the derived bits, the actions and the collisions', () => {
    const input = cook({ forward: true, jump: true, sneak: true, sprint: true, raw: { ascend: true } }, undefined, {})
    const flags = inputFlags(player(undefined, { isCollidedHorizontally: true, isCollidedVertically: true, bedrock: { keys: input.keys, input, actions: new Set(['startJumping']) } }))
    for (const name of ['up', 'jumpDown', 'sneakDown', 'sprintDown', 'ascend', 'jumpPressedRaw', 'jumpCurrentRaw', 'sneakPressedRaw', 'sneakCurrentRaw', 'jumping', 'sneaking', 'sprinting', 'wantUp', 'wantDown', 'startJumping', 'horizontalCollision', 'verticalCollision', 'blockBreakingDelayEnabled']) {
      assert.ok(flags.has(name), name)
    }
    assert.ok(!flags.has('down'))
  })

  it('reports only the constant flag before any tick', () => {
    assert.deepStrictEqual([...inputFlags(player())], ['blockBreakingDelayEnabled'])
  })

  it('builds the packet: eye position, rotation, velocity, move vectors and flags', () => {
    const input = cook({ forward: true, analogMoveVector: { x: 0.25 } }, undefined, {})
    const p = player([1, 2, 3], { bedrockYaw: 90, bedrockPitch: 10, bedrock: { keys: input.keys, input, actions: new Set(['handledTeleport', 'notAFlag']) } })
    p.vel.set(0.1, -0.2, 0.3)
    const packet = buildPlayerAuthInput(p) as Record<string, any>
    assert.deepStrictEqual(packet.position, { x: 1, y: f(2 + f(1.6200100183486938)), z: 3 })
    assert.deepStrictEqual([packet.yaw, packet.pitch, packet.head_yaw], [90, 10, 90])
    assert.deepStrictEqual(packet.delta, { x: f(0.1), y: f(-0.2), z: f(0.3) })
    assert.deepStrictEqual(packet.move_vector, input.move)
    assert.deepStrictEqual(packet.raw_move_vector, input.rawMove)
    assert.deepStrictEqual(packet.analogue_move_vector, { x: 0.25, z: 0 })
    assert.ok(packet.input_data.includes('handled_teleport') && packet.input_data.includes('up'))
    assert.ok(!packet.input_data.includes(undefined), 'an action with no flag is left out')
    assert.deepStrictEqual([packet.input_mode, packet.play_mode, packet.interaction_model], ['mouse', 'screen', 'touch'])
    assert.strictEqual((buildPlayerAuthInput(p, 1).position as { y: number }).y, f(2 + 1))
  })

  it('reports the persistent sneak of a gamepad among the flags', () => {
    const input = cook({ raw: { persistSneak: true } }, undefined, {})
    const p = player([0, 0, 0], { bedrock: { keys: input.keys, input } })
    assert.ok((buildPlayerAuthInput(p).input_data as string[]).includes('persist_sneak'))
  })

  it('reports the feet plus the eyes without a box state, and a step\'s reported height', () => {
    const bare = player([0, 2, 0])
    delete bare.bedrock
    assert.strictEqual((buildPlayerAuthInput(bare, 1).position as { y: number }).y, f(2 + 1))
    const stepped = player([0, 2.5, 0], { bedrock: { reportedY: 2 } })
    assert.strictEqual((buildPlayerAuthInput(stepped, 1).position as { y: number }).y, f(2 + 1))
  })

  it('builds a packet before any tick with zero move vectors', () => {
    const packet = buildPlayerAuthInput(player()) as Record<string, any>
    assert.deepStrictEqual([packet.move_vector, packet.raw_move_vector, packet.analogue_move_vector], [{ x: 0, z: 0 }, { x: 0, z: 0 }, { x: 0, z: 0 }])
  })

  it('sets north_jump with the jump key held out of water and lava, as clients before 1.21.0 do', () => {
    const held = player(undefined, { bedrock: { keys: { jumpDown: true } } as never })
    assert.ok(inputFlags(held, { northJump: true }).has('northJump'))
    assert.ok(!inputFlags(held).has('northJump'))
    assert.ok(!inputFlags(player(undefined, { bedrock: { flewBefore: true, keys: { jumpDown: true } } as never }), { northJump: true }).has('northJump'), 'nor flying')
    assert.ok(!inputFlags(player(undefined, { isInWater: true, bedrock: { keys: { jumpDown: true } } as never }), { northJump: true }).has('northJump'))
    assert.ok(!inputFlags(player(undefined, { isInLava: true, bedrock: { keys: { jumpDown: true } } as never }), { northJump: true }).has('northJump'))
    assert.ok((buildPlayerAuthInput(held, undefined, { northJump: true }).input_data as string[]).includes('north_jump'))
  })

  it('lists the flags in bit order', () => {
    const p = player(undefined, { isCollidedHorizontally: true, isCollidedVertically: true, bedrock: { keys: { up: true, jumpDown: true } } as never })
    const bits = (buildPlayerAuthInput(p).input_data as string[]).map(name => INPUT_FLAGS.indexOf(name as never))
    assert.deepStrictEqual(bits, [...bits].sort((a, b) => a - b))
  })
})
