// A simulated DAC with RAM, flash and both USB personalities. The demo and the tests use it.
import { PRESET_SIZE, clean, packPreset } from './dsp.js'
import { crc32 } from './rom.js'

const MAGIC = 0x4d485446, SHARED = 0x122000, STORE = 0x123000, GLOBAL = STORE + 16, PRESET = STORE + 80
const EQ = 0x157c, POLL = 0x4cb8, HOOK = 0x14600, IMAGE = 0x20000, KEEP = 0x24000
const EQ_ORIGINAL = 0x1cc05663, POLL_ORIGINAL = 0x8e1fe78b

class Device extends EventTarget {
  constructor(ids, reportId, handler) {
    super()
    Object.assign(this, ids, { opened: false, handler, reportId, collections: [{ outputReports: [{ reportId }], children: [] }] })
  }
  async open() { this.opened = true }
  async close() { this.opened = false }
  async sendReport(id, data) {
    if (this.dead) throw new Error('The device is not connected.')
    const reply = this.handler(new Uint8Array(data))
    if (reply) queueMicrotask(() => {
      const event = new Event('inputreport')
      if (!this.dead) this.dispatchEvent(Object.assign(event, { reportId: this.reportId, data: new DataView(reply.buffer) }))
    })
  }
}

export class FakeDac extends EventTarget {
  constructor(flash, { presets, alive = false } = {}) {
    super()
    this.flash = flash ?? FakeDac.blankFlash()
    this.presets = presets
    this.alive = alive // meters move
    this.log = []
    this.stock = { offset: -7 * 256, mic: 0, filter: 5, gain: 1, amp: 1, lamp: 1 }
    this.plug()
  }
  // The parts of a stock image that the page looks at, without any stock code.
  static blankFlash() {
    const flash = new Uint8Array(0x40000).fill(0xff)
    flash.fill(0, 0, 0x37000)
    for (let i = 0; i < 0x1f170; i++) flash[i] = i * 31 + (i >> 8) & 255
    flash.set([0x8b, 0xe7, 0x1f, 0x8e, 0xb1, 0xc3, 0x41, 0x11], HOOK)
    return flash
  }
  #show(device) {
    if (this.device) {
      this.device.dead = true
      this.dispatchEvent(Object.assign(new Event('disconnect'), { device: this.device }))
    }
    this.device = device
    this.dispatchEvent(Object.assign(new Event('connect'), { device }))
  }
  plug() {
    this.ram = new Uint8Array(0x140000)
    this.view = new DataView(this.ram.buffer)
    this.#set(EQ, EQ_ORIGINAL)
    this.ram.set(this.flash.subarray(HOOK, HOOK + 8), POLL)
    if (this.#get(POLL) !== POLL_ORIGINAL) {
      const d = new DataView(this.flash.buffer, IMAGE + 0x200), size = d.getUint32(4, true)
      this.crashed = d.getUint32(0, true) !== MAGIC
      this.ram.set(this.flash.subarray(IMAGE + 0x210, IMAGE + 0x210 + size), 0x9380)
      this.#set(SHARED + 12, MAGIC)
      this.#begin()
    }
    this.#show(new Device({ vendorId: 0x3302, productId: 0x43e8, productName: 'TE-C' }, 0x4b, a => this.#app(a)))
  }
  unplug() {
    this.device.dead = true
    this.dispatchEvent(Object.assign(new Event('disconnect'), { device: this.device }))
  }
  update() { this.#show(new Device({ vendorId: 0x0666, productId: 0x0888, productName: 'USB20' }, 0, a => this.#rom(a))) }
  #get(at) { return this.view.getUint32(at, true) }
  #set(at, value) { this.view.setUint32(at, value, true) }

  #begin() {
    const installed = this.#get(SHARED + 12) === MAGIC
    this.ram.fill(0, SHARED, SHARED + 0x1b0)
    ;[MAGIC, 1, 0x000100, installed ? 1 : 0].forEach((x, i) => this.#set(SHARED + 4 * i, x))
    this.#set(EQ, 0x6f)
    const saved = this.flash.subarray(KEEP, KEEP + 2832)
    if (installed && new DataView(saved.buffer, saved.byteOffset).getUint32(0, true) === MAGIC) this.ram.set(saved, STORE)
    else {
      this.ram.fill(0, STORE, STORE + 2832)
      const list = this.presets ?? [clean({ name: 'Flat', led: 4 })]
      list.forEach((p, i) => this.ram.set(packPreset(p), PRESET + i * PRESET_SIZE))
      this.#set(GLOBAL + 8, 1)
      this.#set(GLOBAL + 28, 2)
    }
    this.#choose(this.#get(GLOBAL))
  }
  #choose(i) {
    if (i > 7 || !this.#get(PRESET + i * PRESET_SIZE + 332)) return
    this.ram.copyWithin(SHARED + 0x80, PRESET + i * PRESET_SIZE + 24, PRESET + i * PRESET_SIZE + 328)
    this.#set(GLOBAL, i)
    this.#set(SHARED + 0x30 + 44, i)
    this.#set(SHARED + 16, this.#get(SHARED + 16) + 1)
  }
  #service() {
    if (this.#get(POLL) === POLL_ORIGINAL) return
    if (this.#get(SHARED) !== MAGIC) this.#begin()
    const command = this.#get(SHARED + 24)
    if (command === 1) {
      const installed = this.#get(SHARED + 12) === 1
      if (installed) {
        this.#set(STORE, MAGIC)
        this.flash.set(this.ram.subarray(STORE, STORE + 2832), KEEP)
      }
      this.#set(SHARED + 32, installed ? 1 : 3)
    }
    if (command === 3) this.#choose(this.#get(SHARED + 28))
    if (command) this.#set(SHARED + 0x70, this.#get(SHARED + 0x70) + 1)
    this.#set(SHARED + 24, 0)
    this.#set(SHARED + 20, this.#get(SHARED + 16))
    if (command === 2) {
      this.#set(POLL, POLL_ORIGINAL)
      this.#set(EQ, EQ_ORIGINAL)
      this.#set(SHARED, 0)
    }
    if (this.#get(SHARED + 0x68)) this.#set(SHARED + 0x68, 0)
    if (this.alive) this.#meters()
  }
  // Music-like movement: a beat at 100 per minute over a slowly changing programme level.
  #meters() {
    const t = performance.now() / 1000, beat = Math.exp(-6 * (t * 100 / 60 % 1)), v = this.view, M = SHARED + 0x30
    const input = 0.25 + 0.1 * Math.sin(t / 3) + 0.5 * beat, P = SHARED + 0x80
    const wanted = v.getFloat32(P + 40, true) * this.#get(GLOBAL + 28) / 2, limit = v.getFloat32(P + 44, true)
    const bass = Math.min(10 ** (wanted / 20), Math.max(1, limit / (0.15 + 0.5 * beat)))
    const bypass = this.#get(SHARED + 36)
    const out = bypass ? input : input * v.getFloat32(P, true) * (0.7 + 0.3 * bass), ceiling = v.getFloat32(P + 24, true)
    ;[input, Math.min(out, ceiling), Math.min(1, ceiling / out), bypass ? 1 : bass].forEach((x, i) => v.setFloat32(M + 4 * i, x, true))
    ;[48000, 48, 64000, 71000, 196000, 196000, 0].forEach((x, i) => this.#set(M + 16 + 4 * i, x))
  }
  #app(a) {
    const [direction, command, size] = a, d = new DataView(a.buffer, a.byteOffset), address = d.getUint32(3, true)
    if (this.crashed || direction === 1 && this.dropWrites && Math.random() < this.dropWrites) return null
    this.#service()
    if (direction === 0x80) {
      const s16 = value => new DataView(a.buffer).setInt16(3, value, true)
      switch (command) {
        case 0: a.set(this.ram.subarray(address, address + size - 4), 7); break
        case 0x0c: a.set(new TextEncoder().encode('0.6\0'), 3); break
        case 2: s16(this.stock.mic); break
        case 3: s16(this.stock.offset); break
        case 9: {
          const v = new DataView(a.buffer), bass = a[4] === 1
          v.setUint16(27, [70, 100, 230, 1000, 2000, 4000, 4700, 8000, 8200, 16000][a[4]], true)
          v.setUint16(29, 256, true)
          v.setInt16(31, bass ? 5.5 * 256 : 0, true)
          a[33] = bass ? 1 : 2
          break
        }
        default: { const name = { 0x11: 'filter', 0x19: 'gain', 0x1d: 'amp', 0x18: 'lamp' }[command]; if (name) a[3] = this.stock[name] }
      }
      return a
    }
    if (command === 0xff) { setTimeout(() => this.update(), 1); return null }
    if (command === 0) {
      this.ram.set(a.subarray(7, 7 + size - 4), address)
      this.log.push([address, size - 4])
      this.#service()
    }
    const name = { 2: 'mic', 3: 'offset', 0x11: 'filter', 0x19: 'gain', 0x1d: 'amp', 0x18: 'lamp' }[command]
    if (name) this.stock[name] = command < 4 ? d.getInt16(3, true) : a[3]
    return null
  }
  // The boot ROM. `cutAfter` simulates a cable pulled after that many erase or write commands.
  #rom(a) {
    const d = new DataView(a.buffer, a.byteOffset), command = d.getUint16(4, true), size = d.getUint16(8, true)
    const body = a.slice(14, 14 + size), b = new DataView(body.buffer)
    if (d.getUint32(10, true) !== crc32(a.subarray(0, 10)) || size && d.getUint32(14 + size, true) !== crc32(body)) return null
    if ((command === 0x120 || command === 0x121) && this.cutAfter-- === 0) { this.unplug(); return null }
    let out = new Uint8Array([0])
    if (command === 0x110) out = new Uint8Array(44)
    if (command === 0x120 || command === 0x122) {
      this.at = b.getUint32(0, true) - 0x48000000
      this.left = b.getUint32(4, true)
    }
    if (command === 0x120) {
      if (this.at % 4096 || this.left % 4096) out[0] = 1
      else this.flash.fill(0xff, this.at, this.at + this.left)
      this.log.push(['erase', this.at])
    }
    if (command === 0x121) {
      const flip = this.badWrites > 0 && this.badWrites-- > 0 ? 1 : 0
      for (let i = 0; i < size; i++) this.flash[this.at + i] &= body[i] ^ flip
      this.at += size
    }
    if (command === 0x123) {
      out = this.flash.slice(this.at, this.at + Math.min(256, this.left))
      this.at += out.length
      this.left -= out.length
    }
    if (command === 0x124) setTimeout(() => this.plug(), 1)
    const reply = new Uint8Array(512), r = new DataView(reply.buffer)
    r.setUint32(0, 0x58585542, true)
    r.setUint16(4, command + 0x100, true)
    r.setUint16(8, out.length, true)
    r.setUint32(10, crc32(reply.subarray(0, 10)), true)
    reply.set(out, 14)
    r.setUint32(14 + out.length, crc32(out), true)
    return reply
  }

  // navigator.hid look-alike
  async getDevices() { return [this.device] }
  async requestDevice({ filters }) { return [this.device].filter(d => filters.some(f => f.vendorId === d.vendorId)) }
}
