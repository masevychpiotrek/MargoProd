import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import ts from 'typescript'

const toModule = path => ts.transpileModule(fs.readFileSync(new URL(path, import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.ES2020, target: ts.ScriptTarget.ES2020 }
}).outputText
const dataUrl = code => `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`
const jobs = dataUrl(toModule('../src/lib/productionJobs.ts'))
const scan = await import(dataUrl(toModule('../src/lib/semiProductScan.ts').replace("'@/lib/productionJobs'", `'${jobs}'`)))
const { reduceScan, parseSlotCode, slotCode, slotBarcodeValue, looksLikeSlotCode, ScanBurstDetector, SCAN_SLOTS, SLOT_ARM_TIMEOUT_MS, isEditableTarget, scanSlotName } = scan

test('slot labels cover the 20 job positions in sort order', () => {
  assert.deepEqual(SCAN_SLOTS.map(s => s.slot), Array.from({ length: 20 }, (_, i) => i + 1))
  assert.equal(SCAN_SLOTS.filter(s => s.isDren).length, 8)
  assert.equal(slotCode('a3', 1), 'PY-A3-01')
  assert.deepEqual(parseSlotCode(' py-a3-13 '), { machineCode: 'A3', slot: 13, code: 'PY-A3-13' })
  assert.equal(parseSlotCode('PY-A3-21'), null)
  assert.equal(parseSlotCode('PY-A3-1'), null)
  // Kod na etykiecie bez myślników (grubsze kreski) - ten sam wynik co zapis z myślnikami.
  assert.equal(slotBarcodeValue('a3', 4), 'PYA304')
  assert.deepEqual(parseSlotCode('pya304'), { machineCode: 'A3', slot: 4, code: 'PY-A3-04' })
  assert.deepEqual(parseSlotCode('PYA3015'), { machineCode: 'A30', slot: 15, code: 'PY-A30-15' }, 'dwie ostatnie cyfry to zawsze miejsce')
  assert.equal(parseSlotCode('PY1205'), null, 'kod automatu zaczyna się od litery')
  assert.equal(looksLikeSlotCode('PY1205'), false, 'seria zaczynająca się od PY to nadal seria')
  assert.equal(looksLikeSlotCode('PYA304'), true)
  assert.equal(scanSlotName(13), 'Dren · Stacja 1 — lewa')
  assert.equal(scanSlotName(1), 'Osłonka igły biorczej')
})

test('slot then batch applies to that slot and clears the selection', () => {
  const first = reduceScan(null, 'PYA304', 1000, 'A3')
  assert.deepEqual(first.action, { type: 'armed', slot: 4, code: 'PY-A3-04' })
  const second = reduceScan(first.armed, ' 2412-055 ', 2000, 'A3')
  assert.deepEqual(second.action, { type: 'apply', slot: 4, code: 'PY-A3-04', batch: '2412-055' })
  assert.equal(second.armed, null)
  // Kolejna seria bez nowego skanu miejsca nie trafia na poprzednie miejsce.
  assert.deepEqual(reduceScan(second.armed, '2412-056', 3000, 'A3').action, { type: 'apply', slot: null, code: null, batch: '2412-056' })
})

test('a second slot scan switches the slot; selection expires', () => {
  const a = reduceScan(null, 'PY-A3-04', 0, 'A3')
  const b = reduceScan(a.armed, 'PY-A3-05', 10, 'A3')
  assert.equal(b.armed.slot, 5)
  const late = reduceScan(b.armed, 'LOT-1', 10 + SLOT_ARM_TIMEOUT_MS + 1, 'A3')
  assert.equal(late.action.type, 'apply')
  assert.equal(late.action.slot, null)
})

test('wrong machine, unknown slot code and non-batch values are errors that clear the selection', () => {
  const armed = reduceScan(null, 'PY-A3-04', 0, 'A3').armed
  const wrong = reduceScan(armed, 'PY-A4-04', 1, 'A3')
  assert.equal(wrong.action.type, 'error')
  assert.match(wrong.action.message, /automatu A4/)
  assert.equal(wrong.armed, null)
  assert.equal(wrong.action.slot, null, 'miejsce innego automatu nie jest pokazywane jako miejsce tego automatu')
  assert.equal(wrong.action.code, 'PY-A4-04')
  assert.equal(reduceScan(armed, 'PY-A3-99', 1, 'A3').action.type, 'error')
  const bad = reduceScan(armed, 'test', 1, 'A3')
  assert.equal(bad.action.type, 'error')
  assert.equal(bad.action.slot, 4, 'błąd pamięta, na które miejsce skanowano')
  assert.equal(bad.armed, null)
})

test('burst detector accepts fast scanner input ending with Enter and ignores human typing', () => {
  const d = new ScanBurstDetector()
  let t = 1000
  const type = (text, gap) => { for (const ch of text) { t += gap; assert.equal(d.key(ch, t), null) } }
  type('PY-A3-01', 8)
  t += 8
  assert.equal(d.key('Enter', t), 'PY-A3-01')
  type('2412', 180)
  t += 180
  assert.equal(d.key('Enter', t), null, 'ręczne pisanie to nie skan')
  // Shift przy wielkich literach nie przerywa skanu; skan po ręcznym znaku zaczyna się od nowa.
  t += 500; d.key('x', t)
  t += 400; d.key('Shift', t); t += 5; d.key('L', t); t += 5; d.key('-', t); t += 5; d.key('9', t)
  t += 5
  assert.equal(d.key('Tab', t), 'L-9')
  assert.equal(d.key('Enter', t + 5), null)
})

test('editable targets are left to manual typing', () => {
  assert.equal(isEditableTarget({ tagName: 'INPUT', type: 'text' }), true)
  assert.equal(isEditableTarget({ tagName: 'INPUT', type: 'checkbox' }), false)
  assert.equal(isEditableTarget({ tagName: 'TEXTAREA' }), true)
  assert.equal(isEditableTarget({ tagName: 'BUTTON' }), false)
  assert.equal(isEditableTarget({ tagName: 'DIV', isContentEditable: true }), true)
  assert.equal(isEditableTarget(null), false)
})
