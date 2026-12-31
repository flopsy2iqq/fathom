import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { TYPES } from '../src/dsp.js'
import { TEXT } from '../src/text.js'

const source = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8') + readFileSync(new URL('../src/chart.js', import.meta.url), 'utf8')

test('both languages have the same keys and placeholders', () => {
  assert.deepEqual(Object.keys(TEXT.ru).sort(), Object.keys(TEXT.en).sort())
  const slots = s => [...s.matchAll(/\{\w\}/g)].map(m => m[0]).sort().join()
  for (const key of Object.keys(TEXT.en)) assert.equal(slots(TEXT.ru[key]), slots(TEXT.en[key]), key)
})
// The page also asks for texts by section name and filter type.
const panels = [...source.slice(source.indexOf('const PANELS'), source.indexOf('function startList')).matchAll(/^  (\w+)(?:\(\) \{|: \(\) => \[)/gm)].map(m => m[1])

test('every text the page asks for exists', () => {
  assert.equal(panels.length, 8)
  for (const key of [...panels, ...TYPES]) assert.ok(key in TEXT.en, key)
  for (const [, key] of source.matchAll(/\bt\('(\w+)'/g)) assert.ok(key in TEXT.en, key)
})
test('every error code has a text', () => {
  const all = ['dac', 'rom', 'app'].map(n => readFileSync(new URL(`../src/${n}.js`, import.meta.url), 'utf8')).join()
  for (const [, code] of all.matchAll(/new DacError\('(\w+)'/g)) assert.ok(`e_${code}` in TEXT.en, code)
})
test('no text is left unused', () => {
  const dynamic = /^(e_|filter\d|flash|light|step|click|saved)|Text$/
  for (const key of Object.keys(TEXT.en)) assert.ok(dynamic.test(key) || [...panels, ...TYPES].includes(key) || new RegExp(`['"\`]${key}['"\`]|\\b${key}:`).test(source), key)
})
