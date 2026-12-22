import { getLastCompletedProductionDate } from '@/lib/completedProductionDate'
import LineSwitch, { useSelectedReportLine, SYRINGE_REPORT_LINE, type ReportLine } from '@/components/shared/LineSwitch'
import { BI_LINE, IS_PRO_LINE, LINE_LABELS, machineLine } from '@/lib/productionLines'
import SyringeReports from '@/pages/syringe/Reports'
import SyringeDayReport from '@/pages/syringe/DayReport'
import IsProDaySummary from '@/components/operator/IsProDaySummary'
import { buildDayReportEmail, santaHatDataUrl, type DayNote, type MachineDayRow, type ShiftSummary } from '@/lib/dayReportEmail'
import { issueEntries, assortmentRuns, changeoverStats, isChristmasSeason, isWeekend, type IssueEntry, type StatReport, type StatSegment, type StatChangeover } from '@/lib/dayReportStats'
import { PRESET_CATEGORY_LABELS, STATION_NAMES } from '@/lib/issuePresets'
import { useEffect, useMemo, useRef, useState, useCallback } from 'react'
import { supabase } from '@/lib/supabase'
import { distributeQuantity, correctedHourlyRate } from '@/lib/dayReportCorrection'
import { cn, compareProductionHours } from '@/lib/utils'
import { useAuthStore } from '@/stores/authStore'
import {
  fetchShiftEmailData, coverageStats, confirmActionItem, previewShiftEmail, sendShiftEmailNow,
  fetchRecipients, addRecipient, setRecipientActive, deleteRecipient,
  MATCHED_BY_LABELS,
  type ShiftEmailData
} from '@/lib/shiftEmail'
import type { HourlyReport, Machine, Shift, ShiftType, ShiftNotificationRecipient, TechnicianActionItem } from '@/types/database'

// ─── Types ───────────────────────────────────────────────────────────────────

const SHIFTS: ShiftType[] = ['I', 'II', 'III']

type ReportWithContext = Omit<HourlyReport, 'operator'> & {
  ready_min?: number
  alarm_min?: number
  reject_reason?: string | null
  operator?: { full_name: string } | { full_name: string }[] | null
  shift?: { shift_type: ShiftType; shift_date?: string } | { shift_type: ShiftType; shift_date?: string }[] | null
}


type ShiftWithSummary = Shift & {
  summary_good_count?: number | null
  summary_reject_count?: number | null
  summary_runtime_min?: number | null
  summary_ready_min?: number | null
  summary_alarm_min?: number | null
  summary_downtime_min?: number | null
  summary_notes?: string | null
}

type ShiftEvent = { machine: string; hour: string; text: string; operator: string }

// ─── Helpers ─────────────────────────────────────────────────────────────────

function one<T>(value: T | T[] | null | undefined) {
  return Array.isArray(value) ? value[0] : value
}
function todayIso() { return getLastCompletedProductionDate() }
function addDays(date: string, days: number) {
  const d = new Date(`${date}T12:00:00`); d.setDate(d.getDate() + days)
  return d.toISOString().slice(0, 10)
}
function emptySummary(): ShiftSummary {
  return { good: 0, reject: 0, reports: 0, runtime: 0, ready: 0, alarm: 0, downtime: 0, notes: [], hasSummary: false }
}
function mins(value: number) {
  const rounded = Math.max(0, Math.round(value || 0))
  if (!rounded) return '-'
  const h = Math.floor(rounded / 60), m = rounded % 60
  return h ? `${h}h ${String(m).padStart(2, '0')}min` : `${m}min`
}
function pieces(value: number) { return value.toLocaleString('pl-PL') }
function timeLine(s: ShiftSummary) {
  if (!s.hasSummary) return 'brak rozliczenia czasu'
  return `praca ${mins(s.runtime)} | got. ${mins(s.ready)} | alarm/postój ${mins(s.alarm + s.downtime)}`
}
function noteText(report: ReportWithContext) {
  return [
    report.downtime_reason?.trim() ? report.downtime_reason.trim() : '',
    report.reject_reason?.trim() ? `Uzasadnienie odrzutu: ${report.reject_reason.trim()}` : '',
    report.notes?.trim() ? `Informacja uzupełniająca: ${report.notes.trim()}` : ''
  ].filter(Boolean).join('. ')
}

function lockedTokens(value: string) {
  return (value.match(/\bst\.?\s*\d+\b|\b\d{1,2}:\d{2}\b|\b\d+(?:[,.]\d+)?\b/gi) ?? [])
    .map(token => token.toLowerCase().replace(/\s+/g, '').replace(',', '.'))
}

function safePolishedText(original: string, candidate: string | undefined) {
  const cleaned = candidate?.trim()
  if (!cleaned) return original
  const originalTokens = lockedTokens(original).join('|')
  const candidateTokens = lockedTokens(cleaned).join('|')
  if (originalTokens !== candidateTokens) return original
  if (cleaned.length > original.length * 2 + 80) return original
  return cleaned
}

function hasClosingSummary(shift: ShiftWithSummary) {
  return [
    shift.summary_good_count,
    shift.summary_reject_count,
    shift.summary_runtime_min,
    shift.summary_ready_min,
    shift.summary_alarm_min,
    shift.summary_downtime_min
  ].some(value => value !== null && value !== undefined)
}

function applyClosingSummary(target: ShiftSummary, shift: ShiftWithSummary) {
  target.hasSummary = true
  // JEDNO zrodlo prawdy dla sztuk: suma wpisow godzinowych (juz policzona w target.good/
  // reject). Z podsumowania zmiany bierzemy WYLACZNIE rozklad czasu i notatke - dzieki
  // temu korekta wpisu przez kierownika jest natychmiast widoczna, a DayReport zgadza
  // sie z panelem kierownika i eksportem. Fallback do summary tylko gdy brak wpisow.
  if (target.reports === 0) {
    target.good = shift.summary_good_count ?? target.good
    target.reject = shift.summary_reject_count ?? target.reject
  }
  target.runtime = shift.summary_runtime_min ?? target.runtime
  target.ready = shift.summary_ready_min ?? target.ready
  target.alarm = shift.summary_alarm_min ?? target.alarm
  target.downtime = shift.summary_downtime_min ?? target.downtime
  const note = shift.summary_notes?.trim()
  if (note) target.notes.push(`Podsumowanie zmiany: ${note}`)
}

const ANTHROPIC_HEADERS = (apiKey: string) => ({
  'Content-Type': 'application/json',
  'x-api-key': apiKey,
  'anthropic-version': '2023-06-01',
  'anthropic-dangerous-direct-browser-access': 'true',
})

// Zalecenia na kolejną zmianę z uporządkowanych zgłoszeń (obszar/objaw/stacja/minuty/status).
async function generateRecommendationsWithAi(
  apiKey: string,
  entries: IssueEntry[],
  rows: MachineDayRow[],
  notes: DayNote[]
): Promise<string> {
  if (!entries.length && !notes.length) return ''
  const name = (id: string) => rows.find(r => r.machineId === id)?.machineName ?? id
  const machines = rows.map(r => ({
    automat: r.machineName,
    dobre: r.total.good,
    odrzut: r.total.reject,
    odrzutPct: r.total.good + r.total.reject > 0 ? +(r.total.reject / (r.total.good + r.total.reject) * 100).toFixed(2) : 0
  }))
  const issues = entries.map(e => ({
    automat: name(e.machineId), zmiana: e.shift, godzina: e.hour,
    rodzaj: e.kind === 'downtime' ? 'postój' : 'odrzut',
    obszar: e.area, objaw: e.symptom, stacja: e.station, minuty: e.minutes || undefined, sztuki: e.pieces || undefined,
    dzialanie: e.action, status: e.resolved === null ? undefined : e.resolved ? 'rozwiązane' : 'nadal występuje',
    opis: e.note ?? (e.structured ? undefined : e.text)
  }))
  const prompt = `Na podstawie zgłoszeń z całego dnia produkcyjnego napisz maksymalnie 4 konkretne zalecenia dla kolejnej zmiany.

ZASADY:
- Tylko realne problemy: powtarzające się zgłoszenia, problemy nadal występujące, odrzut > 3%, długi postój jednego obszaru.
- Każdy punkt: automat + obszar/stacja + co obserwować lub zrobić. Opieraj się wyłącznie na danych.
- Nie powtarzaj liczb, które nie występują w danych.
- Jeśli nie ma nic istotnego, zwróć pusty string "".
- Zwróć tylko HTML: <ul><li><strong>AUTOMAT:</strong> zalecenie</li></ul>

AUTOMATY:
${JSON.stringify(machines)}

ZGŁOSZENIA:
${JSON.stringify(issues)}

UWAGI OPERATORÓW:
${JSON.stringify(notes.map(n => ({ automat: name(n.machineId), zmiana: n.shift, godzina: n.hour, tekst: n.text })))}`

  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: ANTHROPIC_HEADERS(apiKey),
    body: JSON.stringify({ model: 'claude-haiku-4-5-20251001', max_tokens: 900, messages: [{ role: 'user', content: prompt }] })
  })
  if (!response.ok) return ''
  const data = await response.json() as { content: { type: string; text?: string }[] }
  const raw = data.content.map(c => c.text || '').join('').trim()
    .replace(/^```(?:html)?\n?/i, '').replace(/\n?```$/i, '').trim()
  return raw === '""' || !raw.includes('<li') ? '' : raw
}

// Poprawia tylko pisownię wolnych uwag (lista przyczyn nie wymaga poprawiania).
async function polishNotesWithAi(apiKey: string, notes: DayNote[]): Promise<DayNote[]> {
  const items = notes.map((n, i) => ({ id: String(i), text: n.text })).filter(item => item.text.trim())
  if (!items.length) return notes
  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: ANTHROPIC_HEADERS(apiKey),
    body: JSON.stringify({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 3000,
      messages: [{
        role: 'user',
        content: `Popraw tylko pisownie, interpunkcje i czytelnosc ponizszych komentarzy operatorow.

ZASADY BEZWZGLEDNE:
- Nie dodawaj faktow.
- Nie usuwaj faktow.
- Nie zmieniaj godzin, liczb, nazw stacji, nazw maszyn, nazwisk ani skrotow technicznych.
- Nie zamieniaj komentarza na wnioski.
- Zwroc tylko JSON w formacie: [{"id":"...","text":"..."}].
- Kazdy id musi wrocic dokladnie raz.

DANE:
${JSON.stringify(items)}`
      }]
    })
  })
  if (!response.ok) throw new Error(`AI polish failed: ${response.status}`)
  const data = await response.json() as { content: { type: string; text?: string }[] }
  const raw = data.content.map(item => item.text || '').join('').trim()
    .replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim()
  const byId = new Map((JSON.parse(raw) as { id: string; text: string }[]).map(item => [item.id, item.text?.trim()]))
  return notes.map((n, i) => ({ ...n, text: safePolishedText(n.text, byId.get(String(i))) }))
}

// Wpisy godzinowe w kształcie potrzebnym do wskaźników raportu.
function statReports(reports: ReportWithContext[]): StatReport[] {
  return reports.map(r => ({ ...r, shift_type: one(r.shift)?.shift_type ?? null }))
}

// Asortymenty i przezbrojenia IS PRO dla zmian z danego dnia (brak tabel = pusta sekcja).
async function loadAssortmentData(shifts: ShiftWithSummary[]): Promise<{ segments: StatSegment[]; changeovers: StatChangeover[] }> {
  const ids = shifts.map(s => s.id)
  if (!ids.length) return { segments: [], changeovers: [] }
  const byId = new Map(shifts.map(s => [s.id, s]))
  const [seg, chg] = await Promise.all([
    supabase.from('is_pro_segments').select('id, shift_id, started_at, ended_at, final_good, final_reject, assortment:assortments(name)').in('shift_id', ids).order('started_at'),
    supabase.from('is_pro_changeovers').select('shift_id, machine_id, started_at, ended_at').in('shift_id', ids).order('started_at')
  ])
  if (seg.error || chg.error) {
    console.warn('IS PRO data skipped', seg.error ?? chg.error)
    return { segments: [], changeovers: [] }
  }
  type SegRow = { id: string; shift_id: string; started_at: string; ended_at: string | null; final_good: number | null; final_reject: number | null; assortment: { name: string } | { name: string }[] | null }
  const segments = ((seg.data ?? []) as SegRow[]).map(s => ({
    id: s.id, machine_id: byId.get(s.shift_id)?.machine_id ?? '', shift_type: byId.get(s.shift_id)?.shift_type ?? null,
    assortment: one(s.assortment)?.name ?? 'Asortyment', started_at: s.started_at, ended_at: s.ended_at,
    final_good: s.final_good, final_reject: s.final_reject
  }))
  type ChgRow = StatChangeover & { shift_id: string }
  const changeovers = ((chg.data ?? []) as ChgRow[]).map(c => ({ ...c, shift_type: byId.get(c.shift_id)?.shift_type ?? null }))
  return { segments, changeovers }
}

// ─── API Key Modal ────────────────────────────────────────────────────────────

function ApiKeyModal({ onSave }: { onSave: (key: string) => void }) {
  const [key, setKey] = useState('')
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="w-full max-w-md bg-navy-800 border border-navy-600 rounded-2xl shadow-2xl p-6 space-y-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-brand/20 flex items-center justify-center text-xl">🔑</div>
          <div>
            <h2 className="text-white font-bold">Klucz API Anthropic</h2>
            <p className="text-navy-400 text-xs">Jednorazowa konfiguracja — zostanie zapamiętany</p>
          </div>
        </div>
        <div>
          <input
            type="password"
            className="input font-mono text-xs"
            placeholder="sk-ant-api03-..."
            value={key}
            onChange={e => setKey(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && key.trim() && onSave(key.trim())}
            autoFocus
          />
          <p className="text-navy-500 text-xs mt-2">
            Pobierz na{' '}
            <a href="https://console.anthropic.com" target="_blank" rel="noopener" className="text-brand hover:underline">
              console.anthropic.com
            </a>
            {' '}→ API Keys
          </p>
        </div>
        <button
          onClick={() => key.trim() && onSave(key.trim())}
          disabled={!key.trim()}
          className="btn-primary w-full py-3 font-bold disabled:opacity-50"
        >
          Zapisz i wygeneruj raport
        </button>
      </div>
    </div>
  )
}

// ─── Report Modal ─────────────────────────────────────────────────────────────

interface ReportModalProps {
  date: string
  rows: MachineDayRow[]
  reports: ReportWithContext[]
  shiftTotals: Record<ShiftType, ShiftSummary>
  shiftSummaries: ShiftWithSummary[]
  onClose: () => void
}

type NoProductionGap = { machineId: string; machineName: string; shift: ShiftType }

function ReportModal({ date, rows, reports, shiftTotals, shiftSummaries, onClose }: ReportModalProps) {
  // W weekend nie pytamy o przyczynę braku produkcji – raport obejmuje tylko pracujące zmiany.
  const gaps: NoProductionGap[] = isWeekend(date) ? [] : rows.flatMap(row =>
    SHIFTS.filter(s => !row.shifts[s].good && !row.shifts[s].reports).map(s => ({
      machineId: row.machineId, machineName: row.machineName, shift: s
    }))
  )

  const [step, setStep] = useState<'preflight' | 'loading' | 'done' | 'error'>(
    gaps.length > 0 ? 'preflight' : 'loading'
  )
  const [gapReasons, setGapReasons] = useState<Record<string, string>>({})
  const [emailHtml, setEmailHtml] = useState('')
  const [errorMsg, setErrorMsg] = useState('')
  const [apiKey, setApiKey] = useState(() => localStorage.getItem('margoline_api_key') || '')
  const [copied, setCopied] = useState(false)
  const generated = useRef(false)


  useEffect(() => {
    if (gaps.length > 0) return
    if (generated.current) return
    generated.current = true
    generate({})
  }, [])

  function gapKey(g: NoProductionGap) { return `${g.machineId}__${g.shift}` }

  async function startGenerate() {
    if (generated.current) return
    generated.current = true
    // Persist gap reasons to shifts.summary_notes so executive panel can see them
    await Promise.all(gaps.map(async g => {
      const reason = gapReasons[gapKey(g)]?.trim()
      if (!reason) return
      const existing = shiftSummaries.find(s => s.machine_id === g.machineId && s.shift_type === g.shift && s.shift_date === date)
      if (existing) {
        await supabase.from('shifts').update({ summary_notes: reason }).eq('id', existing.id)
      } else {
        await supabase.from('shifts').upsert({
          machine_id: g.machineId, shift_type: g.shift, shift_date: date, summary_notes: reason
        }, { onConflict: 'machine_id,shift_type,shift_date' })
      }
    }))
    generate(gapReasons)
  }

  const allGapsFilled = gaps.every(g => gapReasons[gapKey(g)]?.trim())

  async function generate(reasons: Record<string, string>) {
    setStep('loading')
    try {
      const key = apiKey.trim()
      const labels = { category: PRESET_CATEGORY_LABELS, station: STATION_NAMES }
      const stats = statReports(reports)
      const entries = issueEntries(stats, labels)

      // Wolne uwagi: notatka operatora, podsumowanie zmiany, powód braku produkcji.
      let notes: DayNote[] = [
        ...reports.filter(r => r.notes?.trim()).map(r => ({
          shift: one(r.shift)?.shift_type ?? 'I', machineId: r.machine_id, hour: r.hour_block, text: r.notes!.trim()
        })),
        ...shiftSummaries.filter(s => s.summary_notes?.trim() && SHIFTS.includes(s.shift_type)).map(s => ({
          shift: s.shift_type, machineId: s.machine_id, hour: 'koniec zmiany', text: s.summary_notes!.trim()
        })),
        ...gaps.filter(g => reasons[gapKey(g)]?.trim()
          && !shiftSummaries.some(s => s.machine_id === g.machineId && s.shift_type === g.shift && s.summary_notes?.trim()))
          .map(g => ({ shift: g.shift, machineId: g.machineId, hour: 'cała zmiana', text: `Zmiana nieprodukcyjna – ${reasons[gapKey(g)].trim()}` }))
      ]

      const christmas = isChristmasSeason(date)
      const [isPro, hatSrc] = await Promise.all([
        loadAssortmentData(shiftSummaries),
        christmas ? santaHatDataUrl() : Promise.resolve(null)
      ])

      let aiRecommendationsHtml = ''
      if (key) {
        try { notes = await polishNotesWithAi(key, notes) } catch (err) { console.warn('AI polish skipped', err) }
        try { aiRecommendationsHtml = await generateRecommendationsWithAi(key, entries, rows, notes) } catch (err) { console.warn('AI recommendations skipped', err) }
      }

      const html = buildDayReportEmail({
        date, rows, reports: stats, shiftTotals, entries, labels, notes,
        runs: assortmentRuns(isPro.segments, stats),
        changeovers: changeoverStats(isPro.changeovers),
        changeoverEvents: isPro.changeovers,
        aiRecommendationsHtml, christmas, hatSrc
      })
      setEmailHtml(html)
      setStep('done')
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : 'Nieznany błąd')
      setStep('error')
    }
  }

  function saveApiKeyAndRetry() {
    const key = apiKey.trim()
    if (!key) return
    localStorage.setItem('margoline_api_key', key)
    generated.current = false
    generate(gapReasons)
  }

  function clearApiKey() {
    localStorage.removeItem('margoline_api_key')
    setApiKey('')
    setErrorMsg('')
  }

  function copyToClipboard() {
    const blob = new Blob([emailHtml], { type: 'text/html' })
    if (window.ClipboardItem && navigator.clipboard?.write) {
      navigator.clipboard.write([new ClipboardItem({ 'text/html': blob })])
        .then(() => { setCopied(true); setTimeout(() => setCopied(false), 3000) })
        .catch(fallback)
    } else { fallback() }
    function fallback() {
      const el = document.createElement('div')
      el.contentEditable = 'true'
      el.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none'
      el.innerHTML = emailHtml
      document.body.appendChild(el)
      const sel = window.getSelection()
      const range = document.createRange()
      range.selectNodeContents(el)
      sel?.removeAllRanges(); sel?.addRange(range)
      document.execCommand('copy')
      sel?.removeAllRanges()
      document.body.removeChild(el)
      setCopied(true); setTimeout(() => setCopied(false), 3000)
    }
  }

  function openInWindow() {
    const w = window.open('', '_blank', 'width=900,height=700,scrollbars=yes')
    if (w) { w.document.write(emailHtml); w.document.close() }
  }

  const dateFormatted = new Date(`${date}T12:00:00`).toLocaleDateString('pl-PL', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'
  })

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/70 backdrop-blur-sm overflow-y-auto p-4">
      <div className="relative w-full max-w-2xl my-8 bg-navy-800 border border-navy-600 rounded-2xl shadow-2xl">

        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-navy-700">
          <div>
            <h2 className="text-white font-bold text-base flex items-center gap-2">
              <span>✉️</span> Raport email
            </h2>
            <p className="text-navy-400 text-xs mt-0.5 capitalize">{dateFormatted}</p>
          </div>
          <button onClick={onClose} className="text-navy-400 hover:text-white transition-colors text-xl">✕</button>
        </div>

        <div className="p-6">

          {/* PREFLIGHT — powody braków produkcji */}
          {step === 'preflight' && (
            <div className="space-y-4">
              <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-300">
                <span className="font-bold">Wymagane wyjaśnienie</span> — wykryto {gaps.length} {gaps.length === 1 ? 'zmianę' : 'zmiany'} bez produkcji. Przed wygenerowaniem raportu należy opisać przyczynę każdego przestoju. Opis będzie widoczny w panelu zarządu.
              </div>
              <div className="space-y-3 max-h-72 overflow-y-auto">
                {gaps.map(g => {
                  const filled = !!gapReasons[gapKey(g)]?.trim()
                  return (
                    <div key={gapKey(g)} className={cn('rounded-xl border p-4', filled ? 'border-navy-600 bg-navy-900' : 'border-red-500/40 bg-red-500/5')}>
                      <div className="flex items-center gap-2 mb-2">
                        <span className="text-xs font-bold text-navy-400 uppercase tracking-wider">Zmiana {g.shift}</span>
                        <span className="text-white font-bold text-sm">{g.machineName}</span>
                        <span className={cn('ml-auto text-xs font-bold', filled ? 'text-green-400' : 'text-red-400')}>
                          {filled ? '✓' : '* wymagane'}
                        </span>
                      </div>
                      <input
                        type="text"
                        className={cn('input text-sm', !filled && 'border-red-500/50 focus:border-red-400')}
                        placeholder="np. planowy postój techniczny, brak zlecenia, święto zakładu..."
                        value={gapReasons[gapKey(g)] ?? ''}
                        onChange={e => setGapReasons(prev => ({ ...prev, [gapKey(g)]: e.target.value }))}
                      />
                    </div>
                  )
                })}
              </div>
              <div className="flex gap-3 pt-1">
                <button
                  onClick={startGenerate}
                  disabled={!allGapsFilled}
                  className="btn-primary flex-1 py-3 font-bold disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  {allGapsFilled ? 'Generuj raport' : `Uzupełnij wszystkie pola (${gaps.filter(g => !gapReasons[gapKey(g)]?.trim()).length} brakujących)`}
                </button>
                <button onClick={onClose} className="btn-secondary px-5 py-3">Anuluj</button>
              </div>
            </div>
          )}

          {/* LOADING */}
          {step === 'loading' && (
            <div className="flex flex-col items-center gap-4 py-12">
              <div className="relative">
                <svg className="animate-spin h-12 w-12 text-brand" viewBox="0 0 24 24" fill="none">
                  <circle className="opacity-20" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3"/>
                  <path className="opacity-90" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/>
                </svg>
              </div>
              <div className="text-center">
                <p className="text-white font-semibold">System generuje raport...</p>
                <p className="text-navy-400 text-sm mt-1">Układam zapisane dane bez dopisywania faktów</p>
              </div>
            </div>
          )}

          {/* ERROR */}
          {step === 'error' && (
            <div className="space-y-4">
              <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-300">
                <div className="font-bold mb-1">Błąd generowania</div>
                {errorMsg}
              </div>
              <div className="rounded-xl border border-navy-600 bg-navy-900 p-4">
                <label className="block">
                  <span className="text-xs font-bold uppercase tracking-wider text-navy-400">Klucz API</span>
                  <input
                    type="password"
                    value={apiKey}
                    onChange={e => setApiKey(e.target.value)}
                    className="input mt-1"
                    placeholder="Wklej poprawny klucz"
                    autoComplete="off"
                  />
                </label>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button onClick={clearApiKey} className="btn-secondary px-3 py-2 text-xs">Wyczysc klucz</button>
                  <button onClick={saveApiKeyAndRetry} disabled={!apiKey.trim()} className="btn-primary px-3 py-2 text-xs disabled:opacity-50">
                    Zapisz klucz i sprobuj ponownie
                  </button>
                </div>
              </div>
              <div className="flex gap-3">
                <button onClick={onClose} className="btn-secondary flex-1">Zamknij</button>
                <button onClick={() => { generated.current = false; generate(gapReasons) }} className="btn-primary flex-1">
                  Spróbuj ponownie
                </button>
              </div>
            </div>
          )}

          {/* DONE */}
          {step === 'done' && (
            <div className="space-y-4">
              <div className="rounded-xl border border-green-500/30 bg-green-500/10 px-4 py-3 text-sm text-green-300 flex items-center gap-2">
                <span>✓</span> Raport gotowy — wklej do nowej wiadomości w Outlooku
              </div>

              {/* Preview */}
              <div className="rounded-xl border border-navy-600 overflow-hidden bg-white" style={{ height: 320 }}>
                <iframe srcDoc={emailHtml} title="Podgląd" className="w-full h-full" sandbox="allow-same-origin" />
              </div>

              {/* Główny przycisk */}
              <button
                onClick={copyToClipboard}
                className={cn(
                  'w-full py-3.5 rounded-xl font-bold text-sm transition-all',
                  copied
                    ? 'bg-green-500/20 text-green-400 border border-green-500/30'
                    : 'bg-brand hover:bg-brand-dark text-white shadow-lg shadow-brand/20'
                )}
              >
                {copied ? '✓ Skopiowano! Wklej w Outlook (Ctrl+V)' : '📋 Kopiuj do schowka'}
              </button>

              {/* Dodatkowe opcje */}
              <div className="grid grid-cols-1 gap-3">
                <button onClick={openInWindow} className="btn-secondary py-2.5 text-sm">
                  🔍 Podgląd w nowym oknie
                </button>
              </div>

              <p className="text-navy-500 text-xs text-center">
                Otwórz Outlooka → Nowa wiadomość → Ctrl+V
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

// ─── Niedopasowana odpowiedź technika (parsowanie numerem/AI się nie udało) ────

function UnmatchedActionItem({ item, numberedItems, canConfirm, onConfirm }: {
  item: TechnicianActionItem
  numberedItems: { number: number; machine_name: string; hour_range: string }[]
  canConfirm: boolean
  onConfirm: (itemNumber: number | null) => void
}) {
  const [selected, setSelected] = useState<string>(item.item_number != null ? String(item.item_number) : '')
  return (
    <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-lg border border-amber-500/30 bg-amber-500/10 text-amber-300">
          {item.matched_by ? MATCHED_BY_LABELS[item.matched_by] : 'Brak dopasowania'}
        </span>
      </div>
      <p className="text-sm text-navy-200 whitespace-pre-wrap break-words">{item.action_text}</p>
      {canConfirm && (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <select value={selected} onChange={e => setSelected(e.target.value)} className="input text-xs py-1.5">
            <option value="">— wybierz pozycję —</option>
            {numberedItems.map(n => (
              <option key={n.number} value={n.number}>{n.number}. {n.machine_name} ({n.hour_range})</option>
            ))}
          </select>
          <button
            onClick={() => onConfirm(selected ? Number(selected) : null)}
            disabled={!selected}
            className="btn-secondary text-xs py-1.5 px-3 disabled:opacity-40"
          >
            Potwierdź
          </button>
        </div>
      )}
    </div>
  )
}

// ─── Main Component ───────────────────────────────────────────────────────────

// Linie strzykawkowe (dawny „Raport SA”) — tylko kierownik i admin; gość widzi IS PRO / BI.
function canSeeSyringeReport(role: string | undefined) {
  return role === 'manager' || role === 'admin'
}

function reportLines(role: string | undefined): ReportLine[] {
  return canSeeSyringeReport(role) ? [IS_PRO_LINE, BI_LINE, SYRINGE_REPORT_LINE] : [IS_PRO_LINE, BI_LINE]
}

export default function ManagerDayReport() {
  const role = useAuthStore(s => s.profile?.role)
  const [line, setLine] = useSelectedReportLine()
  const [date, setDate] = useState(todayIso)
  const [view, setView] = useState<'day' | 'email' | 'export'>('day')
  if (line !== SYRINGE_REPORT_LINE || !canSeeSyringeReport(role)) return <LineDayReport />
  const lineSwitch = <LineSwitch<ReportLine> line={line} onChange={setLine} lines={reportLines(role)} />
  if (view === 'day') return (
    <SyringeDayReport date={date} onDateChange={setDate} lineSwitch={lineSwitch} onEmail={() => setView('email')} onExport={() => setView('export')} />
  )
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white">Raport dnia · Linie strzykawkowe</h1>
          <p className="text-navy-400 mt-1">Raport email i eksporty linii strzykawkowych</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {lineSwitch}
          <button className="btn-secondary text-xs py-2 px-3" onClick={() => setView('day')}>← Wróć do raportu dnia</button>
        </div>
      </div>
      <SyringeReports embedded initialView={view} initialDate={date} />
    </div>
  )
}

function LineDayReport() {
  const { profile, user } = useAuthStore()
  const canManageShiftEmail = profile?.role === 'manager' || profile?.role === 'admin'

  const [date, setDate] = useState(todayIso)
  const [reportLine, setLine] = useSelectedReportLine()
  const line = reportLine === BI_LINE ? BI_LINE : IS_PRO_LINE
  const [machines, setMachines] = useState<Machine[]>([])
  const [reports, setReports] = useState<ReportWithContext[]>([])
  const [shiftSummaries, setShiftSummaries] = useState<ShiftWithSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [correction, setCorrection] = useState<{ row: MachineDayRow; shift: ShiftType; source: ShiftWithSummary; reports: ReportWithContext[]; good: string; reject: string; reason: string } | null>(null)
  const [correctionSaving, setCorrectionSaving] = useState(false)
  const [correctionError, setCorrectionError] = useState('')
  const [modalState, setModalState] = useState<'closed' | 'apikey' | 'report'>('closed')

  // ─── Mail zmianowy do techników ──────────────────────────────────────────
  const emptyShiftEmailData: Record<ShiftType, ShiftEmailData> = {
    I: { thread: null, reports: [], items: [] },
    II: { thread: null, reports: [], items: [] },
    III: { thread: null, reports: [], items: [] }
  }
  const [shiftEmailByShift, setShiftEmailByShift] = useState(emptyShiftEmailData)
  const [previewModal, setPreviewModal] = useState<{ shift: ShiftType; html: string } | null>(null)
  const [previewLoading, setPreviewLoading] = useState<ShiftType | null>(null)
  const [sending, setSending] = useState(false)
  const [shiftEmailError, setShiftEmailError] = useState('')
  const [recipientsOpen, setRecipientsOpen] = useState(false)
  const [recipients, setRecipients] = useState<ShiftNotificationRecipient[]>([])
  const [newRecipientEmail, setNewRecipientEmail] = useState('')
  const [newRecipientName, setNewRecipientName] = useState('')

  const loadShiftEmailData = useCallback(async () => {
    const [i, ii, iii] = await Promise.all(SHIFTS.map(s => fetchShiftEmailData(date, s)))
    setShiftEmailByShift({ I: i, II: ii, III: iii })
  }, [date])

  useEffect(() => { loadShiftEmailData() }, [loadShiftEmailData])

  const openPreview = async (shift: ShiftType) => {
    setShiftEmailError('')
    setPreviewLoading(shift)
    const result = await previewShiftEmail(date, shift)
    setPreviewLoading(null)
    if (result.error) { setShiftEmailError(result.error); return }
    setPreviewModal({ shift, html: result.html ?? '' })
  }

  const confirmSendShiftEmail = async () => {
    if (!previewModal) return
    setSending(true)
    setShiftEmailError('')
    const result = await sendShiftEmailNow(date, previewModal.shift)
    setSending(false)
    if (result.error) { setShiftEmailError(result.error); return }
    setPreviewModal(null)
    loadShiftEmailData()
  }

  const handleConfirmActionItem = async (itemId: string, itemNumber: number | null) => {
    if (!user) return
    const err = await confirmActionItem(itemId, itemNumber, user.id)
    if (err) { setShiftEmailError(err); return }
    loadShiftEmailData()
  }

  const openRecipients = async () => {
    setRecipientsOpen(true)
    setRecipients(await fetchRecipients())
  }

  const handleAddRecipient = async () => {
    if (!newRecipientEmail.trim() || !user) return
    const err = await addRecipient(newRecipientEmail, newRecipientName, user.id)
    if (err) { setShiftEmailError(err); return }
    setNewRecipientEmail(''); setNewRecipientName('')
    setRecipients(await fetchRecipients())
  }
  const loadSeq = useRef(0)

  const load = useCallback(async () => {
    const requestId = ++loadSeq.current
    setLoading(true); setError('')
    const [mRes, rRes, sRes] = await Promise.all([
      supabase.from('machines').select('*').eq('is_active', true).order('code'),
      supabase.from('hourly_reports')
        .select('*, operator:profiles!operator_id(full_name), shift:shifts!shift_id(shift_type, shift_date)')
        .eq('report_date', date).is('deleted_at', null)
        .order('machine_id').order('hour_start'),
      supabase.from('shifts')
        .select('*')
        .eq('shift_date', date)
    ])
    if (requestId !== loadSeq.current) return
    if (mRes.error || rRes.error || sRes.error) {
      setError(mRes.error?.message || rRes.error?.message || 'Błąd ładowania')
    } else {
      // Tylko maszyny wybranej linii (IS PRO / Bezpieczna Igła) i ich zmiany/wpisy.
      const lineMachines = ((mRes.data ?? []) as Machine[]).filter(m => machineLine(m) === line)
      const ids = new Set(lineMachines.map(m => m.id))
      setMachines(lineMachines)
      setReports(
        ((rRes.data ?? []) as ReportWithContext[]).filter(r => ids.has(r.machine_id)).sort((a, b) =>
          a.machine_id.localeCompare(b.machine_id) ||
          compareProductionHours(a.hour_start, b.hour_start)
        )
      )
      setShiftSummaries(((sRes.data ?? []) as ShiftWithSummary[]).filter(s => ids.has(s.machine_id)))
    }
    setLoading(false)
  }, [date, line])

  useEffect(() => { load() }, [load])

  useEffect(() => {
    const channel = supabase.channel(`day-report-${date}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'hourly_reports' }, load)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'shifts' }, load)
      .subscribe()
    const onFocus = () => load()
    const onVis = () => { if (document.visibilityState === 'visible') load() }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVis)
    return () => {
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVis)
      supabase.removeChannel(channel)
    }
  }, [date, load])

  function openCorrection(row: MachineDayRow, shift: ShiftType) {
    const source = shiftSummaries.find(item => item.machine_id === row.machineId && item.shift_type === shift)
    if (!source) { setError('Nie znaleziono zmiany. Odśwież dane.'); return }
    setCorrectionError('')
    setCorrection({ row, shift, source, reports: reports.filter(report => report.shift_id === source.id), good: String(row.shifts[shift].good), reject: String(row.shifts[shift].reject), reason: '' })
  }
  const correctionPreview = useMemo(() => {
    if (!correction || !/^\d+$/.test(correction.good) || !/^\d+$/.test(correction.reject)) return null
    try {
      const good = distributeQuantity(Number(correction.good), correction.reports.map(report => report.good_count))
      const reject = distributeQuantity(Number(correction.reject), correction.reports.map(report => correction.reports.some(item => item.reject_count > 0) ? report.reject_count : report.good_count))
      return correction.reports.map((report, index) => ({ ...report, good_count: good[index], reject_count: reject[index] }))
    } catch { return null }
  }, [correction])
  async function saveCorrection() {
    if (!canManageShiftEmail || !correction || !correctionPreview || !correction.reason.trim() || correctionSaving) return
    setCorrectionSaving(true); setCorrectionError('')
    try {
      const { error: saveError } = await supabase.rpc('correct_day_report_shift', {
        p_shift_id: correction.source.id, p_good: Number(correction.good), p_reject: Number(correction.reject), p_reason: correction.reason.trim(),
        p_expected_shift_updated_at: correction.source.updated_at,
        p_reports: correctionPreview.map(report => ({ id: report.id, updated_at: report.updated_at, good_count: report.good_count, reject_count: report.reject_count }))
      })
      if (saveError) throw saveError
      setCorrection(null)
      await load()
    } catch (saveError) {
      setCorrectionError(saveError instanceof Error ? saveError.message : (saveError as { message?: string }).message ?? 'Nie udało się zapisać korekty.')
    } finally { setCorrectionSaving(false) }
  }

  const machineNameById = useMemo(
    () => Object.fromEntries(machines.map(m => [m.id, m.name])),
    [machines]
  )

  const rows = useMemo(() => {
    const byMachine = new Map<string, MachineDayRow>()
    machines.forEach(m => byMachine.set(m.id, {
      machineId: m.id, machineName: m.name,
      shifts: { I: emptySummary(), II: emptySummary(), III: emptySummary() },
      total: emptySummary()
    }))
    reports.forEach(report => {
      const shiftType = one(report.shift)?.shift_type
      if (!shiftType || !SHIFTS.includes(shiftType)) return
      const row = byMachine.get(report.machine_id) ?? {
        machineId: report.machine_id,
        machineName: machineNameById[report.machine_id] ?? 'Nieznana maszyna',
        shifts: { I: emptySummary(), II: emptySummary(), III: emptySummary() },
        total: emptySummary()
      }
      byMachine.set(report.machine_id, row)
      const shift = row.shifts[shiftType]
      ;[shift, row.total].forEach(s => {
        s.good += report.good_count; s.reject += report.reject_count; s.reports += 1
      })
      const note = noteText(report)
      if (note) {
        const entry = `${report.hour_block}: ${note}`
        shift.notes.push(entry)
        row.total.notes.push(`Zmiana ${shiftType}, ${entry}`)
      }
    })
    shiftSummaries.filter(hasClosingSummary).forEach(summary => {
      const shiftType = summary.shift_type
      if (!SHIFTS.includes(shiftType)) return
      const row = byMachine.get(summary.machine_id) ?? {
        machineId: summary.machine_id,
        machineName: machineNameById[summary.machine_id] ?? 'Nieznana maszyna',
        shifts: { I: emptySummary(), II: emptySummary(), III: emptySummary() },
        total: emptySummary()
      }
      byMachine.set(summary.machine_id, row)
      applyClosingSummary(row.shifts[shiftType], summary)
    })
    byMachine.forEach(row => {
      row.total = emptySummary()
      SHIFTS.forEach(shiftType => {
        const shift = row.shifts[shiftType]
        row.total.good += shift.good
        row.total.reject += shift.reject
        row.total.reports += shift.reports
        row.total.runtime += shift.runtime
        row.total.ready += shift.ready
        row.total.alarm += shift.alarm
        row.total.downtime += shift.downtime
        row.total.hasSummary = row.total.hasSummary || shift.hasSummary
        row.total.notes.push(...shift.notes.map(note => `Zmiana ${shiftType}, ${note}`))
      })
    })
    return Array.from(byMachine.values()).sort((a, b) => a.machineName.localeCompare(b.machineName))
  }, [machineNameById, machines, reports, shiftSummaries])

  const totals = useMemo(() => rows.reduce((acc, row) => {
    acc.good += row.total.good; acc.reject += row.total.reject; acc.reports += row.total.reports
    acc.runtime += row.total.runtime; acc.ready += row.total.ready
    acc.alarm += row.total.alarm; acc.downtime += row.total.downtime
    acc.hasSummary = acc.hasSummary || row.total.hasSummary
    return acc
  }, emptySummary()), [rows])

  const shiftTotals = useMemo(() => {
    const result: Record<ShiftType, ShiftSummary> = { I: emptySummary(), II: emptySummary(), III: emptySummary() }
    rows.forEach(row => SHIFTS.forEach(s => {
      result[s].good += row.shifts[s].good; result[s].reject += row.shifts[s].reject
      result[s].reports += row.shifts[s].reports; result[s].runtime += row.shifts[s].runtime
      result[s].ready += row.shifts[s].ready; result[s].alarm += row.shifts[s].alarm
      result[s].downtime += row.shifts[s].downtime
      result[s].hasSummary = result[s].hasSummary || row.shifts[s].hasSummary
    }))
    return result
  }, [rows])

  const summaryStats = useMemo(() => {
    let closed = 0
    let missing = 0
    rows.forEach(row => SHIFTS.forEach(shift => {
      const item = row.shifts[shift]
      if (!item.reports && !item.hasSummary) return
      if (item.hasSummary) closed += 1
      else missing += 1
    }))
    return { closed, missing }
  }, [rows])

  const eventsByShift = useMemo(() => {
    const result: Record<ShiftType, ShiftEvent[]> =
      { I: [], II: [], III: [] }
    reports.forEach(report => {
      const shiftType = one(report.shift)?.shift_type
      const text = noteText(report)
      if (!shiftType || !SHIFTS.includes(shiftType) || !text) return
      result[shiftType].push({
        machine: machineNameById[report.machine_id] ?? '-',
        hour: report.hour_block, text,
        operator: one(report.operator)?.full_name ?? '-'
      })
    })
    shiftSummaries.forEach(summary => {
      const text = summary.summary_notes?.trim()
      if (!text || !SHIFTS.includes(summary.shift_type)) return
      result[summary.shift_type].push({
        machine: machineNameById[summary.machine_id] ?? '-',
        hour: 'koniec zmiany',
        text,
        operator: '-'
      })
    })
    return result
  }, [machineNameById, reports, shiftSummaries])

  function handleGenerateClick() {
    setModalState('report')
  }

  function handleApiKeySave(key: string) {
    localStorage.setItem('margoline_api_key', key)
    setModalState('report')
  }

  return (
    <>
      {modalState === 'apikey' && (
        <ApiKeyModal onSave={handleApiKeySave} />
      )}
      {modalState === 'report' && (
        <ReportModal
          date={date}
          rows={rows}
          reports={reports}
          shiftTotals={shiftTotals}
          shiftSummaries={shiftSummaries}
          onClose={() => setModalState('closed')}
        />
      )}

      {previewModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: 'rgba(7,8,13,0.85)', backdropFilter: 'blur(8px)' }}>
          <div className="bg-navy-800 border border-navy-600 rounded-2xl p-6 w-full max-w-2xl max-h-[90vh] overflow-y-auto space-y-4">
            <div className="flex items-start justify-between">
              <div>
                <h2 className="text-xl font-bold text-white">Podgląd maila — Zmiana {previewModal.shift}</h2>
                <p className="text-navy-400 text-sm">Sprawdź treść przed wysyłką do techników</p>
              </div>
              <button onClick={() => setPreviewModal(null)} className="text-navy-400 hover:text-white text-xl leading-none">✕</button>
            </div>
            <div className="rounded-xl border border-navy-700 bg-white overflow-hidden">
              <iframe title="Podgląd maila zmianowego" srcDoc={previewModal.html} className="w-full h-[420px] border-0" />
            </div>
            {shiftEmailError && (
              <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-300">{shiftEmailError}</div>
            )}
            <div className="flex gap-3">
              <button onClick={() => setPreviewModal(null)} className="btn-secondary flex-1 py-2.5">Anuluj</button>
              <button onClick={confirmSendShiftEmail} disabled={sending} className="btn-primary flex-1 py-2.5 disabled:opacity-40">
                {sending ? 'Wysyłanie...' : 'Wyślij'}
              </button>
            </div>
          </div>
        </div>
      )}

      {recipientsOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: 'rgba(7,8,13,0.85)', backdropFilter: 'blur(8px)' }}>
          <div className="bg-navy-800 border border-navy-600 rounded-2xl p-6 w-full max-w-md max-h-[90vh] overflow-y-auto space-y-4">
            <div className="flex items-start justify-between">
              <div>
                <h2 className="text-xl font-bold text-white">Odbiorcy maila zmianowego</h2>
                <p className="text-navy-400 text-sm">Stała lista adresów — niezależna od kont w systemie</p>
              </div>
              <button onClick={() => setRecipientsOpen(false)} className="text-navy-400 hover:text-white text-xl leading-none">✕</button>
            </div>
            <div className="space-y-2">
              {recipients.length === 0 && <div className="text-sm text-navy-500 italic">Brak odbiorców — mail nie zostanie wysłany.</div>}
              {recipients.map(r => (
                <div key={r.id} className="flex items-center justify-between gap-2 rounded-lg border border-navy-700 bg-navy-900 px-3 py-2">
                  <div>
                    <div className="text-sm text-white">{r.email}</div>
                    {r.full_name && <div className="text-xs text-navy-500">{r.full_name}</div>}
                  </div>
                  <div className="flex items-center gap-2">
                    <label className="flex items-center gap-1 text-xs text-navy-400">
                      <input type="checkbox" checked={r.is_active} onChange={async e => {
                        await setRecipientActive(r.id, e.target.checked)
                        setRecipients(await fetchRecipients())
                      }} /> aktywny
                    </label>
                    <button
                      onClick={async () => { await deleteRecipient(r.id); setRecipients(await fetchRecipients()) }}
                      className="text-red-400 hover:text-red-300 text-sm"
                    >✕</button>
                  </div>
                </div>
              ))}
            </div>
            <div className="space-y-2 border-t border-navy-700 pt-4">
              <input value={newRecipientEmail} onChange={e => setNewRecipientEmail(e.target.value)} placeholder="adres@margomed.pl" className="input w-full" />
              <input value={newRecipientName} onChange={e => setNewRecipientName(e.target.value)} placeholder="Imię i nazwisko (opcjonalnie)" className="input w-full" />
              <button onClick={handleAddRecipient} disabled={!newRecipientEmail.trim()} className="btn-primary w-full py-2.5 disabled:opacity-40">Dodaj odbiorcę</button>
            </div>
          </div>
        </div>
      )}

      <div className="space-y-5">
        {/* Header */}
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-white">Raport dnia · {LINE_LABELS[line]}</h1>
            <p className="text-navy-400 mt-1">Produkcja, odrzut i przebieg zmian w jednym widoku</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <LineSwitch<ReportLine> line={line} onChange={setLine} lines={reportLines(profile?.role)} />
            <button className="btn-secondary text-xs py-2 px-3" onClick={() => setDate(addDays(date, -1))}>← Poprzedni</button>
            <input className="input w-[170px]" type="date" value={date} onChange={e => setDate(e.target.value)} />
            <button className="btn-secondary text-xs py-2 px-3" onClick={() => setDate(addDays(date, 1))}>Następny →</button>
            <button className="btn-secondary text-xs py-2 px-3" onClick={load}>{loading ? '...' : 'Odśwież'}</button>
            <button
              onClick={handleGenerateClick}
              disabled={loading || reports.length === 0}
              className="btn-primary text-xs py-2 px-4 flex items-center gap-2 disabled:opacity-40"
            >
              <svg width="14" height="14" viewBox="0 0 22 22" fill="none">
                <rect x="2" y="4" width="18" height="14" rx="2" stroke="currentColor" strokeWidth="1.5"/>
                <path d="M2 7l9 6 9-6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
              </svg>
              Generuj email
            </button>
          </div>
        </div>

        {error && (
          <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-300">{error}</div>
        )}

        {/* KPI */}
        <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
          {[
            { label: 'Produkcja łącznie', value: `${pieces(totals.good)} szt`, color: 'text-brand' },
            { label: 'Odrzut łącznie', value: `${pieces(totals.reject)} szt`, color: totals.reject ? 'text-red-400' : 'text-green-400' },
            { label: 'Wpisy', value: `${totals.reports}`, color: 'text-white' },
            { label: 'Rozliczone zmiany', value: `${summaryStats.closed}`, color: summaryStats.missing ? 'text-amber-400' : 'text-green-400' },
            { label: 'Czas pracy', value: totals.hasSummary ? mins(totals.runtime) : '-', color: 'text-green-400' },
            { label: 'Alarm + postój', value: mins(totals.alarm + totals.downtime), color: totals.alarm + totals.downtime ? 'text-amber-400' : 'text-green-400' },
          ].map(item => (
            <div key={item.label} className="kpi-card">
              <div className="kpi-label">{item.label}</div>
              <div className={cn('kpi-value text-xl', item.color)}>{loading ? '...' : item.value}</div>
              <div className="kpi-sub">{date}</div>
            </div>
          ))}
        </div>

        <IsProDaySummary date={date} machineIds={machines.map(m => m.id)} />
        {/* Czasy zmian */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
          {SHIFTS.map(shift => (
            <div key={shift} className="kpi-card">
              <div className="kpi-label">Czasy — zmiana {shift}</div>
              <div className="grid grid-cols-3 gap-2">
                {[
                  { label: 'Praca', val: shiftTotals[shift].runtime, color: 'text-green-400' },
                  { label: 'Gotowość', val: shiftTotals[shift].ready, color: 'text-cyan-300' },
                  { label: 'Alarm/postój', val: shiftTotals[shift].alarm + shiftTotals[shift].downtime, color: 'text-amber-400' },
                ].map(({ label, val, color }) => (
                  <div key={label}>
                    <div className="text-xs text-navy-500">{label}</div>
                    <div className={cn('font-mono text-lg font-bold', color)}>{loading ? '...' : mins(val)}</div>
                  </div>
                ))}
              </div>
              <div className="kpi-sub mt-2">
                {pieces(shiftTotals[shift].good)} szt | {shiftTotals[shift].reports} wpisow | {shiftTotals[shift].hasSummary ? 'rozliczone' : 'brak rozliczenia'}
              </div>
            </div>
          ))}
        </div>

        {/* Tabela produkcji */}
        <div className="card">
          <div className="card-header">
            <div>
              <div className="card-title">Produkcja według zmian</div>
              <div className="card-sub">Każda maszyna osobno, trzy zmiany i suma dnia</div>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[920px] text-sm">
              <thead>
                <tr className="border-b border-navy-700">
                  <th className="text-left py-2 px-3 text-xs font-bold text-navy-400 uppercase tracking-wider">Automat</th>
                  {SHIFTS.map(s => (
                    <th key={s} className="text-center py-2 px-3 text-xs font-bold text-navy-400 uppercase tracking-wider">Zmiana {s}</th>
                  ))}
                  <th className="text-center py-2 px-3 text-xs font-bold text-navy-400 uppercase tracking-wider">Łącznie</th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 && (
                  <tr><td colSpan={5} className="py-8 text-center text-navy-500">Brak danych dla wybranego dnia</td></tr>
                )}
                {rows.map(row => (
                  <tr key={row.machineId} className="border-b border-navy-800">
                    <td className="py-3 px-3 font-bold text-white">{row.machineName}</td>
                    {SHIFTS.map(s => (
                      <td key={s} className="py-3 px-3 text-center">
                        {row.shifts[s].reports || row.shifts[s].hasSummary ? (
                          <div>
                            <div className="font-mono text-lg font-bold text-white">{pieces(row.shifts[s].good)} szt</div>
                            {row.shifts[s].runtime > 0 && <div className="mt-1 text-xs text-cyan-300">{pieces(correctedHourlyRate(row.shifts[s].good, row.shifts[s].runtime) ?? 0)} szt./h</div>}
                            {canManageShiftEmail && <button type="button" className="btn-secondary mt-2 px-3 py-1 text-xs" onClick={() => openCorrection(row, s)}>Koryguj ilości</button>}
                            <div className="mt-1 text-xs text-navy-400">
                              odrzut <span className="font-mono text-red-300">{pieces(row.shifts[s].reject)}</span> | wpisy {row.shifts[s].reports}
                            </div>
                            <div className="mt-2 rounded-lg bg-navy-900 px-2 py-1.5 text-xs leading-relaxed text-navy-300">
                              {row.shifts[s].hasSummary ? (
                                <>
                                  <span className="font-mono text-green-300">praca {mins(row.shifts[s].runtime)}</span><br />
                                  got. {mins(row.shifts[s].ready)} | alarm {mins(row.shifts[s].alarm + row.shifts[s].downtime)}
                                </>
                              ) : (
                                <span className="text-amber-300">brak rozliczenia czasu</span>
                              )}
                            </div>
                          </div>
                        ) : (
                          <div className="text-center">
                            <div className="text-xs text-navy-500 italic">Zmiana nieprodukcyjna</div>
                            <div className="text-xs text-navy-600 mt-0.5">brak wpisów</div>
                          </div>
                        )}
                      </td>
                    ))}
                    <td className="py-3 px-3 text-center bg-brand/10">
                      <div className="font-mono text-xl font-bold text-brand">{pieces(row.total.good)} szt</div>
                      <div className="mt-1 text-xs text-navy-300">odrzut {pieces(row.total.reject)} | wpisy {row.total.reports}</div>
                      <div className="mt-2 rounded-lg bg-navy-900/70 px-2 py-1.5 text-xs leading-relaxed text-navy-200">{timeLine(row.total)}</div>
                    </td>
                  </tr>
                ))}
                {rows.length > 0 && (
                  <tr className="bg-navy-800/70">
                    <td className="py-3 px-3 font-bold text-white">Łącznie</td>
                    {SHIFTS.map(s => (
                      <td key={s} className="py-3 px-3 text-center">
                        <div className="font-mono text-lg font-bold text-white">{pieces(shiftTotals[s].good)} szt</div>
                        <div className="mt-1 text-xs text-navy-400">odrzut {pieces(shiftTotals[s].reject)}</div>
                        <div className="mt-2 text-xs text-navy-300">{timeLine(shiftTotals[s])}</div>
                      </td>
                    ))}
                    <td className="py-3 px-3 text-center bg-brand/20">
                      <div className="font-mono text-xl font-bold text-brand">{pieces(totals.good)} szt</div>
                      <div className="mt-1 text-xs text-navy-300">odrzut {pieces(totals.reject)}</div>
                      <div className="mt-2 text-xs text-navy-200">{timeLine(totals)}</div>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Mail zmianowy do techników */}
        {canManageShiftEmail && (
          <div className="card">
            <div className="card-header">
              <div>
                <div className="card-title">Mail zmianowy do techników</div>
                <div className="card-sub">Ponumerowana lista odchyleń, wysyłana automatycznie 13:00/21:00/05:00 lub ręcznie</div>
              </div>
              <button onClick={openRecipients} className="btn-secondary text-xs py-2 px-3">Odbiorcy</button>
            </div>
            {shiftEmailError && (
              <div className="mb-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-300">{shiftEmailError}</div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {SHIFTS.map(shift => {
                const data = shiftEmailByShift[shift]
                const cov = coverageStats(data.thread, data.items)
                return (
                  <div key={shift} className="rounded-xl border border-navy-700 bg-navy-900 p-3 space-y-2">
                    <div className="flex items-center justify-between">
                      <div className="font-bold text-white">Zmiana {shift}</div>
                      {data.thread && (
                        <span className={cn('text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-lg border',
                          cov.covered === cov.total ? 'border-green-500/30 bg-green-500/10 text-green-400' : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                        )}>
                          {cov.covered}/{cov.total} z odpowiedzią
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-navy-500">
                      {data.thread ? `Wysłano ${new Date(data.thread.sent_at).toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}` : 'Jeszcze nie wysłano dla tej zmiany'}
                    </div>
                    <button
                      onClick={() => openPreview(shift)}
                      disabled={previewLoading === shift}
                      className="btn-primary w-full py-2 text-sm disabled:opacity-40"
                    >
                      {previewLoading === shift ? 'Generowanie...' : 'Wyślij mail zmianowy teraz'}
                    </button>
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {/* Zdarzenia per zmiana */}
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
          {SHIFTS.map(shift => (
            <div key={shift} className="card">
              <div className="card-header">
                <div>
                  <div className="card-title">Zmiana {shift}</div>
                  <div className="card-sub">
                    {pieces(shiftTotals[shift].good)} szt | odrzut {pieces(shiftTotals[shift].reject)} | {shiftTotals[shift].hasSummary ? `praca ${mins(shiftTotals[shift].runtime)}` : 'brak rozliczenia'}
                  </div>
                </div>
              </div>
              <div className="space-y-3">
                {eventsByShift[shift].length === 0 && (
                  <div className="rounded-xl border border-navy-700 bg-navy-900 p-4 text-sm italic text-navy-500">
                    Brak zdarzeń do odnotowania.
                  </div>
                )}
                {eventsByShift[shift].map((event, index) => (
                  <div key={`${event.machine}-${event.hour}-${index}`} className="rounded-xl border border-navy-700 bg-navy-900 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="font-bold text-white">{event.machine}</div>
                      <div className="font-mono text-xs text-navy-400">{event.hour}</div>
                    </div>
                    <div className="mt-1 text-xs text-navy-500">{event.operator}</div>
                    <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-relaxed text-navy-200">{event.text}</p>
                  </div>
                ))}
              </div>

              {shiftEmailByShift[shift].thread && (
                <div className="mt-4 space-y-2">
                  <div className="text-xs font-bold uppercase tracking-wider text-navy-400">Działania techników</div>
                  {shiftEmailByShift[shift].thread!.numbered_items.map(numItem => {
                    const matched = shiftEmailByShift[shift].items.filter(i => i.item_number === numItem.number && !i.needs_review)
                    return (
                      <div key={numItem.number} className="rounded-xl border border-navy-700 bg-navy-900 p-3">
                        <div className="flex items-start justify-between gap-2">
                          <div className="text-sm text-navy-200">
                            <span className="font-bold text-white">{numItem.number}. {numItem.machine_name}</span>
                            <span className="ml-2 font-mono text-xs text-navy-500">{numItem.hour_range}</span>
                            <div className="text-navy-300">{numItem.summary_text}</div>
                          </div>
                        </div>
                        {matched.length === 0 ? (
                          <div className="mt-2 text-xs italic text-navy-500">Brak odpowiedzi technika</div>
                        ) : (
                          <div className="mt-2 space-y-1.5">
                            {matched.map(m => (
                              <div key={m.id} className="rounded-lg bg-navy-800 px-3 py-2 text-sm text-navy-200">
                                {m.action_text}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}

              {shiftEmailByShift[shift].items.some(i => i.needs_review) && (
                <div className="mt-4 space-y-2">
                  <div className="text-xs font-bold uppercase tracking-wider text-amber-400">Niedopasowane</div>
                  {shiftEmailByShift[shift].items.filter(i => i.needs_review).map(item => (
                    <UnmatchedActionItem
                      key={item.id}
                      item={item}
                      numberedItems={shiftEmailByShift[shift].thread?.numbered_items ?? []}
                      canConfirm={canManageShiftEmail}
                      onConfirm={num => handleConfirmActionItem(item.id, num)}
                    />
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>

        {/* Pełny przebieg dnia */}
        <div className="card">
          <div className="card-header">
            <div>
              <div className="card-title">Pełny przebieg dnia</div>
              <div className="card-sub">Wszystkie wpisy godzinowe</div>
            </div>
          </div>
          <div className="space-y-2">
            {reports.length === 0 && <div className="py-8 text-center text-navy-500">Brak wpisów w wybranym dniu</div>}
            {reports.map(report => {
              const shiftType = one(report.shift)?.shift_type ?? '-'
              const text = noteText(report)
              return (
                <div key={report.id} className="rounded-xl border border-navy-700 bg-navy-900 p-3">
                  <div className="grid grid-cols-2 gap-2 md:grid-cols-[130px_1fr_110px_110px] md:items-center">
                    <div className="font-mono text-sm font-bold text-white">{report.hour_block}</div>
                    <div>
                      <div className="font-bold text-white">{machineNameById[report.machine_id] ?? '-'}</div>
                      <div className="text-xs text-navy-500">Zmiana {shiftType} | {one(report.operator)?.full_name ?? '-'}</div>
                    </div>
                    <div className="font-mono font-bold text-green-300">{pieces(report.good_count)} szt</div>
                    <div className="font-mono text-red-300">odrz. {pieces(report.reject_count)}</div>
                  </div>
                  {text && <p className="mt-3 whitespace-pre-wrap break-words rounded-lg bg-navy-800 px-3 py-2 text-sm leading-relaxed text-navy-200">{text}</p>}
                </div>
              )
            })}
          </div>
        </div>
      </div>
      {correction && (
        <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/70 p-4" role="dialog" aria-modal="true" aria-labelledby="correction-title">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-navy-600 bg-navy-800 p-6">
            <h2 id="correction-title" className="text-xl font-bold text-white">Korekta ilości — {correction.row.machineName}</h2>
            <p className="mt-1 text-sm text-navy-300">{date} · Zmiana {correction.shift}</p>
            <p className="mt-4 text-sm text-navy-300">Nowe ilości zostaną rozdzielone proporcjonalnie między wpisy godzinowe. Czas pracy pozostaje bez zmian, a wydajność przeliczy się z nowych ilości.</p>
            <div className="mt-4 grid grid-cols-2 gap-3">
              <label className="text-sm text-navy-300">Dobre sztuki<input className="input mt-1" type="number" min="0" step="1" value={correction.good} disabled={correctionSaving} onChange={e => setCorrection({ ...correction, good: e.target.value })} /></label>
              <label className="text-sm text-navy-300">Odrzut<input className="input mt-1" type="number" min="0" step="1" value={correction.reject} disabled={correctionSaving} onChange={e => setCorrection({ ...correction, reject: e.target.value })} /></label>
            </div>
            {correctionPreview && <div className="mt-4 rounded-xl bg-navy-900 p-3 text-sm text-navy-200">
              Dobre sztuki: {pieces(correction.row.shifts[correction.shift].good)} → {pieces(Number(correction.good))}
              {correction.row.shifts[correction.shift].runtime > 0 && <div className="mt-1 text-cyan-300">Wydajność: {pieces(correctedHourlyRate(correction.row.shifts[correction.shift].good, correction.row.shifts[correction.shift].runtime) ?? 0)} → {pieces(correctedHourlyRate(Number(correction.good), correction.row.shifts[correction.shift].runtime) ?? 0)} szt./h</div>}
            </div>}
            {correctionPreview && correctionPreview.length > 0 && <div className="mt-4 overflow-x-auto"><table className="w-full text-sm text-navy-200">
              <thead><tr><th className="py-2 text-left">Godzina</th><th className="text-right">Dobre: przed → po</th><th className="text-right">Odrzut: przed → po</th><th className="text-right">% normy godzinowej: przed → po</th></tr></thead>
              <tbody>{correctionPreview.map((report, index) => <tr key={report.id} className="border-t border-navy-700"><td className="py-2">{report.hour_block}</td><td className="text-right">{pieces(correction.reports[index].good_count)} → {pieces(report.good_count)}</td><td className="text-right">{pieces(correction.reports[index].reject_count)} → {pieces(report.reject_count)}</td><td className="pl-3 text-right">{report.target > 0 ? `${Math.round(correction.reports[index].good_count / report.target * 1000) / 10}% → ${Math.round(report.good_count / report.target * 1000) / 10}%` : '—'}</td></tr>)}</tbody>
            </table></div>}
            <label className="mt-4 block text-sm text-navy-300">Powód korekty<textarea className="input mt-1" value={correction.reason} disabled={correctionSaving} onChange={e => setCorrection({ ...correction, reason: e.target.value })} /></label>
            {!correctionPreview && <p className="mt-3 text-sm text-red-300">Podaj poprawne, nieujemne całkowite ilości.</p>}
            {correctionError && <p className="mt-3 text-sm text-red-300">{correctionError}</p>}
            <div className="mt-5 flex justify-end gap-3"><button className="btn-secondary" disabled={correctionSaving} onClick={() => setCorrection(null)}>Anuluj</button><button className="btn-primary" disabled={correctionSaving || !correctionPreview || !correction.reason.trim()} onClick={saveCorrection}>{correctionSaving ? 'Zapisywanie…' : 'Zapisz korektę'}</button></div>
          </div>
        </div>
      )}
    </>
  )
}
