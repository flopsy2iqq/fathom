// Small DOM helpers and the controls every panel is made of.
import { clamp } from './dsp.js'

export function h(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue
    if (k.startsWith('on')) node.addEventListener(k.slice(2), v)
    else if (k === 'class' || k.includes('-') || k === 'for' || k === 'role' || k === 'list') node.setAttribute(k, v === true ? '' : v)
    else node[k] = v
  }
  node.append(...children.flat().filter(c => c !== null && c !== undefined && c !== false))
  return node
}
let count = 0
const id = () => `c${++count}`

// Every control returns { node, show(value) }. show() never calls back.
export function slider({ label, hint, limits: [min, max, step, normal], format, input, ends, enabled = true }) {
  const name = id(), output = h('output', { for: name }), note = hint && h('p', { class: 'hint', id: `${name}h` }, hint)
  const range = h('input', { type: 'range', id: name, min, max, step, disabled: !enabled, 'aria-describedby': note && note.id,
    oninput: () => { show(+range.value); input(+range.value) },
    ondblclick: () => { if (normal !== undefined) { show(normal); input(normal) } } })
  function show(value) {
    if (+range.value !== value) range.value = value
    // The bright part of the line runs from zero, which may lie in the middle.
    const at = x => 100 * (clamp(x, min, max) - min) / (max - min)
    range.style.setProperty('--from', `${at(Math.min(0, value))}%`)
    range.style.setProperty('--to', `${at(Math.max(0, value))}%`)
    output.textContent = format(value)
    range.setAttribute('aria-valuetext', output.textContent)
  }
  return { node: h('div', { class: 'control' }, h('label', { for: name }, label), output, range, ends && h('p', { class: 'ends', 'aria-hidden': 'true' }, ends.map(x => h('span', {}, x))), note), show }
}
export function select({ label, hint, options, input, enabled = true }) {
  const name = id(), note = hint && h('p', { class: 'hint', id: `${name}h` }, hint)
  const box = h('select', { id: name, disabled: !enabled, 'aria-describedby': note && note.id, onchange: () => input(+box.value) },
    options.map(([value, text, off]) => h('option', { value, disabled: off }, text)))
  return { node: h('div', { class: 'control pick' }, h('label', { for: name }, label), box, note), show: value => { box.value = value } }
}
export function check({ label, hint, input, enabled = true }) {
  const box = h('input', { type: 'checkbox', disabled: !enabled, onchange: () => input(box.checked) })
  return { node: h('div', { class: 'control' }, h('label', { class: 'check' }, box, label), hint && h('p', { class: 'hint' }, hint)), show: value => { box.checked = value } }
}
export const button = (text, onclick, props = {}) => h('button', { type: 'button', onclick, ...props }, text)

export function download(name, data, type = 'application/octet-stream') {
  const url = URL.createObjectURL(new Blob([data], { type }))
  h('a', { href: url, download: name }).click()
  setTimeout(() => URL.revokeObjectURL(url), 10000)
}
export const openFile = accept => new Promise(done => {
  const input = h('input', { type: 'file', accept, onchange: () => done(input.files[0]) })
  input.click()
})
