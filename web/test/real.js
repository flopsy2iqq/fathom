// Runs the page's device code against a connected DAC: node web/test/real.js read|trial|rom|fault
// "read" only sends GET reports. "trial" loads Fathom into RAM at -53 dB and removes it again.
// "rom" restarts into the boot ROM, reads flash and restarts. "fault" does the same after putting an
// erased word (0xFFFFFFFF) into the main loop in RAM, to prove that broken code ends in the boot ROM.
// Nothing here writes flash.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { Dac } from '../src/dac.js'
import { clean } from '../src/dsp.js'
import { Rom, backup, inspect } from '../src/rom.js'

const path = name => fileURLToPath(new URL(`../../${name}`, import.meta.url))
class Real extends EventTarget {
  static async open(kind) {
    const self = new Real(), waiting = []
    self.child = spawn('python', [path('tools/bridge.py'), kind])
    self.child.stderr.on('data', x => process.stderr.write(x))
    let ready
    const opened = new Promise((ok, no) => { ready = ok; self.child.on('exit', code => no(new Error(`bridge ended ${code}`))) })
    createInterface({ input: self.child.stdout }).on('line', line => {
      if (line === 'open') return ready()
      if (line === 'gone') return self.lost?.()
      if (line === 'sent') return waiting.shift()?.()
      if (line.startsWith('failed')) return waiting.shift()?.(new Error(line))
      const a = Uint8Array.from(line.match(/../g), x => parseInt(x, 16))
      self.dispatchEvent(Object.assign(new Event('inputreport'), { reportId: a[0], data: new DataView(a.buffer, 1) }))
    })
    self.sendReport = (id, data) => new Promise((ok, no) => {
      waiting.push(e => (e ? no(e) : ok()))
      self.child.stdin.write(Buffer.from([id, ...data]).toString('hex') + '\n')
    })
    await opened
    return self
  }
  close() { this.child.removeAllListeners('exit'); this.child.kill() }
}
const sleep = ms => new Promise(r => setTimeout(r, ms))
const timed = async (name, job) => { const t = performance.now(), r = await job(); console.log(`${name}: ${(performance.now() - t).toFixed(0)} ms`); return r }

const mode = process.argv[2] ?? 'read'
const device = await Real.open('app'), dac = new Dac(device)
device.lost = () => dac.lost()
try {
  console.log('state', await timed('identify', () => dac.identify()), 'version', dac.version)
  if (mode === 'read') {
    console.log(await timed('settings', () => dac.stockSettings()))
    console.log((await timed('equalizer', () => dac.stockEq())).filter(b => b.on))
    await timed('2 KB of memory', () => dac.read(0, 2048))
  }
  if (mode === 'trial') {
    const before = (await dac.stockSettings()).offset
    assert.equal(dac.state, 'stock')
    await dac.set(3, [2, 0, -53])
    await sleep(200)
    assert.equal((await dac.stockSettings()).offset, -53)
    await timed('start', () => dac.start(new Uint8Array(readFileSync(path('firmware/fathom.bin')))))
    await timed('load presets', () => dac.loadStore())
    for (let i = 1; i < 4; i++) await dac.putPreset(i, clean({ name: `Проба ${i}`, bass: 2 * i, bands: [{ type: 'low', hz: 100, q: 0.7, db: i }] }))
    await timed('switch preset', () => dac.choose(2))
    assert.equal((await dac.loadStore()).presets[2].name, 'Проба 2')
    await timed('one slider step', () => dac.play(clean({ bass: 5 })))
    await timed('20 slider steps', async () => { for (let i = 0; i < 20; i++) await dac.play(clean({ bass: i / 2 })) })
    await timed('10 meter reads', async () => { for (let i = 0; i < 10; i++) await dac.meters() })
    assert.equal(await dac.read(0x122014, 4).then(String), await dac.read(0x122010, 4).then(String))
    assert.equal(await dac.save(), 'ram')
    await dac.bypass(true)
    assert.equal(await dac.isFlat(), true)
    await timed('stop', () => dac.stop())
    assert.equal(await dac.identify(), 'stock')
    await dac.set(3, [2, 0, before])
    await sleep(200)
    assert.equal((await dac.stockSettings()).offset, before)
    console.log('stock code and volume are back')
  }
  if (mode === 'rom' || mode === 'fault') {
    if (mode === 'rom') await dac.enterUpdate()
    else await dac.set(0, [8, 0xb8, 0x4c, 0, 0, 0xff, 0xff, 0xff, 0xff])
    device.close()
    let link
    for (let i = 0; !link && i < 20; i++) { await sleep(500); link = await Real.open('rom').catch(() => null) }
    assert.ok(link, 'USB20 did not appear')
    console.log('USB20 appeared')
    const rom = new Rom(link)
    link.lost = () => rom.lost()
    const flash = await timed('two full reads', () => backup(rom))
    console.log('flash is', await inspect(flash))
    const saved = path('private/stock-0.6.bin')
    if (existsSync(saved)) {
      const old = readFileSync(saved), different = [...flash.keys()].filter(i => flash[i] !== old[i])
      console.log('bytes that differ from the first dump:', different.length, different.slice(0, 5).map(x => x.toString(16)))
    }
    await rom.reboot()
    link.close()
    let back
    for (let i = 0; !back && i < 20; i++) { await sleep(500); back = await Real.open('app').catch(() => null) }
    assert.ok(back, 'the DAC did not come back')
    const again = new Dac(back)
    console.log('after the restart:', await again.identify(), again.version, (await again.stockSettings()).offset, 'dB')
    back.close()
  }
} finally { device.close() }
