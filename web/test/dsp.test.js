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
  const p = dsp.clean({ name: 'Глубина', led: 5, pre: -3.2, loud: 60, cross: 45, width: 130, balance: -2.5, mono: true, swap: true, ceiling: -1, release: 200,
    bands: [{ type: 'low', hz: 105, q: 0.7, db: 5.5 }, { type: 'notch', hz: 3000, q: 4 }, { type: 'low', hz: 60, q: 0.5, db: 9 }, { type: 'low', hz: 80, q: 0.7, db: -4 }] })
  assert.equal(dsp.mainShelf(p), 2)
  assert.deepEqual(dsp.unpackPreset(dsp.packPreset(p)), p)
  assert.equal(dsp.unpackPreset(dsp.packPreset(null)), null)
})

test('hostile input becomes a valid preset', () => {
  const p = dsp.clean({ pre: 400, width: 'x', ceiling: NaN, bands: [{ hz: -5, q: 0, db: 1e9, type: 'evil' }, null, 7], name: 'x'.repeat(99) })
  assert.equal(p.pre, 12)
  assert.equal(p.width, 100)
  assert.equal(p.ceiling, -0.3)
  assert.equal(p.bands.length, 10)
  assert.deepEqual(p.bands[0], { type: 'peak', hz: 20, q: 0.1, db: 15 })
  assert.equal(p.name.length, 24)
})

test('long names are cut between letters', () => {
  assert.equal(dsp.decodeName(dsp.encodeName('Басы для наушников')), 'Басы для нау')
  assert.equal(dsp.decodeName(dsp.encodeName('')), '')
})

test('AutoEQ and Squiglink text import', () => {
  const r = dsp.parseEq('Preamp: -6.2 dB\r\nFilter 1: ON LSC Fc 105 Hz Gain 5.5 dB Q 0.70\nFilter 2: OFF PK Fc 9 kHz Gain 4 dB Q 1\nFilter 2: ON PK Fc 2,5 kHz Gain -3.1 dB Q 1.41\nFilter 3: ON PK Fc 100 Hz Gain 2 dB BW Oct 1\nFilter 4: ON None\nFilter 5: ON IIR Order 2\n')
  assert.equal(r.pre, -6.2)
  assert.deepEqual(r.bands[0], { type: 'low', hz: 105, db: 5.5, q: 0.7 })
  assert.deepEqual(r.bands[1], { type: 'peak', hz: 2500, db: -3.1, q: 1.41 })
  assert.ok(Math.abs(r.bands[2].q - 1.414) < 0.001)
  assert.equal(r.skipped.length, 1)
  const many = Array.from({ length: 13 }, (_, i) => `Filter ${i + 1}: ON PK Fc ${100 + i} Hz Gain 1 dB Q 1`).join('\n')
  assert.equal(dsp.parseEq(many).bands.length, 10)
  assert.equal(dsp.parseEq(many).skipped.length, 3)
})

test('export reads back the same', () => {
  const p = dsp.clean({ pre: -2, bands: [{ type: 'low', hz: 105.5, q: 0.7, db: 5.5 }, { type: 'highpass', hz: 25, q: 0.707 }] })
  assert.deepEqual(dsp.clean({ ...dsp.parseEq(dsp.formatEq(p)) }).bands.slice(0, 2), p.bands.slice(0, 2))
})

test('links carry the whole preset', () => {
  const p = dsp.clean({ name: 'Тест', width: 80, bands: [{ type: 'high', hz: 8000, q: 1, db: -2 }] })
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
  const loud = view(dsp.clean({ bands: [{ type: 'low', hz: 110, q: 0.7, db: 12 }] })), quiet = view(dsp.clean({ pre: -6 }))
  assert.ok(loud.getFloat32(4, true) < 0.95 && loud.getFloat32(84, true) === 1)
  assert.ok(quiet.getFloat32(4, true) === 1 && Math.abs(quiet.getFloat32(84, true) - 0.501) < 0.001)
})

const shelf = (db, more) => dsp.clean({ bands: [{ type: 'low', hz: 105, q: 0.71, db }], ...more })
test('loud bass keeps less of the shelf than quiet bass, and the preamp gives it back', () => {
  assert.equal(dsp.shelfAt(shelf(12), -40), 12)
  assert.equal(dsp.shelfAt(shelf(12), -7.5), 6)
  assert.equal(dsp.shelfAt(shelf(12), 0), 0)
  assert.equal(dsp.shelfAt(shelf(12, { pre: -6 }), -7.5), 12)
  assert.equal(dsp.shelfAt(shelf(-5), -40), 0)
})
test('the note about cut lows holds the deepest cut for three seconds and starts afresh after an edit', () => {
  const first = {}, second = {}
  let seen = dsp.lowestLately(null, 1, 0, first)
  assert.equal(seen.db, null) // the DAC still plays the old setting
  seen = dsp.lowestLately(seen, 1, 200, first)
  assert.equal(seen.db, null)
  seen = dsp.lowestLately(seen, 9, 600, first)
  seen = dsp.lowestLately(seen, 2, 700, first)
  seen = dsp.lowestLately(seen, 12, 3600, first)
  assert.equal(seen.db, 2)
  seen = dsp.lowestLately(seen, 12, 3800, first)
  assert.equal(seen.db, 12)
  assert.equal(dsp.lowestLately(seen, 1, 3900, second).db, null)
})

test('the elastic shelf has the shape of an ordinary low shelf', () => {
  for (const db of [0.5, 6, 15]) for (const fs of [44100, 384000]) for (const f of [20, 60, 105, 300, 2000]) {
    const band = { type: 'low', hz: 105, q: 0.71, db }
    assert.ok(Math.abs(dsp.curve(shelf(db), [f], fs)[0] - rbj(band, f, fs)) < 2e-3, `${db} ${fs} ${f}`)
  }
})

test('the firmware gets the main shelf once', () => {
  const p = dsp.clean({ bands: [{ type: 'peak', hz: 200, q: 1, db: -2 }, { type: 'low', hz: 105, q: 0.5, db: 8 }] }), d = new DataView(dsp.pack(p).buffer)
  assert.equal(d.getUint32(112, true), 1)
  assert.equal(d.getUint32(128, true), 18) // a low shelf that is switched off
  assert.ok(Math.abs(d.getFloat32(32, true) - 105 * 10 ** -0.1) < 1e-3 && d.getFloat32(36, true) === 2 && d.getFloat32(40, true) === 8)
})

test('presets of the first version become bands', () => {
  const p = dsp.clean({ bass: 8, bassHz: 85, subsonic: 25, bands: [{ on: true, type: 'peak', hz: 220, q: 1, db: -1.5 }, { on: false, type: 'low', hz: 50, q: 1, db: 9 }] })
  const low = p.bands.find(b => b.type === 'low' && b.db)
  assert.deepEqual(low, { type: 'low', hz: 107, q: 0.71, db: 8 })
  assert.ok(p.bands.some(b => b.type === 'highpass' && b.hz === 25))
  assert.equal(p.bands.filter(dsp.works).length, 3)
  const old = dsp.pack(dsp.clean({ bands: [{ type: 'low', hz: 107, q: 0.71, db: 8 }] }))
  new DataView(old.buffer).setUint32(104, 0, true)
  assert.equal(dsp.unpack(old).bands.filter(dsp.works).length, 1)
})

test('automatic preamp leaves room for the curve', () => {
  assert.equal(dsp.roomFor(dsp.clean()), 0)
  assert.equal(dsp.roomFor(shelf(8)), -8)
  assert.equal(dsp.roomFor(shelf(-8)), 0)
})
