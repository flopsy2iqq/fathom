import assert from 'node:assert/strict'
import { test } from 'node:test'
import { clean, curve } from '../src/dsp.js'
import { GRID, fit, level, measurement, parseCurve, parseList, resample, search } from '../src/fit.js'
import { TARGETS } from '../src/targets.js'

const error = (measured, target, bands, upTo = 8000) => {
  const eq = curve(clean({ bands }), GRID), rest = GRID.map((f, i) => measured[i] + eq[i] - target[i]).filter((_, i) => GRID[i] <= upTo)
  return Math.sqrt(rest.reduce((a, x) => a + x * x, 0) / rest.length)
}

test('ten bands bring a coloured headphone to every target', () => {
  // A plausible headphone: a target plus bass, a canal resonance that sits wrong and treble peaks.
  const bump = (hz, db, octaves) => GRID.map(f => db * Math.exp(-((Math.log2(f / hz) / octaves) ** 2)))
  const colour = [bump(30, 7, 2), bump(400, -3, 0.8), bump(2600, 5, 0.4), bump(4200, -6, 0.3), bump(7000, 5, 0.25)]
  for (const t of TARGETS) {
    const wanted = t.db.map(x => x / 10), { measured, target } = level(wanted.map((x, i) => colour.reduce((a, c) => a + c[i], x + 80)), wanted)
    const start = performance.now(), bands = fit(measured, target), took = performance.now() - start
    assert.equal(bands.length, 10)
    assert.ok(error(measured, target, bands) < 0.6, `${t.name} ${error(measured, target, bands)}`)
    assert.ok(took < 1500, `${took} ms`)
  }
})
test('a headphone that already fits stays almost flat', () => {
  const target = TARGETS[0].db.map(x => x / 10)
  assert.ok(fit(target, target).every(b => Math.abs(b.db) < 0.1))
})
test('gains stay inside safe limits', () => {
  const wild = GRID.map((f, i) => (i % 40 < 20 ? 40 : -40))
  for (const b of fit(wild, GRID.map(() => 0))) assert.ok(Math.abs(b.db) <= 12 && b.q >= 0.4 && b.q <= 4 && b.hz >= 25 && b.hz <= 10000)
})
test('taste moves the ends of the target and leaves the middle', () => {
  const flat = GRID.map(() => 0), { target } = level(flat, flat, 6, -4)
  assert.ok(Math.abs(target[0] - 6) < 0.3 && Math.abs(target[60]) < 0.4 && target[120] < -3)
})
test('measurement files of REW, AutoEq and Squiglink are read', () => {
  const rows = resample([[20, 80], [20000, 60]], GRID).map((db, i) => [GRID[i].toFixed(2), db.toFixed(2)])
  const rew = `* Measured by REW\n* Freq(Hz) SPL(dB) Phase(degrees)\n${rows.map(r => `${r.join(' ')} 12.5`).join('\r\n')}`
  const csv = `frequency,raw\n${rows.map(r => r.join(',')).join('\n')}`
  for (const text of [rew, csv, csv.replaceAll(',', '\t')]) assert.ok(Math.abs(resample(parseCurve(text))[60] - 70) < 0.02)
  assert.equal(parseCurve('nothing here'), null)
  assert.equal(parseCurve('Filter 1: ON PK Fc 100 Hz Gain 3 dB Q 1'), null)
})
test('the list is searched by words in any order', async () => {
  const list = parseList('@https://a.squig.link/\tAnn\tin\n#KZ\nAM16 Bass\tkz am16 bass\nAM16\n#Moon Drop\nBlessing 2\n')
  assert.deepEqual(search(list, 'bass am16').map(p => p.name), ['KZ AM16 Bass'])
  assert.deepEqual(search(list, 'am16').map(p => p.file), ['KZ AM16', 'kz am16 bass'])
  assert.deepEqual(search(list, '  '), [])
  const asked = [], body = GRID.map(f => `${f} 70`).join('\n')
  const curve = await measurement(list[0], async url => { asked.push(url); return { ok: url.includes('%20L'), text: async () => body } })
  assert.deepEqual(asked, ['https://a.squig.link/data/kz%20am16%20bass%20L.txt', 'https://a.squig.link/data/kz%20am16%20bass%20R.txt'])
  assert.equal(Math.round(curve[5]), 70)
  assert.equal(await measurement(list[1], async () => { throw new TypeError('offline') }), null)
})
