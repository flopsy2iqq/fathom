// Turns a headphone measurement and a target curve into ten equalizer bands.
import { BANDS, bandDb, clamp, logSpace } from './dsp.js'

export const GRID = logSpace(121)
const STEP = Math.log(GRID[1] / GRID[0])

// Text of a measurement: "frequency level" in each line, as REW, Squiglink and AutoEq write it.
export function parseCurve(text) {
  const points = []
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*"?([\d.]+)"?[\s,;]+"?(-?[\d.]+)/.exec(line)
    if (m && +m[1] > 0 && Number.isFinite(+m[2])) points.push([+m[1], +m[2]])
  }
  points.sort((a, b) => a[0] - b[0])
  return points.length >= 20 && points[0][0] <= 100 && points.at(-1)[0] >= 5000 ? points : null
}
export function resample(points, freqs = GRID) {
  let i = 0
  return freqs.map(f => {
    if (f <= points[0][0]) return points[0][1]
    if (f >= points.at(-1)[0]) return points.at(-1)[1]
    while (points[i + 1][0] < f) i++
    const [a, b] = [points[i], points[i + 1]]
    return b[0] === a[0] ? b[1] : a[1] + (b[1] - a[1]) * Math.log(f / a[0]) / Math.log(b[0] / a[0])
  })
}
export const average = curves => curves[0].map((_, i) => curves.reduce((sum, c) => sum + c[i], 0) / curves.length)
// A dip above 6 kHz belongs to one ear and one coupler, so the treble is smoothed much more.
const smooth = values => values.map((_, i) => {
  const reach = GRID[i] > 6000 ? 5 : 1
  let sum = 0, n = 0
  for (let j = Math.max(0, i - reach); j <= Math.min(values.length - 1, i + reach); j++, n++) sum += values[j]
  return sum / n
})
const middle = values => { const m = values.filter((_, i) => GRID[i] >= 300 && GRID[i] <= 3000); return m.reduce((a, b) => a + b) / m.length }
// Both curves around 0 dB in the midrange, with the listener's own taste added to the target.
export function level(measured, target, low = 0, high = 0) {
  const wanted = target.map((db, i) => db + bandDb({ type: 'low', hz: 105, q: 0.7, db: low }, GRID[i]) + bandDb({ type: 'high', hz: 8000, q: 0.7, db: high }, GRID[i]))
  const m = middle(measured), w = middle(target)
  return { measured: measured.map(x => x - m), target: wanted.map(x => x - w) }
}

const weight = GRID.map(f => (f < 25 ? 0.6 : f < 8000 ? 1 : f < 12000 ? 0.4 : 0.1))
const LIMIT = { hz: [Math.log(25), Math.log(10000)], q: [Math.log(0.4), Math.log(4)], db: 12 }
const response = b => { const band = { type: b.type, hz: Math.exp(b.v[0]), q: Math.exp(b.v[1]), db: b.v[2] }; return GRID.map(f => bandDb(band, f)) }
function hold(b) {
  b.v[0] = b.type === 'low' ? clamp(b.v[0], Math.log(40), Math.log(300)) : b.type === 'high' ? clamp(b.v[0], Math.log(3000), LIMIT.hz[1]) : clamp(b.v[0], ...LIMIT.hz)
  b.v[1] = b.type === 'peak' ? clamp(b.v[1], ...LIMIT.q) : clamp(b.v[1], Math.log(0.4), Math.log(1))
  b.v[2] = clamp(b.v[2], -LIMIT.db, LIMIT.db)
}
// Solve A x = y for a small positive matrix.
function solve(a, y) {
  const n = y.length
  for (let i = 0; i < n; i++) {
    let p = i
    for (let r = i + 1; r < n; r++) if (Math.abs(a[r][i]) > Math.abs(a[p][i])) p = r
    ;[a[i], a[p]] = [a[p], a[i]];[y[i], y[p]] = [y[p], y[i]]
    for (let r = i + 1; r < n; r++) {
      const k = a[r][i] / a[i][i]
      if (k) { for (let c = i; c < n; c++) a[r][c] -= k * a[i][c]; y[r] -= k * y[i] }
    }
  }
  for (let i = n - 1; i >= 0; i--) { for (let c = i + 1; c < n; c++) y[i] -= a[i][c] * y[c]; y[i] /= a[i][i] }
  return y
}
// Levenberg-Marquardt over frequency, width and gain of every band at once. Bands add up in dB, so a
// band's derivatives do not depend on the others. A small cost on gain keeps bands from fighting.
function refine(bands, error, rounds) {
  const CALM = 0.02, NUDGE = [0.01, 0.02, 0.05]
  const parts = bands.map(response)
  const cost = (list, set) => error.reduce((sum, e, i) => sum + weight[i] * (e - list.reduce((a, p) => a + p[i], 0)) ** 2, 0) + CALM * set.reduce((a, b) => a + b.v[2] ** 2, 0)
  let now = cost(parts, bands), damping = 0.1
  for (let round = 0; round < rounds; round++) {
    const slopes = bands.flatMap((b, n) => NUDGE.map((step, k) => {
      const v = [...b.v]
      v[k] += step
      return response({ ...b, v }).map((x, i) => (x - parts[n][i]) / step)
    }))
    const rest = error.map((e, i) => e - parts.reduce((a, p) => a + p[i], 0))
    const a = slopes.map(s => slopes.map(o => s.reduce((sum, x, i) => sum + weight[i] * x * o[i], 0)))
    const y = slopes.map((s, k) => s.reduce((sum, x, i) => sum + weight[i] * x * rest[i], 0) - (k % 3 === 2 ? CALM * bands[(k - 2) / 3].v[2] : 0))
    a.forEach((row, k) => { row[k] += (k % 3 === 2 ? CALM : 0) + damping * (row[k] + 0.01) })
    const move = solve(a, y)
    const next = bands.map((b, n) => { const c = { ...b, v: b.v.map((x, k) => x + clamp(move[3 * n + k], -1, 1) * (k === 2 ? 3 : 0.5)) }; hold(c); return c })
    const list = next.map(response), then = cost(list, next)
    if (then < now) {
      const small = now - then < 1e-4 * now
      next.forEach((b, n) => { bands[n].v = b.v; parts[n] = list[n] })
      now = then
      damping = Math.max(1e-3, damping / 4)
      if (small) break
    } else if ((damping *= 5) > 1e4) break
  }
  return parts
}

export function fit(measured, target, count = BANDS) {
  const error = smooth(target.map((t, i) => clamp(t - measured[i], -15, 15)))
  const bands = [{ type: 'low', v: [Math.log(105), Math.log(0.7), 0] }, { type: 'high', v: [Math.log(8000), Math.log(0.7), 0] }]
  let parts = refine(bands, error, 12)
  while (bands.length < count) {
    // The next bell goes where the widest error is left.
    const rest = error.map((e, i) => weight[i] * (e - parts.reduce((a, p) => a + p[i], 0)))
    let best = null
    for (let i = 0; i < rest.length; i++) {
      const from = i
      while (i + 1 < rest.length && rest[i + 1] * rest[from] > 0) i++
      const area = rest.slice(from, i + 1).reduce((a, x) => a + Math.abs(x), 0)
      if (!best || area > best.area) {
        const top = rest.slice(from, i + 1).reduce((a, x, k) => (Math.abs(x) > Math.abs(rest[a]) ? from + k : a), from)
        best = { area, top, wide: Math.max(0.3, (i + 1 - from) * STEP / Math.LN2) }
      }
    }
    const b = { type: 'peak', v: [Math.log(GRID[best.top]), Math.log(1.4 / best.wide), rest[best.top]] }
    hold(b)
    bands.push(b)
    parts = refine(bands, error, bands.length === count ? 60 : 8)
  }
  const three = x => +x.toPrecision(3)
  return bands.map(b => ({ type: b.type, hz: three(Math.exp(b.v[0])), q: +Math.exp(b.v[1]).toFixed(2), db: +b.v[2].toFixed(1) }))
    .sort((a, b) => a.hz - b.hz)
}

// The list of measured headphones, see tools/phones.py.
export function parseList(text) {
  const list = []
  let site, brand
  for (const line of text.split('\n')) {
    if (!line) continue
    if (line[0] === '@') { const [base, by, ear] = line.slice(1).split('\t'); site = { base, by, ear } }
    else if (line[0] === '#') brand = line.slice(1)
    else { const [model, file] = line.split('\t'); const name = `${brand} ${model}`; list.push({ name, key: `${name} ${site.by}`.toLowerCase(), file: file ?? name, site }) }
  }
  return list
}
export function search(list, text, most = 40) {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return []
  const found = list.filter(p => words.every(w => p.key.includes(w)))
  const rank = p => (words.every(w => ` ${p.key} `.includes(` ${w} `)) ? 0 : 1) * 1000 + p.name.length
  return found.sort((a, b) => rank(a) - rank(b)).slice(0, most)
}
export async function measurement(phone, load = fetch) {
  const get = async side => {
    const reply = await load(`${phone.site.base}data/${phone.file.split('/').map(encodeURIComponent).join('/')}${encodeURIComponent(side)}.txt`).catch(() => null)
    return reply?.ok ? parseCurve(await reply.text()) : null
  }
  const both = (await Promise.all([get(' L'), get(' R')])).filter(Boolean)
  if (!both.length) both.push(...[await get('')].filter(Boolean))
  return both.length ? average(both.map(p => resample(p))) : null
}
