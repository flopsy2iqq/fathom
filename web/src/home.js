// The main page under the wordmark: a string to pull, an example of fitting, a wave with and without
// clipping, and the way from a trial to the installation.
import { Chart, el } from './chart.js'
import { clean } from './dsp.js'
import { GRID, level } from './fit.js'
import { TARGETS } from './targets.js'
import { h } from './ui.js'

const calm = matchMedia('(prefers-reduced-motion: reduce)')
// Runs `on` while the node is on screen and `off` when it leaves.
function watch(node, on, off = () => {}) {
  new IntersectionObserver(list => (list.at(-1).isIntersecting ? on : off)(), { threshold: 0.4 }).observe(node)
  return node
}

const POSES = [[7, 5, 2, -2, 0, 0, 0, 1, 2, 1], [0, 0, -2, -4, 0, 3, 4, 1, 0, 0], [5, 7, 3, 0, -3, -1, 3, 5, 3, 1], [-6, -3, 0, 2, 4, 3, 0, -2, -4, -6]]
function string(t, number) {
  const host = h('div', { class: 'plot' })
  let preset = clean(), timer, pose = 0, touched = false
  const draw = () => chart.draw(preset)
  const chart = new Chart(host, {
    move: (i, changes) => { preset = clean({ bands: preset.bands.map((b, n) => (n === i ? { ...b, ...changes } : b)) }); draw() },
    select: i => { chart.selected = i; draw() },
  }, t, number)
  const next = () => {
    preset = clean({ bands: clean().bands.map((b, i) => ({ ...b, db: POSES[pose][i] })) })
    pose = (pose + 1) % POSES.length
    draw()
  }
  host.addEventListener('pointerdown', () => { touched = true; clearInterval(timer) })
  draw()
  return watch(host, () => { if (!touched) { clearInterval(timer); next(); if (!calm.matches) timer = setInterval(next, 2600) } }, () => clearInterval(timer))
}

// An invented headphone and the ten bands that fit() finds for it.
const BUMPS = [[35, -5, 1.3], [260, 4, 0.9], [1500, -3, 0.6], [3200, 6, 0.35], [5200, -5, 0.3], [8000, 5, 0.25]]
const FOUND = [['peak', 37.3, 1.37, 1.6], ['low', 89.9, 0.76, 3.8], ['peak', 115, 2.36, 0.4], ['peak', 263, 0.91, -3.9], ['peak', 1590, 1.09, 4],
  ['peak', 3220, 2.09, -7.4], ['high', 4200, 1, 0.4], ['peak', 5190, 2.43, 6.6], ['peak', 6600, 4, -0.7], ['peak', 8560, 1.33, -2.8]]
function fitting(t, number) {
  const host = h('div', { class: 'plot', inert: true }), target = TARGETS[0].db.map(x => x / 10)
  const lines = level(target.map((x, i) => x + BUMPS.reduce((sum, [hz, db, wide]) => sum + db * Math.exp(-((Math.log2(GRID[i] / hz) / wide) ** 2)), 0)), target)
  const chart = new Chart(host, {}, t, number)
  const show = on => chart.draw(clean({ bands: FOUND.map(([type, hz, q, db]) => ({ type, hz, q, db: on ? db : 0 })) }), { fitting: lines })
  let timer
  show(calm.matches)
  return watch(host, () => { timer = setTimeout(() => show(true), 700) }, () => { clearTimeout(timer); show(calm.matches) })
}

// A bass note that swells. The stock path cuts it at full scale, Fathom keeps it round.
function wave(cuts) {
  const raw = el('path', { class: 'lost' }), line = el('path', { class: 'line' }), flat = el('path', { class: 'cut' })
  const svg = el('svg', { viewBox: '0 0 600 200', preserveAspectRatio: 'none', 'aria-hidden': 'true' }, el('path', { class: 'limit', d: 'M0 40H600M0 160H600' }), raw, line, flat)
  const xs = Array.from({ length: 201 }, (_, i) => i * 3), y = v => (100 - 60 * v).toFixed(1)
  let running = false
  const draw = time => {
    const s = calm.matches ? 1.75 : time / 1000, size = 1 + 0.55 * Math.sin(s * 0.9), at = x => Math.sin(x / 48 - s * 2.4)
    const path = f => xs.map((x, i) => `${i ? 'L' : 'M'}${x} ${y(f(at(x)))}`).join('')
    line.setAttribute('d', path(v => (cuts ? Math.max(-1, Math.min(1, v * size)) : v * Math.min(1, size))))
    if (cuts) {
      raw.setAttribute('d', path(v => v * size))
      flat.setAttribute('d', xs.slice(1).map((x, i) => { const a = at(xs[i]) * size, b = at(x) * size; return Math.abs(a) > 1 && Math.abs(b) > 1 ? `M${xs[i]} ${y(Math.sign(a))}L${x} ${y(Math.sign(b))}` : '' }).join(''))
    }
    if (running && !calm.matches) requestAnimationFrame(draw)
  }
  draw(0)
  return watch(svg, () => { if (!running) { running = true; requestAnimationFrame(draw) } }, () => { running = false })
}

export function story({ t, number, actions, repo }) {
  const part = (name, ...rest) => h('section', { class: `part ${name}` }, h('div', { class: 'words' }, h('h2', {}, t(`${name}Title`)), h('p', {}, t(`${name}Text`))), ...rest)
  const legend = h('ul', { class: 'legend' }, ['lineResult', 'lineTarget', 'lineHeadphone'].map(key => h('li', {}, t(key))))
  return [
    part('pull', string(t, number)),
    part('match', h('div', {}, fitting(t, number), legend)),
    part('clean', h('div', { class: 'waves' },
      h('figure', {}, wave(true), h('figcaption', {}, h('b', {}, t('stockBend')), t('stockWave'))),
      h('figure', {}, wave(false), h('figcaption', {}, h('b', {}, t('ourBend')), 'Fathom'))), h('p', { class: 'hint' }, t('cleanNote'))),
    h('section', { class: 'part try' }, h('h2', {}, t('tryTitle')), h('ol', {}, ['try1', 'try2', 'try3'].map(key => h('li', {}, t(key)))), h('div', { class: 'row' }, actions())),
    h('footer', {}, h('a', { href: repo }, t('repo')), h('span', {}, t('notTrn'))),
  ]
}
