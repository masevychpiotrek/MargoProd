import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'
import { PGlite } from '@electric-sql/pglite'

const src = await readFile(new URL('../src/lib/traceability.ts', import.meta.url), 'utf8')
const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ES2020, target: ts.ScriptTarget.ES2020 } }).outputText
const lib = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`)

test('the search box recognises order numbers, label QR codes, container series and component batches', () => {
  assert.deepEqual(lib.parseTraceQuery(' z/45/11/26 '), { kind: 'order', value: 'Z/45/11/26' })
  assert.deepEqual(lib.parseTraceQuery('45/11/26'), { kind: 'order', value: 'Z/45/11/26' })
  assert.deepEqual(lib.parseTraceQuery('ZLEC:Z/04/12/26;SERIA:B-41101;Osl.igly:2511'), { kind: 'series', value: 'B-41101' })
  assert.deepEqual(lib.parseTraceQuery('ZLEC:Z/04/12/26;SERIA:-;Osl.igly:2511'), { kind: 'order', value: 'Z/04/12/26' })
  assert.deepEqual(lib.parseTraceQuery('41101'), { kind: 'series', value: '41101' })
  assert.deepEqual(lib.parseTraceQuery('b-41101'), { kind: 'series', value: 'B-41101' })
  assert.deepEqual(lib.parseTraceQuery('2511/A'), { kind: 'batch', value: '2511/A' })
  assert.deepEqual(lib.parseTraceQuery('  '), { kind: 'empty' })
})

const comps = [{ id: 'k1', component_label: 'Igła biorcza', is_dren: false, batch_number: 'I-3', sort_order: 1 },
  { id: 'k2', component_label: 'Stacja 1 — lewa', is_dren: true, batch_number: 'D-1', sort_order: 2 }]
const hist = [{ component_id: 'k1', previous_batch_number: 'I-1', new_batch_number: 'I-2', changed_at: '2026-12-04T08:30:00Z', changed_by_name: 'Jan' },
  { component_id: 'k1', previous_batch_number: 'I-2', new_batch_number: 'I-3', changed_at: '2026-12-04T10:00:00Z' }]
const container = (id, at, batches = []) => ({ id, job_id: 'j', production_day: 411, container_no: 1, series_number: '41101', created_at: at, batches })

test('a container is made of the batches at its start plus batches swapped in while it was filled', () => {
  const c1 = container('c1', '2026-12-04T08:00:00Z', [{ component_label: 'Igła biorcza', is_dren: false, batch_number: 'I-1', sort_order: 1 },
    { component_label: 'Stacja 1 — lewa', is_dren: true, batch_number: 'D-1', sort_order: 2 }])
  const used = lib.batchesInUse(c1, '2026-12-04T09:00:00Z', comps, hist)
  assert.deepEqual(used.map(u => [u.component_label, u.batch, u.changes.map(c => c.to)]), [['Igła biorcza', 'I-1', ['I-2']], ['Stacja 1 — lewa', 'D-1', []]])
  assert.equal(lib.usesBatch(used, 'i-2'), true)
  assert.equal(lib.usesBatch(used, 'I-3'), false)
  // pojemnik bez zapisanego stanu - odtwarzamy z historii wymian
  const old = lib.batchesInUse(container('c0', '2026-12-04T09:30:00Z'), null, comps, hist)
  assert.deepEqual(old.map(u => [u.batch, u.changes.map(c => c.to)]), [['I-2', ['I-3']], ['D-1', []]])
  const first = lib.batchesInUse(container('c-1', '2026-12-04T07:00:00Z'), '2026-12-04T08:00:00Z', comps, hist)
  assert.equal(first[0].batch, 'I-1')
})

test('series ranges join consecutive containers of a day; a gap or a new day starts a new range', () => {
  const c = (day, no) => ({ production_day: day, container_no: no, series_number: `${day}${String(no).padStart(2, '0')}` })
  const list = [...Array.from({ length: 22 }, (_, i) => c(411, i + 1)), c(412, 1), c(412, 2), c(412, 5), c(413, 7)]
  assert.equal(lib.formatSeriesRanges(list.reverse()), '41101-41122, 41201-41202, 41205, 41307')
  assert.equal(lib.formatSeriesRanges([]), '')
})

test('migration 095 returns the same ranges per order from the database', async () => {
  const db = new PGlite()
  try {
    await db.exec(`CREATE ROLE authenticated;
      CREATE TABLE production_job_containers(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), job_id uuid, machine_id uuid, production_day int,
        container_no int, series_number text, created_at timestamptz DEFAULT now());`)
    await db.exec(await readFile(new URL('../supabase/migrations/095_production_job_series_ranges.sql', import.meta.url), 'utf8'))
    const J1 = '00000000-0000-0000-0000-000000000001', J2 = '00000000-0000-0000-0000-000000000002', M = '00000000-0000-0000-0000-0000000000a4'
    const rows = []
    for (let i = 1; i <= 22; i++) rows.push([J1, 411, i])
    rows.push([J2, 411, 23], [J2, 411, 24])
    for (let i = 1; i <= 88; i++) rows.push([J2, 412, i])
    rows.push([J1, 413, 1])
    for (const [j, d, n] of rows) {
      await db.query(`INSERT INTO production_job_containers(job_id, machine_id, production_day, container_no, series_number) VALUES ($1,$2,$3,$4,$5)`,
        [j, M, d, n, `${d}${String(n).padStart(2, '0')}`])
    }
    const res = (await db.query(`SELECT job_id, ranges, containers FROM production_job_series_ranges($1) ORDER BY job_id`, [[J1, J2]])).rows
    assert.deepEqual(res.map(r => [r.ranges, r.containers]), [['41101-41122, 41301', 23], ['41123-41124, 41201-41288', 90]])
  } finally { await db.close() }
})
