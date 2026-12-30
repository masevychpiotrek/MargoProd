import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { inventoryDb, operator } from './inventory-db.mjs'

const nodeRequire = createRequire(import.meta.url)
function load(path) {
  const js = ts.transpileModule(fs.readFileSync(new URL(`../src/lib/${path}.ts`, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true }
  }).outputText
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', js)(n => n.endsWith('?inline') ? 'x' : n.startsWith('@/lib/') ? load(n.slice(6)) : nodeRequire(n), mod, mod.exports)
  return mod.exports
}
const lib = load('inventory')
const label = load('labelPrint'), chamber = load('chamberProduction')

async function setup(options) {
  const db = await inventoryDb(options)
  const q = (sql, args = []) => db.query(sql, args).then(r => r.rows)
  const session = (await q(`SELECT * FROM inventory_start('')`))[0]
  return {
    db, q, session,
    scan: (code, person = 'Jan', { kind = null, order = null, id = randomUUID() } = {}) =>
      q('SELECT inventory_scan($1,$2,$3,$4,$5,$6) AS r', [session.id, id, code, kind, order, person]).then(r => r[0].r),
    summary: () => q('SELECT inventory_summary($1) AS r', [session.id]).then(r => r[0].r)
  }
}

test('real label codes are recognised; labels without a series and slot labels are refused', () => {
  const qr = label.jobQrText({ order_number: 'Z/60/12/26' }, '39149', [])
  assert.deepEqual(lib.parseInventoryScan(qr), { ok: true, code: '39149', kind: 'kit', order: 'Z/60/12/26' })
  const chamberQr = chamber.chamberQrText({ series_number: '04101', side: 'LEWA', batches: [] }, 'A3')
  assert.deepEqual(lib.parseInventoryScan(chamberQr), { ok: true, code: '04101', kind: 'chamber', order: null })
  assert.deepEqual(lib.parseInventoryScan(' b-39149 '), { ok: true, code: 'B-39149', kind: null, order: null })
  assert.equal(lib.parseInventoryScan(label.jobQrText({ order_number: 'Z/60/12/26' }, null, [])).ok, false)
  assert.equal(lib.parseInventoryScan('PYA301').ok, false)
  assert.match(lib.newId(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
})

test('a damaged or remapped QR never counts as some other code', () => {
  const full = label.jobQrText({ order_number: 'Z/60/12/26' }, '39149', [{ component_label: 'Igła biorcza', is_dren: false, batch_number: '2511', sort_order: 1 }])
  assert.equal(lib.parseInventoryScan(full).code, '39149')
  assert.equal(lib.parseInventoryScan(full.replaceAll(':', ';')).code, '39149')
  assert.equal(lib.parseInventoryScan('KOMORA IS PRO;SER.KOMORY;04101;STRONA;LEWA').kind, 'chamber')
  for (const cut of [full.slice(0, 12), full.slice(-12), ';Igla:2511;D1L:777']) assert.equal(lib.parseInventoryScan(cut).ok, false, cut)
  assert.equal(lib.scanIdleDelay('39149', 60), 300)
  assert.equal(lib.scanIdleDelay('39149', 1500), null, 'ręczne pisanie czeka na Enter')
  assert.equal(lib.scanIdleDelay(full.slice(0, 12), 30), 3000)
  assert.equal(lib.scanIdleDelay(full, 9000), 900)
})

test('a container counts once, whoever scans it and by whichever code', async () => {
  const t = await setup()
  try {
    assert.equal((await t.scan('39149', 'Jan')).result, 'added')
    const again = await t.scan('39149', 'Ewa', { kind: 'kit', order: 'Z/60/12/26' })
    assert.deepEqual([again.result, again.item.person], ['duplicate', 'Jan'])
    const both = await Promise.all([t.scan('39150', 'Jan'), t.scan('39150', 'Ewa')])
    assert.deepEqual(both.map(r => r.result).sort(), ['added', 'duplicate'])
    const s = await t.summary()
    assert.deepEqual([s.packages, s.pieces, s.incomplete], [2, 1400, 0])
    await assert.rejects(t.q('SELECT inventory_add_package($1,1)', [again.item.id]), /tylko raz/)
  } finally { await t.db.close() }
})

test('resending the same scan after a lost reply is not a duplicate', async () => {
  const t = await setup()
  try {
    const id = randomUUID()
    assert.equal((await t.scan('39149', 'Jan', { id })).result, 'added')
    assert.equal((await t.scan('39149', 'Jan', { id })).result, 'added')
    assert.equal((await t.summary()).packages, 1)
  } finally { await t.db.close() }
})

test('a number shared by a kit and a chamber is never guessed', async () => {
  const t = await setup()
  try {
    assert.equal((await t.scan('04101')).result, 'ambiguous')
    assert.equal((await t.summary()).packages, 0)
    assert.equal((await t.scan('04101', 'Jan', { kind: 'kit' })).item.quantity, 700)
    assert.equal((await t.scan('04101', 'Jan', { kind: 'chamber' })).item.quantity, 480)
    assert.equal((await t.scan('04102')).item.quantity, 500, 'otwarty pojemnik: liczba z ustawień automatu')
    assert.equal((await t.summary()).packages, 3)
  } finally { await t.db.close() }
})

test('a label unknown to the system is counted, then completed by its QR or by hand', async () => {
  const t = await setup()
  try {
    const unknown = await t.scan('39999')
    assert.deepEqual([unknown.result, unknown.item.product], ['added', null])
    assert.deepEqual([(await t.summary()).packages, (await t.summary()).incomplete], [1, 1])
    const done = await t.scan('39999', 'Ewa', { kind: 'kit', order: 'z/60/12/26' })
    assert.deepEqual([done.result, done.item.product, done.item.quantity], ['completed', 'IS PRO 150 cm', 700])
    const a = await t.scan('KARTON-A'), b = await t.scan('KARTON-B')
    await t.q('SELECT inventory_items_set($1,$2,$3,$4)', [t.session.id, [a.item.id, b.item.id], 'Dren', 1000])
    assert.equal((await t.scan('karton-a')).result, 'duplicate')
    await t.q('SELECT inventory_add_package($1,1)', [a.item.id])
    await assert.rejects(t.q('SELECT inventory_add_package($1,1)', [a.item.id]), /Zeskanuj kod ponownie/)
    assert.deepEqual((await t.summary()).products, [{ product: 'Dren', packages: 3, pieces: 3000 }, { product: 'IS PRO 150 cm', packages: 1, pieces: 700 }])
    assert.equal((await t.q(`SELECT 1 FROM audit_logs WHERE table_name='inventory_items'`)).length, 2)
  } finally { await t.db.close() }
})

test('manual entry is idempotent and a deleted item can be scanned again', async () => {
  const t = await setup()
  try {
    const id = randomUUID()
    for (let i = 0; i < 2; i++) await t.q('SELECT inventory_add_manual($1,$2,$3,$4,$5,$6)', [t.session.id, id, 'Igły', 100, 4, 'Jan'])
    assert.equal((await t.summary()).pieces, 400)
    const { item } = await t.scan('39149')
    await t.q('SELECT inventory_item_delete($1)', [item.id])
    assert.equal((await t.scan('39149')).result, 'added')
  } finally { await t.db.close() }
})

test('both people join one session; closing blocks writes; only managers have access', async () => {
  const t = await setup()
  try {
    assert.equal((await t.q(`SELECT * FROM inventory_start('druga')`))[0].id, t.session.id)
    const { item } = await t.scan('39149')
    await t.q('SELECT inventory_set_closed($1,true)', [t.session.id])
    assert.equal((await t.scan('39150')).result, 'closed')
    await assert.rejects(t.q('SELECT inventory_item_delete($1)', [item.id]), /zakończona/)
    const next = (await t.q(`SELECT * FROM inventory_start('')`))[0]
    assert.notEqual(next.id, t.session.id)
    await assert.rejects(t.q('SELECT inventory_set_closed($1,false)', [t.session.id]), /Trwa inna/)
    await t.q('UPDATE test_user SET id=$1', [operator])
    await assert.rejects(t.scan('39151'), /Brak dostępu/)
  } finally { await t.db.close() }
})

test('works before the chamber migration (101) is installed', async () => {
  const t = await setup({ chambers: false })
  try { assert.equal((await t.scan('04101')).item.product, 'IS PRO 150 cm') } finally { await t.db.close() }
})
