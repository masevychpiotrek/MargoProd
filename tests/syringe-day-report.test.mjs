import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const source = await readFile(new URL('../src/lib/syringeDayReport.ts', import.meta.url), 'utf8')
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } }).outputText
const { sessionEnd, sessionSegments, summarizeSession, machineState, planPercent, stopReasons, emptyDaySummary, addDaySummary } =
  await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'))

const at = time => `2026-12-21T${time}:00Z`
const ms = time => new Date(at(time)).getTime()
const session = extra => ({ id: 's', machine_id: 'm', shift_type: 'I', started_at: at('05:00'), ended_at: at('13:00'),
  total_good: 900, total_reject: 100, total_runtime_min: null, total_downtime_min: null, plan_qty: 1000, ...extra })
const stop = (from, to, kind = 'stop', label = 'Awaria') => ({ session_id: 's', kind, label, started_at: at(from), ended_at: to && at(to) })

test('overlapping stops count once and a changeover wins over a stop', () => {
  const segments = sessionSegments(at('05:00'), ms('13:00'), [stop('06:00', '07:00'), stop('06:30', '07:30', 'changeover', 'Przezbrojenie')])
  assert.deepEqual(segments.map(s => [s.kind, (s.to - s.from) / 60000]), [['work', 60], ['stop', 30], ['changeover', 60], ['work', 330]])
  const summary = summarizeSession(session(), segments, 3)
  assert.deepEqual([summary.runtime, summary.changeover, summary.stop], [390, 60, 30])
})

test('events outside the session and an unfinished stop are clipped to the session', () => {
  const segments = sessionSegments(at('05:00'), ms('08:00'), [stop('04:00', '05:15'), stop('07:30', null), stop('09:00', '10:00')])
  assert.deepEqual(segments.map(s => [s.kind, (s.to - s.from) / 60000]), [['stop', 15], ['work', 135], ['stop', 30]])
  assert.deepEqual(sessionSegments(at('05:00'), ms('05:00'), []), [])
})

test('an open session runs until now, never past the shift end or the last entry', () => {
  const open = session({ ended_at: null })
  assert.equal(sessionEnd(open, ms('09:00'), ms('13:00')), ms('09:00'))
  assert.equal(sessionEnd(open, ms('20:00'), ms('13:00')), ms('13:00'))
  assert.equal(sessionEnd(open, ms('20:00'), ms('13:00'), ms('13:20')), ms('13:20'))
  assert.equal(sessionEnd(session(), ms('20:00'), ms('13:00')), ms('13:00'))
})

test('closed sessions keep the stored minutes used by the export and email', () => {
  const segments = sessionSegments(at('05:00'), ms('13:00'), [stop('06:00', '07:00', 'changeover', 'Przezbrojenie')])
  const summary = summarizeSession(session({ total_runtime_min: 400, total_downtime_min: 80 }), segments, 1)
  assert.deepEqual([summary.runtime, summary.changeover, summary.stop], [400, 60, 20])
  const live = summarizeSession(session({ ended_at: null, total_runtime_min: 1, total_downtime_min: 1 }), segments, 1)
  assert.deepEqual([live.runtime, live.changeover, live.open], [420, 60, 1])
})

test('state and plan: idle, opened without output, worked; unplanned output does not inflate the plan', () => {
  assert.equal(machineState(emptyDaySummary()), 'idle')
  assert.equal(machineState(summarizeSession(session({ total_good: 0, total_reject: 0 }), [], 0)), 'no_output')
  const planned = summarizeSession(session(), [], 1)
  assert.equal(machineState(planned), 'worked')
  const total = addDaySummary(addDaySummary(emptyDaySummary(), planned), summarizeSession(session({ plan_qty: null, total_good: 5000 }), [], 1))
  assert.equal(total.good, 5900)
  assert.equal(planPercent(total), 90)
  assert.equal(planPercent(emptyDaySummary()), null)
})

test('stop reasons are summed across machines, longest first, without work', () => {
  const a = sessionSegments(at('05:00'), ms('13:00'), [stop('06:00', '06:10'), stop('08:00', '09:00', 'stop', 'Brak korpusów')])
  const b = sessionSegments(at('05:00'), ms('13:00'), [stop('06:00', '06:20')])
  assert.deepEqual(stopReasons([{ machine: 'A', segments: a }, { machine: 'B', segments: b }]), [
    { label: 'Brak korpusów', kind: 'stop', minutes: 60, count: 1, machines: ['A'] },
    { label: 'Awaria', kind: 'stop', minutes: 30, count: 2, machines: ['A', 'B'] }
  ])
})
