// Talks to a running DAC. Fathom needs no HID commands of its own: the stock firmware already has
// a memory report, so parameters, presets and meters are plain RAM reads and writes.
import { PARAMS_SIZE, PRESET_SIZE, pack, packPreset, unpackPreset } from './dsp.js'

export const APP = { vendorId: 0x3302, productId: 0x43e8 }
const REPORT = 0x4b, CHUNK = 56
const MAGIC = 0x4d485446, SHARED = 0x122000, PARAMS = SHARED + 0x80, STORE = 0x123000, CAPTURE = 0x126000
const GLOBAL = STORE + 16, PRESET = STORE + 80
export const PRESETS = 8
const EQ_ENTRY = 0x157c, EQ_ORIGINAL = 0x1cc05663, POLL_ENTRY = 0x4cb8, POLL_ORIGINAL = 0x8e1fe78b, CODE = 0x9380
const AT = Object.fromEntries('magic abi version installed commit applied command argument saved bypass mute sections'
  .split(' ').map((name, i) => [name, SHARED + 4 * i]))
AT.done = SHARED + 0x70
const CMD = { save: 1, unload: 2, preset: 3 }
export const GLOBALS = ['active', 'light', 'click1', 'click2', 'click3', 'hold', 'cap', 'bassLevel']

export class DacError extends Error {
  constructor(code, detail) { super(detail ? `${code}: ${detail}` : code); this.code = code }
}
const sleep = ms => new Promise(done => setTimeout(done, ms))
const u32 = n => new Uint8Array(new Uint32Array([n]).buffer)
const word = (bytes, i = 0) => new DataView(bytes.buffer, bytes.byteOffset).getUint32(4 * i, true)
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i])

// Jobs handed to one line run one after another. A failed job does not stop the line.
function line() {
  let last = Promise.resolve()
  return job => {
    const run = last.then(job)
    last = run.catch(() => {})
    return run
  }
}

export const hasReport = device => device.collections.some(function find(c) {
  return c.outputReports?.some(r => r.reportId === REPORT) || c.children?.some(find)
})

export class Dac {
  #requests = line() // replies carry no sequence number
  #writes = line() // a repeated write must not bring back a value that a later one replaced
  #commands = line() // the DAC has one place for a command
  #sent = null
  lost = () => {}

  constructor(device) { this.device = device }

  #ask(request, matches) {
    return new Promise((resolve, reject) => {
      const done = (value, error) => {
        clearTimeout(timer)
        this.lost = () => {}
        this.device.removeEventListener('inputreport', receive)
        error ? reject(error) : resolve(value)
      }
      const receive = e => {
        const a = new Uint8Array(e.data.buffer, e.data.byteOffset, e.data.byteLength)
        if (e.reportId === REPORT && a[1] === request[1] && matches(a)) done(a.slice())
      }
      const timer = setTimeout(() => done(null, new DacError('timeout')), 500)
      this.lost = () => done(null, new DacError('gone')) // the owner calls this on a USB disconnect
      this.device.addEventListener('inputreport', receive)
      this.device.sendReport(REPORT, request).catch(e => done(null, new DacError('gone', e.message)))
    })
  }
  get(command, body = [], matches = () => true) {
    const request = new Uint8Array(63)
    request.set([0x80, command, ...body])
    return this.#requests(async () => {
      for (let left = 2; ; left--) {
        try { return await this.#ask(request, matches) } catch (e) { if (e.code !== 'timeout' || !left) throw e }
      }
    })
  }
  set(command, body = []) {
    const report = new Uint8Array(63)
    report.set([1, command, ...body])
    return this.#requests(() => this.device.sendReport(REPORT, report).catch(e => { throw new DacError('gone', e.message) }))
  }

  async read(address, size) {
    const out = new Uint8Array(size)
    for (let i = 0; i < size; i += CHUNK) {
      const n = Math.min(CHUNK, size - i), at = u32(address + i)
      const reply = await this.get(0, [n + 4, ...at], a => at.every((x, j) => a[3 + j] === x))
      out.set(reply.subarray(7, 7 + n), i)
    }
    return out
  }
  #put(address, part) { return this.set(0, [part.length + 4, ...u32(address), ...part]) }
  // The stock firmware drops a report that arrives while it still handles the previous one.
  // So read everything back and repeat what was lost.
  write(address, bytes, progress = () => {}) { return this.#writes(() => this.#write(address, bytes, progress)) }
  async #write(address, bytes, progress) {
    const chunk = i => bytes.subarray(i, i + CHUNK)
    let missing = Array.from({ length: Math.ceil(bytes.length / CHUNK) }, (_, i) => i * CHUNK)
    for (let left = 6; missing.length; left--) {
      if (!left) throw new DacError('verify')
      for (const i of missing) await this.#put(address + i, chunk(i))
      const lost = []
      for (const [n, i] of missing.entries()) {
        if (!same(await this.read(address + i, chunk(i).length), chunk(i))) lost.push(i)
        progress(n / missing.length)
      }
      missing = lost
    }
  }
  word = async address => word(await this.read(address, 4))

  // 'fathom' (running), 'stock' (version 0.6, Fathom can start) or 'other' (hands off).
  async identify() {
    const text = await this.get(0x0c)
    const end = text.indexOf(0, 3)
    this.version = new TextDecoder('latin1').decode(text.subarray(3, end > 3 ? end : 3))
    const eq = await this.word(EQ_ENTRY), poll = await this.word(POLL_ENTRY)
    if (eq === EQ_ORIGINAL && poll === POLL_ORIGINAL) return this.state = 'stock'
    const head = await this.read(SHARED, 48)
    if (word(head) !== MAGIC) return this.state = 'other'
    if (word(head, 1) !== 1) throw new DacError('abi', word(head, 1))
    const v = word(head, 2)
    this.fathom = `${v >> 16}.${v >> 8 & 255}.${v & 255}`
    this.installed = word(head, 3) === 1
    return this.state = 'fathom'
  }

  // Run the overlay from RAM. Nothing reaches flash and unplugging the DAC restores stock.
  async start(blob, progress = () => {}) {
    if (await this.identify() === 'fathom') { await this.stop(); await this.identify() }
    if (this.state !== 'stock') throw new DacError('unsupported', this.version)
    const code = new Uint8Array(Math.ceil(blob.length / 4) * 4)
    code.set(blob)
    const entry = word(code, 2)
    if (word(code) !== MAGIC || code.length > 0x2c80 || entry < CODE || entry >= CODE + code.length) throw new DacError('blob')
    await this.write(CODE, code, progress)
    await this.write(SHARED, new Uint8Array(0x80))
    const d = entry - POLL_ENTRY
    await this.write(POLL_ENTRY, u32((0x6f | (d & 0x100000) << 11 | (d & 0x7fe) << 20 | (d & 0x800) << 9 | d & 0xff000) >>> 0))
    await sleep(50)
    this.#sent = null
    if (await this.identify() !== 'fathom') throw new DacError('start')
  }
  #command(number, argument = 0) { return this.#commands(() => this.#order(number, argument)) }
  async #order(number, argument) {
    const before = await this.word(AT.done)
    await this.write(AT.argument, u32(argument))
    for (let i = 0; i < 6; i++) {
      await this.#put(AT.command, u32(number))
      for (let j = 0; j < 20; j++) {
        if (await this.word(AT.done) !== before) return
        await sleep(10)
      }
    }
    throw new DacError('timeout')
  }
  async stop() {
    await this.#command(CMD.unload)
    if (await this.word(POLL_ENTRY) !== POLL_ORIGINAL) throw new DacError('verify')
    this.state = 'stock'
  }

  active = () => this.word(SHARED + 0x5c)
  // Send only the parts that changed, then raise the commit counter. Returns false and sends nothing
  // when the DAC plays another slot than options.slot, because its button changed the preset.
  async play(preset, options = {}) {
    if (options.slot !== undefined && await this.active() !== options.slot) return false
    const next = pack(preset, options)
    for (let i = 0; i < PARAMS_SIZE; i += CHUNK) {
      const part = next.subarray(i, i + CHUNK)
      if (!this.#sent || !same(part, this.#sent.subarray(i, i + CHUNK))) await this.write(PARAMS + i, part)
    }
    this.#sent = next
    // Random, because the DAC counts up by itself when its button changes the preset.
    await this.write(AT.commit, crypto.getRandomValues(new Uint8Array(4)))
    return true
  }
  forget() { this.#sent = null }

  async loadStore() {
    const g = await this.read(GLOBAL, 32), bank = await this.read(PRESET, PRESETS * PRESET_SIZE)
    this.global = Object.fromEntries(GLOBALS.map((name, i) => [name, word(g, i)]))
    this.presets = Array.from({ length: PRESETS }, (_, i) => unpackPreset(bank.subarray(i * PRESET_SIZE, (i + 1) * PRESET_SIZE)))
    return this
  }
  async putPreset(i, preset) {
    await this.write(PRESET + i * PRESET_SIZE, packPreset(preset))
    this.presets[i] = preset ? unpackPreset(packPreset(preset)) : null
  }
  async setGlobal(name, value) {
    await this.write(GLOBAL + 4 * GLOBALS.indexOf(name), u32(value))
    this.global[name] = value
  }
  async choose(i) {
    await this.#command(CMD.preset, i)
    this.forget()
    this.global.active = i
  }
  // Resolves to 'flash' when the DAC keeps the presets, or 'ram' during a trial run.
  async save() {
    const result = await this.#commands(async () => {
      await this.write(AT.saved, u32(0))
      await this.#order(CMD.save, 0)
      return this.word(AT.saved)
    })
    if (result !== 1 && result !== 3) throw new DacError('save', result)
    return result === 1 ? 'flash' : 'ram'
  }
  bypass = on => this.write(AT.bypass, u32(on ? 1 : 0))
  mute = on => this.write(AT.mute, u32(on ? 1 : 0))
  isFlat = async () => (await this.word(AT.bypass)) !== 0

  async meters() {
    const raw = await this.read(SHARED + 0x30, CHUNK), d = new DataView(raw.buffer)
    const names = 'input output reduction bass rate frames cycles cyclesMax period khz clips active volume resets'.split(' ')
    const m = Object.fromEntries(names.map((name, i) => [name, i < 4 ? d.getFloat32(4 * i, true) : d.getUint32(4 * i, true)]))
    m.load = m.rate && m.frames ? m.cycles / (m.khz * 1000 * m.frames / m.rate) : 0
    m.playing = m.period > 0 && m.input > 1e-6
    return m
  }
  async capture() {
    await this.write(SHARED + 0x6c, u32(0))
    await this.write(SHARED + 0x68, u32(1))
    for (let i = 0; await this.word(SHARED + 0x68); i++) {
      if (i > 40) throw new DacError('silent')
      await sleep(25)
    }
    return new Float32Array((await this.read(CAPTURE, 4096 * 8)).buffer)
  }

  // Settings that belong to the stock firmware. It keeps most of them in flash by itself.
  async stockSettings() {
    const s16 = a => new DataView(a.buffer, a.byteOffset).getInt16(3, true)
    return { offset: s16(await this.get(3)) / 256, mic: s16(await this.get(2)) / 256, filter: (await this.get(0x11))[3],
      gain: (await this.get(0x19))[3], amp: (await this.get(0x1d))[3], lamp: (await this.get(0x18))[3] }
  }
  async setStock(name, value) {
    const half = v => [...new Uint8Array(new Int16Array([Math.round(v * 256)]).buffer)]
    if (name === 'offset' || name === 'mic') {
      await this.set(name === 'mic' ? 2 : 3, [2, ...half(value)])
      return this.set(4, [])
    }
    return this.set({ filter: 0x11, gain: 0x19, amp: 0x1d, lamp: 0x18 }[name], [1, value])
  }
  async stockEq() {
    const bands = []
    for (let i = 0; i < 10; i++) {
      const a = await this.get(9, [0, 0, i], r => r[4] === i), d = new DataView(a.buffer, a.byteOffset)
      bands.push({ on: d.getInt16(31, true) !== 0, type: { 1: 'low', 2: 'peak', 3: 'high' }[a[33]] ?? 'peak', hz: d.getUint16(27, true),
        q: d.getUint16(29, true) / 256, db: d.getInt16(31, true) / 256 })
    }
    return bands
  }
  // Restarts into the boot ROM. The device leaves the bus before it can answer.
  async enterUpdate() { await this.set(0xff).catch(() => {}) }
}
