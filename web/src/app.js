import { Chart, el, zoneOf, ZONES } from './chart.js'
import { APP, Dac, DacError, PRESETS, hasReport } from './dac.js'
import { LIMITS, LOUD, TYPES, BAND_LIMITS, clean, clamp, decodeName, encodeName, formatEq, fromLink, hasGain, lowestLately, mainShelf, parseEq, roomFor, shelfAt, toLink, works } from './dsp.js'
import { fit, level, measurement, parseCurve, parseList, resample, search } from './fit.js'
import { story } from './home.js'
import { ROM, Rom, backup, inspect, install, keepBackup, keptBackup, restore, sameUnit } from './rom.js'
import { scene } from './scene.js'
import { TARGETS } from './targets.js'
import { TEXT } from './text.js'
import { button, check, download, h, openFile, select, slider } from './ui.js'

const $ = name => document.getElementById(name)
const memory = (() => { try { return JSON.parse(localStorage.fathom || '{}') } catch { return {} } })()
const remember = changes => { Object.assign(memory, changes); try { localStorage.fathom = JSON.stringify(memory) } catch { /* private mode */ } }
const REPO = 'https://github.com/flopsy2iqq/fathom'
const COLOURS = ['none', '#d33a2c', '#2f9e44', '#e0b100', '#2f6fd6', '#b33fb5', '#17a2b8', '#ffffff']

let lang = memory.lang ?? (navigator.language?.startsWith('ru') ? 'ru' : 'en')
const t = (key, x, n) => (TEXT[lang][key] ?? key).replace('{x}', x ?? '').replace('{n}', n ?? '').replace(/(\d) (?=дБ|Гц|кГц|мс|dB|Hz|kHz|ms)/g, '$1\u00a0').trim()
const decimal = x => (lang === 'ru' ? String(x).replace('.', ',') : String(x))
const inDb = x => t('db', `${x > 0 ? '+' : x < 0 ? '−' : ''}${decimal(Math.abs(x).toFixed(1).replace(/\.0$/, ''))}`)

// Starting points
const band = (type, hz, db, q) => ({ type, hz, db, q })
const STARTS = {
  flat: { led: 4 },
  lower: { led: 6, bands: [band('low', 105, 8, 0.7), band('peak', 220, -1.5, 0.9)] },
  night: { led: 1, loud: 80, cross: 30 },
  speakers: { led: 2, cross: 60, width: 115 },
  speech: { led: 7, bands: [band('highpass', 40, 0, 0.7), band('low', 160, -4, 0.7), band('peak', 2500, 3, 0.9)] },
}
const starting = key => clean({ name: t(key), ...STARTS[key] })

const state = {
  link: null, dac: null, rom: null, demo: null, busy: '', progress: 0, message: '',
  slot: 0, presets: [starting('flat'), ...Array(PRESETS - 1).fill(null)], preset: null, saved: true, flat: false, rate: 48000, volume: 0,
  global: { active: 0, light: 0, click1: 1, click2: 0, click3: 0, hold: 0, cap: 0, bassLevel: 2 }, stock: null,
  view: 'start', auto: null, test: null, flash: null, agreed: false, finished: null,
  goal: 'install', fresh: false, // what the firmware page is for, and whether stock settings go too
  broken: false, // a write failed and the flash was not read since
  updating: false, // the DAC left for the boot ROM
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
// Two tabs that write to one DAC spoil each other's work. The first tab keeps the DAC through its
// restarts, until it closes or disconnects.
let release = null
const claim = () => new Promise((done, failed) => {
  if (state.demo || release || !navigator.locks) return done(true)
  navigator.locks.request('fathom-dac', { ifAvailable: true }, lock => {
    done(!!lock)
    return lock && new Promise(end => { release = () => { release = null; end() } })
  }).catch(failed)
})
async function attach(device) {
  if (!await claim()) throw new DacError('tab')
  if (!device.opened) await device.open().catch(() => { throw new DacError('open') })
  state.message = ''
  state.link = device
  scrollTo({ top: 0, behavior: 'smooth' })
  state.stock = null
  if (device.vendorId === ROM.vendorId) {
    state.rom = new Rom(device)
    state.dac = null
    state.flash = state.finished = null
    state.agreed = false
    state.updating = false
    build()
    await state.rom.hello()
    return
  }
  state.rom = null
  state.broken = state.updating = false
  const dac = state.dac = new Dac(device)
  build()
  await dac.identify()
  if (dac.state === 'fathom') { await enter(); unfold() }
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
    // A fresh start. Bring back the presets of the last trial, or offer some to begin with.
    const mine = !state.demo && memory.version === 2 && Array.isArray(memory.bank), first = !mine && await firstBank()
    const bank = mine ? memory.bank.map(p => p && clean(p)) : first.bank
    for (const [i, p] of bank.entries()) await dac.putPreset(i, p)
    for (const [name, value] of Object.entries(state.demo ? {} : memory.global ?? {})) if (name !== 'active' && Number.isInteger(value)) await dac.setGlobal(name, value)
    const active = mine ? memory.global?.active : first.active
    await dac.choose(bank[active] ? active : 0)
  }
  // The first version had a separate bass level for the button. Now the bass is part of the equalizer.
  if (dac.global.bassLevel !== 2) await dac.setGlobal('bassLevel', 2)
  for (const name of ['click1', 'click2', 'click3', 'hold']) if (dac.global[name] === BASS_STEP) await dac.setGlobal(name, 0)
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
  const bank = [starting('flat')], old = await state.dac.stockEq()
  // What the listener is used to comes first: the preset of an older version of this page, or the stock equalizer.
  const last = !state.demo && memory.bank?.[memory.global?.active]
  if (last) bank.push(clean(last))
  if (old.some(b => b.on)) bank.push(clean({ name: t('oldEq'), bands: old }))
  const active = bank.length > 1 ? 1 : 0
  bank.push(...Object.keys(STARTS).slice(1).map(starting))
  return { active, bank: Array.from({ length: PRESETS }, (_, i) => bank[i] ?? null) }
}
function keepBank() {
  if (live() && !state.demo) remember({ version: 2, bank: state.presets, global: state.global })
}
function pick(i) {
  state.slot = state.global.active = i
  state.preset = state.presets[i] ?? clean()
  state.auto = null
  chart.selected = null // the page selects the band that does most
  undo = []
  redo = []
}
function drop() {
  state.dac?.lost()
  state.rom?.lost()
  Object.assign(state, { link: null, dac: null, rom: null, test: null, auto: null, flat: false, busy: '' })
}
const start = run(async () => {
  Object.assign(state, { busy: 'starting', message: '' })
  build()
  try {
    const blob = state.demo ? demoBlob() : await file('firmware/fathom.bin')
    await state.dac.start(blob, progress)
    await enter()
  } finally { state.busy = ''; pearl.light(0) }
  if (live()) unfold()
  else build()
})
async function file(path) {
  const reply = await fetch(path)
  if (!reply.ok) throw new DacError('blob')
  return new Uint8Array(await reply.arrayBuffer())
}
function demoBlob() {
  const blob = new Uint8Array(8400), d = new DataView(blob.buffer)
  ;[0x4d485446, 0x000103, 0x93a0].forEach((x, i) => d.setUint32(4 * i, x, true))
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
  pearl.light(state.progress)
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
async function meter() {
  if (meter.on) return
  meter.on = true
  for (let n = 0; state.dac?.state === 'fathom'; n++) {
    try {
      if (!document.hidden) {
        const dac = state.dac, m = await dac.meters()
        hear(m)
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
let status = '', given = null
function hear(m) {
  // What the main shelf really gives to the music that plays now.
  const before = given?.db
  given = m.playing && !state.flat && !state.test ? lowestLately(given, 20 * Math.log10(Math.max(m.bass, 1)), performance.now(), state.preset) : null
  if (Math.round(before ?? -1) !== Math.round(given?.db ?? -1)) refresh()
  const held = Math.min(1, m.reduction)
  chart.svg.style.setProperty('--beat', m.playing ? clamp(1 + Math.log10(Math.max(m.output, 1e-6)) / 1.6, 0, 1).toFixed(2) : 0)
  status = m.playing ? [t('rateMeter', decimal(+(m.rate / 1000).toFixed(1))), held < 0.944 ? t('held', decimal((20 * Math.log10(held)).toFixed(1)).replace('-', '−')) : ''].filter(Boolean).join(', ') : t('noSound')
  const line = $('status')
  if (line && line.textContent !== status) line.textContent = status
}

// ---- page ----------------------------------------------------------------------------------
let bindings = []
const bind = (control, read) => { bindings.push(() => control.show(read())); return control.node }
const param = (key, label, format, more = {}) =>
  bind(slider({ label: t(label), limits: LIMITS[key], format, input: v => change({ [key]: v }), ...more }), () => state.preset[key])
const live = () => state.dac?.state === 'fathom'

const pearl = scene($('scene'))
document.body.classList.toggle('drawn', pearl.drawn)
const chart = new Chart(h('div', { id: 'plot' }), {
  move: (i, changes) => {
    if (!memory.pulled) { remember({ pulled: true }); chart.host.querySelector('.pullhint')?.classList.add('gone') }
    changeBand(i, changes)
  },
  select: id => { if (chart.selected !== id) { chart.selected = id; refresh() } },
}, t, decimal)
// The first look at the equalizer: a straight string takes the shape of the preset.
function unfold() {
  state.view = 'eq'
  chart.rest(state.preset)
  chart.svg.classList.add('fresh')
  setTimeout(() => chart.svg.classList.remove('fresh'), 1600)
  glide()
}
// Rebuild the page with a soft change from the old picture to the new one.
function glide() {
  if (!document.startViewTransition || document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) return build()
  const change = document.startViewTransition(build)
  for (const step of [change.ready, change.finished]) step.catch(() => { /* skipped, the page is right anyway */ })
}

function refresh() {
  const p = state.preset, a = state.auto
  const extra = live() ? Math.min(p.loud / 10, p.loud / 200 * state.volume / 2) : 0
  chart.draw(p, { rate: state.rate, flat: state.flat && !state.test, extraBass: extra, fitting: a?.measured ? level(a.measured, a.target, a.low, a.high) : null })
  for (const update of bindings) update()
}

// The sections that make sense right now. The first one is the fallback.
function views() {
  const s = state
  if (s.rom || !s.dac && (s.updating || s.broken)) return ['firmware']
  return live() && s.busy !== 'starting' ? ['start', 'eq', 'settings', 'firmware'] : s.dac ? ['start', 'firmware'] : ['start']
}
const show = view => { state.view = view; scrollTo(0, 0); glide() }

function buildBar(open) {
  const s = state, where = s.demo ? 'demoOn' : s.rom ? 'USB20' : live() ? (s.dac.installed ? 'installedState' : 'trial') : s.dac ? 'stockState' : 'offline'
  $('bar').replaceChildren(
    h('h1', {}, 'Fathom'), h('p', {}, t(where)),
    h('nav', { 'aria-label': t('title') }, open.length > 1 && open.map(key => h('button', { type: 'button', id: `view-${key}`, 'aria-current': key === s.view ? 'page' : null, onclick: () => show(key) }, t(key), key === s.view && h('i', { class: 'mark' }))),
      button(t('language'), () => { lang = lang === 'ru' ? 'en' : 'ru'; remember({ lang }); build() }, { id: 'language', lang: lang === 'ru' ? 'en' : 'ru' })))
}
function buildActions() {
  const s = state, bar = $('actions')
  bar.hidden = !live() || !!s.busy || !!s.test || !!s.auto || s.view === 'firmware'
  if (bar.hidden) return
  const compare = button('', run(async () => { s.flat = !s.flat; refresh(); await s.dac.bypass(s.flat) }), { id: 'compare' })
  const back = button(t('undo'), () => step(undo, redo), { id: 'undo' }), save = button(t('savePreset'), run(savePresets), { id: 'save', class: 'main' })
  bindings.push(() => {
    compare.textContent = t(s.flat ? 'comparing' : 'compare')
    compare.setAttribute('aria-pressed', s.flat)
    back.hidden = !undo.length
    save.hidden = s.saved
  })
  bar.replaceChildren(...[s.view === 'eq' && button(t('autoEq'), openAuto, { id: 'auto', class: 'line' }), h('span', { class: 'space' }), compare, back, save].filter(Boolean))
}
async function savePresets() {
  forgetStore()
  await state.dac.putPreset(state.slot, state.preset)
  await sending
  const where = await state.dac.save()
  state.saved = true
  toast(t(where === 'flash' ? 'savedFlash' : 'savedRam'))
  refresh()
}
async function choose(i) {
  const s = state
  forgetStore()
  await s.dac.putPreset(s.slot, s.preset)
  if (!s.presets[i]) {
    s.presets[i] = clean({ name: t('newPreset') })
    await s.dac.putPreset(i, s.presets[i])
    s.saved = false
  }
  await s.dac.choose(i)
  pick(i)
  build()
  send()
}

let told = null
function startView() {
  const s = state, offer = () => [!s.link && navigator.hid && button(t('connect'), run(connect), { class: 'main' }), !s.link && button(t('demo'), run(startDemo))]
  const hero = (title, text, ...rest) => h('section', { class: 'hero' }, h('p', { class: 'wordmark', 'aria-hidden': 'true' }, 'Fathom'), h('h2', {}, t(title)), text && h('p', {}, t(text)), rest)
  const more = () => button(t('how'), () => document.querySelector('.pull').scrollIntoView({ behavior: 'smooth' }), { class: 'more' })
  if (s.busy === 'starting') return [hero('starting', '', h('progress', { max: 1, value: s.progress }))]
  if (told?.lang !== lang) told = { lang, nodes: story({ t, number: decimal, actions: () => [navigator.hid && button(t('connect'), run(connect), { class: 'main' }), button(t('demo'), run(startDemo))], repo: REPO }) }
  if (!s.link) return [hero('heroTitle', 'heroText', h('div', { class: 'row' }, offer()), h('p', { class: 'hint' }, t(navigator.hid ? 'welcome' : 'noHid')), more()), ...told.nodes]
  if (live()) return [hero('heroTitle', 'heroText', h('div', { class: 'row' }, button(t('toEq'), () => show('eq'), { class: 'main' })), more()), ...told.nodes]
  return s.dac?.state === 'stock' ? [hero('found', 'startTrialWhy', h('div', { class: 'row' }, button(t('startTrial'), start, { class: 'main' })))] : [hero('heroTitle', '')]
}

// ---- equalizer -----------------------------------------------------------------------------
const SHAPES = { peak: 'M1 14C8 14 9 3 13 3S18 14 25 14', low: 'M1 4H6C13 4 12 13 19 13H25', high: 'M1 13H7C14 13 13 4 20 4H25',
  lowpass: 'M1 5H12C18 5 20 9 22 15', highpass: 'M4 15C6 9 8 5 14 5H25', notch: 'M1 4H8C12 4 12 14 13 14S14 4 18 4H25' }
function presetRow() {
  const s = state, free = s.presets.indexOf(null)
  return h('div', { class: 'presets', role: 'group', 'aria-label': t('presets') }, s.presets.map((p, i) => {
    if (!p) return null
    if (i !== s.slot) return button(p.name || String(i + 1), run(() => choose(i)), { id: `preset-${i}` })
    // The name of the current preset is a field, so renaming needs no menu.
    const title = h('input', { type: 'text', id: 'name', maxLength: 24, spellcheck: false, autocomplete: 'off', 'aria-label': t('presetName'), title: t('presetName'),
      oninput: () => { const cut = decodeName(encodeName(title.value)); if (cut !== title.value) title.value = cut; change({ name: cut }) } })
    bindings.push(() => { if (title !== document.activeElement) title.value = s.preset.name; title.size = Math.max(3, title.value.length) })
    return title
  }), free >= 0 && button('+', run(() => choose(free)), { 'aria-label': t('newPreset'), title: t('newPreset') }))
}
function bandTable() {
  const heads = h('div', { class: 'band heads', 'aria-hidden': 'true' }, ['type', 'frequency', 'gain', 'q'].map(key => h('span', {}, t(key))))
  return h('div', { class: 'bands' }, heads, state.preset.bands.map((_, i) => {
    const now = () => state.preset.bands[i], label = key => `${t('band')} ${i + 1}, ${t(key)}`
    const pickThis = () => { if (chart.selected !== i) { chart.selected = i; refresh() } }
    const cell = (key, name, stepBy, digits) => {
      const [min, max] = BAND_LIMITS[key], input = h('input', { type: 'number', min, max, step: stepBy, 'aria-label': label(name), class: key, onfocus: pickThis,
        oninput: () => { if (input.value !== '' && input.checkValidity()) changeBand(i, { [key]: +input.value }) },
        onchange: () => { if (input.value !== '') changeBand(i, { [key]: clamp(+input.value, min, max) }); input.value = +now()[key].toFixed(digits) } })
      bindings.push(() => { if (input !== document.activeElement) input.value = +now()[key].toFixed(digits); if (key === 'db') input.disabled = !hasGain(now()) })
      return input
    }
    const path = el('path'), type = h('select', { 'aria-label': label('type'), onfocus: pickThis, onchange: () => changeBand(i, { type: type.value, q: hasGain({ type: type.value }) && type.value === 'peak' ? 1 : 0.7 }) },
      TYPES.map(k => h('option', { value: k }, t(k))))
    const row = h('div', { class: 'band' }, h('span', { class: 'shape' }, el('svg', { viewBox: '0 0 26 18', 'aria-hidden': 'true' }, path), type),
      cell('hz', 'frequency', 1, 0), cell('db', 'gain', 0.1, 1), cell('q', 'q', 0.01, 2))
    bindings.push(() => {
      type.value = now().type
      type.title = t(now().type)
      path.setAttribute('d', SHAPES[now().type])
      row.classList.toggle('idle', !works(now()))
      row.classList.toggle('selected', chart.selected === i)
    })
    return row
  }))
}
const SCALE = 600 // steps of a slider with a logarithmic scale
const steps = (lo, hi) => ({ to: v => Math.round(SCALE * Math.log(v / lo) / Math.log(hi / lo)), from: x => lo * (hi / lo) ** (x / SCALE) })
const HZ = steps(20, 20000), Q = steps(10, 0.1)
// One band with large controls. The pearls and the arrows choose which one.
function inspector() {
  const now = () => state.preset.bands[chart.selected], set = changes => changeBand(chart.selected, changes)
  const title = h('h2'), turn = by => { chart.selected = (chart.selected + by + 10) % 10; refresh() }
  const shapes = h('div', { class: 'shapes', role: 'radiogroup', 'aria-label': t('type') }, TYPES.map(type => {
    const b = h('button', { type: 'button', role: 'radio', onclick: () => set({ type, q: type === 'peak' ? 1 : 0.7 }) }, el('svg', { viewBox: '0 0 26 18', 'aria-hidden': 'true' }, el('path', { d: SHAPES[type] })), h('span', {}, t(type)))
    bindings.push(() => b.setAttribute('aria-checked', now().type === type))
    return b
  }))
  const dial = (key, label, limits, ends, read, write, format) => bind(slider({ label: t(label), limits, ends: ends.map(x => t(x)), format: () => format(now()), input: x => set({ [key]: write(x) }) }), () => read(now()[key]))
  const gain = dial('db', 'gainOf', [-15, 15, 0.1, 0], ['quieter', 'louder'], v => v, v => v, b => (hasGain(b) ? inDb(b.db) : '–'))
  bindings.push(() => {
    title.textContent = `${t('band')} ${chart.selected + 1}, ${t(ZONES[zoneOf(now().hz)]).toLowerCase()}`
    gain.querySelector('input').disabled = !hasGain(now())
  })
  return h('div', { class: 'inspector' },
    h('div', { class: 'which' }, h('div', {}, title, button('‹', () => turn(-1), { 'aria-label': t('previousBand') }), button('›', () => turn(1), { 'aria-label': t('nextBand') })), shapes),
    dial('hz', 'frequencyOf', [0, SCALE, 1], ['deeper', 'higher'], HZ.to, x => +HZ.from(x).toPrecision(3), b => chart.readable(b.hz)), gain,
    dial('q', 'widthOf', [0, SCALE, 1, Q.to(1)], ['narrow', 'wide'], Q.to, x => +Q.from(x).toFixed(2), b => `Q ${decimal(+b.q.toFixed(2))}`))
}
function eqView() {
  chart.host.querySelector('.pullhint')?.remove()
  if (state.auto) return [chart.host, autoPanel()]
  if (!Number.isInteger(chart.selected)) chart.selected = state.preset.bands.reduce((best, b, i, all) => (Math.abs(b.db) > Math.abs(all[best].db) ? i : best), 0)
  if (!memory.pulled) chart.host.append(h('p', { class: 'pullhint' }, t('pullHint')))
  const [min, max, stepBy] = LIMITS.pre
  const pre = h('input', { type: 'number', id: 'pre', min, max, step: stepBy, oninput: () => { if (pre.value !== '' && pre.checkValidity()) change({ pre: +pre.value }) } })
  const auto = button(t('auto'), () => change({ pre: roomFor(state.preset) }), { id: 'room', title: t('autoHint') }), note = h('p', { class: 'hint' })
  bindings.push(() => {
    const p = state.preset, main = mainShelf(p), rest = given?.db ?? shelfAt(p, LOUD)
    if (pre !== document.activeElement) pre.value = p.pre
    auto.hidden = p.pre === roomFor(p)
    const cut = main >= 0 && p.pre > roomFor(p) && rest < p.bands[main].db - 1
    note.textContent = [cut ? t(given?.db == null ? 'shelfLoud' : 'shelfNow', inDb(Math.round(rest)), inDb(p.bands[main].db)) : '', state.rate > 200000 ? t('fast') : ''].filter(Boolean).join(' ')
  })
  return [presetRow(), chart.host, memory.table ? bandTable() : inspector(),
    h('div', { class: 'under' }, h('label', { for: 'pre' }, t('pre')), pre, h('span', { class: 'unit' }, t('db', '')), auto, note, h('span', { class: 'space' }),
      button(t(memory.table ? 'oneBand' : 'allBands'), () => { remember({ table: !memory.table }); build() }, { id: 'table' }),
      button(t('importEq'), importEq), button(t('exportEq'), () => download(`${state.preset.name || 'fathom'}.txt`, formatEq(state.preset), 'text/plain')),
      button(t('share'), run(async () => { await navigator.clipboard.writeText(`${location.origin}${location.pathname}#p=${toLink(state.preset)}`); toast(t('shared')) })),
      button(t('resetEq'), () => change({ bands: [], pre: 0 })))]
}

// ---- fitting to a headphone ----------------------------------------------------------------
let phones = null
function openAuto() {
  const kept = memory.fit ?? {}
  state.flat = false
  if (live()) state.dac.bypass(false).catch(fail)
  state.auto = { before: state.preset, text: '', note: '', phone: null, measured: null, target: null, low: kept.low ?? 0, high: kept.high ?? 0 }
  if (kept.measured) usePhone(kept.phone, kept.measured)
  glide()
  setTimeout(() => $('find')?.focus(), 60)
  phones ??= file('phones.txt').then(bytes => parseList(new TextDecoder().decode(bytes))).catch(() => { phones = null; throw new DacError('offline') })
  phones.then(() => { if (state.auto) build() }, fail)
}
function usePhone(phone, measured) {
  const a = state.auto, fits = TARGETS.filter(x => !phone.ear || x.ear === phone.ear)
  Object.assign(a, { phone, measured, note: '', targets: fits })
  setTarget(fits.find(x => x.name === memory.fit?.target) ?? fits[0])
}
function setTarget(target) {
  Object.assign(state.auto, { targetName: target.name, target: target.db.map(x => x / 10) })
  fitNow()
}
function fitNow() {
  const a = state.auto, { measured, target } = level(a.measured, a.target, a.low, a.high), bands = fit(measured, target)
  a.fitted = true
  setPreset({ ...state.preset, bands, pre: roomFor(clean({ bands })) })
  remember({ fit: { phone: a.phone, measured: a.measured.map(x => +x.toFixed(2)), target: a.targetName, low: a.low, high: a.high } })
}
const fitSoon = () => { refresh(); clearTimeout(fitSoon.timer); fitSoon.timer = setTimeout(() => { if (state.auto?.measured) fitNow() }, 120) }
async function closeAuto(keep) {
  const s = state, { before, fitted, phone } = s.auto, result = s.preset, free = s.presets.indexOf(null)
  clearTimeout(fitSoon.timer)
  s.auto = null
  if (keep && fitted) {
    const name = decodeName(encodeName(phone.name))
    if (free >= 0 && before.name !== name) {
      // The result gets a preset of its own, and the one it started from returns to what it was.
      s.preset = s.presets[s.slot] = before
      s.presets[free] = clean({ ...result, name })
      await s.dac.putPreset(free, s.presets[free])
      s.saved = false
      return choose(free)
    }
    undo.push(before)
    lastEdit = ''
  } else if (fitted) setPreset(before)
  glide()
}
// Many earphones have more lows than any target on purpose. One click keeps them.
function keepLow() {
  const a = state.auto, { measured, target } = level(a.measured, a.target), deep = measured.map((x, i) => x - target[i]).slice(9, 25)
  const more = Math.min(12, Math.round(2 * deep.reduce((x, y) => x + y) / deep.length) / 2)
  if (more < 2) return null
  const row = h('div', { class: 'keep' }, h('p', { class: 'hint' }, t('moreLow', inDb(more))), button(t('keepLow'), () => { a.low = more; fitSoon() }))
  bindings.push(() => { row.hidden = a.low >= more })
  return row
}
function autoPanel() {
  const a = state.auto
  const own = async () => {
    const chosen = await openFile('.txt,.csv,text/plain'), points = parseCurve(await chosen.text())
    if (!points) { a.note = t('badCurve'); return build() }
    return { name: chosen.name.replace(/\.\w+$/, ''), curve: resample(points) }
  }
  const finish = h('div', { class: 'row' }, button(t('ready'), run(() => closeAuto(true)), { class: 'main', disabled: !a.measured }), button(t('cancel'), run(() => closeAuto(false))))
  if (!a.measured) {
    const results = h('ul', { class: 'found' })
    const list = run(async () => {
      const all = phones && await phones.catch(() => null)
      if (!all) return
      const hits = search(all, a.text)
      results.replaceChildren(...hits.map(p => h('li', {}, h('button', { type: 'button', onclick: run(async () => {
        a.note = t('loading')
        build()
        const curve = await measurement(p)
        if (state.auto !== a) return
        if (!curve) { a.note = t('noCurve'); return build() }
        usePhone({ name: p.name, by: p.site.by, ear: p.site.ear }, curve)
        build()
      }) }, p.name, h('span', {}, p.site.by)))))
      if (a.text.trim() && !hits.length) results.append(h('li', { class: 'hint' }, t('notFound')))
    })
    const find = h('input', { type: 'text', id: 'find', placeholder: t('findHint'), 'aria-label': t('find'), autocomplete: 'off', spellcheck: false, value: a.text, oninput: () => { a.text = find.value; list() } })
    list()
    return h('section', { class: 'auto' }, h('div', {}, h('h2', {}, t('autoEq')), find, a.note && h('p', { class: 'hint', role: 'status' }, a.note), results),
      h('div', {}, h('p', { class: 'hint' }, t('autoWhy')), h('div', { class: 'row' }, button(t('ownCurve'), run(async () => { const mine = await own(); if (mine) { usePhone({ name: mine.name }, mine.curve); build() } })), button(t('cancel'), run(() => closeAuto(false))))))
  }
  const names = [...a.targets.map(x => x.name), ...(a.targets.some(x => x.name === a.targetName) ? [] : [a.targetName])]
  const target = h('select', { id: 'target', onchange: run(async () => {
    const known = a.targets[target.selectedIndex]
    if (target.value === '+') { const mine = await own(); if (mine) setTarget({ name: mine.name, db: mine.curve.map(x => 10 * x) }) } else if (known) setTarget(known)
    build()
  }) }, names.map(name => h('option', { value: name }, name)), h('option', { value: '+' }, t('ownTarget')))
  target.value = a.targetName
  const taste = (key, label, hint) => bind(slider({ label: t(label), hint: t(hint), limits: [-12, 12, 0.5, 0], format: inDb, input: v => { a[key] = v; fitSoon() } }), () => a[key])
  return h('section', { class: 'auto' },
    h('div', {}, h('ul', { class: 'legend' }, h('li', {}, t('lineResult')), h('li', {}, t('lineTarget')), h('li', {}, t('lineHeadphone'))),
      h('div', { class: 'chosen' }, h('h2', {}, a.phone.name), a.phone.by && h('p', { class: 'hint' }, t('measuredBy', a.phone.by)), button(t('otherPhone'), () => { a.measured = null; build(); $('find').focus() })),
      finish),
    h('div', { class: 'group' }, h('div', { class: 'control pick' }, h('label', { for: 'target' }, t('target')), target), taste('low', 'tasteLow', 'tasteHint'), keepLow(), taste('high', 'tasteHigh', 'tasteHighHint')))
}

// ---- settings ------------------------------------------------------------------------------
const BASS_STEP = 9 // an action of the firmware that this page no longer offers
const SECTIONS = {
  volume() {
    const s = state, offset = s.stock?.offset
    return [
      offset ? h('div', { class: 'offer' }, h('p', {}, t('offsetHint', decimal(Math.abs(offset)))), button(t('offsetReset'), run(async () => {
        if (offset < 0 && !await ask(t('offsetWarn', decimal(-offset)), t('offsetReset'))) return
        await s.dac.setStock('offset', 0)
        s.stock = await s.dac.stockSettings()
        build()
      }))) : null,
      bind(slider({ label: t('cap'), hint: t('capHint'), limits: [0, 50, 1, 0], format: x => (x ? t('db', `−${x}`) : t('capOff')), input: run(x => setGlobal('cap', 2 * x)) }), () => Math.min(50, s.global.cap / 2)),
      param('loud', 'loud', x => (x ? t('percent', x) : t('off')), { hint: t('loudHint') }),
      param('ceiling', 'ceiling', inDb, { hint: t('ceilingHint') }), param('release', 'release', x => t('ms', x)),
    ]
  },
  space: () => [
    param('balance', 'balance', x => (x ? t(x < 0 ? 'balanceLeft' : 'balanceRight', decimal(Math.abs(x))) : t('centre'))),
    param('width', 'width', x => t('percent', x), { hint: t('widthHint') }),
    param('cross', 'cross', x => (x ? t('percent', x) : t('off')), { hint: t('crossHint') }), param('crossHz', 'crossHz', x => t('hz', x)),
    bind(check({ label: t('mono'), input: mono => change({ mono }) }), () => state.preset.mono), bind(check({ label: t('swap'), input: swap => change({ swap }) }), () => state.preset.swap),
  ],
  buttons() {
    const actions = ['none', 'play', 'next', 'previous', 'volUp', 'volDown', 'presetNext', 'presetPrevious', 'bypass', null, 'mute', 'voice']
    const tracks = state.dac.installed
    const press = name => bind(select({ label: t(name), options: actions.map((k, i) => k && [i, t(k), !tracks && (i === 2 || i === 3)]).filter(Boolean), input: run(v => setGlobal(name, v)) }), () => state.global[name])
    return [...['click1', 'click2', 'click3', 'hold'].map(press), h('p', { class: 'hint' }, t('buttonHint'), tracks ? '' : ` ${t('trackHint')}`)]
  },
  light() {
    const lamps = h('div', { class: 'lamps', role: 'radiogroup', 'aria-label': t('lightColour') }, COLOURS.map((colour, i) => {
      const b = button('', () => change({ led: i }), { role: 'radio', 'aria-label': `${t('lightColour')} ${i}`, style: `--lamp:${colour === 'none' ? 'transparent' : colour}` })
      bindings.push(() => b.setAttribute('aria-checked', state.preset.led === i))
      return b
    }))
    return [bind(select({ label: t('lightMode'), options: ['lightStock', 'lightOff', 'lightPreset', 'lightClip'].map((k, i) => [i, t(k)]), input: run(v => setGlobal('light', v)) }), () => state.global.light),
      h('div', { class: 'control pick' }, h('span', { class: 'label' }, t('lightColour')), lamps)]
  },
  hardware() {
    const s = state
    if (!s.stock) return []
    const pickStock = (name, label, options, hint, warn) => bind(select({ label: t(label), hint: t(hint), options, input: run(async v => {
      if (!warn || !warn(v) || await ask(t('gainWarn'), t('apply'))) await s.dac.setStock(name, v)
      s.stock = await s.dac.stockSettings()
      refresh()
    }) }), () => s.stock[name])
    return [
      pickStock('gain', 'outputGain', [[1, t('gainHigh')], [0, t('gainLow')]], 'gainHint', v => v === 1),
      pickStock('amp', 'amp', [[1, t('ampH')], [0, t('ampAb')]], 'ampHint'), pickStock('filter', 'filter', [1, 2, 3, 4, 5].map(i => [i, t(`filter${i}`)]), 'filterHint'),
      bind(slider({ label: t('mic'), limits: [-24, 24, 1, 0], format: inDb, input: run(v => { s.stock.mic = v; clearTimeout(s.micTimer); s.micTimer = setTimeout(run(() => s.dac.setStock('mic', v)), 400) }) }), () => clamp(s.stock.mic, -24, 24)),
      bind(check({ label: t('lamp'), input: run(v => s.dac.setStock('lamp', v ? 1 : 0).then(() => { s.stock.lamp = v ? 1 : 0 })) }), () => !!s.stock.lamp),
      h('p', { class: 'hint' }, t('hardwareHint')),
    ]
  },
  listen() {
    const s = state, test = s.test, N = 8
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
        r !== undefined && r !== null ? h('p', { class: 'say' }, `${t('listenResult', r, N)} ${t(r >= 7 ? 'listenPrefer' : r <= 1 ? 'listenFlat' : 'listenNone')}`) : null,
        h('div', { class: 'row' }, button(t('listenStart'), run(async () => {
          const bits = crypto.getRandomValues(new Uint8Array(N))
          s.test = { round: 0, wins: 0, order: [...bits].map(x => (x & 1 ? 'A' : 'B')) }
          send()
          await s.dac.bypass(s.test.order[0] === 'A')
          s.test.side = 'A'
          build()
        }), { class: 'main' }))]
    }
    const prefer = side => run(async () => {
      if (test.order[test.round] !== side) test.wins++
      if (++test.round === N) return stop(test.wins)
      await play('A')
    })
    const side = (key, label) => button(t(label), run(() => play(key)), { id: `side-${key}`, 'aria-pressed': String(test.side === key) })
    return [h('p', { class: 'say' }, t('listenRound', test.round + 1, N)), h('div', { class: 'row sides' }, side('A', 'listenA'), side('B', 'listenB')),
      h('p', {}, t('listenChoose')), h('div', { class: 'row' }, button(t('chooseA'), prefer('A'), { class: 'main' }), button(t('chooseB'), prefer('B'), { class: 'main' }), button(t('listenStop'), run(() => stop(null))))]
  },
}
function settingsView() {
  return [h('div', { class: 'sections' }, Object.keys(SECTIONS).map(key => h('section', { id: `part-${key}` }, h('h2', {}, t(key)), h('div', { class: 'rows' }, SECTIONS[key]())))), footer()]
}
function footer() {
  const s = state
  return h('footer', {}, live() && h('span', { id: 'status' }, status), h('a', { href: REPO }, t('repo')),
    s.link && button(t('disconnect'), run(async () => { const d = s.link; forgetStore(); drop(); release?.(); s.demo = null; s.view = 'start'; scrollTo(0, 0); glide(); await d.close() }), { disabled: ['reading', 'writing'].includes(s.busy) }))
}

// ---- firmware ------------------------------------------------------------------------------
function firmwareView() {
  const s = state, busy = !!s.busy
  const work = (name, job) => run(async () => {
    Object.assign(s, { busy: name, progress: 0, message: '' })
    build()
    try { await job() } finally { s.busy = ''; build() }
  })
  const kind = s.flash?.kind, shelf = s.demo ? (s.demo.shelf ??= {}) : localStorage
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
    s.finished = last
  })
  const kept = kind === 'unknown' && keptBackup(shelf), locked = busy || !s.agreed
  const restart = main => button(t('reboot'), run(async () => { s.busy = 'leaving'; await s.rom.reboot(); s.busy = '' }), { disabled: busy || s.broken, class: main ? 'main' : '' })
  const now = !s.rom ? 0 : !s.flash ? 1 : !s.finished ? 2 : 3
  const toStock = s.goal === 'stock', whole = kind && kind !== 'unknown'
  const goals = h('div', { class: 'goals', role: 'radiogroup', 'aria-label': t('firmware') }, [['install', 'Fathom'], ['stock', t('stockState')]].map(([goal, label]) =>
    button(label, () => { s.goal = goal; build() }, { id: `goal-${goal}`, role: 'radio', 'aria-checked': String(s.goal === goal), disabled: busy || now === 3 })))
  const body = [
    () => [h('p', { class: 'hint' }, t('step1Text')), h('div', { class: 'row' }, s.dac
      ? button(t('enterUpdate'), run(async () => { s.busy = 'leaving'; s.updating = true; build(); await s.dac.enterUpdate() }), { class: 'main', disabled: busy })
      : button(t('connectRom'), run(connect), { class: 'main' }))],
    () => [h('p', { class: 'hint' }, t('step2Text')), h('div', { class: 'row' }, button(t('makeBackup'), work('reading', async () => {
      const bytes = await backup(s.rom, progress), found = await inspect(bytes, s.demo ? await demoHash(bytes) : undefined)
      s.flash = { bytes, kind: found }
      if (found !== 'unknown') s.broken = false
      if (found === 'stock') keepBackup(bytes, shelf)
      const name = `black-pearl-${found}-${new Date().toISOString().slice(0, 10)}.bin`
      if (!s.demo) download(name, bytes)
      toast(t('backupReady', name))
    }), { disabled: busy, class: 'main' }), restart())],
    () => [h('p', {}, t(`flash${kind[0].toUpperCase()}${kind.slice(1)}`)), whole && h('p', { class: 'hint' }, t(!toStock ? 'step3Text' : kind === 'stock' ? 'stockAlready' : 'stockText')),
      whole && toStock && bind(check({ label: t('fresh'), hint: t('freshHint'), enabled: !busy, input: v => { s.fresh = v; build() } }), () => s.fresh), h('p', { class: 'hint' }, t('risk')),
      bind(check({ label: t('riskAgree'), enabled: !busy, input: v => { s.agreed = v; build() } }), () => s.agreed),
      h('div', { class: 'row' },
        whole && !toStock && button(t(kind === 'fathom' ? 'update' : 'install'), write('installDone', async (bytes, hash) => install(s.rom, bytes, s.demo ? demoImage() : await file('firmware/fathom-flash.bin'), progress, hash)), { disabled: locked, class: 'main' }),
        whole && toStock && button(t('toStock'), write(s.fresh ? 'freshDone' : 'removeDone', (bytes, hash) => restore(s.rom, bytes, null, progress, hash, s.fresh)), { disabled: locked || kind === 'stock' && !s.fresh, class: 'main' }),
        kept && sameUnit(s.flash.bytes, kept) && button(t('restoreKept'), write('removeDone', (bytes, hash) => restore(s.rom, bytes, kept, progress, hash)), { disabled: locked, class: 'main' }),
        (toStock && !s.fresh || !whole) && button(t('restoreFile'), run(async () => {
          const chosen = await openFile('.bin'), saved = new Uint8Array(await chosen.arrayBuffer())
          if (await inspect(saved, s.demo ? await demoHash() : undefined) !== 'stock') { s.message = t('backupBad'); return build() }
          await write('removeDone', (bytes, hash) => restore(s.rom, bytes, saved, progress, hash))()
        }), { disabled: locked }), restart())],
    () => [h('p', { class: 'say' }, t(s.finished)), h('div', { class: 'row' }, restart(true))],
  ][now]
  return [h('section', { class: 'steady' }, [
    h('h2', {}, t('firmware')), goals, now ? null : h('p', {}, t(toStock ? 'stockText' : 'fwIntro')),
    s.broken && !s.flash && !s.message && !busy ? h('p', { class: 'error', role: 'alert' }, t('e_halfway')) : null,
    live() && !s.dac.installed ? h('div', { class: 'offer' }, h('p', {}, t('fwTrialText')), button(t('stopTrial'), run(async () => { forgetStore(); await s.dac.stop(); build() }))) : null,
    h('ol', { class: 'steps' }, ['step1', 'step2', toStock ? 'step3Stock' : 'step3', 'step4'].map((title, i) => h('li', { class: i < now ? 'done' : i === now ? 'now' : '', 'aria-current': i === now ? 'step' : null }, h('h3', {}, t(title)), i === now && body()))),
    busy && s.busy !== 'starting' ? h('div', { class: 'work' }, h('p', { role: 'status' }, t(s.busy === 'writing' ? 'writing' : s.busy === 'reading' ? 'reading' : 'working')), h('progress', { max: 1, value: s.progress })) : null,
    h('h3', {}, t('trouble')), h('p', { class: 'hint' }, t('bypassTip')),
  ]), footer()]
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
      toast([t('importDone', bands.length), skipped.length ? t('importSkipped', skipped.length) : ''].filter(Boolean).join('. '))
    }, { class: 'main' }),
    button(t('chooseFile'), async () => { const f = await openFile('.txt,.cfg,text/plain'); text.value = await f.text() }), button(t('cancel'), () => box.close())))
  box.showModal()
}

function build() {
  const s = state, focus = document.activeElement?.id, open = views()
  document.documentElement.lang = lang
  document.title = t('title')
  bindings = []
  if (!open.includes(s.view)) s.view = open[0]
  buildBar(open)
  $('notice').textContent = s.message
  $('notice').hidden = !s.message
  $('view').className = s.view
  $('view').replaceChildren(...{ start: startView, eq: eqView, settings: settingsView, firmware: firmwareView }[s.view]().filter(Boolean))
  buildActions()
  document.body.dataset.view = s.view
  $('scene').hidden = s.view !== 'start'
  pearl.show(s.view === 'start')
  if (focus) $(focus)?.focus({ preventScroll: true })
  refresh()
}

document.addEventListener('keydown', e => {
  if (!(e.ctrlKey || e.metaKey) || e.target.matches('input[type=text], input[type=number], textarea')) return
  if (e.key === 'z' && !e.shiftKey) step(undo, redo)
  else if (e.key === 'y' || e.key === 'Z' || e.key === 'z') step(redo, undo)
  else return
  e.preventDefault()
})
addEventListener('scroll', () => { if (state.view === 'start') pearl.dive(clamp(scrollY / innerHeight / 0.8, 0, 1)) }, { passive: true })
addEventListener('beforeunload', e => { if (state.busy === 'writing') e.preventDefault() })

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
