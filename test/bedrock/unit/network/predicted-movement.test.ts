import assert from 'node:assert'
import { angleDelta, PredictedMovement, quantiseAngle, wrapDegrees } from '../../../../lib/bedrock/network/predicted-movement.ts'

const f = Math.fround
const MS = 1_000_000
// the observer's tick clock: a tick's systems read 50 ms a tick, a packet before the tick is stamped half a tick less
const tick = (t: number): number => t * 50 * MS
const packet = (t: number): number => tick(t) - 25 * MS
const pos = (x: number, y = 0, z = 0): { x: number, y: number, z: number } => ({ x, y, z })
const rot = { x: 0, y: 0 }

// A cart moved one block along x every tick, its moves handled before each tick.
function cartOnTicks (from: number, to: number): PredictedMovement {
  const pm = new PredictedMovement({ sequence: { next: 0 } })
  for (let t = from; t <= to; t++) {
    pm.addMove(pos(t), rot, 0, false, packet(t))
    pm.tickNextPosition(tick(t))
  }
  return pm
}

describe('bedrock network/predicted-movement', () => {
  it('quantises an angle as a move keeps it (a signed byte of 360/256 degrees, toward zero)', () => {
    assert.strictEqual(quantiseAngle(-174.887), -174.375)
    assert.strictEqual(quantiseAngle(190), -168.75)
    assert.strictEqual(quantiseAngle(1.4), 0)
    assert.strictEqual(quantiseAngle(quantiseAngle(-90.7)), quantiseAngle(-90.7))
  })

  it('takes the short way round between two angles, and wraps into [-180, 180)', () => {
    assert.strictEqual(angleDelta(-170, 170), 20)
    assert.strictEqual(angleDelta(170, -170), -20)
    assert.strictEqual(angleDelta(0, 180), -180)
    assert.strictEqual(wrapDegrees(190), -170)
    assert.strictEqual(wrapDegrees(-180), -180)
  })

  it('plays moves a tick apart 100 ms behind the tick: halfway between the moves two and one ticks back', () => {
    // a packet stamped 25 ms before its tick, the window 100 ms: the edge falls 25 ms past the move two ticks back
    const pm = cartOnTicks(1, 10)
    assert.strictEqual(pm.windowMs(), 100)
    assert.deepStrictEqual(pm.interpolator.pos, pos(8.5))
    assert.strictEqual(pm.interpolator.positionSteps, 3)
    // the lerp did not complete its bracket: the start item stays, the ones before it are dropped
    assert.strictEqual(pm.items[0]!.pos.x, 8)
  })

  it('stretches the window by the lerped gap between moves, from 1 to 8 times', () => {
    const pm = new PredictedMovement({ sequence: { next: 0 }, time: packet(0) })
    pm.addMove(pos(0), rot, 0, false, packet(0))
    pm.addMove(pos(1), rot, 0, false, packet(4))
    // the gap since the last move went 0 -> 200 ms; it lerps over three ticks
    assert.deepStrictEqual(pm.runtime.intervals[1], { start: 0, end: 200, current: 0, step: 0 })
    pm.tickNextPosition(tick(4))
    assert.strictEqual(pm.runtime.intervals[1].current, 66)
    assert.strictEqual(pm.windowMs(), 132)
    pm.tickNextPosition(tick(5))
    assert.strictEqual(pm.runtime.intervals[1].current, 133)
    pm.tickNextPosition(tick(6))
    assert.strictEqual(pm.runtime.intervals[1].current, 200)
    assert.strictEqual(pm.windowMs(), 400)
    // a type that predicts reads the last gap between two items instead
    const projectile = new PredictedMovement({ predicts: true, windowTicks: 1, sequence: { next: 0 } })
    projectile.addMove(pos(0), rot, 0, false, packet(0))
    projectile.addMove(pos(1), rot, 0, false, packet(1) + 10 * MS)
    assert.strictEqual(projectile.windowMs(), 60)
  })

  it('stretches the window by the gap times 0.02 in a fast-math build, a millisecond short on some gaps', () => {
    const modern = new PredictedMovement({ sequence: { next: 0 } })
    const fast = new PredictedMovement({ sequence: { next: 0 }, fastMath: true })
    for (const [gap, window, fastWindow] of [[150, 300, 300], [183, 366, 366], [216, 432, 431], [250, 500, 500]]) {
      modern.runtime.intervals[1].current = gap!
      fast.runtime.intervals[1].current = gap!
      assert.deepStrictEqual([modern.windowMs(), fast.windowMs()], [window, fastWindow], String(gap))
    }
    assert.strictEqual(fast.clone().fastMath, true)
  })

  it('puts an entity without an interpolator where each lerp heads at once', () => {
    const pm = new PredictedMovement({ sequence: { next: 0 }, interpolates: false })
    let result = pm.tickNextPosition(0)
    for (let t = 1; t <= 10; t++) {
      pm.addMove(pos(t), { x: 0, y: 200 }, 0, false, packet(t))
      result = pm.tickNextPosition(tick(t))
    }
    assert.deepStrictEqual(result, { outcome: 'interpolated', setPos: pos(8.5), setRot: { x: 0, y: -160 } })
    assert.deepStrictEqual([pm.interpolator.positionSteps, pm.interpolator.rotationSteps], [0, 0])
    assert.deepStrictEqual(pm.step(pos(8.5), { x: 0, y: -160 }).pos, pos(8.5), 'the step leaves it there')
    assert.strictEqual(pm.clone().interpolates, false)
  })

  it('stays when there is nothing new to go to, before 1.21.0', () => {
    const outcomes = [false, true].map(waits => {
      const pm = new PredictedMovement({ sequence: { next: 0 }, waits })
      assert.strictEqual(pm.clone().waits, waits)
      for (let t = 1; t <= 5; t++) {
        pm.addMove(pos(t), rot, 0, false, packet(t))
        pm.tickNextPosition(tick(t))
      }
      return [6, 7, 8, 9].map(t => pm.tickNextPosition(tick(t)).outcome)
    })
    assert.strictEqual(outcomes[1]!.at(-1), 'undecided')
    assert.notStrictEqual(outcomes[0]!.at(-1), 'undecided')
  })

  it('goes to its last item first when it has a rider, before 1.21.0', () => {
    const goes = [false, true].map(finishes => {
      const pm = new PredictedMovement({ sequence: { next: 0 }, time: packet(1), waits: true, interpolates: false })
      pm.finishes = finishes
      assert.strictEqual(pm.clone().finishes, finishes)
      pm.addMove(pos(1), rot, 0, false, packet(1))
      pm.addMove(pos(2), rot, 0, false, packet(1) + 100 * MS)
      const ticks = Array.from({ length: 9 }, (_, i) => pm.tickNextPosition(packet(3) + i * 30 * MS))
      return [ticks.filter(({ setPos }) => setPos).at(-1)!.setPos!.x, ticks.at(-1)!.outcome]
    })
    assert.ok((goes[0]![0] as number) < 2, String(goes[0]))
    assert.deepStrictEqual(goes[1], [2, 'undecided'])
  })

  it('is done with a start that it has lerped back from by more than the way to the next item, before 1.21.0', () => {
    const left = [false, true].map(waits => {
      const pm = new PredictedMovement({ sequence: { next: 0 }, time: packet(10), waits })
      pm.addMove(pos(4), rot, 0, false, packet(10))
      pm.addMove(pos(5), rot, 0, false, packet(10) + 10 * MS)
      pm.tickNextPosition(tick(10))
      return pm.items.length
    })
    assert.deepStrictEqual(left, [2, 1])
  })

  it('forgets the moves of before a ride, but not when the last one came', () => {
    const pm = new PredictedMovement({ sequence: { next: 0 } })
    for (let t = 1; t <= 4; t++) {
      pm.addMove(pos(t), rot, 0, false, packet(t))
      pm.tickNextPosition(tick(t))
    }
    const last = pm.runtime.lastMoveTime
    pm.forget()
    assert.deepStrictEqual([pm.items, pm.lastStart, pm.lastEnd, pm.runtime.lastMoveTime], [[], null, null, last])
    assert.strictEqual(pm.tickNextPosition(tick(5)).outcome, 'not-enough-history')
  })

  it('needs a start item at or before the edge, or exactly two items', () => {
    const pm = new PredictedMovement({ sequence: { next: 0 }, time: packet(10) })
    pm.addMove(pos(0), rot, 0, false, packet(10))
    assert.strictEqual(pm.tickNextPosition(tick(10)).outcome, 'not-enough-history')
    assert.strictEqual(pm.runtime.counters[5], 1)
    // a second item: the two are lerped across, the edge before the first giving a factor below zero
    pm.addMove(pos(1), rot, 0, false, packet(11))
    assert.strictEqual(pm.tickNextPosition(tick(11)).outcome, 'interpolated')
    assert.deepStrictEqual(pm.interpolator.pos, pos(f(-0.5)))
  })

  it('lands on a move that asks to be reached in full', () => {
    const pm = new PredictedMovement({ sequence: { next: 0 } })
    pm.addMove(pos(0), rot, 0, false, packet(1))
    pm.addMove(pos(4), rot, 0, true, packet(2))
    const first = pm.items[0]!
    pm.tickNextPosition(tick(3))
    assert.deepStrictEqual(pm.interpolator.pos, pos(4))
    // the bracket completed: the items before its end are dropped
    assert.strictEqual(pm.completedSeq, first.seq + 1)
    assert.deepStrictEqual(pm.items.map(item => item.pos.x), [4])
  })

  it('puts a spawned entity on its spawn position at the first lerp from it', () => {
    const pm = new PredictedMovement({ sequence: { next: 0 } })
    pm.addActor(pos(2, 12.35), { x: 0, y: 90 }, 0, pos(0), packet(1))
    assert.deepStrictEqual(pm.pending, [pm.items[0]!.seq, pm.items[1]!.seq])
    assert.ok(pm.items[1]!.motion && pm.items[1]!.validStart && pm.items[1]!.addedActor)
    // the motion item reads as the spawn's position
    assert.deepStrictEqual(pm.items[1]!.pos, pos(2, f(12.35)))
    pm.addMove(pos(2, 12.5), { x: 0, y: 90 }, 0, false, packet(2))
    const result = pm.tickNextPosition(tick(4))
    assert.deepStrictEqual(result.setPos, pos(2, f(12.35)))
    assert.deepStrictEqual(pm.pending, [])
  })

  it('sums a motion with the motion before it when that came after the last move', () => {
    const pm = new PredictedMovement({ sequence: { next: 0 }, time: packet(1) })
    pm.addMove(pos(0), rot, 0, false, packet(1))
    pm.addMotion(pos(1), false, packet(2))
    pm.addMotion(pos(2), true, packet(3))
    assert.deepStrictEqual(pm.items[2]!.totalMotion, pos(3))
    assert.strictEqual(pm.items[2]!.full, true)
    // (the same gap twice leaves the interval as the first set it)
    assert.deepStrictEqual(pm.runtime.intervals[2], { start: 0, end: 50, current: 0, step: 0 })
  })

  it('keeps the newest stamp when an item comes stamped earlier, and leaves the gaps alone', () => {
    const pm = new PredictedMovement({ sequence: { next: 0 } })
    pm.addMove(pos(0), rot, 0, false, packet(5))
    pm.addMove(pos(1), rot, 0, false, packet(4))
    assert.strictEqual(pm.items[1]!.time, packet(5))
    assert.ok(pm.items[1]!.wentBackwards)
    assert.strictEqual(pm.runtime.moveGap, 0)
    assert.strictEqual(pm.runtime.ringSize, 2)
  })

  it('starts over while the client simulates the entity, then resumes from where the client left it', () => {
    const pm = cartOnTicks(1, 5)
    // the rider steers it: each tick the history is cleared and the gaps measured from the tick
    assert.strictEqual(pm.tick(tick(6), { pos: pos(9), rot }, true).outcome, 'disabled')
    assert.strictEqual(pm.tick(tick(7), { pos: pos(9), rot }, true).outcome, 'disabled')
    assert.strictEqual(pm.items.length, 0)
    assert.strictEqual(pm.runtime.lastMoveTime, tick(7))
    assert.strictEqual(pm.interpolator.positionSteps, 0)
    // the rider left: its own position goes in first, stamped with the tick, and a move then arrives
    assert.strictEqual(pm.tick(tick(8), { pos: pos(9.3), rot: { x: 0, y: -14.2 }, onGround: false }).outcome, 'not-enough-history')
    assert.deepStrictEqual(pm.items[0]!.rot, { x: 0, y: f(-14.0625) })
    pm.addMove(pos(10), rot, 0, false, packet(10))
    assert.strictEqual(pm.runtime.moveGap, 125)
    pm.tickNextPosition(tick(10))
    // the edge is at the boat's own item: held there
    assert.deepStrictEqual(pm.interpolator.pos, pos(f(9.3)))
    // the gap lerps up, the window with it, and the edge stays on the item until the window passes it
    pm.tickNextPosition(tick(11))
    pm.tickNextPosition(tick(12))
    assert.strictEqual(pm.windowMs(), 250)
    assert.deepStrictEqual(pm.interpolator.pos, pos(f(9.3)))
  })

  it('steps the entity a third of the way, z then x then y, the last step landing on the target', () => {
    const pm = new PredictedMovement({ sequence: { next: 0 } })
    pm.interpolator = { pos: pos(3, 3, 3), rot: { x: 0, y: 90 }, headYaw: 0, positionSteps: 3, rotationSteps: 3, headYawSteps: 0 }
    let at = { pos: pos(0, 0, 0), rot: { x: 0, y: 0 } }
    at = pm.step(at.pos, at.rot)
    assert.deepStrictEqual(at.pos, pos(1, 1, 1))
    assert.strictEqual(at.rot.y, 30)
    at = pm.step(at.pos, at.rot)
    at = pm.step(at.pos, at.rot)
    assert.deepStrictEqual(at.pos, pos(3, 3, 3))
    assert.strictEqual(at.rot.y, 90)
    assert.strictEqual(pm.interpolator.positionSteps, 0)
    // nothing left: it stays
    assert.deepStrictEqual(pm.step(pos(5), at.rot).pos, pos(5))
  })

  it('moves the rotation before the step by the rounding of the wrap', () => {
    const pm = new PredictedMovement({ sequence: { next: 0 } })
    pm.interpolator = { pos: pos(0), rot: { x: 0, y: -30.9375 }, headYaw: 0, positionSteps: 0, rotationSteps: 3, headYawSteps: 0 }
    const { rot, rotPrev } = pm.step(pos(0), { x: 0, y: -59.21875 })
    // -49.791664 before the wrap
    assert.strictEqual(rot.y, f(-49.791656494140625))
    assert.strictEqual(rotPrev.y, f(-59.21874237060547))
  })

  it('clones without sharing the history', () => {
    const pm = cartOnTicks(1, 4)
    const copy = pm.clone()
    copy.addMove(pos(99), rot, 0, false, packet(5))
    assert.notStrictEqual(copy.items.length, pm.items.length)
    assert.strictEqual(copy.lastStart, copy.items.find(item => item.seq === pm.lastStart!.seq))
  })
})
