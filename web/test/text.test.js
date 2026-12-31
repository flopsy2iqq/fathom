import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { TYPES } from '../src/dsp.js'
import { TEXT } from '../src/text.js'

const source = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8') + ['chart', 'home'].map(n => readFileSync(new URL(`../src/${n}.js`, import.meta.url), 'utf8')).join('')

test('both languages have the same keys and placeholders', () => {
  assert.deepEqual(Object.keys(TEXT.ru).sort(), Object.keys(TEXT.en).sort())
  const slots = s => [...s.matchAll(/\{\w\}/g)].map(m => m[0]).sort().join()
  for (const key of Object.keys(TEXT.en)) assert.equal(slots(TEXT.ru[key]), slots(TEXT.en[key]), key)
})
// The page also asks for texts by section, view, first preset and filter type.
const names = (from, to, line) => [...source.slice(source.indexOf(from), source.indexOf(to)).matchAll(line)].map(m => m[1])
const sections = names('const SECTIONS', 'function settingsView', /^  (\w+)(?:\(\) \{|: \(\) => \[)/gm)
const spoken = [...sections, ...names('const STARTS', 'const starting', /^  (\w+): \{/gm), 'start', 'eq', 'settings', 'firmware', ...TYPES, ...[...source.matchAll(/\bpart\('(\w+)'/g)].flatMap(([, name]) => [`${name}Title`, `${name}Text`])]

test('every text the page asks for exists', () => {
  assert.equal(sections.length, 6)
  for (const key of spoken) assert.ok(key in TEXT.en, key)
  for (const [, key] of source.matchAll(/\bt\('(\w+)'/g)) assert.ok(key in TEXT.en, key)
})
test('every error code has a text', () => {
  const all = ['dac', 'rom', 'app'].map(n => readFileSync(new URL(`../src/${n}.js`, import.meta.url), 'utf8')).join()
  for (const [, code] of all.matchAll(/new DacError\('(\w+)'/g)) assert.ok(`e_${code}` in TEXT.en, code)
})
test('no text is left unused', () => {
  const dynamic = /^(e_|filter\d|flash|light|step\d|click|saved)/
  for (const key of Object.keys(TEXT.en)) assert.ok(dynamic.test(key) || spoken.includes(key) || new RegExp(`['"\`]${key}['"\`]|\\b${key}:`).test(source), key)
})
