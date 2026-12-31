// The frequency response: one curve, a point for each active band and the bass.
import { bandDb, clamp, curve, logSpace } from './dsp.js'

const NS = 'http://www.w3.org/2000/svg', LOW = 20, HIGH = 20000, TOP = 18
const POINTS = 240, MARKS = [30, 60, 100, 200, 500, 1000, 2000, 5000, 10000], FEW = [60, 200, 1000, 5000]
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
  // on: { move(band, changes), bass(changes), add(hz, db), remove(band), select(band) }
  constructor(host, on, t) {
    Object.assign(this, { host, on, t, selected: null, extra: 0 })
    this.svg = el('svg', { class: 'chart', role: 'group' })
    host.prepend(this.svg)
    this.points = new Map()
    new ResizeObserver(() => this.frame()).observe(host)
    this.svg.addEventListener('pointermove', e => this.#hover(e))
    this.svg.addEventListener('dblclick', e => {
      if (e.target.closest('.point')) return
      const box = this.svg.getBoundingClientRect()
      this.on.add(Math.round(this.hz(e.clientX - box.left)), +clamp(this.db(e.clientY - box.top), -15, 15).toFixed(1))
    })
    this.svg.addEventListener('pointerleave', () => this.cross?.setAttribute('visibility', 'hidden'))
  }
  x = hz => this.left + (this.right - this.left) * Math.log(hz / LOW) / Math.log(HIGH / LOW)
  y = db => this.top + (this.bottom - this.top) * (TOP - db) / (2 * TOP)
  hz = x => clamp(LOW * (HIGH / LOW) ** ((x - this.left) / (this.right - this.left)), LOW, HIGH)
  db = y => TOP - 2 * TOP * (y - this.top) / (this.bottom - this.top)

  frame() {
    const { width, height } = this.host.getBoundingClientRect()
    if (!width || !height || width === this.width && height === this.height) return
    Object.assign(this, { width, height, left: 34, right: width - 10, top: 8, bottom: height - 28 })
    const { left, right, top, bottom, svg } = this
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`)
    const stops = (list, more) => list.map(([offset, colour]) => el('stop', { offset, 'stop-color': colour, ...more }))
    svg.replaceChildren(el('defs', {},
      el('clipPath', { id: 'area' }, el('rect', { x: left, y: top, width: right - left, height: bottom - top })),
      el('linearGradient', { id: 'silver', x1: 0, y1: 0, x2: 0, y2: 1 }, ...stops([[0, '#ffffff2b'], [1, '#ffffff00']])),
      el('radialGradient', { id: 'pearl', cx: 0.35, cy: 0.28, r: 0.8 }, ...stops([[0, '#fff'], [0.1, '#c9ced2'], [0.3, '#5d6468'], [0.62, '#23272a'], [1, '#7c747c']]))))
    const plot = svg.appendChild(el('g', { 'clip-path': 'url(#area)' }))
    const grid = plot.appendChild(el('g', { class: 'grid' })), scale = svg.appendChild(el('g', { 'aria-hidden': 'true' }))
    for (const hz of width < 620 ? FEW : MARKS) {
      grid.append(el('path', { d: `M${this.x(hz)} ${top}V${bottom}` }))
      scale.append(el('text', { x: this.x(hz), y: bottom + 21, 'text-anchor': 'middle' }, readable(hz)))
    }
    for (const db of [-12, -6, 0, 6, 12]) {
      grid.append(el('path', { class: db ? '' : 'zero', d: `M${left} ${this.y(db)}H${right}` }))
      scale.append(el('text', { x: left - 9, y: this.y(db) + 5, 'text-anchor': 'end' }, db < 0 ? `−${-db}` : `${db}`))
    }
    this.fill = plot.appendChild(el('path', { class: 'fill' }))
    this.bandLine = plot.appendChild(el('path', { class: 'bandline' }))
    this.line = plot.appendChild(el('path', { class: 'line' }))

    this.cross = svg.appendChild(el('g', { class: 'cross', visibility: 'hidden', 'aria-hidden': 'true' }))
    this.cross.append(el('path'), el('circle', { r: 4 }), el('text'))
    this.handles = svg.appendChild(el('g'))
    this.points.clear()
    if (this.preset) this.draw(this.preset, this.options)
  }

  #path(values) {
    return values.map((db, i) => `${i ? 'L' : 'M'}${this.x(FREQS[i]).toFixed(1)} ${this.y(clamp(db, -40, 40)).toFixed(1)}`).join('')
  }
  draw(preset, options = {}) {
    Object.assign(this, { preset, options })
    if (!this.line) return
    const { rate = 48000, flat = false, extraBass = 0 } = options
    this.values = flat ? FREQS.map(() => 0) : curve(preset, FREQS, rate, -60, extraBass)
    const path = this.#path(this.values)
    this.line.setAttribute('d', path)
    this.fill.setAttribute('d', `${path}L${this.right} ${this.bottom}L${this.left} ${this.bottom}Z`)
    const band = Number.isInteger(this.selected) ? preset.bands[this.selected] : null
    this.bandLine.setAttribute('d', band?.on && !flat ? this.#path(FREQS.map(f => bandDb(band, f, rate))) : '')

    preset.bands.forEach((b, i) => this.#place(i, b.hz, ['peak', 'low', 'high'].includes(b.type) ? b.db : 0, b.on,
      `${this.t('band')} ${i + 1}: ${Math.round(b.hz)} ${this.t('hz', '')}, ${signed(b.db)} ${this.t('db', '')}, Q ${b.q.toFixed(2)}`))
    this.#place('bass', preset.bassHz, preset.bass, true, `${this.t('bass')}: ${preset.bassHz} ${this.t('hz', '')}, ${signed(preset.bass)} ${this.t('db', '')}`)
    this.svg.setAttribute('aria-label', this.t('chart'))
  }
  #at(hz) { return this.values[Math.round((POINTS - 1) * Math.log(hz / LOW) / Math.log(HIGH / LOW))] }

  #place(id, hz, db, on, name) {
    let g = this.points.get(id)
    if (!g) {
      g = el('g', { tabindex: 0, role: 'button', class: id === 'bass' ? 'point basspoint' : 'point' })
      g.append(el('circle', { class: 'hit', r: 20 }), el('circle', { class: 'dot', r: id === 'bass' ? 11 : 7 }))
      if (id === 'bass') g.append(el('text', { x: 18, y: 5 }))
      this.#listen(g, id)
      this.points.set(id, g)
      this.handles.append(g)
    }
    g.setAttribute('transform', `translate(${this.x(hz)} ${this.y(clamp(db, -TOP, TOP))})`)
    if (id === 'bass') g.lastChild.textContent = this.t('bass')
    g.setAttribute('display', on ? '' : 'none')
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
    g.addEventListener('dblclick', () => (id === 'bass' ? this.on.bass({ bass: 0 }) : this.on.remove(id)))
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
      else if (!bass && ['Delete', 'Backspace'].includes(e.key)) this.on.remove(id)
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
