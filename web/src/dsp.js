// Filter maths and preset formats. The filters use the same state variable form as firmware/engine.c,
// so the drawn curve is the curve the DAC plays.
export const BANDS = 10, SECTIONS = 12, PARAMS_SIZE = 304, PRESET_SIZE = 344, NAME_BYTES = 24
export const TYPES = ['peak', 'low', 'high', 'lowpass', 'highpass', 'notch']
export const FAST_RATE_SECTIONS = 5 // above 200 kHz

export const LIMITS = {
  pre: [-24, 12, 0.1, 0], loud: [0, 100, 1, 0],
  cross: [0, 100, 1, 0], crossHz: [300, 1500, 10, 700], width: [0, 200, 1, 100], balance: [-12, 12, 0.5, 0],
  ceiling: [-6, -0.1, 0.1, -0.3], release: [20, 1000, 10, 120],
}
export const BAND_LIMITS = { hz: [20, 20000], q: [0.1, 10], db: [-15, 15] }
const START_HZ = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]

export const clamp = (x, lo, hi) => (x > lo ? (x < hi ? x : hi) : lo)
export const toGain = db => 10 ** (db / 20)
export const toDb = gain => 20 * Math.log10(Math.max(gain, 1e-9))
const number = (x, lo, hi, other) => (Number.isFinite(+x) ? clamp(+x, lo, hi) : other)

export const hasGain = b => ['peak', 'low', 'high'].includes(b.type)
// A bell or shelf at 0 dB does nothing, so there is no separate switch.
export const works = b => !hasGain(b) || b.db !== 0

// Accept anything (a shared link, a file, an older version) and return a complete valid preset.
export function clean(source = {}) {
  const p = { name: String(source.name ?? '').slice(0, 24), led: number(source.led, 0, 7, 0) | 0,
    mono: !!source.mono, swap: !!source.swap }
  for (const [key, [lo, hi, , other]] of Object.entries(LIMITS)) p[key] = number(source[key] ?? other, lo, hi, other)
  const bands = Array.isArray(source.bands) ? source.bands : []
  p.bands = START_HZ.map((hz, i) => {
    const b = bands[i] ?? {}, off = b.on === false
    const type = TYPES.includes(b.type) && !(off && !hasGain(b)) ? b.type : 'peak'
    return { type, hz: number(b.hz, ...BAND_LIMITS.hz, hz), q: number(b.q, ...BAND_LIMITS.q, 1), db: off || !hasGain({ type }) ? 0 : number(b.db, ...BAND_LIMITS.db, 0) }
  })
  // Fathom 0.1 kept bass and the rumble filter outside the bands.
  const free = band => { const i = p.bands.findLastIndex(b => !works(b)); if (i >= 0) p.bands[i] = band }
  if (source.bass > 0) free({ type: 'low', hz: Math.round(number(source.bassHz, 40, 200, 90) * 10 ** (clamp(+source.bass, 0, 15) / 80)), q: 0.71, db: clamp(+source.bass, 0, 15) })
  if (source.subsonic >= 5) free({ type: 'highpass', hz: clamp(+source.subsonic, 20, 40), q: 0.71, db: 0 })
  return p
}

// One filter as [g, k, m0, m1, m2] for H = m0 + m1 * band + m2 * low.
function shape({ type, hz, q, db }, rate) {
  let g = Math.tan(Math.PI * clamp(hz / rate, 1e-6, 0.49)), k = 1 / q
  const a = 10 ** (db / 40)
  switch (type) {
    case 'peak': k /= a; return [g, k, 1, k * (a * a - 1), 0]
    case 'low': return [g / Math.sqrt(a), k, 1, k * (a - 1), a * a - 1]
    case 'high': return [g * Math.sqrt(a), k, a * a, k * (1 - a) * a, 1 - a * a]
    case 'lowpass': return [g, k, 0, 0, 1]
    case 'highpass': return [g, k, 1, -k, -1]
    case 'notch': return [g, k, 1, -k, 0]
  }
}
function magnitude([g, k, m0, m1, m2], f, rate) {
  const t = Math.tan(Math.PI * Math.min(f / rate, 0.4999)) / g
  const re = 1 - t * t, im = k * t, size = re * re + im * im
  // band = j t / (re + j im), low = 1 / (re + j im)
  const x = m0 + (m1 * t * im + m2 * re) / size, y = (m1 * t * re - m2 * im) / size
  return Math.sqrt(x * x + y * y)
}
export const bandDb = (band, f, rate = 48000) => toDb(magnitude(shape(band, rate), f, rate))

// The engine can lower one low shelf while loud bass would not fit, instead of distorting it. The
// strongest shelf gets that treatment. Its corner is written differently: g carries no root of A.
const BASS_LIMIT = -1.5, BASS_ATTACK = 15, BASS_RELEASE = 250, NO_SHELF = { hz: 90, k: 1.414, db: 0 }
const corner = b => b.hz * 10 ** (-b.db / 80)
export function mainShelf(p) {
  let best = -1
  p.bands.forEach((b, i) => {
    if (b.type === 'low' && b.db > (p.bands[best]?.db ?? 0) && b.q >= 0.34 && b.q <= 3.3 && corner(b) >= 20 && corner(b) <= 400) best = i
  })
  return best
}
const elastic = p => { const b = p.bands[mainShelf(p)]; return b ? { hz: corner(b), k: 1 / b.q, db: b.db } : NO_SHELF }
const elasticShape = ({ hz, k }, db, rate) => {
  const a = 10 ** (db / 40)
  return [Math.tan(Math.PI * hz / rate), k, 1, k * (a - 1), a * a - 1]
}
export const LOUD = -3 // a loud bass note in a modern master, dBFS
// Gain of the main shelf that remains for a bass note at `level` dBFS.
export const shelfAt = (p, level) => Math.min(elastic(p).db, Math.max(0, BASS_LIMIT - level - p.pre))
// The lowest value of the last three seconds, so a note does not flicker with every beat. Another
// key means an edit: the DAC needs a moment to take it over, and db stays null until then.
export function lowestLately(seen, value, now, key) {
  if (seen?.key !== key) return { key, db: null, at: now, from: now + 400 }
  if (now < seen.from || seen.db !== null && value > seen.db && now - seen.at <= 3000) return seen
  return { ...seen, db: value, at: now }
}

// Whole curve in dB for quiet music, or for bass notes at `level` dBFS.
export function curve(p, freqs, rate = 48000, level = -60, extraBass = 0) {
  const main = mainShelf(p), filters = p.bands.filter((b, i) => i !== main && works(b)).map(b => shape(b, rate))
  const usable = rate > 200000 ? filters.slice(0, FAST_RATE_SECTIONS) : filters
  const db = Math.min(15, shelfAt(p, level) + extraBass)
  if (db > 0) usable.push(elasticShape(elastic(p), db, rate))
  return freqs.map(f => toDb(usable.reduce((gain, s) => gain * magnitude(s, f, rate), toGain(p.pre))))
}
// The preamp that leaves room for the highest point of the curve.
export const roomFor = p => 0 - Math.ceil(10 * Math.max(0, ...curve({ ...p, pre: 0 }, logSpace(240))) - 0.01) / 10

export const logSpace = (n, lo = 20, hi = 20000) => Array.from({ length: n }, (_, i) => lo * (hi / lo) ** (i / (n - 1)))

// Loudness change of pink noise through the preset, K-weighted as in ITU-R BS.1770.
export function loudness(p) {
  const f = logSpace(120), y = curve(p, f, 48000, -24)
  const shelf = shape({ type: 'high', hz: 1682, q: 0.707, db: 4 }, 48000), cut = shape({ type: 'highpass', hz: 38, q: 0.5 }, 48000)
  let flat = 0, shaped = 0
  f.forEach((hz, i) => {
    const w = (magnitude(shelf, hz, 48000) * magnitude(cut, hz, 48000)) ** 2
    flat += w
    shaped += w * 10 ** (y[i] / 10)
  })
  return 10 * Math.log10(shaped / flat)
}

export function mixMatrix(p) {
  const w = p.mono ? 0 : p.width / 100
  // Wider than normal lowers the middle instead of raising the sides above full scale.
  const mid = w > 1 ? 1 / w : 1, side = w > 1 ? 1 : w
  const same = (mid + side) / 2, other = (mid - side) / 2
  const left = toGain(Math.min(0, -p.balance)), right = toGain(Math.min(0, p.balance))
  const rows = p.swap ? [[other, same], [same, other]] : [[same, other], [other, same]]
  return [rows[0][0] * left, rows[0][1] * left, rows[1][0] * right, rows[1][1] * right]
}

const FLOATS = 22, PAGE = 92, SECTION = 112
// Matches struct Params in firmware/fathom.h.
export function pack(p, { matched = false } = {}) {
  const out = new Uint8Array(PARAMS_SIZE), d = new DataView(out.buffer)
  // Level-matched comparison: the bypass path can only be lowered, so a louder preset is lowered too.
  const change = matched ? loudness(p) : 0, main = mainShelf(p), shelf = elastic(p)
  const values = [toGain(p.pre), toGain(-Math.max(0, change)), ...mixMatrix(p), toGain(p.ceiling), p.release, shelf.hz,
    shelf.k, shelf.db, toGain(BASS_LIMIT), BASS_ATTACK, BASS_RELEASE, 70, 0, 0,
    p.loud / 200, p.loud / 10, p.crossHz, p.cross / 250, toGain(Math.min(0, change))]
  values.forEach((v, i) => d.setFloat32(4 * i, v, true))
  d.setUint32(4 * FLOATS, BANDS, true)
  d.setFloat32(PAGE, p.width, true)
  d.setFloat32(PAGE + 4, p.balance, true)
  d.setUint32(PAGE + 8, (p.mono ? 1 : 0) | (p.swap ? 2 : 0), true)
  d.setUint32(PAGE + 12, main + 1, true)
  d.setUint32(PAGE + 16, 1, true)
  p.bands.forEach((b, i) => {
    const at = SECTION + 16 * i
    d.setUint32(at, TYPES.indexOf(b.type) + 1 + (works(b) && i !== main ? 0 : 16), true)
    d.setFloat32(at + 4, b.hz, true)
    d.setFloat32(at + 8, 1 / b.q, true)
    d.setFloat32(at + 12, 10 ** (b.db / 40), true)
  })
  return out
}
const tidy = (x, digits = 2) => +x.toFixed(digits)
export function unpack(bytes) {
  const d = new DataView(bytes.buffer, bytes.byteOffset, PARAMS_SIZE), f = i => d.getFloat32(4 * i, true)
  const ours = d.getUint32(PAGE + 16, true) === 1, flags = ours ? d.getUint32(PAGE + 8, true) : 0
  const count = Math.min(d.getUint32(4 * FLOATS, true), SECTIONS), main = ours ? d.getUint32(PAGE + 12, true) - 1 : -1
  const sections = Array.from({ length: SECTIONS }, (_, i) => {
    const at = SECTION + 16 * i, type = d.getUint32(at, true)
    return i < count && type ? { on: type < 16 || i === main, type: TYPES[(type & 15) - 1], hz: tidy(d.getFloat32(at + 4, true), 1),
      q: tidy(1 / d.getFloat32(at + 8, true), 3), db: tidy(40 * Math.log10(d.getFloat32(at + 12, true))) } : undefined
  })
  const cut = sections[BANDS]
  return clean({ pre: tidy(toDb(f(0))), ceiling: tidy(toDb(f(6))), release: tidy(f(7)), bassHz: tidy(f(8)), bass: main < 0 ? tidy(f(10)) : 0, loud: tidy(200 * f(17)), crossHz: tidy(f(19)), cross: tidy(250 * f(20)),
    width: ours ? tidy(d.getFloat32(PAGE, true)) : 100, balance: ours ? tidy(d.getFloat32(PAGE + 4, true)) : 0,
    mono: flags & 1, swap: flags & 2, subsonic: cut?.on && cut.type === 'highpass' ? Math.round(cut.hz) : 0,
    bands: sections.slice(0, BANDS) })
}

// Names are UTF-8 on the device. Cut between characters, not inside one.
export function encodeName(name) {
  const out = new Uint8Array(NAME_BYTES)
  let used = 0
  for (const letter of name) {
    const bytes = new TextEncoder().encode(letter)
    if (used + bytes.length > NAME_BYTES - 1) break
    out.set(bytes, used)
    used += bytes.length
  }
  return out
}
export const decodeName = bytes => new TextDecoder().decode(bytes.subarray(0, NAME_BYTES).subarray(0, (bytes.indexOf(0) + 1 || NAME_BYTES + 1) - 1))
export function packPreset(p) {
  const out = new Uint8Array(PRESET_SIZE), d = new DataView(out.buffer)
  if (!p) return out
  out.set(encodeName(p.name))
  out.set(pack(p), NAME_BYTES)
  d.setUint32(NAME_BYTES + PARAMS_SIZE, p.led, true)
  d.setUint32(NAME_BYTES + PARAMS_SIZE + 4, 1, true)
  return out
}
export function unpackPreset(bytes) {
  const d = new DataView(bytes.buffer, bytes.byteOffset, PRESET_SIZE)
  if (!d.getUint32(NAME_BYTES + PARAMS_SIZE + 4, true)) return null
  return { ...unpack(bytes.subarray(NAME_BYTES, NAME_BYTES + PARAMS_SIZE)), name: decodeName(bytes), led: d.getUint32(NAME_BYTES + PARAMS_SIZE, true) & 7 }
}

// Equalizer APO text, as written by AutoEQ, Squiglink and Peace.
const KINDS = { PK: 'peak', PEQ: 'peak', LS: 'low', LSC: 'low', LSQ: 'low', HS: 'high', HSC: 'high', HSQ: 'high',
  LP: 'lowpass', LPQ: 'lowpass', HP: 'highpass', HPQ: 'highpass', NO: 'notch' }
export function parseEq(text) {
  const value = s => parseFloat(s.replace(',', '.'))
  const preamp = /^\s*Preamp:\s*([-+]?[\d.,]+)/im.exec(text)
  const bands = [], skipped = []
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*Filter\s*\d*\s*:\s*(ON|OFF)\s+([A-Z]+)\b(.*)$/i.exec(line)
    if (!m) continue
    const type = KINDS[m[2].toUpperCase()], hz = /Fc\s+([\d.,]+)\s*(k?)Hz/i.exec(m[3])
    const db = /Gain\s+([-+]?[\d.,]+)/i.exec(m[3]), q = /\bQ\s+([\d.,]+)/i.exec(m[3]), width = /BW\s+Oct\s+([\d.,]+)/i.exec(m[3])
    if (!type || !hz) { if (m[2].toUpperCase() !== 'NONE') skipped.push(line.trim()); continue }
    const octaves = width && value(width[1])
    if (m[1].toUpperCase() === 'OFF') continue
    bands.push({ type, hz: value(hz[1]) * (hz[2] ? 1000 : 1), db: db ? value(db[1]) : 0,
      q: q ? value(q[1]) : octaves ? Math.sqrt(2 ** octaves) / (2 ** octaves - 1) : 0.707 })
  }
  skipped.push(...bands.splice(BANDS).map(b => `${b.type} ${b.hz} Hz`))
  return { pre: preamp ? value(preamp[1]) : 0, bands, skipped }
}
const LETTERS = { peak: 'PK', low: 'LSC', high: 'HSC', lowpass: 'LPQ', highpass: 'HPQ', notch: 'NO' }
export function formatEq(p) {
  const lines = p.bands.map((b, i) => `Filter ${i + 1}: ${works(b) ? 'ON' : 'OFF'} ${LETTERS[b.type]} Fc ${tidy(b.hz, 1)} Hz` +
    (hasGain(b) ? ` Gain ${b.db.toFixed(1)} dB` : '') + ` Q ${b.q.toFixed(3)}`)
  return [`Preamp: ${p.pre.toFixed(1)} dB`, ...lines, ''].join('\n')
}

// Shared links carry only what differs from the defaults.
export function toLink(p) {
  const base = clean(), out = { name: p.name }
  for (const key of [...Object.keys(LIMITS), 'mono', 'swap', 'led']) if (p[key] !== base[key]) out[key] = p[key]
  if (p.bands.some(works)) out.bands = p.bands
  return btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(out)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
export function fromLink(text) {
  const raw = atob(text.replace(/-/g, '+').replace(/_/g, '/'))
  return clean(JSON.parse(new TextDecoder().decode(Uint8Array.from(raw, c => c.charCodeAt(0)))))
}
