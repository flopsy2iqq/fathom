// The response drawn like a nautical chart: depth tints under the curve, soundings along it and a
// chequered scale around the frame.
import { LOUD, bandDb, clamp, curve, logSpace } from './dsp.js'

const NS = 'http://www.w3.org/2000/svg', LOW = 20, HIGH = 20000, TOP = 18
const TINTS = [0, 2.5, 5.5, 9.5], POINTS = 240
const OCTAVES = [31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]
const LABELS = { 20: '20', 50: '50', 100: '100', 200: '200', 500: '500', 1000: '1k', 2000: '2k', 5000: '5k', 10000: '10k', 20000: '20k' }
const FREQS = logSpace(POINTS)
const el = (name, attributes = {}, ...children) => {
  const node = document.createElementNS(NS, name)
  for (const [k, v] of Object.entries(attributes)) node.setAttribute(k, v)
  node.append(...children)
  return node
}
export const readable = hz => (hz >= 1000 ? `${+(hz / 1000).toFixed(hz >= 10000 ? 1 : 2)}k` : `${Math.round(hz)}`)
const signed = db => `${db > 0.049 ? '+' : db < -0.049 ? '−' : ''}${Math.abs(db).toFixed(1)}`

export class Chart {
  // on: { move(band, changes), bass(changes), toggle(band), select(band) }
  constructor(host, on, t) {
    Object.assign(this, { host, on, t, selected: null, extra: 0 })
    this.svg = el('svg', { class: 'chart', role: 'group' })
    host.prepend(this.svg)
    this.points = new Map()
    new ResizeObserver(() => this.frame()).observe(host)
    this.svg.addEventListener('pointermove', e => this.#hover(e))
    this.svg.addEventListener('pointerleave', () => this.cross?.setAttribute('visibility', 'hidden'))
  }
  x = hz => this.left + (this.right - this.left) * Math.log(hz / LOW) / Math.log(HIGH / LOW)
  y = db => this.top + (this.bottom - this.top) * (TOP - db) / (2 * TOP)
  hz = x => clamp(LOW * (HIGH / LOW) ** ((x - this.left) / (this.right - this.left)), LOW, HIGH)
  db = y => TOP - 2 * TOP * (y - this.top) / (this.bottom - this.top)

  frame() {
    const { width, height } = this.host.getBoundingClientRect()
    if (!width || !height || width === this.width && height === this.height) return
    Object.assign(this, { width, height, left: 38, right: width - 9, top: 9, bottom: height - 31 })
    const { left, right, top, bottom, svg } = this, small = width < 560
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`)
    svg.replaceChildren()
    svg.append(el('defs', {}, el('clipPath', { id: 'plot' }, el('rect', { x: left, y: top, width: right - left, height: bottom - top }))))
    const plot = el('g', { 'clip-path': 'url(#plot)' })
    plot.append(el('rect', { class: 'land', x: left, y: top, width: right - left, height: bottom - top }))
    this.tints = TINTS.map((_, i) => plot.appendChild(el('path', { class: `tint tint${i}` })))
    const grid = plot.appendChild(el('g', { class: 'grid' }))
    for (const hz of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) grid.append(el('path', { d: `M${this.x(hz)} ${top}V${bottom}` }))
    for (const db of [-12, -6, 0, 6, 12]) grid.append(el('path', { class: db ? '' : 'zero', d: `M${left} ${this.y(db)}H${right}` }))
    this.bandLine = plot.appendChild(el('path', { class: 'bandline' }))
    this.loudLine = plot.appendChild(el('path', { class: 'loudline' }))
    this.line = plot.appendChild(el('path', { class: 'line' }))
    this.soundings = plot.appendChild(el('g', { class: 'soundings', 'aria-hidden': 'true' }))
    this.names = plot.appendChild(el('g', { class: 'names' }))
    svg.append(plot)

    // Chequered scale. Each cell is one step of the axis, so it can be counted.
    const scale = svg.appendChild(el('g', { class: 'scale', 'aria-hidden': 'true' }))
    const steps = []
    for (let d = 10; d < HIGH; d *= 10) for (let i = 1; i < 10; i++) if (d * i >= LOW) steps.push(d * i)
    steps.filter(hz => hz < HIGH).forEach((hz, i, all) => {
      const from = this.x(hz), to = this.x(all[i + 1] ?? HIGH)
      for (const at of [top - 6, bottom]) scale.append(el('rect', { class: i % 2 ? 'cell' : 'cell dark', x: from, y: at, width: to - from, height: 6 }))
    })
    for (let db = -TOP, i = 0; db < TOP; db += 2, i++) for (const at of [left - 6, right]) {
      scale.append(el('rect', { class: i % 2 ? 'cell' : 'cell dark', x: at, y: this.y(db + 2), width: 6, height: this.y(db) - this.y(db + 2) }))
    }
    for (const [hz, label] of Object.entries(LABELS)) {
      if (small && [50, 500, 5000].includes(+hz)) continue
      scale.append(el('text', { x: clamp(this.x(+hz), left + 4, right - 8), y: bottom + 21, 'text-anchor': 'middle' }, label))
    }
    for (const db of [-12, -6, 0, 6, 12]) scale.append(el('text', { x: left - 11, y: this.y(db) + 4, 'text-anchor': 'end' }, db < 0 ? `−${-db}` : `${db}`))

    this.cross = svg.appendChild(el('g', { class: 'cross', visibility: 'hidden', 'aria-hidden': 'true' }))
    this.cross.append(el('path'), el('circle', { r: 4 }), el('text'))
    this.handles = svg.appendChild(el('g'))
    this.points.clear()
    if (this.preset) this.draw(this.preset, this.options)
  }

  #path(values, offset = 0) {
    return values.map((db, i) => `${i ? 'L' : 'M'}${this.x(FREQS[i]).toFixed(1)} ${this.y(clamp(db - offset, -40, 40)).toFixed(1)}`).join('')
  }
  draw(preset, options = {}) {
    Object.assign(this, { preset, options })
    if (!this.line) return
    const { rate = 48000, flat = false, extraBass = 0 } = options
    const quiet = flat ? FREQS.map(() => 0) : curve(preset, FREQS, rate, -60, extraBass)
    const loud = flat ? quiet : curve(preset, FREQS, rate, LOUD)
    this.values = quiet
    const close = `L${this.right} ${this.bottom + 9}L${this.left} ${this.bottom + 9}Z`
    TINTS.forEach((offset, i) => this.tints[i].setAttribute('d', this.#path(quiet, offset) + close))
    this.line.setAttribute('d', this.#path(quiet))
    const splits = loud.some((x, i) => quiet[i] - x > 0.6)
    this.loudLine.setAttribute('d', splits ? this.#path(loud) : '')

    // Soundings follow chart practice: whole decibels large, tenths small and lowered.
    this.soundings.replaceChildren(...OCTAVES.filter((_, i) => this.width >= 560 || i % 2).map(hz => {
      const db = this.#at(hz), [whole, tenth] = Math.abs(db).toFixed(1).split('.')
      const minus = db < -0.049 ? '−' : ''
      return el('text', { x: this.x(hz), y: clamp(this.y(db) + 21, this.top + 16, this.bottom - 8), 'text-anchor': 'middle' }, minus + whole,
        tenth === '0' ? '' : el('tspan', { dy: 4, 'font-size': '.72em' }, tenth))
    }))
    this.names.replaceChildren()
    if (splits) {
      const at = FREQS.findIndex(hz => hz > 24)
      this.names.append(el('text', { x: this.x(24), y: Math.max(this.y(quiet[at]) - 9, this.top + 16) }, this.t('quietLine')),
        el('text', { x: this.x(24), y: this.y(loud[at]) + 17 }, this.t('loudLine')))
    }
    const band = this.selected === null || this.selected === 'bass' ? null : preset.bands[this.selected]
    this.bandLine.setAttribute('d', band?.on && !flat ? this.#path(FREQS.map(f => bandDb(band, f, rate))) : '')

    preset.bands.forEach((b, i) => this.#place(i, `${i + 1}`, b.hz, ['peak', 'low', 'high'].includes(b.type) ? b.db : 0, b.on,
      `${this.t('band')} ${i + 1}: ${Math.round(b.hz)} ${this.t('hz', '')}, ${signed(b.db)} ${this.t('db', '')}, Q ${b.q.toFixed(2)}`))
    this.#place('bass', '', preset.bassHz, preset.bass, true, `${this.t('bass')}: ${preset.bassHz} ${this.t('hz', '')}, ${signed(preset.bass)} ${this.t('db', '')}`)
    this.svg.classList.toggle('flat', flat)
    this.svg.setAttribute('aria-label', this.t('chart'))
  }
  #at(hz) { return this.values[Math.round((POINTS - 1) * Math.log(hz / LOW) / Math.log(HIGH / LOW))] }

  #place(id, label, hz, db, on, name) {
    let g = this.points.get(id)
    if (!g) {
      g = el('g', { tabindex: 0, role: 'button', class: id === 'bass' ? 'point basspoint' : 'point' })
      g.append(el('circle', { class: 'hit', r: 20 }), id === 'bass' ? el('path', { d: 'M0-12L12 0L0 12L-12 0Z' }) : el('circle', { class: 'dot', r: 10.5 }))
      if (id !== 'bass') g.append(el('text', { 'text-anchor': 'middle', y: 4.5 }, label))
      this.#listen(g, id)
      this.points.set(id, g)
      this.handles.append(g)
    }
    g.setAttribute('transform', `translate(${this.x(hz)} ${this.y(clamp(db, -TOP, TOP))})`)
    g.classList.toggle('off', !on)
    g.classList.toggle('selected', this.selected === id)
    g.setAttribute('aria-label', name)
  }
  #change(id, hz, db) {
    hz = +hz.toFixed(hz < 200 ? 0 : -Math.floor(Math.log10(hz)) + 2 > 0 ? 1 : 0)
    if (id === 'bass') this.on.bass({ bassHz: Math.round(hz), bass: Math.round(clamp(db, 0, 15) * 2) / 2 })
    else this.on.move(id, { hz: Math.round(hz), db: +clamp(db, -15, 15).toFixed(1), on: true })
  }
  #listen(g, id) {
    g.addEventListener('pointerdown', e => {
      if (e.button) return
      e.preventDefault()
      g.focus({ preventScroll: true })
      g.setPointerCapture(e.pointerId)
      this.on.select(id)
      const box = this.svg.getBoundingClientRect(), matrix = g.transform.baseVal[0].matrix
      const dx = matrix.e - (e.clientX - box.left), dy = matrix.f - (e.clientY - box.top)
      let moved = false
      const move = m => {
        if (!moved && Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) < 3) return
        moved = true
        this.#change(id, this.hz(m.clientX - box.left + dx), this.db(m.clientY - box.top + dy))
      }
      const stop = () => { g.removeEventListener('pointermove', move); g.removeEventListener('pointerup', stop); g.removeEventListener('pointercancel', stop) }
      g.addEventListener('pointermove', move)
      g.addEventListener('pointerup', stop)
      g.addEventListener('pointercancel', stop)
    })
    g.addEventListener('focus', () => this.on.select(id))
    g.addEventListener('dblclick', () => (id === 'bass' ? this.on.bass({ bass: 0 }) : this.on.toggle(id)))
    g.addEventListener('wheel', e => {
      if (id === 'bass') return
      e.preventDefault()
      const b = this.preset.bands[id]
      this.on.move(id, { q: +clamp(b.q * (e.deltaY > 0 ? 0.92 : 1.087), 0.1, 10).toFixed(2) })
    }, { passive: false })
    g.addEventListener('keydown', e => {
      const p = this.preset, bass = id === 'bass', hz = bass ? p.bassHz : p.bands[id].hz, db = bass ? p.bass : p.bands[id].db
      const step = 2 ** (1 / (e.shiftKey ? 48 : 12))
      if (e.key === 'ArrowLeft') this.#change(id, Math.min(hz / step, hz - 1), db)
      else if (e.key === 'ArrowRight') this.#change(id, Math.max(hz * step, hz + 1), db)
      else if (e.key === 'ArrowUp') this.#change(id, hz, db + 0.5)
      else if (e.key === 'ArrowDown') this.#change(id, hz, db - 0.5)
      else if (!bass && ['+', '=', '-'].includes(e.key)) this.on.move(id, { q: +clamp(p.bands[id].q * (e.key === '-' ? 0.92 : 1.087), 0.1, 10).toFixed(2) })
      else if (!bass && ['Delete', 'Backspace', ' ', 'Enter'].includes(e.key)) this.on.toggle(id)
      else return
      e.preventDefault()
    })
  }
  #hover(e) {
    const box = this.svg.getBoundingClientRect(), x = e.clientX - box.left
    if (!this.cross || !this.values || e.buttons || x < this.left || x > this.right) return this.cross?.setAttribute('visibility', 'hidden')
    const hz = this.hz(x), db = this.#at(hz), [line, dot, text] = this.cross.children, y = this.y(clamp(db, -TOP, TOP))
    line.setAttribute('d', `M${x} ${this.top}V${this.bottom}`)
    dot.setAttribute('cx', x)
    dot.setAttribute('cy', y)
    const flip = x > this.right - 130
    text.setAttribute('x', x + (flip ? -9 : 9))
    text.setAttribute('y', this.top + 18)
    text.setAttribute('text-anchor', flip ? 'end' : 'start')
    text.textContent = `${readable(hz)} ${this.t('hz', '')}  ${signed(db)} ${this.t('db', '')}`
    this.cross.setAttribute('visibility', 'visible')
  }
}
