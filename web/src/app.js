import { Chart } from './chart.js'
import { APP, Dac, DacError, PRESETS, hasReport } from './dac.js'
import { LIMITS, LOUD, TYPES, bassAt, clean, encodeName, decodeName, formatEq, fromLink, parseEq, toLink, clamp } from './dsp.js'
import { ROM, Rom, backup, inspect, install, keepBackup, keptBackup, restore, sameUnit } from './rom.js'
import { TEXT } from './text.js'
import { button, check, download, h, openFile, select, slider } from './ui.js'

const $ = name => document.getElementById(name)
const memory = (() => { try { return JSON.parse(localStorage.fathom || '{}') } catch { return {} } })()
const remember = changes => { Object.assign(memory, changes); try { localStorage.fathom = JSON.stringify(memory) } catch { /* private mode */ } }
const REPO = 'https://github.com/flopsy2iqq/fathom'
const COLOURS = ['none', '#d33a2c', '#2f9e44', '#e0b100', '#2f6fd6', '#b33fb5', '#17a2b8', '#ffffff']

let lang = memory.lang ?? (navigator.language?.startsWith('ru') ? 'ru' : 'en')
const t = (key, x, n) => (TEXT[lang][key] ?? key).replace('{x}', x ?? '').replace('{n}', n ?? '').trim()
const decimal = x => (lang === 'ru' ? String(x).replace('.', ',') : String(x))
const inDb = x => t('db', `${x > 0 ? '+' : x < 0 ? '−' : ''}${decimal(Math.abs(x).toFixed(1).replace(/\.0$/, ''))}`)

// Starting points
const band = (type, hz, db, q) => ({ on: true, type, hz, db, q })
const STARTS = {
  flat: { led: 4 },
  punch: { led: 3, bass: 5, bassHz: 130, bassLimit: -3, subsonic: 25, bands: [band('peak', 280, -1.5, 1)] },
  deep: { led: 6, bass: 8, bassHz: 85, harm2: 10, bands: [band('peak', 220, -1.5, 0.9)] },
  abyss: { led: 5, bass: 13, bassHz: 75, bassLimit: -1, harm2: 20, harm3: 10, subsonic: 18, bands: [band('peak', 190, -2, 0.8)] },
  night: { led: 1, bass: 3, bassHz: 100, loud: 80, cross: 30 },
  speakers: { led: 2, bass: 4, bassHz: 100, cross: 60, width: 115 },
  speech: { led: 7, subsonic: 40, bands: [band('low', 160, -4, 0.7), band('peak', 2500, 3, 0.9)] },
}
const starting = key => clean({ name: t(key), ...STARTS[key] })
const ORDER = ['deep', 'abyss', 'punch', 'night', 'speakers', 'speech', 'flat']

const state = {
  link: null, dac: null, rom: null, demo: null, busy: '', progress: 0, message: '',
  slot: 0, presets: [starting('deep'), ...Array(PRESETS - 1).fill(null)], preset: null, saved: true, flat: false, rate: 48000, volume: 0,
  global: { active: 0, light: 0, click1: 1, click2: 0, click3: 0, hold: 0, cap: 0, bassLevel: 2 }, stock: null,
  tab: memory.tab ?? 'bass', test: null, flash: null, agreed: false, finished: null,
  broken: false, // a write failed and the flash was not read since
}
state.preset = state.presets[0]
let undo = [], redo = [], lastEdit = ''

// ---- sending -------------------------------------------------------------------------------
let pending = false, pumping = false, storeTimer, unstored = null
async function pump() {
  if (pumping || !state.dac) return
  pumping = true
  try {
    while (pending && state.dac) {
      pending = false
      if (!await state.dac.play(state.preset, { matched: !!state.test, slot: state.slot })) await follow()
    }
  } catch (e) { fail(e) } finally { pumping = false }
}
// The button changed the preset. Show that one and send all of it, in case an edit slipped in between.
async function follow() {
  const dac = state.dac, active = await dac.active()
  if (active !== state.slot) {
    storeNow()
    if (!state.presets[active]) state.presets = (await dac.loadStore()).presets
    pick(active)
    build()
  }
  dac.forget()
  pending = true
}
// Edits reach the preset memory of the DAC half a second after the last one.
function storeLater() {
  clearTimeout(storeTimer)
  unstored = [state.slot, state.preset]
  storeTimer = setTimeout(storeNow, 500)
}
function storeNow() {
  const job = unstored
  forgetStore()
  if (!job || !live()) return
  state.dac.putPreset(...job).catch(fail)
  keepBank()
}
function forgetStore() {
  clearTimeout(storeTimer)
  unstored = null
}
function send() {
  if (state.dac?.state !== 'fathom') return
  pending = true
  pump()
  storeLater()
}
function change(changes, edit = Object.keys(changes).join()) {
  if (edit !== lastEdit) undo.push(state.preset)
  if (undo.length > 100) undo.shift()
  lastEdit = edit
  clearTimeout(change.timer)
  change.timer = setTimeout(() => { lastEdit = '' }, 700)
  redo = []
  setPreset({ ...state.preset, ...changes })
}
function setPreset(preset) {
  state.preset = clean(preset)
  state.presets[state.slot] = state.preset
  state.saved = false
  send()
  refresh()
}
const changeBand = (i, changes) => change({ bands: state.preset.bands.map((b, n) => (n === i ? { ...b, ...changes } : b)) }, `band${i}${Object.keys(changes)}`)
function step(from, to) {
  if (!from.length) return
  to.push(state.preset)
  lastEdit = ''
  setPreset(from.pop())
  build()
}
const run = work => (...args) => Promise.resolve(work(...args)).catch(fail)
// A slider sends many values. Only the latest one of each setting goes out.
const globals = new Map()
let sending = null
async function setGlobal(name, value) {
  state.global[name] = value
  state.saved = false
  refresh()
  keepBank()
  if (!live()) return
  globals.set(name, value)
  if (!sending) await (sending = sendGlobals())
}
async function sendGlobals() {
  try {
    while (globals.size && live()) {
      const [[name, value]] = globals
      globals.delete(name)
      await state.dac.setGlobal(name, value)
    }
  } finally {
    globals.clear()
    sending = null
  }
}

// ---- messages ------------------------------------------------------------------------------
let toastTimer
function toast(text) {
  $('toast').textContent = text
  $('toast').classList.add('shown')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => $('toast').classList.remove('shown'), 4000)
}
function fail(e) {
  console.error(e)
  const key = `e_${e.code}`
  state.message = TEXT[lang][key] ? t(key) : t('e_other', e.message)
  if (e.code === 'gone' && (state.dac || state.rom)) drop()
  build()
}
function ask(text, action) {
  return new Promise(done => {
    const box = $('dialog'), close = yes => { box.close(); done(yes) }
    box.oncancel = () => done(false)
    box.replaceChildren(h('p', {}, text), h('div', { class: 'row' }, button(action, () => close(true), { class: 'main' }), button(t('cancel'), () => close(false))))
    box.showModal()
  })
}

// ---- connection ----------------------------------------------------------------------------
const hub = () => state.demo ?? navigator.hid
async function connect() {
  const devices = await hub().requestDevice({ filters: [APP, ROM] })
  const device = devices.find(d => d.vendorId === ROM.vendorId || hasReport(d))
  if (device) await attach(device)
}
async function attach(device) {
  if (!device.opened) await device.open().catch(() => { throw new DacError('open') })
  state.message = ''
  state.link = device
  state.stock = null
  if (device.vendorId === ROM.vendorId) {
    state.rom = new Rom(device)
    state.dac = null
    state.flash = state.finished = null
    state.agreed = false
    state.tab = 'firmware'
    build()
    await state.rom.hello()
    return
  }
  state.rom = null
  state.broken = false
  const dac = state.dac = new Dac(device)
  build()
  await dac.identify()
  if (dac.state === 'fathom') await enter()
  else if (dac.state === 'other') state.message = t('e_unsupported')
  state.stock = await dac.stockSettings()
  build()
}
async function enter() {
  const shared = takeShared()
  const dac = state.dac
  await dac.loadStore()
  state.presets = dac.presets
  const used = state.presets.filter(Boolean), fresh = used.length === 1 && used[0].name === 'Flat'
  if (fresh) {
    // A fresh start. Bring back the presets of the last trial, or offer something in every slot.
    const bank = !state.demo && Array.isArray(memory.bank) ? memory.bank.map(p => p && clean(p)) : await firstBank()
    for (const [i, p] of bank.entries()) await dac.putPreset(i, p)
    for (const [name, value] of Object.entries(state.demo ? {} : memory.global ?? {})) if (name !== 'active' && Number.isInteger(value)) await dac.setGlobal(name, value)
    await dac.choose(bank[memory.global?.active] ? memory.global.active : 0)
  }
  state.global = { ...dac.global }
  pick(state.global.active)
  state.saved = true
  undo = []
  if (shared) change(shared)
  meter()
  // Last, because everything else works without it.
  if (fresh && dac.installed) await dac.save().catch(e => { state.saved = false; fail(e) })
}
async function firstBank() {
  const bank = [...ORDER.map(starting), null], old = await state.dac.stockEq()
  if (old.some(b => b.on)) bank[PRESETS - 1] = clean({ name: t('oldEq'), bands: old })
  return bank
}
function keepBank() {
  if (live() && !state.demo) remember({ bank: state.presets, global: state.global })
}
function pick(i) {
  state.slot = state.global.active = i
  state.preset = state.presets[i] ?? clean()
  undo = []
  redo = []
}
function drop() {
  state.dac?.lost()
  state.rom?.lost()
  Object.assign(state, { link: null, dac: null, rom: null, test: null, flat: false, busy: '' })
  $('levels').classList.remove('live')
}
const start = run(async () => {
  Object.assign(state, { busy: 'starting', message: '' })
  build()
  try {
    const blob = state.demo ? demoBlob() : await file('firmware/fathom.bin')
    await state.dac.start(blob, progress)
    await enter()
  } finally { state.busy = '' }
  build()
})
async function file(path) {
  const reply = await fetch(path)
  if (!reply.ok) throw new DacError('blob')
  return new Uint8Array(await reply.arrayBuffer())
}
function demoBlob() {
  const blob = new Uint8Array(8400), d = new DataView(blob.buffer)
  ;[0x4d485446, 0x000100, 0x93a0].forEach((x, i) => d.setUint32(4 * i, x, true))
  return blob
}
async function startDemo() {
  const { FakeDac } = await import('./fake.js')
  state.demo = new FakeDac(undefined, { alive: true })
  listen(state.demo)
  await attach(state.demo.device)
}
function listen(target) {
  target.addEventListener('disconnect', e => {
    if (e.device !== state.link) return
    const leaving = state.busy === 'leaving'
    drop()
    if (!leaving && !state.broken) state.message = t('e_gone') // a failed write has its own message
    build()
  })
  target.addEventListener('connect', run(async e => {
    // Permission for a known DAC remains, so it comes back by itself.
    if (!state.link && (e.device.vendorId === ROM.vendorId || hasReport(e.device))) {
      await new Promise(r => setTimeout(r, 400))
      if (!state.link) await attach(e.device)
    }
  }))
}
function progress(x) {
  state.progress = clamp(x, 0, 1)
  const bar = document.querySelector('progress')
  if (bar) bar.value = state.progress
}
function takeShared() {
  const m = /^#p=([\w-]+)$/.exec(location.hash)
  if (!m) return null
  history.replaceState(null, '', location.pathname)
  try { return fromLink(m[1]) } catch { return null }
}

// ---- meters --------------------------------------------------------------------------------
const level = {}
async function meter() {
  if (meter.on) return
  meter.on = true
  for (let n = 0; state.dac?.state === 'fathom'; n++) {
    try {
      if (!document.hidden) {
        const dac = state.dac, m = await dac.meters()
        showLevels(m)
        if (m.rate && m.rate !== state.rate || m.volume !== state.volume) {
          state.rate = m.rate || state.rate
          state.volume = m.volume
          refresh()
        }
        // The Play button may have changed the preset or the bypass.
        if (n % 6 === 0 && !pending && !pumping && !state.test) {
          if (m.active !== state.slot) {
            await follow()
            pump()
          }
          const flat = await dac.isFlat()
          if (flat !== state.flat && !state.test) { state.flat = flat; refresh() }
        }
      }
      await new Promise(r => setTimeout(r, document.hidden ? 500 : 45))
    } catch (e) {
      if (state.dac?.state === 'fathom') fail(e)
      break
    }
  }
  meter.on = false
}
function buildLevels() {
  const column = key => (level[key] = h('i'), h('div', { class: 'level' }, h('div', { class: 'tube' }, level[key]), h('span', {}, t(key))))
  level.held = h('i')
  level.text = h('p')
  $('levels').setAttribute('aria-label', t('levels'))
  $('levels').replaceChildren(h('div', { class: 'tubes' }, column('input'), column('output'),
    h('ol', { 'aria-hidden': 'true' }, ['0', '−12', '−24', '−36', '−48'].map(x => h('li', {}, x)))), level.text)
  level.output.after(level.held)
}
function showLevels(m) {
  const share = x => clamp(1 + 20 * Math.log10(Math.max(x, 1e-6)) / 48, 0, 1), held = Math.min(1, m.reduction)
  level.input.style.setProperty('--v', share(m.input))
  level.output.style.setProperty('--v', share(m.output))
  level.held.style.setProperty('--v', 1 - share(held))
  const text = m.playing ? [t('rateMeter', decimal(+(m.rate / 1000).toFixed(1))), t('loadMeter', Math.round(100 * m.load)),
    held < 0.944 ? t('held', decimal((20 * Math.log10(held)).toFixed(1)).replace('-', '−')) : ''].filter(Boolean).join('\n') : t('noSound')
  if (level.text.textContent !== text) level.text.textContent = text
  $('levels').classList.toggle('live', m.playing)
}

// ---- page ----------------------------------------------------------------------------------
let bindings = []
const bind = (control, read) => { bindings.push(() => control.show(read())); return control.node }
const param = (key, label, format, more = {}) =>
  bind(slider({ label: t(label), limits: LIMITS[key], format, input: v => change({ [key]: v }), ...more }), () => state.preset[key])
const live = () => state.dac?.state === 'fathom'

const chart = new Chart($('plot'), {
  move: changeBand,
  bass: changes => change(changes),
  toggle: i => changeBand(i, { on: !state.preset.bands[i].on }),
  select: id => { if (chart.selected !== id) { chart.selected = id; refresh() } },
}, t)

function refresh() {
  const p = state.preset
  const extra = live() ? Math.min(p.loud / 10, p.loud / 200 * state.volume / 2) : 0
  chart.draw(p, { rate: state.rate, flat: state.flat && !state.test, extraBass: extra })
  for (const update of bindings) update()
}

function buildBar() {
  const s = state, where = s.demo ? 'demoOn' : s.rom ? 'USB20' : live() ? (s.dac.installed ? 'installedState' : 'trial') : s.dac ? 'stockState' : 'offline'
  $('bar').replaceChildren(
    h('h1', {}, h('img', { src: 'icon.svg', alt: '', width: 30, height: 30 }), 'Fathom'),
    h('p', { class: s.link ? 'state on' : 'state' }, t(where), live() && !s.demo ? ` ${s.dac.fathom}` : ''),
    h('div', { class: 'row' },
      button(t('language'), () => { lang = lang === 'ru' ? 'en' : 'ru'; remember({ lang }); build() }, { class: 'plain', lang: lang === 'ru' ? 'en' : 'ru' }),
      button('', () => {
        const now = document.documentElement.dataset.theme ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'night' : 'day')
        const theme = now === 'night' ? 'day' : 'night'
        document.documentElement.dataset.theme = theme
        remember({ theme })
      }, { class: 'plain theme', 'aria-label': t('theme'), title: t('theme') }),
      s.link ? button(t('disconnect'), run(async () => { const d = s.link; forgetStore(); drop(); s.demo = null; await d.close(); build() }), { disabled: ['reading', 'writing'].includes(s.busy) })
        : button(t('connect'), run(connect), { class: 'main', disabled: !navigator.hid })))
}
function buildNotice() {
  const s = state, parts = []
  if (s.message) parts.push(h('p', { class: 'error', role: 'alert' }, s.message))
  if (s.busy === 'starting') parts.push(h('p', {}, t('starting')), h('progress', { max: 1, value: s.progress }))
  else if (s.dac?.state === 'stock') parts.push(h('div', { class: 'offer' }, h('p', {}, t('startTrialWhy')), button(t('startTrial'), start, { class: 'main big' })))
  else if (!s.link) {
    parts.push(h('div', { class: 'offer' }, h('div', {}, h('h2', {}, t('tagline')), h('p', {}, navigator.hid ? `${t('welcome')} ${t('welcomeMore')}` : t('noHid'))),
      h('div', { class: 'row' }, navigator.hid && button(t('connect'), run(connect), { class: 'main big' }), button(t('demo'), run(startDemo), { class: 'big' }))))
  }
  $('notice').replaceChildren(...parts)
  $('notice').hidden = !parts.length
}
function buildBank() {
  const s = state
  const slots = h('div', { class: 'slots', role: 'tablist', 'aria-label': t('presets') }, s.presets.map((p, i) => {
    const b = button('', run(async () => {
      if (!p) { state.presets[i] = clean({ name: '' }) }
      forgetStore()
      if (live()) {
        await s.dac.putPreset(s.slot, s.preset)
        if (!p) await s.dac.putPreset(i, clean({ name: `${i + 1}` }))
        await s.dac.choose(i)
      }
      pick(i)
      build()
      send()
    }), { role: 'tab', class: p ? 'slot' : 'slot empty', 'aria-selected': i === s.slot ? 'true' : 'false' })
    const name = h('span')
    bindings.push(() => {
      const now = s.presets[i]
      name.textContent = now ? now.name || t('empty') : t('empty')
      b.style.setProperty('--lamp', now?.led ? COLOURS[now.led] : 'transparent')
      b.style.setProperty('--ring', now?.led === 7 ? 'var(--edge)' : 'transparent')
    })
    b.append(h('b', {}, String(i + 1)), name)
    return b
  }))
  const title = h('input', { type: 'text', maxLength: 24, 'aria-label': t('presetName'), spellcheck: false, autocomplete: 'off',
    oninput: () => { const cut = decodeName(encodeName(title.value)); if (cut !== title.value) title.value = cut; change({ name: cut }) } })
  const status = h('p', { class: 'saved' }), back = button(t('undo'), () => step(undo, redo)), forth = button(t('redo'), () => step(redo, undo))
  const save = button(t('savePreset'), run(async () => {
    forgetStore()
    await s.dac.putPreset(s.slot, s.preset)
    await sending
    const where = await s.dac.save()
    s.saved = true
    toast(t(where === 'flash' ? 'savedFlash' : 'savedRam'))
    refresh()
  }), { class: 'main' })
  const compare = button('', run(async () => { s.flat = !s.flat; refresh(); if (live()) await s.dac.bypass(s.flat) }), { class: 'compare' })
  bindings.push(() => {
    if (title !== document.activeElement) title.value = s.preset.name
    status.textContent = s.saved || !live() ? '' : t('unsaved')
    back.disabled = !undo.length
    forth.disabled = !redo.length
    save.disabled = !live()
    compare.textContent = t(s.flat ? 'comparing' : 'compare')
    compare.setAttribute('aria-pressed', s.flat)
  })
  $('bank').replaceChildren(slots, h('div', { class: 'row tools' }, title, compare, h('span', { class: 'space' }), status, back, forth,
    button(t('share'), run(async () => { await navigator.clipboard.writeText(`${location.origin}${location.pathname}#p=${toLink(s.preset)}`); toast(t('shared')) })), save))
}

const PANELS = {
  bass() {
    const left = h('p', { class: 'say' })
    bindings.push(() => {
      const p = state.preset, rest = bassAt(p, LOUD)
      left.textContent = p.bass ? (rest >= p.bass ? t('bassFull') : t('bassNow', inDb(rest))) : ''
    })
    return [
      h('div', { class: 'group lead' }, param('bass', 'boost', inDb, { hint: t('boostHint') }), left),
      h('div', { class: 'group' }, param('bassHz', 'bassHz', x => t('hz', x), { hint: t('bassHzHint') }), param('bassLimit', 'bassLimit', inDb, { hint: t('bassLimitHint') }),
        param('subsonic', 'subsonic', x => (x < 5 ? t('off') : t('hz', x)), { hint: t('subsonicHint') })),
      h('div', { class: 'group' }, param('harm2', 'harm2', x => t('percent', x), { hint: t('harmHint') }), param('harm3', 'harm3', x => t('percent', x)), param('harmHz', 'harmHz', x => t('hz', x))),
      h('details', {}, h('summary', {}, t('timing')), h('div', { class: 'group' }, param('bassAttack', 'bassAttack', x => t('ms', x)), param('bassRelease', 'bassRelease', x => t('ms', x)))),
      h('h3', {}, t('start')), h('p', { class: 'hint' }, t('startHint')),
      startList(),
    ]
  },
  eq() {
    const rows = state.preset.bands.map((_, i) => {
      const cell = (key, label, min, max, stepBy) => {
        const input = h('input', { type: 'number', min, max, step: stepBy, 'aria-label': `${t('band')} ${i + 1}, ${t(label)}`,
          onfocus: () => { chart.selected = i; refresh() },
          onchange: () => { if (input.value !== '') changeBand(i, { [key]: clamp(+input.value, min, max), on: true }) } })
        bindings.push(() => { if (input !== document.activeElement) input.value = +state.preset.bands[i][key].toFixed(2) })
        return h('td', {}, input)
      }
      const on = h('input', { type: 'checkbox', 'aria-label': `${t('band')} ${i + 1}, ${t('on')}`, onchange: () => changeBand(i, { on: on.checked }) })
      const type = h('select', { 'aria-label': `${t('band')} ${i + 1}, ${t('type')}`, onchange: () => changeBand(i, { type: type.value, on: true }) }, TYPES.map(k => h('option', { value: k }, t(k))))
      const row = h('tr', {}, h('th', { scope: 'row' }, h('label', { class: 'check' }, on, String(i + 1))), h('td', {}, type), cell('hz', 'frequency', 20, 20000, 1), cell('db', 'gain', -15, 15, 0.5), cell('q', 'q', 0.1, 10, 0.1))
      bindings.push(() => {
        const b = state.preset.bands[i]
        on.checked = b.on
        type.value = b.type
        row.className = `${b.on ? '' : 'off'} ${chart.selected === i ? 'selected' : ''}`
      })
      return row
    })
    const fast = h('p', { class: 'hint' }, t('fast'))
    bindings.push(() => { fast.hidden = state.rate <= 200000 })
    return [
      h('div', { class: 'row' }, button(t('importEq'), importEq), button(t('exportEq'), () => download(`${state.preset.name || 'fathom'}.txt`, formatEq(state.preset), 'text/plain')),
        state.dac && button(t('fromStock'), run(async () => { change({ bands: await state.dac.stockEq(), pre: 0 }); build() })),
        button(t('resetEq'), () => { change({ bands: [], pre: 0 }); build() })),
      fast, h('p', { class: 'hint' }, t('chartHelp')),
      h('div', { class: 'wide' }, h('table', {}, h('thead', {}, h('tr', {}, ['band', 'type', 'frequency', 'gain', 'q'].map(k => h('th', { scope: 'col' }, t(k), k === 'frequency' ? `, ${t('hz')}` : k === 'gain' ? `, ${t('db')}` : '')))), h('tbody', {}, rows))),
      h('div', { class: 'group' }, param('pre', 'pre', inDb, { hint: t('preHint') })),
    ]
  },
  space: () => [
    h('div', { class: 'group' }, param('cross', 'cross', x => (x ? t('percent', x) : t('off')), { hint: t('crossHint') }), param('crossHz', 'crossHz', x => t('hz', x))),
    h('div', { class: 'group' }, param('width', 'width', x => t('percent', x), { hint: t('widthHint') }),
      param('balance', 'balance', x => (x ? t(x < 0 ? 'balanceLeft' : 'balanceRight', decimal(Math.abs(x))) : t('centre')))),
    h('div', { class: 'group' }, bind(check({ label: t('mono'), input: mono => change({ mono }) }), () => state.preset.mono), bind(check({ label: t('swap'), input: swap => change({ swap }) }), () => state.preset.swap)),
  ],
  volume() {
    const s = state, offset = s.stock?.offset
    return [
      offset ? h('div', { class: 'offer' }, h('p', {}, h('b', {}, t('offset')), ' ', t('offsetHint', decimal(Math.abs(offset)))), button(t('offsetReset'), run(async () => {
        if (offset < 0 && !await ask(t('offsetWarn', decimal(-offset)), t('offsetReset'))) return
        await s.dac.setStock('offset', 0)
        s.stock = await s.dac.stockSettings()
        build()
      }))) : null,
      h('div', { class: 'group' }, param('loud', 'loud', x => (x ? t('percent', x) : t('off')), { hint: t('loudHint') }),
        bind(slider({ label: t('cap'), hint: t('capHint'), limits: [0, 50, 1, 0], format: x => (x ? t('db', `−${x}`) : t('capOff')), input: run(x => setGlobal('cap', 2 * x)) }), () => Math.min(50, s.global.cap / 2))),
      h('div', { class: 'group' }, param('ceiling', 'ceiling', inDb, { hint: t('ceilingHint') }), param('release', 'release', x => t('ms', x))),
    ]
  },
  buttons() {
    const actions = ['none', 'play', 'next', 'previous', 'volUp', 'volDown', 'presetNext', 'presetPrevious', 'bypass', 'bassStep', 'mute', 'voice']
    const tracks = !live() || state.dac.installed
    const press = name => bind(select({ label: t(name), options: actions.map((k, i) => [i, t(k), !tracks && (i === 2 || i === 3)]), input: run(v => setGlobal(name, v)) }), () => state.global[name])
    const lamps = h('div', { class: 'lamps', role: 'radiogroup', 'aria-label': t('lightColour') }, COLOURS.map((colour, i) => {
      const b = button('', () => change({ led: i }), { role: 'radio', 'aria-label': `${t('lightColour')} ${i}`, style: `--lamp:${colour === 'none' ? 'transparent' : colour}` })
      bindings.push(() => b.setAttribute('aria-checked', state.preset.led === i))
      return b
    }))
    return [
      h('p', { class: 'hint' }, t('buttonHint'), tracks ? '' : ` ${t('trackHint')}`),
      h('div', { class: 'group' }, ['click1', 'click2', 'click3', 'hold'].map(press)),
      h('div', { class: 'group' }, bind(select({ label: t('light'), options: ['lightStock', 'lightOff', 'lightPreset', 'lightClip'].map((k, i) => [i, t(k)]), input: run(v => setGlobal('light', v)) }), () => state.global.light),
        h('div', { class: 'control' }, h('span', { class: 'label' }, t('lightColour')), lamps),
        bind(select({ label: t('bassLevel'), options: [[2, t('full')], [1, t('half')], [0, t('off')]], input: run(v => setGlobal('bassLevel', v)) }), () => state.global.bassLevel)),
    ]
  },
  hardware() {
    const s = state
    if (!s.stock) return [h('p', {}, t('welcome'))]
    const pickStock = (name, label, options, hint, warn) => bind(select({ label: t(label), hint: hint && t(hint), options, input: run(async v => {
      if (!warn || !warn(v) || await ask(t('gainWarn'), t('apply'))) await s.dac.setStock(name, v)
      s.stock = await s.dac.stockSettings()
      refresh()
    }) }), () => s.stock[name])
    return [
      h('p', { class: 'hint' }, t('hardwareHint')),
      h('div', { class: 'group' }, pickStock('gain', 'outputGain', [[1, t('gainHigh')], [0, t('gainLow')]], 'gainHint', v => v === 1),
        pickStock('filter', 'filter', [1, 2, 3, 4, 5].map(i => [i, t(`filter${i}`)]), 'filterHint'), pickStock('amp', 'amp', [[1, t('ampH')], [0, t('ampAb')]], 'ampHint')),
      h('div', { class: 'group' }, bind(check({ label: t('lamp'), input: run(v => s.dac.setStock('lamp', v ? 1 : 0).then(() => { s.stock.lamp = v ? 1 : 0 })) }), () => !!s.stock.lamp),
        bind(slider({ label: t('mic'), limits: [-24, 24, 1, 0], format: inDb, input: run(v => { s.stock.mic = v; clearTimeout(s.micTimer); s.micTimer = setTimeout(run(() => s.dac.setStock('mic', v)), 400) }) }), () => clamp(s.stock.mic, -24, 24))),
    ]
  },
  listen() {
    const s = state, test = s.test, N = 8
    if (!live()) return [h('p', {}, t('listenIntro')), h('p', { class: 'hint' }, t('welcome'))]
    const play = async side => {
      test.side = side
      await s.dac.bypass(test.order[test.round] === side)
      build()
    }
    const stop = async result => {
      s.test = null
      s.result = result
      await s.dac.bypass(false)
      s.flat = false
      send()
      build()
    }
    if (!test) {
      const r = s.result
      return [h('p', {}, t('listenIntro')), h('p', { class: 'hint' }, t('listenNeed')),
        r !== undefined && r !== null ? h('div', { class: 'offer' }, h('p', {}, h('b', {}, t('listenResult', r, N)), ' ', t(r >= 7 ? 'listenPrefer' : r <= 1 ? 'listenFlat' : 'listenNone'))) : null,
        button(t('listenStart'), run(async () => {
          const bits = crypto.getRandomValues(new Uint8Array(N))
          s.test = { round: 0, wins: 0, order: [...bits].map(x => (x & 1 ? 'A' : 'B')) }
          send()
          await s.dac.bypass(s.test.order[0] === 'A')
          s.test.side = 'A'
          build()
        }), { class: 'main big' })]
    }
    const choose = side => run(async () => {
      if (test.order[test.round] !== side) test.wins++
      if (++test.round === N) return stop(test.wins)
      await play('A')
    })
    const side = (key, label) => button(t(label), run(() => play(key)), { class: 'big', 'aria-pressed': String(test.side === key) })
    return [h('p', { class: 'say' }, t('listenRound', test.round + 1, N)), h('div', { class: 'row sides' }, side('A', 'listenA'), side('B', 'listenB')),
      h('p', {}, t('listenChoose')), h('div', { class: 'row' }, button(t('chooseA'), choose('A'), { class: 'main' }), button(t('chooseB'), choose('B'), { class: 'main' }), button(t('listenStop'), run(() => stop(null))))]
  },
  firmware() {
    const s = state, busy = !!s.busy
    const work = (name, job) => run(async () => {
      Object.assign(s, { busy: name, progress: 0, message: '' })
      build()
      try { await job() } finally { s.busy = ''; build() }
    })
    const stepBox = (title, text, done, ...children) => h('li', { class: done ? 'done' : '' }, h('h3', {}, t(title)), h('p', { class: 'hint' }, t(text)), h('div', { class: 'row' }, children))
    const atRom = !!s.rom, known = !!s.flash && s.flash.kind !== 'unknown', shelf = s.demo ? (s.demo.shelf ??= {}) : localStorage
    // The jobs take the page's own hash in the demo, because its flash holds no stock code.
    const write = (last, job) => work('writing', async () => {
      const rom = s.rom, hash = s.demo ? await demoHash() : undefined
      s.finished = null
      try {
        const bytes = await job(s.flash.bytes, hash)
        s.flash = { bytes, kind: await inspect(bytes, hash) }
        s.broken = false // every byte was read back
      } catch (e) {
        if (!rom.wrote) throw e
        // What the flash holds now is unknown until somebody reads it.
        s.flash = null
        s.broken = true
        if (e.code === 'gone') throw new DacError('cut', e.message)
        throw new DacError('halfway', e.message)
      }
      s.message = ''
      toast(t(last))
      s.finished = last
    })
    const kept = s.flash?.kind === 'unknown' && keptBackup(shelf)
    return [
      h('p', {}, t('fwIntro')),
      s.broken && !s.flash && !s.message && !busy ? h('p', { class: 'error', role: 'alert' }, t('e_halfway')) : null,
      live() && !s.dac.installed ? h('div', { class: 'offer' }, h('p', {}, h('b', {}, t('fwTrial')), ' ', t('fwTrialText')), button(t('stopTrial'), run(async () => { forgetStore(); await s.dac.stop(); build() }))) : null,
      busy && s.busy !== 'starting' ? h('div', { class: 'offer' }, h('p', { role: 'status' }, t(s.busy === 'writing' ? 'writing' : s.busy === 'reading' ? 'reading' : 'working')), h('progress', { max: 1, value: s.progress })) : null,
      h('ol', { class: 'steps' },
        stepBox('step1', 'step1Text', atRom, button(t('enterUpdate'), run(async () => { s.busy = 'leaving'; build(); await s.dac.enterUpdate() }), { disabled: busy || !s.dac }),
          button(t('connectRom'), run(connect), { disabled: busy && s.busy !== 'leaving' || atRom })),
        stepBox('step2', 'step2Text', !!s.flash, button(t('makeBackup'), work('reading', async () => {
          const bytes = await backup(s.rom, progress), kind = await inspect(bytes, s.demo ? await demoHash(bytes) : undefined)
          s.flash = { bytes, kind }
          s.finished = null
          if (kind !== 'unknown') s.broken = false
          if (kind === 'stock') keepBackup(bytes, shelf)
          const name = `black-pearl-${kind}-${new Date().toISOString().slice(0, 10)}.bin`
          if (!s.demo) download(name, bytes)
          toast(t('backupReady', name))
        }), { disabled: busy || !atRom, class: atRom && !s.flash ? 'main' : '' }), s.flash && h('p', { class: 'hint' }, t(`flash${s.flash.kind[0].toUpperCase()}${s.flash.kind.slice(1)}`))),
        h('li', { class: s.finished ? 'done' : '' }, h('h3', {}, t('step3')), h('p', { class: 'hint' }, t('step3Text')), h('p', { class: 'warning' }, t('risk')),
          bind(check({ label: t('riskAgree'), enabled: !!s.flash && !busy, input: v => { s.agreed = v; build() } }), () => s.agreed),
          h('div', { class: 'row' },
            button(t(s.flash?.kind === 'fathom' ? 'update' : 'install'), write('installDone', async (bytes, hash) => install(s.rom, bytes, s.demo ? demoImage() : await file('firmware/fathom-flash.bin'), progress, hash)),
              { disabled: busy || !known || !s.agreed, class: s.agreed ? 'main' : '' }),
            button(t('remove'), write('removeDone', (bytes, hash) => restore(s.rom, bytes, null, progress, hash)), { disabled: busy || !['fathom', 'interrupted'].includes(s.flash?.kind) || !s.agreed }),
            button(t('restoreFile'), run(async () => {
              const chosen = await openFile('.bin'), saved = new Uint8Array(await chosen.arrayBuffer())
              if (await inspect(saved, s.demo ? await demoHash() : undefined) !== 'stock') { s.message = t('backupBad'); return build() }
              await write('removeDone', (bytes, hash) => restore(s.rom, bytes, saved, progress, hash))()
            }), { disabled: busy || !s.flash || !s.agreed }),
            kept && sameUnit(s.flash.bytes, kept) && button(t('restoreKept'), write('removeDone', (bytes, hash) => restore(s.rom, bytes, kept, progress, hash)), { disabled: busy || !s.agreed, class: s.agreed ? 'main' : '' })),
          s.finished && h('p', { class: 'say' }, t(s.finished))),
        h('li', {}, h('h3', {}, t('step4')), h('div', { class: 'row' }, button(t('reboot'), run(async () => { s.busy = 'leaving'; await s.rom.reboot(); s.busy = '' }), { disabled: busy || !atRom || s.broken, class: s.finished ? 'main' : '' })))),
      h('p', { class: 'hint' }, t('bypassTip')),
    ]
  },
}
function startList() {
  return h('div', { class: 'starts' }, ORDER.map(key => {
    const b = button('', () => { change(starting(key), `start${key}`); build() })
    b.append(h('b', {}, t(key)), h('span', {}, t(`${key}Text`)))
    return b
  }))
}
let demoSum
async function demoHash(bytes) {
  const { sha256 } = await import('./rom.js')
  if (bytes) demoSum ??= await sha256((() => { const a = bytes.slice(0, 0x1f170); a.set([0x8b, 0xe7, 0x1f, 0x8e, 0xb1, 0xc3, 0x41, 0x11], 0x14600); return a })())
  return demoSum
}
function demoImage() {
  const image = new Uint8Array(0x2400), d = new DataView(image.buffer)
  d.setUint32(0x200, 0x4d485446, true)
  d.setUint32(0x204, 8400, true)
  return image
}

function importEq() {
  const box = $('dialog'), text = h('textarea', { rows: 10, 'aria-label': t('importTitle'), spellcheck: false, placeholder: 'Preamp: -5.5 dB\nFilter 1: ON LSC Fc 105 Hz Gain 5.5 dB Q 0.70' })
  const note = h('p', { class: 'error', role: 'alert' })
  box.oncancel = null
  box.replaceChildren(h('h2', {}, t('importTitle')), h('p', { class: 'hint' }, t('importHint')), text, note, h('div', { class: 'row' },
    button(t('apply'), () => {
      const { pre, bands, skipped } = parseEq(text.value)
      if (!bands.length) { note.textContent = t('importNone'); return }
      box.close()
      change({ pre, bands })
      build()
      toast([t('importDone', bands.length), skipped.length ? t('importSkipped', skipped.length) : ''].filter(Boolean).join('. '))
    }, { class: 'main' }),
    button(t('chooseFile'), async () => { const f = await openFile('.txt,.cfg,text/plain'); text.value = await f.text() }), button(t('cancel'), () => box.close())))
  box.showModal()
}

function build() {
  const focus = document.activeElement?.closest('#nav') ? state.tab : null
  document.documentElement.lang = lang
  document.title = t('title')
  bindings = []
  if (!PANELS[state.tab]) state.tab = 'bass'
  buildBar()
  buildNotice()
  buildBank()
  buildLevels()
  $('nav').setAttribute('aria-label', t('title'))
  $('nav').replaceChildren(...Object.keys(PANELS).map(key => button(t(key), () => { state.tab = key; remember({ tab: key }); build() }, { 'aria-current': key === state.tab ? 'page' : null, id: `tab-${key}` })))
  $('panel').replaceChildren(h('h2', {}, t(state.tab)), ...PANELS[state.tab]().filter(Boolean))
  $('foot').replaceChildren(h('a', { href: REPO }, t('repo')))
  if (focus) $(`tab-${focus}`).focus()
  refresh()
}

document.addEventListener('keydown', e => {
  if (!(e.ctrlKey || e.metaKey) || e.target.matches('input[type=text], input[type=number], textarea')) return
  if (e.key === 'z' && !e.shiftKey) step(undo, redo)
  else if (e.key === 'y' || e.key === 'Z' || e.key === 'z') step(redo, undo)
  else return
  e.preventDefault()
})
addEventListener('beforeunload', e => { if (state.busy === 'writing') e.preventDefault() })
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', refresh)

if (location.hash && !navigator.hid) { const shared = takeShared(); if (shared) state.preset = state.presets[0] = shared }
build()
if (navigator.hid) {
  listen(navigator.hid)
  navigator.hid.getDevices().then(run(async list => {
    const device = list.find(d => d.vendorId === APP.vendorId && d.productId === APP.productId && hasReport(d)) ?? list.find(d => d.vendorId === ROM.vendorId)
    if (device) await attach(device)
  }))
}
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => { /* works without it */ })
export { state }
