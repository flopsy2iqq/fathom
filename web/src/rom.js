// Flash backup, installation and restoration through the converter's USB boot ROM ("USB20").
// Installation adds an image to unused flash and changes eight bytes of the stock main loop.
import { DacError } from './dac.js'

export const ROM = { vendorId: 0x0666, productId: 0x0888 }
export const FLASH_SIZE = 0x40000
const BASE = 0x48000000, BLOCK = 256, SECTOR = 4096, REPORT = 512, MAGIC = 0x58585542
const HELLO = 0x110, ERASE = 0x120, WRITE = 0x121, READ = 0x122, NEXT = 0x123, REBOOT = 0x124
const STOCK_END = 0x1f170, HOOK = 0x14600, IMAGE = 0x20000, IMAGE_END = 0x24000, OWN_END = 0x26000
const SETTINGS = 0x38000, SETTINGS_END = 0x3a000
const HOOK_STOCK = [0x8b, 0xe7, 0x1f, 0x8e, 0xb1, 0xc3, 0x41, 0x11]
const HOOK_FATHOM = [0xb7, 0x02, 0x02, 0x48, 0x67, 0x80, 0x02, 0x00] // lui t0,0x48020; jr t0
// SHA-256 of the stock 0.6 code. Anything else is refused.
export const STOCK_06 = '9264e960a9f46908ba2bb3bcf7ed34dcf4424f6de7d2f711945ea572c58272ec'

const table = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = n >>> 1 ^ (n & 1 ? 0xedb88320 : 0)
  return n
})
export const crc32 = bytes => ~bytes.reduce((n, x) => table[(n ^ x) & 255] ^ n >>> 8, ~0) >>> 0
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i])
export const sha256 = async bytes =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(x => x.toString(16).padStart(2, '0')).join('')

export function packet(command, body = new Uint8Array()) {
  const out = new Uint8Array(REPORT), d = new DataView(out.buffer)
  d.setUint32(0, MAGIC, true)
  d.setUint16(4, command, true)
  out[7] = command === HELLO ? 1 : 0
  d.setUint16(8, body.length, true)
  d.setUint32(10, crc32(out.subarray(0, 10)), true)
  if (body.length) {
    out.set(body, 14)
    d.setUint32(14 + body.length, crc32(body), true)
  }
  return out
}
function parse(command, a) {
  const d = new DataView(a.buffer, a.byteOffset, a.byteLength)
  if (a.length < 14 || d.getUint32(0, true) !== MAGIC || d.getUint32(10, true) !== crc32(a.subarray(0, 10))) throw new DacError('rom', 'header')
  const size = d.getUint16(8, true)
  if (d.getUint16(4, true) !== command + 0x100 || a[6] || size + 18 > REPORT) throw new DacError('rom', `reply ${a[6]}`)
  const body = a.slice(14, 14 + size)
  if (size && d.getUint32(14 + size, true) !== crc32(body)) throw new DacError('rom', 'data')
  if (command === WRITE ? body[0] !== 0 : [ERASE, READ, REBOOT].includes(command) && size && body[0]) throw new DacError('rom', 'refused')
  return body
}
const area = (offset, length) => new Uint8Array(new Uint32Array([BASE + offset, length, BLOCK, 0]).buffer)

export class Rom {
  constructor(device) { this.device = device }
  lost = () => {}
  wrote = false // true once a job has touched flash

  send(command, body) {
    return new Promise((resolve, reject) => {
      const done = (value, error) => {
        clearTimeout(timer)
        this.lost = () => {}
        this.device.removeEventListener('inputreport', receive)
        error ? reject(error) : resolve(value)
      }
      const receive = e => {
        try { done(parse(command, new Uint8Array(e.data.buffer, e.data.byteOffset, e.data.byteLength))) } catch (error) { done(null, error) }
      }
      const timer = setTimeout(() => done(null, new DacError('timeout')), command === ERASE ? 32000 : 12000)
      this.lost = () => done(null, new DacError('gone')) // the owner calls this on a USB disconnect
      this.device.addEventListener('inputreport', receive)
      this.device.sendReport(0, packet(command, body)).catch(e => done(null, new DacError('gone', e.message)))
    })
  }
  async hello() {
    if ((await this.send(HELLO)).length < 44) throw new DacError('rom', 'hello')
  }
  async read(offset, length, progress = () => {}) {
    await this.send(READ, area(offset, length))
    const out = new Uint8Array(length)
    for (let i = 0; i < length; i += BLOCK) {
      const part = await this.send(NEXT)
      if (part.length !== Math.min(BLOCK, length - i)) throw new DacError('rom', 'length')
      out.set(part, i)
      progress((i + BLOCK) / length)
    }
    return out
  }
  async writeSector(offset, data) {
    this.wrote = true
    await this.send(ERASE, area(offset, SECTOR))
    for (let i = 0; i < SECTOR; i += BLOCK) await this.send(WRITE, data.subarray(i, i + BLOCK))
    if (!same(await this.read(offset, SECTOR), data)) throw new DacError('verify')
  }
  // Write only the sectors that differ. `order` lists the sectors that must come first or last.
  async program(current, target, { last, progress = () => {} }) {
    const sectors = []
    for (let i = 0; i < FLASH_SIZE; i += SECTOR) if (!same(current.subarray(i, i + SECTOR), target.subarray(i, i + SECTOR))) sectors.push(i)
    const hook = HOOK & -SECTOR
    sectors.sort((a, b) => (last ? 1 : -1) * ((a === hook) - (b === hook)) || a - b)
    for (const [n, at] of sectors.entries()) {
      for (let left = 3; ; left--) {
        try { await this.writeSector(at, target.subarray(at, at + SECTOR)); break } catch (e) { if (!left || e.code === 'gone') throw e }
      }
      progress((n + 1) / sectors.length)
    }
    return sectors.length
  }
  reboot() { return this.send(REBOOT).catch(e => { if (!['gone', 'timeout'].includes(e.code)) throw e }) }
}

const empty = (flash, from, to) => flash.subarray(from, to).every(x => x === 0)

// 'stock', 'fathom', 'interrupted' or 'unknown'. Interrupted means that the stock code is whole, but
// an installation or removal left something in Fathom's area. Nothing runs from there without the
// hook, so all three may be changed. Unknown flash only accepts a backup of the same DAC.
export async function inspect(flash, known = STOCK_06) {
  if (flash.length !== FLASH_SIZE) return 'unknown'
  const code = flash.slice(0, STOCK_END), hook = code.subarray(HOOK, HOOK + 8)
  const ours = same(hook, HOOK_FATHOM)
  hook.set(HOOK_STOCK)
  if (await sha256(code) !== known) return 'unknown'
  if (ours) return 'fathom'
  // Stock 0.6 has empty padding here, and a removal leaves it empty too.
  if (!same(flash.subarray(HOOK, HOOK + 8), HOOK_STOCK) || !empty(flash, STOCK_END, IMAGE)) return 'unknown'
  return empty(flash, IMAGE, OWN_END) ? 'stock' : 'interrupted'
}
export function withFathom(flash, image) {
  if (image.length > IMAGE_END - IMAGE || new DataView(image.buffer, image.byteOffset).getUint32(0x200, true) !== 0x4d485446) throw new DacError('blob')
  const out = flash.slice()
  out.fill(0xff, IMAGE, IMAGE_END)
  out.set(image, IMAGE)
  out.set(HOOK_FATHOM, HOOK)
  return out
}
export function withoutFathom(flash) {
  const out = flash.slice()
  out.fill(0, IMAGE, OWN_END)
  out.set(HOOK_STOCK, HOOK)
  return out
}

// The stock firmware keeps its equalizer, volume and switches in these two sectors and nowhere else.
// When it finds them erased, it starts with its own defaults: ten flat bands and a volume of -12 dB.
export function withoutSettings(flash) {
  const out = flash.slice()
  out.fill(0xff, SETTINGS, SETTINGS_END)
  return out
}

// The sector at 0x37000 belongs to the single DAC and nothing here writes it. The code before it is
// checked by its hash, and the settings behind it change in use.
export const sameUnit = (flash, saved) => same(flash.subarray(0x37000, 0x38000), saved.subarray(0x37000, 0x38000))

// The last stock backup stays in this browser as well, in case the file gets lost.
export function keepBackup(flash, shelf = localStorage) {
  let text = ''
  for (let i = 0; i < flash.length; i += 4096) text += String.fromCharCode(...flash.subarray(i, i + 4096))
  try { shelf.fathomBackup = btoa(text) } catch { /* storage is full or blocked */ }
}
export function keptBackup(shelf = localStorage) {
  try {
    const flash = Uint8Array.from(atob(shelf.fathomBackup), c => c.charCodeAt(0))
    return flash.length === FLASH_SIZE ? flash : null
  } catch { return null }
}

// Two full reads must agree before the result counts as a backup.
export async function backup(rom, progress = () => {}) {
  await rom.hello()
  const first = await rom.read(0, FLASH_SIZE, x => progress(x / 2))
  const second = await rom.read(0, FLASH_SIZE, x => progress(0.5 + x / 2))
  if (!same(first, second)) throw new DacError('verify')
  return first
}
async function change(rom, current, target, last, progress) {
  await rom.program(current, target, { last, progress: x => progress(0.7 * x) })
  if (!same(await rom.read(0, FLASH_SIZE, x => progress(0.7 + 0.3 * x)), target)) throw new DacError('verify')
  return target
}
export async function install(rom, current, image, progress = () => {}, known) {
  rom.wrote = false
  if (await inspect(current, known) === 'unknown') throw new DacError('unsupported')
  return change(rom, current, withFathom(current, image), true, progress)
}
// Back to stock. With the owner's backup every byte returns, settings included. `fresh` resets the
// stock settings as well, for a DAC that gets a new owner.
export async function restore(rom, current, saved, progress = () => {}, known, fresh = false) {
  rom.wrote = false
  if (saved ? await inspect(saved, known) !== 'stock' || !sameUnit(current, saved) : await inspect(current, known) === 'unknown') throw new DacError('unsupported')
  const target = saved ?? withoutFathom(current)
  return change(rom, current, fresh ? withoutSettings(target) : target, false, progress)
}
