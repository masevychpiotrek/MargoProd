import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'

const nodeRequire = createRequire(import.meta.url)
function load(path) {
  const js = ts.transpileModule(fs.readFileSync(new URL(`../src/lib/${path}.ts`, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true }
  }).outputText
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', js)(n => n.endsWith('?inline') ? 'data:image/png;base64,TE9HTw==' : n.startsWith('@/lib/') ? load(n.slice(6)) : nodeRequire(n), mod, mod.exports)
  return mod.exports
}
const lib = load('chamberProduction')
const { parseTraceQuery } = load('traceability')
const at = '2026-12-03T06:00:00Z'
const container = (side, series, extra = []) => ({ id: series, machine_id: 'a3', side, series_number: series, shift_type: 'I', created_at: at, closed_at: null, quantity: null, reprint_count: 0,
  batches: [...lib.CHAMBER_COMPONENTS.map(c => ({ component_key: c.key, batch_number: `${c.key}-1`, from_start: true, added_at: at })), ...extra] })
const options = { machineName: 'Automat 3', machineCode: 'A3', operatorName: 'Jan <K>', pieces: 500 }

test('component keys match the migration', () => {
  const sql = fs.readFileSync(new URL('../supabase/migrations/101_chamber_stock_production.sql', import.meta.url), 'utf8')
  const keys = /SELECT ARRAY\[('komora'[^\]]+)\]/.exec(sql)[1].split(',').map(k => k.trim().replace(/'/g, ''))
  assert.deepEqual(keys, lib.CHAMBER_COMPONENTS.map(c => c.key))
})

test('a pair prints two different labels with side, series and machine', () => {
  const html = lib.buildChamberLabelsHtml([container('LEWA', '04101'), container('PRAWA', '04102')], options)
  const pages = html.split('<div class="page">').slice(1)
  assert.equal(pages.length, 2)
  for (const [i, side, series] of [[0, 'LEWA', '04101'], [1, 'PRAWA', '04102']]) {
    assert.ok(pages[i].includes(`<b>${side}</b>`))
    assert.ok(pages[i].includes(`<div class="series-val">${series}</div>`))
    assert.ok(pages[i].includes('EW/MA/03') && pages[i].includes('KOMORA IS PRO') && pages[i].includes('500 szt.'))
  }
  assert.ok(html.includes('Jan &lt;K&gt;'))
})

test('QR holds every batch, including an exchange, and is not mistaken for an IS PRO series', () => {
  const qr = lib.chamberQrText(container('LEWA', '04101', [{ component_key: 'igla', batch_number: 'igla-2', from_start: false, added_at: '2026-12-03T07:00:00Z' }]), 'EW/MA/03')
  assert.ok(qr.startsWith('KOMORA IS PRO;SER.KOMORY:04101;STRONA:LEWA;AUTOMAT:EW/MA/03;') && qr.includes(';Igla:igla-1+igla-2;'))
  assert.deepEqual(lib.parseChamberQuery(qr), { kind: 'series', value: '04101' })
  assert.notEqual(parseTraceQuery(qr).kind, 'series')
  assert.equal(lib.parseChamberQuery('A-04101').kind, 'series')
  assert.equal(lib.parseChamberQuery('LOT-77').kind, 'batch')
})
