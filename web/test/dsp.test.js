import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as dsp from '../src/dsp.js'

// RBJ cookbook reference, written independently of the state variable form.
function rbj({ type, hz, q, db }, f, fs) {
  const a = 10 ** (db / 40), w = 2 * Math.PI * hz / fs, al = Math.sin(w) / (2 * q), c = Math.cos(w), r = 2 * Math.sqrt(a) * al
  const [b, d] = {
    peak: [[1 + al * a, -2 * c, 1 - al * a], [1 + al / a, -2 * c, 1 - al / a]],
    low: [[a * (a + 1 - (a - 1) * c + r), 2 * a * (a - 1 - (a + 1) * c), a * (a + 1 - (a - 1) * c - r)],
      [a + 1 + (a - 1) * c + r, -2 * (a - 1 + (a + 1) * c), a + 1 + (a - 1) * c - r]],
    high: [[a * (a + 1 + (a - 1) * c + r), -2 * a * (a - 1 + (a + 1) * c), a * (a + 1 + (a - 1) * c - r)],
      [a + 1 - (a - 1) * c + r, 2 * (a - 1 - (a + 1) * c), a + 1 - (a - 1) * c - r]],
    lowpass: [[(1 - c) / 2, 1 - c, (1 - c) / 2], [1 + al, -2 * c, 1 - al]],
    highpass: [[(1 + c) / 2, -(1 + c), (1 + c) / 2], [1 + al, -2 * c, 1 - al]],
    notch: [[1, -2 * c, 1], [1 + al, -2 * c, 1 - al]],
  }[type]
  const size = v => { const x = -2 * Math.PI * f / fs; return Math.hypot(v[0] + v[1] * Math.cos(x) + v[2] * Math.cos(2 * x), v[1] * Math.sin(x) + v[2] * Math.sin(2 * x)) }
  return 20 * Math.log10(size(b) / size(d))
}

test('drawn filters match the RBJ definition', () => {
  for (const type of dsp.TYPES) for (const hz of [40, 900, 12000]) for (const q of [0.5, 0.707, 4]) for (const db of [-12, 6]) for (const fs of [44100, 192000]) {
    const band = { type, hz, q, db }
    for (const f of [25, 100, 700, 5000, 15000]) {
      const want = rbj(band, f, fs)
      if (want > -80) assert.ok(Math.abs(dsp.bandDb(band, f, fs) - want) < 1e-3, `${type} ${hz} ${f}`)
    }
  }
})

test('presets survive the trip to the device and back', () => {
  const p = dsp.clean({ name: 'Глубина', led: 5, pre: -3.2, bass: 9.5, bassHz: 85, bassLimit: -4, subsonic: 22, harm2: 30, harm3: 12, loud: 60,
    cross: 45, width: 130, balance: -2.5, mono: true, swap: true, ceiling: -1, release: 200,
    bands: [{ on: true, type: 'low', hz: 105, q: 0.7, db: 5.5 }, { on: false, type: 'notch', hz: 3000, q: 4, db: 0 }] })
  assert.deepEqual(dsp.unpackPreset(dsp.packPreset(p)), p)
  assert.equal(dsp.unpackPreset(dsp.packPreset(null)), null)
})

test('hostile input becomes a valid preset', () => {
  const p = dsp.clean({ bass: 400, bassHz: 'x', ceiling: NaN, bands: [{ hz: -5, q: 0, db: 1e9, type: 'evil' }, null, 7], name: 'x'.repeat(99) })
  assert.equal(p.bass, 15)
  assert.equal(p.bassHz, 90)
  assert.equal(p.bands.length, 10)
  assert.deepEqual(p.bands[0], { on: true, type: 'peak', hz: 20, q: 0.1, db: 15 })
  assert.equal(p.name.length, 24)
})

test('long names are cut between letters', () => {
  assert.equal(dsp.decodeName(dsp.encodeName('Басы для наушников')), 'Басы для нау')
  assert.equal(dsp.decodeName(dsp.encodeName('')), '')
})

test('AutoEQ and Squiglink text import', () => {
  const r = dsp.parseEq('Preamp: -6.2 dB\r\nFilter 1: ON LSC Fc 105 Hz Gain 5.5 dB Q 0.70\nFilter 2: OFF PK Fc 2,5 kHz Gain -3.1 dB Q 1.41\nFilter 3: ON PK Fc 100 Hz Gain 2 dB BW Oct 1\nFilter 4: ON None\nFilter 5: ON IIR Order 2\n')
  assert.equal(r.pre, -6.2)
  assert.deepEqual(r.bands[0], { on: true, type: 'low', hz: 105, db: 5.5, q: 0.7 })
  assert.deepEqual(r.bands[1], { on: false, type: 'peak', hz: 2500, db: -3.1, q: 1.41 })
  assert.ok(Math.abs(r.bands[2].q - 1.414) < 0.001)
  assert.equal(r.skipped.length, 1)
  const many = Array.from({ length: 13 }, (_, i) => `Filter ${i + 1}: ON PK Fc ${100 + i} Hz Gain 1 dB Q 1`).join('\n')
  assert.equal(dsp.parseEq(many).bands.length, 10)
  assert.equal(dsp.parseEq(many).skipped.length, 3)
})

test('export reads back the same', () => {
  const p = dsp.clean({ pre: -2, bands: [{ on: true, type: 'low', hz: 105.5, q: 0.7, db: 5.5 }, { on: true, type: 'highpass', hz: 25, q: 0.707, db: 0 }] })
  assert.deepEqual(dsp.clean({ ...dsp.parseEq(dsp.formatEq(p)) }).bands, p.bands)
})

test('links carry the whole preset', () => {
  const p = dsp.clean({ name: 'Тест', bass: 7, width: 80, bands: [{ type: 'high', hz: 8000, q: 1, db: -2 }] })
  assert.deepEqual(dsp.fromLink(dsp.toLink(p)), p)
  assert.ok(dsp.toLink(dsp.clean({ name: 'A' })).length < 30)
})

test('channel matrix never exceeds full scale', () => {
  for (const width of [0, 50, 100, 200]) for (const balance of [-12, 0, 6]) for (const swap of [false, true]) {
    const m = dsp.mixMatrix(dsp.clean({ width, balance, swap }))
    assert.ok(Math.abs(m[0]) + Math.abs(m[1]) <= 1 + 1e-9 && Math.abs(m[2]) + Math.abs(m[3]) <= 1 + 1e-9, `${width} ${balance}`)
  }
  assert.deepEqual(dsp.mixMatrix(dsp.clean()), [1, 0, 0, 1])
  assert.deepEqual(dsp.mixMatrix(dsp.clean({ swap: true })), [0, 1, 1, 0])
})

test('level matching lowers whichever path is louder', () => {
  const view = p => new DataView(dsp.pack(p, { matched: true }).buffer)
  const loud = view(dsp.clean({ bass: 12 })), quiet = view(dsp.clean({ pre: -6 }))
  assert.ok(loud.getFloat32(4, true) < 0.95 && loud.getFloat32(84, true) === 1)
  assert.ok(quiet.getFloat32(4, true) === 1 && Math.abs(quiet.getFloat32(84, true) - 0.501) < 0.001)
})

test('loud bass keeps less boost than quiet bass', () => {
  const p = dsp.clean({ bass: 12, bassLimit: -2 })
  assert.equal(dsp.bassAt(p, -40), 12)
  assert.equal(dsp.bassAt(p, -8), 6)
  assert.equal(dsp.bassAt(p, 0), 0)
  assert.ok(dsp.curve(p, [20])[0] > 11)
})
