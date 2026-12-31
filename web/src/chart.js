// The equalizer as a string of ten pearls. Every pearl lies on the response curve, and pulling it
// bends the curve until it passes through the pointer. Changes from elsewhere (another preset, undo,
// fitting) move the string like a spring.
import { clamp, curve, hasGain, logSpace, works } from './dsp.js'
import { GRID } from './fit.js'

const NS = 'http://www.w3.org/2000/svg', LOW = 20, HIGH = 20000, TOP = 18, POINTS = 240
const FREQS = logSpace(POINTS)
// Six equal parts of the scale. Each has a name in plain words.
export const ZONES = ['rumble', 'punch', 'body', 'speaking', 'detail', 'air']
const EDGES = ['20', '60', '200', '600', '2k', '6k', '20k']
export const zoneOf = hz => clamp(Math.floor(Math.log(hz / LOW) / Math.log(HIGH / LOW) * 6), 0, 5)
export const el = (name, attributes = {}, ...children) => {
  const node = document.createElementNS(NS, name)
  for (const [k, v] of Object.entries(attributes)) node.setAttribute(k, v)
  node.append(...children)
  return node
}
const calm = matchMedia('(prefers-reduced-motion: reduce)')
const STIFF = 230, DAMP = 23 // settles in a third of a second with a slight swing
const place = b => [Math.log(b.hz), hasGain(b) ? b.db : 0, Math.log(b.q)]

export class Chart {
  // on: { move(band, changes), select(band) }, number: how the page writes a number
  constructor(host, on, t, number = String) {
    Object.assign(this, { host, on, t, number, selected: null, held: null, now: null, speed: null, flatness: 0 })
    this.svg = el('svg', { class: 'chart', role: 'group' })
    host.prepend(this.svg)
    this.points = new Map()
    new ResizeObserver(() => this.frame()).observe(host)
    // The ring around a focused pearl is for the keyboard.
    this.svg.addEventListener('pointerdown', () => this.svg.classList.add('mouse'), true)
    addEventListener('keydown', () => this.svg.classList.remove('mouse'), true)
    this.svg.addEventListener('pointermove', e => this.#hover(e))
    this.svg.addEventListener('pointerleave', () => this.cross?.setAttribute('visibility', 'hidden'))
  }
  x = hz => this.left + (this.right - this.left) * Math.log(hz / LOW) / Math.log(HIGH / LOW)
  y = db => this.top + (this.bottom - this.top) * (TOP - db) / (2 * TOP)
  hz = x => clamp(LOW * (HIGH / LOW) ** ((x - this.left) / (this.right - this.left)), LOW, HIGH)
  db = y => TOP - 2 * TOP * (y - this.top) / (this.bottom - this.top)
  signed = db => `${db > 0.049 ? '+' : db < -0.049 ? '−' : ''}${this.number(+Math.abs(db).toFixed(1))}`
  readable = hz => (hz >= 1000 ? `${this.number(+(hz / 1000).toFixed(hz >= 10000 ? 1 : 2))} ${this.t('khz')}` : `${Math.round(hz)} ${this.t('hz', '')}`)

  frame() {
    const { width, height } = this.host.getBoundingClientRect()
    if (!width || !height || width === this.width && height === this.height && this.lang === this.t('chart')) return
    const narrow = width < 620
    Object.assign(this, { width, height, lang: this.t('chart'), left: 40, right: width - 14, top: 8, bottom: height - 34 })
    const { left, right, top, bottom, svg } = this
    svg.classList.toggle('narrow', narrow)
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`)
    const stops = list => list.map(([offset, colour]) => el('stop', { offset, 'stop-color': colour }))
    svg.replaceChildren(el('defs', {},
      el('clipPath', { id: 'area' }, el('rect', { x: left, y: top, width: right - left, height: bottom - top })),
      el('radialGradient', { id: 'halo' }, ...stops([[0, '#ffffff99'], [0.45, '#ffffff33'], [1, '#ffffff00']])),
      el('radialGradient', { id: 'pearl', cx: 0.35, cy: 0.28, r: 0.8 }, ...stops([[0, '#fff'], [0.1, '#c9ced2'], [0.3, '#5d6468'], [0.62, '#23272a'], [1, '#7c747c']]))))
    const plot = svg.appendChild(el('g', { 'clip-path': 'url(#area)' }))
    const grid = plot.appendChild(el('g', { class: 'grid' })), scale = svg.appendChild(el('g', { class: 'scale', 'aria-hidden': 'true' }))
    const step = (right - left) / 6
    this.zones = ZONES.map((name, i) => {
      const middle = left + step * (i + 0.5)
      plot.insertBefore(el('rect', { class: 'zone', x: left + step * i, y: top, width: step, height: bottom - top }), grid)
      return [plot.children[i], scale.appendChild(el('text', { class: 'zonename', x: middle, y: bottom + 25, 'text-anchor': 'middle' }, this.t(name)))]
    })
    EDGES.forEach((label, i) => {
      if (i && i < 6) grid.append(el('path', { d: `M${left + step * i} ${top}V${bottom}` }))
      if (!narrow) scale.append(el('text', { x: left + step * i, y: bottom + 25, 'text-anchor': i === 6 ? 'end' : i ? 'middle' : 'start' }, label))
    })
    for (const db of [-12, -6, 0, 6, 12]) {
      grid.append(el('path', { class: db ? '' : 'zero', d: `M${left} ${this.y(db)}H${right}` }))
      scale.append(el('text', { x: left - 9, y: this.y(db) + 5, 'text-anchor': 'end' }, db < 0 ? `−${-db}` : db ? `+${db}` : '0'))
    }
    scale.append(el('text', { class: 'way', x: left + 10, y: top + 16 }, this.t('louder')), el('text', { class: 'way', x: left + 10, y: bottom - 9 }, this.t('quieter')))
    this.fill = plot.appendChild(el('path', { class: 'fill' }))
    this.headphone = plot.appendChild(el('path', { class: 'headphone' }))
    this.target = plot.appendChild(el('path', { class: 'target' }))
    this.line = plot.appendChild(el('path', { class: 'line' }))
    this.cross = svg.appendChild(el('g', { class: 'cross', visibility: 'hidden', 'aria-hidden': 'true' }))
    this.cross.append(el('path'), el('circle', { r: 4 }), el('text'))
    this.handles = svg.appendChild(el('g', { class: 'handles' }))
    this.points.clear()
    if (this.preset) this.#paint()
  }

  // Straight string, so that the next draw() swings it into shape.
  rest(preset) {
    if (calm.matches) return
    this.now = preset.bands.map(b => [Math.log(b.hz), 0, Math.log(b.q)])
    this.speed = this.now.map(() => [0, 0, 0])
  }
  draw(preset, options = {}) {
    Object.assign(this, { preset, options })
    const goal = preset.bands.map(place), still = !this.now || calm.matches || document.hidden
    if (still) { this.now = goal; this.speed = goal.map(() => [0, 0, 0]); this.flatness = options.flat ? 1 : 0 }
    else if (this.held !== null) { this.now[this.held] = goal[this.held]; this.speed[this.held] = [0, 0, 0] }
    if (this.line) this.#paint()
    if (!still && !this.moving && this.#far()) {
      this.moving = true
      let last = performance.now()
      const step = time => {
        this.#swing(clamp((time - last) / 1000, 0.001, 0.032))
        last = time
        this.moving = this.#far()
        if (!this.moving) { this.now = this.preset.bands.map(place); this.flatness = this.options.flat ? 1 : 0 }
        if (this.line) this.#paint()
        if (this.moving) requestAnimationFrame(step)
      }
      requestAnimationFrame(step)
    }
  }
  #far() {
    return Math.abs(this.flatness - (this.options.flat ? 1 : 0)) > 0.002 ||
      this.preset.bands.some((b, i) => place(b).some((x, k) => Math.abs(x - this.now[i][k]) > 0.004 || Math.abs(this.speed[i][k]) > 0.05))
  }
  #swing(dt) {
    for (let n = 0; n < 2; n++) {
      this.preset.bands.forEach((b, i) => place(b).forEach((goal, k) => {
        this.speed[i][k] += (STIFF * (goal - this.now[i][k]) - DAMP * this.speed[i][k]) * dt / 2
        this.now[i][k] += this.speed[i][k] * dt / 2
      }))
    }
    this.flatness += ((this.options.flat ? 1 : 0) - this.flatness) * (1 - Math.exp(-dt / 0.07))
  }

  #path(values, freqs = FREQS) {
    return values.map((db, i) => `${i ? 'L' : 'M'}${this.x(freqs[i]).toFixed(1)} ${this.y(clamp(db, -40, 40)).toFixed(1)}`).join('')
  }
  #paint() {
    const { rate = 48000, extraBass = 0, fitting = null } = this.options, share = 1 - this.flatness
    const shown = { ...this.preset, pre: 0, bands: this.preset.bands.map((b, i) => {
      const [hz, db, q] = this.now[i]
      return { type: b.type, hz: Math.exp(hz), db: Math.abs(db) < 0.02 ? 0 : clamp(db, -20, 20), q: Math.exp(q) }
    }) }
    this.values = curve(shown, FREQS, rate, -60, extraBass).map(db => db * share)
    // While fitting, the line is the headphone with the equalizer, next to the bare headphone and the target.
    const eq = fitting && curve(shown, GRID, rate)
    const path = fitting ? this.#path(fitting.measured.map((db, i) => db + eq[i]), GRID) : this.#path(this.values)
    this.line.setAttribute('d', path)
    this.svg.classList.toggle('fitting', !!fitting)
    if (fitting) {
      this.headphone.setAttribute('d', this.#path(fitting.measured, GRID))
      this.target.setAttribute('d', this.#path(fitting.target, GRID))
    } else this.fill.setAttribute('d', `${path}L${this.right} ${this.y(0)}L${this.left} ${this.y(0)}Z`)
    shown.bands.forEach((b, i) => this.#place(i, b, this.#at(b.hz) + this.#bare(b.hz)))
    this.#labels()
    const zone = Number.isInteger(this.selected) && !fitting ? zoneOf(this.preset.bands[this.selected].hz) : -1
    this.zones.forEach((pair, i) => pair.forEach(node => node.classList.toggle('on', i === zone)))
    this.svg.setAttribute('aria-label', this.t('chart'))
  }
  #at(hz) { return this.values[clamp(Math.round((POINTS - 1) * Math.log(hz / LOW) / Math.log(HIGH / LOW)), 0, POINTS - 1)] }

  // While fitting, the pearls lie on the line of the headphone too.
  #bare(hz) {
    const { fitting } = this.options
    if (!fitting) return 0
    const x = clamp(Math.log(hz / GRID[0]) / Math.log(GRID.at(-1) / GRID[0]), 0, 1) * (GRID.length - 1), i = Math.min(GRID.length - 2, Math.floor(x))
    return fitting.measured[i] + (fitting.measured[i + 1] - fitting.measured[i]) * (x - i)
  }

  #place(id, b, db) {
    let g = this.points.get(id)
    if (!g) {
      g = el('g', { tabindex: 0, role: 'button', class: 'point', style: `--n:${id}` })
      g.append(el('path', { class: 'stem' }), el('circle', { class: 'halo', r: 30, fill: 'url(#halo)' }), el('circle', { class: 'hit', r: 20 }), el('circle', { class: 'dot', r: 10 }), el('text', { 'text-anchor': 'middle' }))
      this.#listen(g, id)
      this.points.set(id, g)
      this.handles.append(g)
    }
    const real = this.preset.bands[id], x = this.x(b.hz), y = this.y(clamp(db, -TOP, TOP))
    g.at = { x, y, db }
    g.setAttribute('transform', `translate(${x} ${y})`)
    g.children[0].setAttribute('d', `M0 0V${this.y(0) - y}`)
    g.classList.toggle('idle', !works(real))
    g.classList.toggle('selected', this.selected === id)
    g.setAttribute('aria-label', `${this.t('band')} ${id + 1}: ${this.readable(real.hz)}, ${this.signed(real.db)} ${this.t('db', '')}, Q ${real.q.toFixed(2)}`)
  }
  // The height of the curve at every pearl that does something. Where two would collide, the smaller one stays silent.
  #labels() {
    const all = [...this.points].map(([id, g]) => ({ id, g, b: this.preset.bands[id] }))
    const said = []
    for (const p of all.sort((a, b) => (b.id === this.selected) - (a.id === this.selected) || Math.abs(b.b.db) - Math.abs(a.b.db))) {
      const { x, y, db } = p.g.at, below = db < 0, off = (below ? 30 : -19) + (p.id === this.selected ? (below ? 5 : -5) : 0), ty = y + off
      const speak = hasGain(p.b) && p.b.db !== 0 && (p.id === this.selected || said.every(s => Math.abs(s.x - x) > 44 || Math.abs(s.ty - ty) > 18) && all.every(o => o === p || Math.abs(o.g.at.x - x) > 24 || Math.abs(o.g.at.y - ty) > 16))
      const text = p.g.lastChild
      text.textContent = speak ? this.signed(db) : ''
      text.setAttribute('y', off)
      if (speak) said.push({ x, ty })
    }
  }

  #change(id, hz, db) {
    this.held = id
    this.on.move(id, { hz: Math.round(hz), ...(hasGain(this.preset.bands[id]) && { db: +clamp(db, -15, 15).toFixed(1) }) })
  }
  // The gain that brings the whole curve to `db` at `hz`. A shelf reaches half its gain at its corner.
  #pull(id, hz, db) {
    const p = this.preset, b = p.bands[id], { rate = 48000, extraBass = 0 } = this.options
    const others = curve({ ...p, pre: 0, bands: p.bands.map((x, i) => (i === id ? { type: 'peak', hz, q: 1, db: 0 } : x)) }, [hz], rate, -60, extraBass)[0]
    this.#change(id, hz, (db - this.#bare(hz) - others) * (b.type === 'peak' ? 1 : 2))
  }
  #listen(g, id) {
    g.addEventListener('pointerdown', e => {
      if (e.button || this.held !== null) return
      e.preventDefault()
      g.focus({ preventScroll: true })
      g.setPointerCapture(e.pointerId)
      this.on.select(id)
      const box = this.svg.getBoundingClientRect(), dx = g.at.x - (e.clientX - box.left), dy = g.at.y - (e.clientY - box.top)
      let moved = false
      this.held = id
      this.svg.classList.add('pulling')
      const move = m => {
        if (!moved && Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) < 3) return
        moved = true
        this.#pull(id, this.hz(m.clientX - box.left + dx), this.db(m.clientY - box.top + dy))
      }
      const stop = () => {
        this.held = null
        this.svg.classList.remove('pulling')
        g.removeEventListener('pointermove', move)
        g.removeEventListener('lostpointercapture', stop)
      }
      g.addEventListener('pointermove', move)
      g.addEventListener('lostpointercapture', stop)
    })
    g.addEventListener('focus', () => this.on.select(id))
    g.addEventListener('dblclick', () => this.on.move(id, hasGain(this.preset.bands[id]) ? { db: 0 } : { type: 'peak', db: 0 }))
    g.addEventListener('wheel', e => {
      e.preventDefault()
      this.on.move(id, { q: +clamp(this.preset.bands[id].q * (e.deltaY > 0 ? 0.92 : 1.087), 0.1, 10).toFixed(2) })
    }, { passive: false })
    g.addEventListener('keydown', e => {
      const { hz, db, q } = this.preset.bands[id], step = 2 ** (1 / (e.shiftKey ? 48 : 12))
      if (e.key === 'ArrowLeft') this.#change(id, Math.min(hz / step, hz - 1), db)
      else if (e.key === 'ArrowRight') this.#change(id, Math.max(hz * step, hz + 1), db)
      else if (e.key === 'ArrowUp') this.#change(id, hz, db + 0.5)
      else if (e.key === 'ArrowDown') this.#change(id, hz, db - 0.5)
      else if (['+', '=', '-'].includes(e.key)) this.on.move(id, { q: +clamp(q * (e.key === '-' ? 0.92 : 1.087), 0.1, 10).toFixed(2) })
      else if (['Delete', 'Backspace'].includes(e.key)) this.on.move(id, { db: 0 })
      else return
      this.held = null
      e.preventDefault()
    })
  }
  #hover(e) {
    const box = this.svg.getBoundingClientRect(), x = e.clientX - box.left
    if (!this.cross || !this.values || e.buttons || this.options.fitting || e.target.closest('.point') || x < this.left || x > this.right) return this.cross?.setAttribute('visibility', 'hidden')
    const hz = this.hz(x), db = this.#at(hz), [line, dot, text] = this.cross.children, y = this.y(clamp(db, -TOP, TOP))
    line.setAttribute('d', `M${x} ${this.top}V${this.bottom}`)
    dot.setAttribute('cx', x)
    dot.setAttribute('cy', y)
    const flip = x > this.right - 170
    text.setAttribute('x', x + (flip ? -9 : 9))
    text.setAttribute('y', this.top + 16)
    text.setAttribute('text-anchor', flip ? 'end' : 'start')
    text.textContent = `${this.readable(hz)}, ${this.signed(db)} ${this.t('db', '')}`
    this.cross.setAttribute('visibility', 'visible')
  }
}
