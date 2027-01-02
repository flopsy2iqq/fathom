import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Dac } from '../src/dac.js'
import { clean, pack } from '../src/dsp.js'
import { FakeDac } from '../src/fake.js'
import { Rom, backup, inspect, install, keepBackup, keptBackup, restore, sameUnit, sha256, withFathom, withoutFathom, withoutSettings, STOCK_06 } from '../src/rom.js'

const image = (fill = 7) => {
  const a = new Uint8Array(0x3000).fill(fill), d = new DataView(a.buffer)
  d.setUint32(0x200, 0x4d485446, true)
  d.setUint32(0x204, 0x2c00, true)
  return a
}
const blob = () => {
  const a = new Uint8Array(new Uint32Array(700).buffer), d = new DataView(a.buffer)
  d.setUint32(0, 0x4d485446, true)
  d.setUint32(4, 0x000100, true)
  d.setUint32(8, 0x93a0, true)
  return a
}
const known = flash => sha256(flash.slice(0, 0x1f170))
const atRom = async fake => {
  fake.update()
  const rom = new Rom(fake.device)
  fake.addEventListener('disconnect', e => e.device === rom.device && rom.lost())
  return rom
}

test('RAM trial starts, plays, saves nothing to flash and unloads', async () => {
  const fake = new FakeDac(), before = fake.flash.slice(), dac = new Dac(fake.device)
  assert.equal(await dac.identify(), 'stock')
  assert.equal(dac.version, '0.6')
  await dac.start(blob())
  assert.equal(dac.state, 'fathom')
  assert.equal(dac.installed, false)
  await dac.loadStore()
  assert.equal(dac.presets[0].name, 'Flat')
  await dac.putPreset(2, clean({ name: 'Deep', pre: -9, bands: [{ type: 'low', hz: 100, q: 0.7, db: 4 }] }))
  await dac.choose(2)
  assert.equal(await dac.save(), 'ram')
  await dac.loadStore()
  assert.equal(dac.global.active, 2)
  assert.equal(dac.presets[2].pre, -9)
  assert.deepEqual(fake.flash, before)
  await dac.stop()
  assert.equal(await dac.identify(), 'stock')
})

test('small changes send little and always end with the commit counter', async () => {
  const fake = new FakeDac(), dac = new Dac(fake.device)
  await dac.start(blob())
  const p = clean({ pre: -3 })
  await dac.play(p)
  fake.log.length = 0
  await dac.play({ ...p, pre: -4 })
  assert.deepEqual(fake.log.map(x => x[0]), [0x122080, 0x122010])
  await dac.play({ ...p, pre: -4 })
  assert.equal(fake.log.length, 3)
})

test('writes that the stock firmware drops are repeated', async () => {
  const fake = new FakeDac(), dac = new Dac(fake.device)
  fake.dropWrites = 0.15
  await dac.start(blob())
  await dac.loadStore()
  for (let i = 1; i < 8; i++) {
    const p = clean({ name: `P${i}`, bands: [{ type: 'low', hz: 105, q: 0.7, db: i }] })
    await dac.putPreset(i, p)
    await dac.choose(i)
    await dac.play(p)
    assert.equal(fake.view.getUint32(0x122014, true), fake.view.getUint32(0x122010, true))
    assert.equal(fake.view.getFloat32(0x1220a8, true), i)
  }
  assert.equal(await dac.save(), 'ram')
  await dac.stop()
  assert.equal(await dac.identify(), 'stock')
})

test('overlapping writes to one place end with the last value', async () => {
  for (let round = 0; round < 12; round++) {
    const fake = new FakeDac(), dac = new Dac(fake.device)
    await dac.start(blob())
    await dac.loadStore()
    fake.dropWrites = 0.15
    await Promise.all(Array.from({ length: 13 }, (_, i) => dac.setGlobal('cap', 60 - 5 * i)))
    assert.equal(fake.view.getUint32(0x123010 + 24, true), 0)
    assert.equal(dac.global.cap, 0)
  }
})

test('overlapping commands all run, in order', async () => {
  const fake = new FakeDac(), dac = new Dac(fake.device)
  await dac.start(blob())
  await dac.loadStore()
  for (let i = 1; i < 4; i++) await dac.putPreset(i, clean({ pre: -i }))
  fake.dropWrites = 0.15
  const results = await Promise.all([dac.choose(1), dac.save(), dac.choose(3), dac.save(), dac.choose(2)])
  assert.deepEqual([results[1], results[3]], ['ram', 'ram'])
  assert.equal(await dac.active(), 2)
})

test('a preset that the button changed is never mixed with edits of the old one', async () => {
  const fake = new FakeDac(), dac = new Dac(fake.device), button = new Dac(fake.device)
  await dac.start(blob())
  await dac.loadStore()
  await button.loadStore()
  const a = clean({ name: 'A', pre: -3 }), b = clean({ name: 'B', width: 90, pre: -12 })
  await dac.putPreset(0, a)
  await dac.putPreset(1, b)
  await dac.choose(0)
  assert.equal(await dac.play(a, { slot: 0 }), true)
  await button.choose(1)
  fake.log.length = 0
  assert.equal(await dac.play({ ...a, pre: -4 }, { slot: 0 }), false)
  assert.equal(fake.log.length, 0)
  dac.forget()
  assert.equal(await dac.play(b, { slot: 1 }), true)
  assert.deepEqual(fake.ram.slice(0x122080, 0x122080 + 304), pack(b))
})

test('unknown firmware is left alone', async () => {
  const fake = new FakeDac(), dac = new Dac(fake.device)
  fake.ram[0x157c] ^= 1
  assert.equal(await dac.identify(), 'other')
  fake.log.length = 0
  await assert.rejects(dac.start(blob()), { code: 'unsupported' })
  assert.equal(fake.log.length, 0)
})

test('lost replies are retried, a dead device is reported', async () => {
  const fake = new FakeDac(), dac = new Dac(fake.device), real = fake.device.handler
  let drop = 1
  fake.device.handler = a => { const r = real(a); return drop-- > 0 ? null : r }
  assert.equal(await dac.identify(), 'stock')
  fake.device.dead = true
  await assert.rejects(dac.identify(), { code: 'gone' })
})

test('install, use, remove: every byte returns', async () => {
  const fake = new FakeDac(), original = fake.flash.slice(), k = await known(original)
  let rom = await atRom(fake)
  const saved = await backup(rom)
  assert.deepEqual(saved, original)
  await install(rom, saved, image(), undefined, k)
  assert.equal(await inspect(fake.flash, k), 'fathom')
  // Sector with the hook is written last.
  assert.deepEqual(fake.log.filter(x => x[0] === 'erase').at(-1), ['erase', 0x14000])
  await rom.reboot()
  await new Promise(r => setTimeout(r, 10))
  const dac = new Dac(fake.device)
  assert.equal(await dac.identify(), 'fathom')
  assert.equal(dac.installed, true)
  await dac.loadStore()
  await dac.putPreset(1, clean({ name: 'Kept' }))
  assert.equal(await dac.save(), 'flash')
  fake.plug()
  const again = new Dac(fake.device)
  await again.identify()
  assert.equal((await again.loadStore()).presets[1].name, 'Kept')

  rom = await atRom(fake)
  fake.log.length = 0
  await restore(rom, await backup(rom), null, undefined, k)
  assert.deepEqual(fake.flash, original)
  assert.deepEqual(fake.log[0], ['erase', 0x14000]) // stock code comes back first
})

test('a backup restores changed settings too', async () => {
  const fake = new FakeDac(), k = await known(fake.flash), rom = await atRom(fake)
  const saved = await backup(rom)
  await install(rom, saved, image(), undefined, k)
  fake.flash[0x38010] = 1
  await restore(rom, await backup(rom), saved, undefined, k)
  assert.deepEqual(fake.flash, saved)
})

test('a return to stock can reset the stock settings for a new owner', async () => {
  const original = FakeDac.blankFlash(), k = await known(original)
  original.fill(0x55, 0x37000, 0x37040) // belongs to this one DAC
  original.fill(2, 0x38000, 0x38bb8)
  original.fill(2, 0x393b8, 0x393e0)
  for (const before of [withFathom(original, image()), original]) {
    const fake = new FakeDac(before.slice())
    fake.flash.fill(7, 0x24000, 0x24b00 * (before !== original))
    const rom = await atRom(fake), found = await backup(rom)
    await restore(rom, found, null, undefined, k, true)
    assert.equal(await inspect(fake.flash, k), 'stock')
    assert.deepEqual(fake.flash, withoutSettings(original))
    assert.ok(fake.flash.subarray(0x38000, 0x3a000).every(x => x === 0xff))
    assert.deepEqual(fake.flash.slice(0, 0x38000), original.slice(0, 0x38000))
  }
  // Without the wish they stay.
  const fake = new FakeDac(withFathom(original, image())), rom = await atRom(fake)
  await restore(rom, await backup(rom), null, undefined, k)
  assert.deepEqual(fake.flash, original)
})

test('update keeps presets and replaces the image', async () => {
  const fake = new FakeDac(), k = await known(fake.flash), rom = await atRom(fake)
  await install(rom, await backup(rom), image(7), undefined, k)
  fake.flash.fill(0x55, 0x24000, 0x24b00)
  await install(rom, await backup(rom), image(9), undefined, k)
  assert.equal(fake.flash[0x21000], 9)
  assert.equal(fake.flash[0x24000], 0x55)
})

test('foreign firmware, foreign backups and damaged files are refused before any write', async () => {
  const fake = new FakeDac(), k = await known(fake.flash), rom = await atRom(fake), good = await backup(rom)
  const wrong = good.slice(); wrong[5000] ^= 1
  const busy = good.slice(); busy[0x1f800] = 1
  fake.log.length = 0
  await assert.rejects(install(rom, wrong, image(), undefined, k), { code: 'unsupported' })
  await assert.rejects(install(rom, busy, image(), undefined, k), { code: 'unsupported' })
  await assert.rejects(restore(rom, good, wrong, undefined, k), { code: 'unsupported' })
  await assert.rejects(restore(rom, good, good.slice(0, 1000), undefined, k), { code: 'unsupported' })
  await assert.rejects(install(rom, good, new Uint8Array(0x3000), undefined, k), { code: 'blob' })
  assert.equal(fake.log.length, 0)
})

test('a bad write is repeated', async () => {
  const fake = new FakeDac(), k = await known(fake.flash), rom = await atRom(fake), saved = await backup(rom)
  fake.badWrites = 3
  await install(rom, saved, image(), undefined, k)
  assert.deepEqual(fake.flash, withFathom(saved, image()))
})

test('a cable pulled at any step leaves a state that a second run repairs', async () => {
  const original = FakeDac.blankFlash(), k = await known(original)
  for (let cut = 0; cut < 68; cut += 3) {
    const fake = new FakeDac(original.slice())
    let rom = await atRom(fake)
    const saved = fake.flash.slice()
    fake.cutAfter = cut
    await assert.rejects(install(rom, saved, image(), undefined, k))
    fake.cutAfter = undefined
    // Until the last sector is touched the stock code is intact.
    if (cut < 3 * 17) assert.deepEqual(fake.flash.slice(0, 0x1f170), original.slice(0, 0x1f170))
    rom = await atRom(fake)
    await restore(rom, fake.flash.slice(), saved, undefined, k)
    assert.deepEqual(fake.flash, original)
  }
})

test('a half-written flash accepts only a backup of the same DAC', async () => {
  const fake = new FakeDac(), k = await known(fake.flash), rom = await atRom(fake), saved = await backup(rom)
  fake.flash.fill(0xff, 0x14000, 0x15000)
  assert.equal(await inspect(fake.flash, k), 'unknown')
  const damaged = fake.flash.slice(), other = saved.slice()
  other[0x37010] ^= 1
  fake.log.length = 0
  await assert.rejects(restore(rom, damaged, other, undefined, k), { code: 'unsupported' })
  await assert.rejects(restore(rom, damaged, null, undefined, k), { code: 'unsupported' })
  await assert.rejects(install(rom, damaged, image(), undefined, k), { code: 'unsupported' })
  assert.equal(fake.log.length, 0)
  await restore(rom, damaged, saved, undefined, k)
  assert.deepEqual(fake.flash, saved)
})

test('an interruption that spared the stock code can be finished or undone', async () => {
  const original = FakeDac.blankFlash(), k = await known(original)
  for (const cut of [1, 20, 40]) for (const next of ['install', 'remove']) {
    const fake = new FakeDac(original.slice())
    let rom = await atRom(fake)
    fake.cutAfter = cut
    await assert.rejects(install(rom, original, image(), undefined, k))
    fake.cutAfter = undefined
    rom = await atRom(fake)
    const found = await backup(rom)
    assert.equal(await inspect(found, k), 'interrupted')
    await assert.rejects(restore(rom, found, found, undefined, k), { code: 'unsupported' })
    if (next === 'install') await install(rom, found, image(), undefined, k)
    else await restore(rom, found, null, undefined, k)
    assert.deepEqual(fake.flash, next === 'install' ? withFathom(original, image()) : original)
  }
  // Removal puts the stock code back first, so the rest of it can be repeated too.
  const fake = new FakeDac(withFathom(original, image())), rom = await atRom(fake)
  fake.cutAfter = 17 + 5
  await assert.rejects(restore(rom, fake.flash.slice(), null, undefined, k))
  assert.equal(await inspect(fake.flash, k), 'interrupted')
})

test('a backup repairs damage anywhere in the stock code', async () => {
  const fake = new FakeDac(), k = await known(fake.flash), rom = await atRom(fake), saved = await backup(rom)
  fake.flash.fill(0xff, 0x9000, 0xa000)
  fake.flash.fill(0x55, 0x30000, 0x30100)
  assert.equal(await inspect(fake.flash, k), 'unknown')
  assert.equal(sameUnit(fake.flash, saved), true)
  await restore(rom, fake.flash.slice(), saved, undefined, k)
  assert.deepEqual(fake.flash, saved)
})

test('the browser keeps a backup byte for byte', () => {
  const shelf = {}, flash = Uint8Array.from({ length: 0x40000 }, (_, i) => i * 7 + (i >> 8) & 255)
  assert.equal(keptBackup(shelf), null)
  keepBackup(flash, shelf)
  assert.ok(Buffer.from(flash).equals(keptBackup(shelf)))
  shelf.fathomBackup = shelf.fathomBackup.slice(0, 1000)
  assert.equal(keptBackup(shelf), null)
  const full = new Proxy({}, { set() { throw new Error('quota') } })
  keepBackup(flash, full) // a full or blocked storage is not an error
})

test('the page can tell whether a failed job wrote anything', async () => {
  const fake = new FakeDac(), k = await known(fake.flash), rom = await atRom(fake), saved = await backup(rom)
  await assert.rejects(install(rom, saved, new Uint8Array(0x3000), undefined, k))
  assert.equal(rom.wrote, false)
  fake.badWrites = 1e9
  await assert.rejects(install(rom, saved, image(), undefined, k), { code: 'verify' })
  assert.equal(rom.wrote, true)
})

const dump = new URL('../../private/stock-0.6.bin', import.meta.url)
test('the real stock image is recognised and returns byte for byte', { skip: !existsSync(dump) }, async () => {
  const real = new Uint8Array(readFileSync(dump))
  assert.equal(await inspect(real), 'stock')
  const changed = withFathom(real, image())
  assert.equal(await inspect(changed), 'fathom')
  assert.deepEqual(withoutFathom(changed), real)
  assert.equal(real.reduce((n, x, i) => n + (i < 0x1f170 && x !== changed[i]), 0), 8)
  assert.equal(STOCK_06.length, 64)
})
