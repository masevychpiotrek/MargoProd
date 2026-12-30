import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { inventoryDb, operator } from './inventory-db.mjs'
import { importSql, parseLabel } from '../scripts/etykiety-pdf-na-sql.mjs'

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
    run: sql => db.exec(sql).then(r => r.at(-1).rows), // jak SQL Editor: cały plik, wynik ostatniego polecenia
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

test('a long order number is one container and its pieces are never counted', () => {
  for (const code of ['Z/24/03/25/96/11/02', 'Z/11/08/25/D/4/2']) {
    assert.equal(lib.parseInventoryScan(code).code, code)
    assert.equal(lib.scanIdleDelay(code, 9000), 900)
  }
  for (const cut of ['Z/24/03', '/25/96/11/02', 'Z/24/03/25', 'Z/24/03/25/96/11/']) assert.equal(lib.parseInventoryScan(cut).ok, false, cut)
  assert.equal(lib.scanIdleDelay('Z/24/03', 30), 3000)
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
    assert.deepEqual((await t.summary()).products, [{ product: 'Dren', status: 'released', packages: 3, pieces: 3000 }, { product: 'IS PRO 150 cm', status: 'released', packages: 1, pieces: 700 }])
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

test('labels imported from a PDF give product and quantity, without duplicates or overwriting', async () => {
  const t = await setup()
  try {
    // Zeskanowane przed importem: numer jak seria i kod o innym kształcie.
    await t.scan('79912'); await t.scan('STRZ-1')
    const file = fs.readFileSync(new URL('../supabase/imports/Strzykawki_50ml_BPP_80x60.sql', import.meta.url), 'utf8')
    assert.deepEqual((await t.q(file)).map(r => r.wynik), ['dodana, uzupełniono zeskanowaną', 'dodana', 'dodana', 'dodana'])
    assert.deepEqual((await t.q(file)).map(r => r.wynik), Array(4).fill('już była'))
    assert.equal((await t.scan('79912')).result, 'duplicate')
    const next = await t.scan('79911', 'Ewa')
    assert.deepEqual([next.result, next.item.product, next.item.quantity], ['added', 'Strzykawka 50 ml BPP', 763])

    const label = (series, product, quantity, order_number = null) => ({ series, product, quantity, order_number })
    const other = await t.run(importSql("inny'plik.pdf", [label('79912', 'Strzykawka 50 ml BPP', 10), label('39149', 'IS PRO 150 cm', 700, 'Z/60/12/26'), label('STRZ-1', 'Strzykawka', 5)]))
    assert.match(other[0].wynik, /KONFLIKT: w bazie jest 728 szt/)
    assert.match(other[1].wynik, /POMINIĘTA/)
    assert.match(other[2].wynik, /uzupełniono/)
    assert.equal((await t.scan('STRZ-1')).result, 'duplicate')
    assert.equal((await t.scan('39149')).item.product, 'IS PRO 150 cm')
    assert.deepEqual((await t.summary()).products.find(p => p.product === 'Strzykawka 50 ml BPP'), { product: 'Strzykawka 50 ml BPP', status: 'released', packages: 2, pieces: 1491 })
  } finally { await t.db.close() }
})

test('label text is parsed for both label layouts', () => {
  assert.deepEqual(parseLabel('Strzykawka 50 ml     BPP\n\nMASA NETTO  LICZBA SZTUK\n\n21 kg     1 728 szt.\n\n   Nr serii 79912\n\nBroniek  28.12.2026'),
    { series: '79912', product: 'Strzykawka 50 ml BPP', quantity: 1728, order_number: null })
  assert.deepEqual(parseLabel('ETYKIETA WYROBU\n / 195\nNAZWA WYROBU\n      700 szt.\nIS PRO 150 cm\nNR ZLECENIA  AUTOMAT\nZ/60/12/26  EW/MA/03\n  39149'),
    { series: null, product: 'IS PRO 150 cm', quantity: 700, order_number: 'Z/60/12/26' })
})

test('the same series on two machines: the person picks, and both containers count once', async () => {
  const t = await setup()
  try {
    await t.scan('39200') // nieznana przed importem, uzupełniona ręcznie inną nazwą
    const typed = (await t.q(`SELECT id FROM inventory_items WHERE code='39200'`))[0].id
    await t.q('SELECT inventory_items_set($1,$2,$3,$4)', [t.session.id, [typed], 'Air pass', 700])
    const labels = ['39149', '39200'].map(series => ({ series, product: 'Air Pass 150', quantity: 700, order_number: 'Z/07/11/26' }))
    const imported = await t.run(importSql('air.pdf', labels))
    assert.match(imported[0].wynik, /dodana; ten sam numer ma też: IS PRO 150 cm Z\/60\/12\/26/)
    assert.equal((await t.scan('39200')).result, 'duplicate', 'ręcznie uzupełniona to ten sam pojemnik')

    const asked = await t.scan('39149')
    assert.equal(asked.result, 'ambiguous')
    assert.deepEqual(asked.options.map(o => [o.product, o.counted]), [['IS PRO 150 cm', false], ['Air Pass 150', false]])
    const air = asked.options[1].choice
    assert.equal((await t.scan('39149', 'Jan', { kind: air })).item.product, 'Air Pass 150')
    assert.equal((await t.scan('39149', 'Ewa', { kind: air })).result, 'duplicate')
    assert.deepEqual((await t.scan('39149')).options.map(o => o.counted), [false, true])
    assert.equal((await t.scan('39149', 'Ewa', { kind: 'kit', order: 'Z/60/12/26' })).result, 'added', 'QR wskazuje zlecenie bez pytania')
    assert.equal((await t.summary()).packages, 3)
  } finally { await t.db.close() }
})

test('an unknown scan is turned into the picked label, not counted next to it', async () => {
  const t = await setup()
  try {
    await t.scan('39300')
    const two = ['A', 'B'].map(p => ({ series: '39300', product: p, quantity: 5, order_number: null }))
    await t.run(importSql('a.pdf', [two[0]])) // jedyna możliwość: uzupełniona od razu
    assert.equal((await t.summary()).incomplete, 0)
    await t.run(importSql('b.pdf', [two[1]]))
    const asked = await t.scan('39300')
    assert.deepEqual(asked.options.map(o => [o.product, o.counted]).sort(), [['A', true], ['B', false]])
    await t.scan('39301')
    await t.run(importSql('c.pdf', two.map(l => ({ ...l, series: '39302' }))))
    await t.q(`UPDATE inventory_items SET code='39302', item_key='K:39302' WHERE code='39301'`) // nieznana sprzed importu obu
    const pick = (await t.scan('39302')).options.find(o => o.product === 'B').choice
    assert.equal((await t.scan('39302', 'Jan', { kind: pick })).result, 'completed')
    assert.deepEqual([(await t.summary()).packages, (await t.summary()).incomplete], [2, 0])
  } finally { await t.db.close() }
})

test('the order number before the quantity is not glued to it', () => {
  assert.equal(parseLabel('Infusion Set SAFETY 180 cm\nZ/55/05/26 650 szt.\nNr serii 29209').quantity, 650)
  assert.equal(parseLabel('Dren\nZ/55/05/26 1 728 szt.\nNr serii 29209').quantity, 1728)
  assert.deepEqual(parseLabel('Infusion Set Air Pass 150 cm\n\nNR ZLECENIA  LICZBA SZTUK\n\nZ/07/11/26   700 szt.\n\nAut4  Nr serii 38925   03.11.2026\n\n   Nr etykiety 15'),
    { series: '38925', product: 'Infusion Set Air Pass 150 cm', quantity: 700, order_number: 'Z/07/11/26' })
})

test('the one-paste file installs migration 103 and imports every label exactly once', async () => {
  const t = await setup()
  try {
    const all = fs.readFileSync(new URL('../supabase/imports/WSZYSTKO.sql', import.meta.url), 'utf8')
    const rows = (await t.db.exec(all)).at(-1).rows
    assert.deepEqual([rows.length, rows.filter(r => r.wynik.startsWith('dodana')).length, rows.reduce((n, r) => n + r.sztuk, 0)], [359, 359, 231455])
    assert.ok((await t.db.exec(all)).at(-1).rows.every(r => r.wynik.startsWith('już była')))
    assert.equal((await t.scan('79421')).item.product, 'Strzykawka 50 ml Zwykła')
    assert.equal((await t.scan('38925')).item.quantity, 700)
    assert.equal((await t.scan('38925')).item.product, 'IS PRO AIR PASS 150 cm')
    assert.deepEqual(await t.q(`SELECT product FROM inventory_labels WHERE product LIKE 'Infusion%'`), [])
    const safety = (await t.scan('31504')).item
    assert.deepEqual([safety.product, safety.status], ['IS PRO SAFETY 180 cm', 'held'])
    assert.equal((await t.scan('79401')).item.status, 'released')
    assert.deepEqual(await t.q('SELECT count(*)::int AS n, count(DISTINCT source)::int AS s FROM inventory_holds'), [{ n: 113, s: 3 }])
    const reworked = (await t.scan('29439')).item
    assert.deepEqual([reworked.product, reworked.status], ['IS PRO SAFETY 180 cm po przeróbce', 'released'])
    const two = await t.scan('69701') // dwa różne pojemniki z tym samym numerem
    assert.deepEqual(two.options.map(o => [o.product, o.quantity]).sort(), [['Strzykawka 100 ml', 485], ['Strzykawka 50 ml PP', 640]])
    for (const o of two.options) assert.equal((await t.scan('69701', 'Jan', { kind: o.choice })).result, 'added')
    assert.deepEqual((({ product, status }) => [product, status])((await t.scan('29427')).item), ['IS PRO SAFETY 180 cm', 'held'])
    assert.equal((await t.scan('25550')).item.status, 'released')
    assert.equal((await t.scan('Z/31/07/25/96/01/04')).item.product, 'IS PRO 150 cm Air Stop / Prime Stop')
    for (const code of ['Z/24/03/25/96/11/02', 'Z/11/08/25/D/4/2']) {
      const parsed = lib.parseInventoryScan(code)
      assert.deepEqual(parsed, { ok: true, code, kind: null, order: null })
      const { result, item } = await t.scan(parsed.code)
      assert.deepEqual([result, item.quantity, item.status], ['added', 650, 'released'])
      assert.equal((await t.scan(code)).result, 'duplicate')
    }
  } finally { await t.db.close() }
})

test('held containers: by series and order, in the open count too, also under the old product name', async () => {
  const t = await setup()
  try {
    const label = (series, product, order_number) => ({ series, product, quantity: 650, order_number })
    const OLD = 'Infusion SAFETY 180 cm', NEW = 'IS PRO SAFETY 180 cm', ORDER = 'Z/52/06/26'
    await t.run(importSql('s.pdf', [label('29512', OLD, ORDER)])) // wgrane wcześniej pod starą nazwą
    assert.equal((await t.scan('29512')).item.status, 'released')
    await t.scan('29513') // nieznany, czeka na uzupełnienie
    await t.scan('39150') // zestaw ze zlecenia Z/60/12/26, ten sam numer co wstrzymany
    const sql = importSql('s.pdf', [label('29512', NEW, ORDER), label('29513', NEW, ORDER), label('39149', NEW, 'Z/60/12/26'), label('39150', NEW, ORDER)], [], true)
    const rows = (await t.db.exec(sql)).at(-1).rows
    assert.deepEqual(rows.map(r => r.wynik.split(/[;,:]/)[0]), ['już była', 'dodana', 'POMINIĘTA', 'dodana'])
    assert.deepEqual(await t.q('SELECT code, product, status FROM inventory_items ORDER BY code'), [
      { code: '29512', product: NEW, status: 'held' }, { code: '29513', product: NEW, status: 'held' }, { code: '39150', product: 'IS PRO 150 cm', status: 'released' }])
    assert.equal((await t.scan('39149')).item.status, 'held', 'pojemnik z produkcji na liście wstrzymanych')
    assert.equal((await t.scan('04102')).item.status, 'released')
    assert.deepEqual((await t.summary()).products.filter(p => p.product === 'IS PRO 150 cm').map(p => [p.status, p.pieces]), [['released', 700], ['held', 700]])
    await t.q(`DELETE FROM inventory_holds WHERE series_number = '29512'`)
    assert.equal((await t.scan('29512')).item.status, 'released', 'zdjęcie wstrzymania')
  } finally { await t.db.close() }
})

test('containers saved under a cut-off code are repaired without counting twice', async () => {
  const t = await setup()
  const repair = async () => t.run(fs.readFileSync(new URL('../supabase/imports/NAPRAWA_uciete_kody.sql', import.meta.url), 'utf8'))
  try {
    await t.scan('/25/96/11/02')
    assert.match((await repair())[0].wynik, /BRAK ETYKIETY/)
    await t.run(fs.readFileSync(new URL('../supabase/imports/WSZYSTKO.sql', import.meta.url), 'utf8'))
    await t.scan('/25/96/11/03'); await t.scan('Z/24/03/25/96/11/03'); await t.scan('79708')
    const rows = await repair()
    assert.deepEqual(rows.map(r => [r.pelny_kod, r.sztuk, r.wynik.split(':')[0]]), [['Z/24/03/25/96/11/02', 650, 'poprawiony'], ['Z/24/03/25/96/11/03', 650, 'usunięty']])
    assert.deepEqual((await t.scan('Z/24/03/25/96/11/02')).result, 'duplicate')
    assert.deepEqual((await t.q('SELECT code, quantity FROM inventory_items ORDER BY code')), [
      { code: '79708', quantity: null }, { code: 'Z/24/03/25/96/11/02', quantity: 650 }, { code: 'Z/24/03/25/96/11/03', quantity: 650 }])
    assert.deepEqual(await repair(), [])
  } finally { await t.db.close() }
})
