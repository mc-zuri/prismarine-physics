import assert from 'node:assert'
import { beginTick } from '../../../../lib/bedrock/tick/begin.ts'
import { dolphinBoost, tickMovementEffects } from '../../../../lib/bedrock/tick/dolphin.ts'
import { simulatePlayer } from '../../../../lib/bedrock/tick/index.ts'
import type { World } from '../../../../lib/bedrock/types.ts'
import { ctx, FLAT, player } from '../helpers.ts'

function withDolphins (near: boolean): World & { asked: number } {
  const world = { getBlock: FLAT.getBlock, asked: 0, dolphinsNear: () => { world.asked++; return near } }
  return world
}

function start (world: World, bedrock = {}) {
  const c = ctx(world)
  const { tick, entity } = beginTick(c, player(undefined, { bedrock }))
  return { c, tick, entity }
}

describe('bedrock tick/dolphin', () => {
  it('first looks for dolphins after 60 ticks of swimming', () => {
    const world = withDolphins(true)
    const s = start(world, { swimming: true })
    for (let i = 0; i < 59; i++) dolphinBoost(s.c, s.entity, s.tick)
    assert.deepStrictEqual([world.asked, s.entity.bedrock.dolphinScanTimer, s.tick.swimSpeedMultiplier], [0, 1, 1])
    dolphinBoost(s.c, s.entity, s.tick)
    assert.deepStrictEqual([world.asked, s.entity.bedrock.dolphinBoost, s.tick.swimSpeedMultiplier], [1, 60, 2])
  })

  it('looks for dolphins swimming when the countdown runs out; one found boosts the swim speed', () => {
    const world = withDolphins(true)
    const s = start(world, { swimming: true, dolphinScanTimer: 1 })
    dolphinBoost(s.c, s.entity, s.tick)
    assert.deepStrictEqual([world.asked, s.entity.bedrock.dolphinScanTimer, s.entity.bedrock.dolphinBoost, s.tick.swimSpeedMultiplier], [1, 60, 60, 2])
    dolphinBoost(s.c, s.entity, s.tick)
    assert.deepStrictEqual([world.asked, s.entity.bedrock.dolphinScanTimer], [1, 59], 'not again until the countdown runs out')
  })

  it('goes on with the countdown in the next swim, or from 1.26.70 starts it over', () => {
    const after = (dolphinScanRestarts: boolean) => {
      const s = start(withDolphins(true), { swimming: false, dolphinScanTimer: 40 })
      dolphinBoost({ ...s.c, dolphinScanRestarts }, s.entity, s.tick)
      return s.entity.bedrock.dolphinScanTimer
    }
    assert.deepStrictEqual([after(false), after(true)], [40, 60])
  })

  it('counts by the swimming flag of the tick\'s start before 1.21.0', () => {
    const s = start(withDolphins(true), { swimming: false, dolphinScanTimer: 40 })
    s.entity.bedrock.swimming = true
    dolphinBoost({ ...s.c, dolphinScanLags: true }, s.entity, s.tick)
    assert.strictEqual(s.entity.bedrock.dolphinScanTimer, 40)
  })

  it('does not look without a way to find dolphins, nor out of a swim', () => {
    const none = start(FLAT, { swimming: true, dolphinScanTimer: 1 })
    dolphinBoost(none.c, none.entity, none.tick)
    assert.deepStrictEqual([none.entity.bedrock.dolphinBoost, none.tick.swimSpeedMultiplier], [undefined, 1])
    const world = withDolphins(true)
    const dry = start(world, { dolphinBoost: 30 })
    dolphinBoost(dry.c, dry.entity, dry.tick)
    assert.deepStrictEqual([world.asked, dry.tick.swimSpeedMultiplier], [0, 1])
  })

  it('counts the boost down at the end of every tick', () => {
    const s = start(FLAT, { dolphinBoost: 2 })
    tickMovementEffects(s.entity)
    assert.strictEqual(s.entity.bedrock.dolphinBoost, 1)
    tickMovementEffects(s.entity)
    assert.strictEqual(s.entity.bedrock.dolphinBoost, 0)
    tickMovementEffects(s.entity)
    assert.strictEqual(s.entity.bedrock.dolphinBoost, 0)
    const p = player(undefined, { immobile: true, bedrock: { dolphinBoost: 5 } })
    simulatePlayer(ctx(FLAT), p)
    assert.strictEqual(p.bedrock!.dolphinBoost, 4, 'an immobile player too')
  })
})
