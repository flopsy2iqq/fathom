// The equalizer as a string of ten pearls. Every pearl lies on the response curve, and pulling it
// bends the curve until it passes through the pointer.
import { bandDb, clamp, curve, hasGain, logSpace, works } from './dsp.js'
import { GRID } from './fit.js'

const NS = 'http://www.w3.org/2000/svg', LOW = 20, HIGH = 20000, TOP = 18
const POINTS = 240, MARKS = [30, 60, 100, 200, 500, 1000, 2000, 5000, 10000], FEW = [60, 200, 1000, 5000]
const FREQS = logSpace(POINTS)
export const el = (name, attributes = {}, ...children) => {
  const node = document.createElementNS(NS, name)
  for (const [k, v] of Object.entries(attributes)) node.setAttribute(k, v)
  node.append(...children)
  return node
}
export const readable = hz => (hz >= 1000 ? `${+(hz / 1000).toFixed(hz >= 10000 ? 1 : 2)}k` : `${Math.round(hz)}`)
const signed = db => `${db > 0.049 ? '+' : db < -0.049 ? '−' : ''}${Math.abs(db).toFixed(1)}`

export class Chart {
  // on: { move(band, changes), select(band) }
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
    Object.assign(this, { width, height, left: 34, right: width - 10, top: 8, bottom: height - 28 })
    const { left, right, top, bottom, svg } = this
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`)
    const stops = (list, more) => list.map(([offset, colour]) => el('stop', { offset, 'stop-color': colour, ...more }))
    svg.replaceChildren(el('defs', {},
      el('clipPath', { id: 'area' }, el('rect', { x: left, y: top, width: right - left, height: bottom - top })),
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
    this.headphone = plot.appendChild(el('path', { class: 'headphone' }))
    this.target = plot.appendChild(el('path', { class: 'target' }))
    this.line = plot.appendChild(el('path', { class: 'line' }))

    this.cross = svg.appendChild(el('g', { class: 'cross', visibility: 'hidden', 'aria-hidden': 'true' }))
    this.cross.append(el('path'), el('circle', { r: 4 }), el('text'))
    this.handles = svg.appendChild(el('g'))
    this.points.clear()
    if (this.preset) this.draw(this.preset, this.options)
  }

  #path(values, freqs = FREQS) {
    return values.map((db, i) => `${i ? 'L' : 'M'}${this.x(freqs[i]).toFixed(1)} ${this.y(clamp(db, -40, 40)).toFixed(1)}`).join('')
  }
  draw(preset, options = {}) {
    Object.assign(this, { preset, options })
    if (!this.line) return
    const { rate = 48000, flat = false, extraBass = 0, fitting = null } = options, level = { ...preset, pre: 0 }
    this.values = flat ? FREQS.map(() => 0) : curve(level, FREQS, rate, -60, extraBass)
    // While fitting, the line is the headphone with the equalizer, next to the bare headphone and the target.
    const eq = fitting && curve(level, GRID, rate)
    const path = fitting ? this.#path(fitting.measured.map((db, i) => db + eq[i]), GRID) : this.#path(this.values)
    this.line.setAttribute('d', path)
    this.fill.setAttribute('d', fitting ? '' : `${path}L${this.right} ${this.y(0)}L${this.left} ${this.y(0)}Z`)
    this.headphone.setAttribute('d', fitting ? this.#path(fitting.measured, GRID) : '')
    this.target.setAttribute('d', fitting ? this.#path(fitting.target, GRID) : '')
    this.handles.setAttribute('display', fitting ? 'none' : '')
    const band = Number.isInteger(this.selected) ? preset.bands[this.selected] : null
    this.bandLine.setAttribute('d', band && works(band) && !flat && !fitting ? this.#path(FREQS.map(f => bandDb(band, f, rate))) : '')
    preset.bands.forEach((b, i) => this.#place(i, b, this.#at(b.hz)))
    this.svg.setAttribute('aria-label', this.t('chart'))
  }
  #at(hz) { return this.values[Math.round((POINTS - 1) * Math.log(hz / LOW) / Math.log(HIGH / LOW))] }

  #place(id, b, db) {
    let g = this.points.get(id)
    if (!g) {
      g = el('g', { tabindex: 0, role: 'button', class: 'point' })
      g.append(el('circle', { class: 'hit', r: 20 }), el('circle', { class: 'dot', r: 10 }))
      this.#listen(g, id)
      this.points.set(id, g)
      this.handles.append(g)
    }
    g.setAttribute('transform', `translate(${this.x(b.hz)} ${this.y(clamp(db, -TOP, TOP))})`)
    g.classList.toggle('idle', !works(b))
    g.classList.toggle('selected', this.selected === id)
    g.setAttribute('aria-label', `${this.t('band')} ${id + 1}: ${Math.round(b.hz)} ${this.t('hz', '')}, ${signed(b.db)} ${this.t('db', '')}, Q ${b.q.toFixed(2)}`)
  }
  #change(id, hz, db) { this.on.move(id, { hz: Math.round(hz), ...(hasGain(this.preset.bands[id]) && { db: +clamp(db, -15, 15).toFixed(1) }) }) }
  // The gain that brings the whole curve to `db` at `hz`. A shelf reaches half its gain at its corner.
  #pull(id, hz, db) {
    const p = this.preset, b = p.bands[id], { rate = 48000, extraBass = 0 } = this.options
    const others = curve({ ...p, pre: 0, bands: p.bands.map((x, i) => (i === id ? { type: 'peak', hz, q: 1, db: 0 } : x)) }, [hz], rate, -60, extraBass)[0]
    this.#change(id, hz, (db - others) * (b.type === 'peak' ? 1 : 2))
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
        this.#pull(id, this.hz(m.clientX - box.left + dx), this.db(m.clientY - box.top + dy))
      }
      const stop = () => { g.removeEventListener('pointermove', move); g.removeEventListener('pointerup', stop); g.removeEventListener('pointercancel', stop) }
      g.addEventListener('pointermove', move)
      g.addEventListener('pointerup', stop)
      g.addEventListener('pointercancel', stop)
    })
    g.addEventListener('focus', () => this.on.select(id))
    g.addEventListener('dblclick', () => this.on.move(id, hasGain(this.preset.bands[id]) ? { db: 0 } : { type: 'peak', db: 0 }))
    g.addEventListener('wheel', e => {
      e.preventDefault()
      const b = this.preset.bands[id]
      this.on.move(id, { q: +clamp(b.q * (e.deltaY > 0 ? 0.92 : 1.087), 0.1, 10).toFixed(2) })
    }, { passive: false })
    g.addEventListener('keydown', e => {
      const { hz, db, q } = this.preset.bands[id]
      const step = 2 ** (1 / (e.shiftKey ? 48 : 12))
      if (e.key === 'ArrowLeft') this.#change(id, Math.min(hz / step, hz - 1), db)
      else if (e.key === 'ArrowRight') this.#change(id, Math.max(hz * step, hz + 1), db)
      else if (e.key === 'ArrowUp') this.#change(id, hz, db + 0.5)
      else if (e.key === 'ArrowDown') this.#change(id, hz, db - 0.5)
      else if (['+', '=', '-'].includes(e.key)) this.on.move(id, { q: +clamp(q * (e.key === '-' ? 0.92 : 1.087), 0.1, 10).toFixed(2) })
      else if (['Delete', 'Backspace'].includes(e.key)) this.on.move(id, { db: 0 })
      else return
      e.preventDefault()
    })
  }
  #hover(e) {
    const box = this.svg.getBoundingClientRect(), x = e.clientX - box.left
    if (!this.cross || !this.values || e.buttons || this.options.fitting || x < this.left || x > this.right) return this.cross?.setAttribute('visibility', 'hidden')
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
