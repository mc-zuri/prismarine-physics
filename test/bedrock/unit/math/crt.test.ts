import assert from 'node:assert'
import { exact, loadCrt, makePaired, makePairedRadians, makeScalar, makeSineTable, paired, pairedRadians, scalar, sineTable } from '../../../../lib/bedrock/math/crt.ts'

const f = Math.fround

describe('bedrock math/crt', () => {
  it('loads the exact routines, and reports a file it cannot load', () => {
    assert.strictEqual(exact, true)
    assert.strictEqual(loadCrt('no-such-file.wasm'), null)
  })

  it('computes the runtime sine and cosine of degrees', () => {
    assert.strictEqual(scalar.sinDeg(0), 0)
    assert.strictEqual(scalar.cosDeg(0), 1)
    assert.strictEqual(scalar.sinDeg(90), 1)
    assert.deepStrictEqual(scalar.sinCosDeg(90), { sin: scalar.sinDeg(90), cos: scalar.cosDeg(90) })
  })

  it('computes the paired sine and cosine, a float32 step from the scalar ones on some angles', () => {
    assert.deepStrictEqual(paired.sinCosDeg(0), { sin: 0, cos: 1 })
    assert.strictEqual(paired.sinDeg(30), paired.sinCosDeg(30).sin)
    assert.strictEqual(paired.cosDeg(30), paired.sinCosDeg(30).cos)
    let differing = 0
    for (let deg = 0; deg < 360; deg += 0.37) {
      const a = scalar.sinDeg(deg)
      const b = paired.sinDeg(deg)
      assert.ok(Math.abs(a - b) <= 2 ** -23, `${deg}: ${a} ${b}`)
      if (a !== b) differing++
    }
    assert.ok(differing > 0, 'the two shapes differ on some angles')
  })

  it('builds the sine table from the runtime sine of i / 10430.378', () => {
    const bits = (i: number): number => new Uint32Array(Float32Array.of(sineTable[i]!).buffer)[0]!
    assert.strictEqual(sineTable.length, 65536)
    assert.strictEqual(bits(0), 0x00000000)
    assert.strictEqual(bits(16384), 0x3F800000)
    assert.strictEqual(bits(32768), 0xB3BBBD2E)
    assert.strictEqual(bits(1067), 0x3DD123C7)
  })

  it('builds the table of the builds up to 1.26.10 with the paired routine, a float32 step off the scalar one on some entries', () => {
    assert.strictEqual(scalar.table, sineTable)
    assert.strictEqual(paired.table.length, 65536)
    // (the cosine of a sprint jump at 27.26 degrees: bedrock-observer recordings of 1.19.10 and 1.21.0)
    assert.strictEqual(paired.table[21347], 0.8889166116714478)
    assert.strictEqual(sineTable[21347], 0.8889166712760925)
    assert.deepStrictEqual([paired.table[0], paired.table[16384], sineTable[16384]], [0, f(0.99999994), 1], 'its quarter turn falls short of 1')
    // (its angles step by float32(2 pi / 65536): i x the step, a few float32 steps of sine off i / 10430.378 far out)
    const kernel = loadCrt()!.exports
    const step = f(Math.PI * 2 / 65536)
    assert.strictEqual(paired.table[20002], kernel.x_paired_sinf(f(20002 * step)))
    assert.notStrictEqual(paired.table[20002], kernel.x_paired_sinf(f(20002 / f(10430.378))))
    assert.deepStrictEqual(makeSineTable(null, 'paired'), makeSineTable(null), 'Math.sin stands in for both')
  })

  it('falls back to Math.sin of the table angles without WebAssembly, a float32 step off on a few entries', () => {
    const table = makeSineTable(null)
    assert.strictEqual(table[1067], f(Math.sin(f(1067 / f(10430.378)))))
    let differing = 0
    for (let i = 0; i < 65536; i++) {
      if (table[i] !== sineTable[i]) differing++
    }
    assert.strictEqual(differing, 85)
  })

  it('falls back to Math.sin / Math.cos rounded to float32 without WebAssembly', () => {
    const rad = f(f(33) * f(0.017453292))
    const s = makeScalar(null)
    const p = makePaired(null, null)
    assert.strictEqual(s.sinDeg(33), f(Math.sin(rad)))
    assert.strictEqual(s.cosDeg(33), f(Math.cos(rad)))
    assert.deepStrictEqual(s.sinCosDeg(33), { sin: f(Math.sin(rad)), cos: f(Math.cos(rad)) })
    assert.deepStrictEqual(p.sinCosDeg(33), { sin: f(Math.sin(rad)), cos: f(Math.cos(rad)) })
    assert.strictEqual(p.sinDeg(33), f(Math.sin(rad)))
    assert.strictEqual(p.cosDeg(33), f(Math.cos(rad)))
  })

  it('computes the paired sine and cosine of radians, both lanes of the degree routine on its own radians', () => {
    for (let deg = -720; deg <= 720; deg += 0.73) {
      const d = f(deg)
      assert.deepStrictEqual(pairedRadians(f(d * f(0.017453292))), paired.sinCosDeg(d), String(d))
    }
    // (below 2^-13 the angle and 1 - x^2 / 2, the zero's sign kept)
    assert.deepStrictEqual(pairedRadians(-0), { sin: -0, cos: 1 })
    assert.deepStrictEqual(pairedRadians(f(1e-4)), { sin: f(1e-4), cos: f(1 - f(f(f(1e-4) * f(1e-4)) * 0.5)) })
    const r = f(1.3)
    assert.deepStrictEqual(makePairedRadians(null)(r), { sin: f(Math.sin(r)), cos: f(Math.sin(f(r + f(Math.PI / 2)))) }, 'Math.sin stands in for the kernel')
  })
})
