import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Camera, Download, Plus } from 'lucide-react'
import DrenBarcodeScanner from '@/components/DrenBarcodeScanner'
import ScanField from '@/components/manager/ScanField'
import { useInventoryQueue } from '@/hooks/useInventoryQueue'
import {
  newId, parseInventoryScan, statusLabel, type InventoryItem, type InventoryOption, type InventorySession, type InventoryStatus, type InventorySummary
} from '@/lib/inventory'
import { ScanBurstDetector } from '@/lib/semiProductScan'
import { supabase } from '@/lib/supabase'
import { exportCsv } from '@/lib/tpmExport'
import { cn } from '@/lib/utils'
import { useAuthStore } from '@/stores/authStore'

const PERSON_KEY = 'margoline.inventoryPerson'
const POLL_MS = 4000
const num = (n: number) => n.toLocaleString('pl-PL')
const time = (iso: string) => new Date(iso).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })
const dateTime = (iso: string) => new Date(iso).toLocaleString('pl-PL', { dateStyle: 'short', timeStyle: 'short' })
const itemName = (i: InventoryItem) => i.product ?? 'Nieznany wyrób'
const itemCode = (i: InventoryItem) => i.code ?? 'bez kodu'
// Baza sprzed migracji 103 nie podaje listy: tam numer mógł się powtórzyć tylko między wyrobem a komorą.
const DEFAULT_OPTIONS: InventoryOption[] = [['kit', 'Wyrób'], ['chamber', 'Komora']]
  .map(([choice, product]) => ({ choice, product, quantity: null, order_number: null, counted: false }))
const KIND_LABEL: Record<InventoryItem['kind'], string> = { kit: 'Pojemnik wyrobu', chamber: 'Komora', other: 'Inny kod', manual: 'Dodane ręcznie' }

type Tone = 'ok' | 'warn' | 'error'
interface Feedback { tone: Tone; title: string; code: string; text: string; item?: InventoryItem; canAddPackage?: boolean }
interface ProductHint { assortment_name: string; multiplier: number }

const LOOK: Record<Tone, string> = {
  ok: 'border-green-500 bg-green-500/15 text-green-300',
  warn: 'border-amber-400 bg-amber-500/15 text-amber-300',
  error: 'border-red-500 bg-red-500/15 text-red-300'
}

function StatusBadge({ status, big = false }: { status?: InventoryStatus; big?: boolean }) {
  return <span className={cn('inline-block rounded-lg border font-bold', big ? 'mt-2 px-4 py-1 text-2xl' : 'px-2 py-0.5 text-xs',
    status === 'held' ? 'border-red-400 bg-red-600 text-white' : 'border-green-500/50 text-green-300')}>{statusLabel(status)}</span>
}

let audio: AudioContext | null = null
/** Trzy wyraźnie różne dźwięki: przy skanowaniu nikt nie patrzy cały czas na ekran. */
function beep(tone: Tone) {
  try {
    audio ??= new AudioContext()
    const notes = tone === 'ok' ? [1200] : tone === 'warn' ? [600, 600] : [220, 180, 220]
    notes.forEach((frequency, i) => {
      const osc = audio!.createOscillator(), gain = audio!.createGain()
      osc.frequency.value = frequency
      osc.type = tone === 'ok' ? 'sine' : 'square'
      gain.gain.value = 0.08
      osc.connect(gain).connect(audio!.destination)
      const start = audio!.currentTime + i * 0.2
      osc.start(start)
      osc.stop(start + 0.12)
    })
  } catch { /* brak dźwięku nie blokuje skanowania */ }
}

function useWakeLock() {
  useEffect(() => {
    let lock: WakeLockSentinel | null = null
    let alive = true
    const request = async () => {
      try {
        if (document.hidden) return
        const next = await navigator.wakeLock.request('screen')
        if (alive) lock = next; else void next.release()
      } catch { /* przeglądarka bez Wake Lock */ }
    }
    const visible = () => { void request() }
    void request()
    document.addEventListener('visibilitychange', visible)
    return () => { alive = false; document.removeEventListener('visibilitychange', visible); void lock?.release().catch(() => {}) }
  }, [])
}

/** Wyrób + sztuki; `withPackages` = nowa pozycja bez kodu. Skan w trakcie pisania jest odrzucany. */
function ItemForm({ title, initial, hints, withPackages = false, onSave, onCancel }: {
  title: string; initial?: InventoryItem; hints: ProductHint[]; withPackages?: boolean
  onSave: (product: string, quantity: number, packages: number) => Promise<string | null>; onCancel: () => void
}) {
  const [product, setProduct] = useState(initial?.product ?? '')
  const [quantity, setQuantity] = useState(initial?.quantity ? String(initial.quantity) : '')
  const [packages, setPackages] = useState('1')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const digits = (v: string) => v.replace(/\D/g, '')
  const pick = (value: string) => {
    setProduct(value)
    const hint = hints.find(h => h.assortment_name === value)
    if (hint && !quantity) setQuantity(String(hint.multiplier))
  }
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const q = Number(quantity), p = Number(packages)
    if (!product.trim() || q < 1 || q > 100_000 || p < 1 || p > 10_000) { setError('Podaj wyrób i poprawne liczby.'); return }
    setBusy(true)
    const failure = await onSave(product.trim(), q, p)
    setBusy(false)
    if (failure) setError(failure)
  }
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
      <form role="dialog" aria-modal="true" aria-label={title} onSubmit={e => void submit(e)} className="card w-full max-w-md space-y-3">
        <h2 className="text-lg font-bold text-white">{title}</h2>
        <label className="label">Wyrób
          <input className="input mt-1 normal-case" list="inventory-products" maxLength={120} autoFocus value={product} onChange={e => pick(e.target.value)} />
        </label>
        <datalist id="inventory-products">{hints.map(h => <option key={h.assortment_name} value={h.assortment_name} />)}</datalist>
        <label className="label">Sztuk w opakowaniu
          <input className="input mt-1 font-mono" inputMode="numeric" value={quantity} onChange={e => setQuantity(digits(e.target.value))} />
        </label>
        {withPackages && <label className="label">Liczba opakowań
          <input className="input mt-1 font-mono" inputMode="numeric" value={packages} onChange={e => setPackages(digits(e.target.value))} />
        </label>}
        {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
        <div className="flex gap-2">
          <button disabled={busy} className="btn-primary flex-1">Zapisz</button>
          <button type="button" onClick={onCancel} className="btn-secondary flex-1">Anuluj</button>
        </div>
      </form>
    </div>
  )
}

function SummaryTable({ summary }: { summary: InventorySummary }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead><tr className="border-b border-navy-700 text-left text-xs uppercase text-navy-400">
          <th className="py-2 pr-3">Wyrób</th><th className="py-2 pr-3">Status</th><th className="py-2 pr-3 text-right">Opakowania</th><th className="py-2 text-right">Sztuki</th>
        </tr></thead>
        <tbody>
          {summary.products.map(p => (
            <tr key={`${p.product}|${p.status}`} className="border-b border-navy-800">
              <td className="py-2 pr-3 text-white">{p.product}</td>
              <td className="py-2 pr-3"><StatusBadge status={p.status} /></td>
              <td className="py-2 pr-3 text-right font-mono text-navy-200">{num(p.packages)}</td>
              <td className="py-2 text-right font-mono font-bold text-white">{num(p.pieces)}</td>
            </tr>
          ))}
          {summary.products.length === 0 && <tr><td colSpan={4} className="py-3 text-navy-400">Nic jeszcze nie policzono.</td></tr>}
        </tbody>
      </table>
    </div>
  )
}

async function fetchSummary(session: string): Promise<InventorySummary> {
  const { data, error } = await supabase.rpc('inventory_summary', { p_session: session })
  if (error) throw new Error(error.message)
  return data as InventorySummary
}

async function exportItems(session: InventorySession) {
  const rows: InventoryItem[] = []
  for (;;) { // API oddaje najwyżej 1000 wierszy naraz
    const { data, error } = await supabase.from('inventory_items').select('*').eq('session_id', session.id)
      .order('scanned_at').order('id').range(rows.length, rows.length + 999)
    if (error) throw new Error(error.message)
    rows.push(...(data ?? []) as InventoryItem[])
    if ((data ?? []).length < 1000) break
  }
  exportCsv(`${session.name} - lista`, ['Wyrób', 'Status', 'Seria / kod', 'Rodzaj', 'Zlecenie', 'Sztuk w opakowaniu', 'Opakowania', 'Razem sztuk', 'Skanował(a)', 'Czas'],
    rows.map(i => [i.product, statusLabel(i.status), i.code, KIND_LABEL[i.kind], i.order_number, i.quantity, i.packages, i.quantity == null ? null : i.quantity * i.packages, i.person, dateTime(i.scanned_at)]))
}

function ExportButtons({ session, summary, onError }: { session: InventorySession; summary: InventorySummary; onError: (m: string) => void }) {
  return (
    <div className="flex flex-wrap gap-2">
      <button className="btn-secondary" onClick={() => exportCsv(`${session.name} - podsumowanie`, ['Wyrób', 'Status', 'Opakowania', 'Sztuki'], summary.products.map(p => [p.product, statusLabel(p.status), p.packages, p.pieces]))}>
        <Download size={16} /> Podsumowanie (Excel)
      </button>
      <button className="btn-secondary" onClick={() => void exportItems(session).catch(e => onError(e instanceof Error ? e.message : 'Eksport się nie udał.'))}>
        <Download size={16} /> Pełna lista (Excel)
      </button>
    </div>
  )
}

function ScanStation({ session, person, onChangePerson, onSessionChanged }: {
  session: InventorySession; person: string; onChangePerson: () => void; onSessionChanged: () => void
}) {
  const [summary, setSummary] = useState<InventorySummary | null>(null)
  const [recent, setRecent] = useState<InventoryItem[]>([])
  const [missing, setMissing] = useState<InventoryItem[]>([])
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [ambiguous, setAmbiguous] = useState<{ code: string; options: InventoryOption[] }[]>([])
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const [form, setForm] = useState<{ key: number; ids: string[]; item?: InventoryItem } | null>(null)
  const [camera, setCamera] = useState(false)
  const [hints, setHints] = useState<ProductHint[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [focused, setFocused] = useState(() => document.hasFocus())
  const cameraLast = useRef({ code: '', at: 0 })
  const formOpen = form !== null
  useWakeLock()

  const show = useCallback((f: Feedback) => { beep(f.tone); setFeedback(f) }, [])

  const load = useCallback(async () => {
    try {
      const items = () => supabase.from('inventory_items').select('*').eq('session_id', session.id).order('scanned_at', { ascending: false })
      const [s, r, m, open] = await Promise.all([
        fetchSummary(session.id), items().limit(30), items().or('product.is.null,quantity.is.null').limit(200),
        supabase.from('inventory_sessions').select('closed_at').eq('id', session.id).maybeSingle()
      ])
      const failure = r.error ?? m.error ?? open.error
      if (failure) throw new Error(failure.message)
      setSummary(s)
      setRecent((r.data ?? []) as InventoryItem[])
      setMissing((m.data ?? []) as InventoryItem[])
      setError('')
      if (open.data?.closed_at) onSessionChanged()
    } catch (e) { setError(`Nie udało się odświeżyć wyników: ${e instanceof Error ? e.message : 'brak połączenia'}`) }
  }, [session.id, onSessionChanged])

  useEffect(() => {
    void load()
    const timer = window.setInterval(() => { void load() }, POLL_MS)
    return () => window.clearInterval(timer)
  }, [load])

  useEffect(() => {
    void supabase.from('production_jobs').select('assortment_name, multiplier').order('started_at', { ascending: false }).limit(300).then(({ data }) => {
      const unique = new Map<string, ProductHint>()
      for (const row of (data ?? []) as ProductHint[]) if (!unique.has(row.assortment_name)) unique.set(row.assortment_name, row)
      setHints([...unique.values()])
    })
  }, [])

  const queue = useInventoryQueue((scan, result) => {
    if (result.result === 'ambiguous') {
      setAmbiguous(list => [...list.filter(a => a.code !== result.code), { code: result.code, options: result.options ?? DEFAULT_OPTIONS }])
      show({ tone: 'error', title: 'WYBIERZ WYRÓB', code: result.code, text: 'Ten numer mają różne pojemniki. Wskaż poniżej ten, który trzymasz.' })
      return
    }
    const { item } = result
    const details = item.product && item.quantity ? `${item.product} · ${num(item.quantity)} szt.` : 'Policzone, ale brakuje wyrobu lub liczby sztuk. Uzupełnisz później na liście niżej.'
    if (result.result === 'duplicate') {
      show({ tone: 'warn', title: 'JUŻ POLICZONE', code: itemCode(item), item, canAddPackage: item.kind === 'other',
        text: `${item.person}, ${time(item.scanned_at)}. Nie doliczono drugi raz.` })
    } else {
      show({ tone: 'ok', title: result.result === 'completed' ? 'UZUPEŁNIONO' : 'POLICZONE', code: itemCode(item), item, text: details })
    }
    if (item.session_id !== scan.session) return
    void load()
  })
  const { push } = queue

  const handleValue = useCallback((raw: string, fromCamera = false) => {
    const parsed = parseInventoryScan(raw)
    if (fromCamera) {
      // Aparat trzymany nad etykietą czyta ją w kółko (kod kreskowy i QR) - to nadal jeden skan.
      const code = parsed.ok ? parsed.code : raw
      const again = cameraLast.current.code === code && Date.now() - cameraLast.current.at < 4000
      cameraLast.current = { code, at: Date.now() }
      if (again) return
    }
    if (!parsed.ok) { show({ tone: 'error', title: 'NIE POLICZONO', code: raw.slice(0, 40), text: parsed.message }); return }
    push({ id: newId(), session: session.id, code: parsed.code, kind: parsed.kind, order: parsed.order, person })
  }, [person, push, session.id, show])

  // Skan przy otwartym oknie edycji: czyścimy pola i głośno mówimy, że nie policzono.
  useEffect(() => {
    if (!formOpen) return
    const detector = new ScanBurstDetector()
    const onKeyDown = (event: KeyboardEvent) => {
      const value = detector.key(event.key, performance.now())
      if (!value) return
      event.preventDefault()
      event.stopPropagation()
      setForm(f => f && { ...f, key: f.key + 1 })
      show({ tone: 'error', title: 'NIE POLICZONO', code: value.slice(0, 40), text: 'Trwa edycja. Zamknij okno i zeskanuj ponownie.' })
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [formOpen, show])

  useEffect(() => {
    const update = () => setFocused(document.hasFocus())
    window.addEventListener('focus', update)
    window.addEventListener('blur', update)
    return () => { window.removeEventListener('focus', update); window.removeEventListener('blur', update) }
  }, [])

  const chooseKind = (code: string, kind: string) => {
    setAmbiguous(list => list.filter(a => a.code !== code))
    push({ id: newId(), session: session.id, code, kind, order: null, person })
  }
  const run = async (action: () => PromiseLike<{ error: { message: string } | null }>): Promise<string | null> => {
    setBusy(true)
    const { error: failure } = await action()
    setBusy(false)
    if (!failure) void load()
    return failure?.message ?? null
  }
  const manualId = useRef(newId())
  const saveForm = async (product: string, quantity: number, packages: number) => {
    const ids = form?.ids ?? []
    const failure = await run(() => ids.length
      ? supabase.rpc('inventory_items_set', { p_session: session.id, p_ids: ids, p_product: product, p_quantity: quantity })
      : supabase.rpc('inventory_add_manual', { p_session: session.id, p_scan: manualId.current, p_product: product, p_quantity: quantity, p_packages: packages, p_person: person }))
    if (!failure) { manualId.current = newId(); setForm(null); setSelected(new Set()) }
    return failure
  }
  const addPackage = async (item: InventoryItem) => {
    const failure = await run(() => supabase.rpc('inventory_add_package', { p_item: item.id, p_expected: item.packages }))
    show(failure ? { tone: 'error', title: 'NIE DOLICZONO', code: itemCode(item), text: failure }
      : { tone: 'ok', title: 'DOLICZONO KARTON', code: itemCode(item), text: `Razem kartonów z tym kodem: ${item.packages + 1}` })
  }
  const remove = async (item: InventoryItem) => {
    if (!window.confirm(`Usunąć z inwentaryzacji: ${itemName(item)}, ${itemCode(item)}?`)) return
    const failure = await run(() => supabase.rpc('inventory_item_delete', { p_item: item.id }))
    if (failure) setError(failure)
    else setFeedback(null)
  }
  const finish = async () => {
    const warning = summary?.incomplete ? `Uwaga: ${summary.incomplete} pozycji nie ma wyrobu lub liczby sztuk i nie wejdzie do sumy sztuk.\n\n` : ''
    if (!window.confirm(`${warning}Zakończyć inwentaryzację? Sprawdź najpierw, czy na drugim urządzeniu też jest „Wszystko zapisane”.`)) return
    const failure = await run(() => supabase.rpc('inventory_set_closed', { p_session: session.id, p_closed: true }))
    if (failure) setError(failure)
    else onSessionChanged()
  }

  const held = summary?.products.reduce((n, p) => p.status === 'held' ? n + p.pieces : n, 0) ?? 0
  const result = feedback && (
    <div role="status" aria-label="Ostatni skan" className={cn('rounded-2xl border-4 p-5', LOOK[feedback.tone])}>
      <div className="text-3xl font-black">{feedback.title}</div>
      <div className="break-all font-mono text-4xl font-bold text-white">{feedback.code}</div>
      <div className="mt-1 text-base font-semibold">{feedback.text}</div>
      {feedback.item && <StatusBadge status={feedback.item.status} big />}
      {feedback.canAddPackage && feedback.item && (
        <button disabled={busy} onClick={() => void addPackage(feedback.item!)} className="btn-secondary mt-3"><Plus size={16} /> To kolejny karton z tym samym kodem: dolicz</button>
      )}
    </div>
  )

  return (
    <div className="space-y-4">
      <section className="card space-y-3" aria-label="Skanowanie">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-lg font-bold text-white">{session.name}</div>
            <div className="text-sm text-navy-300">Skanuje: <b className="text-white">{person}</b> <button onClick={onChangePerson} className="ml-1 text-brand underline">zmień</button></div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button onClick={() => setCamera(true)} className="btn-secondary"><Camera size={16} /> Skanuj aparatem</button>
            <button onClick={() => setForm({ key: 0, ids: [] })} className="btn-secondary"><Plus size={16} /> Dodaj bez kodu</button>
          </div>
        </div>
        {!focused && <p role="alert" className="rounded-xl border-2 border-red-500 bg-red-500/15 p-3 text-sm text-red-200">Okno MargoLine jest nieaktywne. Dotknij ekranu przed skanowaniem.</p>}
        {queue.closed ? (
          <div role="alert" className="space-y-2 rounded-xl border-2 border-red-500 bg-red-500/15 p-3 text-sm text-red-200">
            <p>{queue.pending} skanów z tego urządzenia nie weszło, bo ich inwentaryzacja jest już zakończona. Otwórz ją ponownie i kliknij „Wyślij”, albo je odrzuć.</p>
            <button onClick={() => void queue.retry()} className="btn-secondary mr-2">Wyślij</button>
            <button onClick={() => { if (window.confirm(`Odrzucić ${queue.pending} niewysłanych skanów?`)) queue.discard() }} className="btn-danger">Odrzuć</button>
          </div>
        ) : queue.error ? (
          <p role="alert" className="rounded-xl border-2 border-amber-400 bg-amber-500/15 p-3 text-sm text-amber-200">
            Czeka na wysłanie: <b>{queue.pending}</b>. Możesz skanować dalej, wyślą się same po powrocie sieci. ({queue.error})
          </p>
        ) : <p className="text-sm text-green-300">{queue.pending ? `Wysyłanie: ${queue.pending}` : 'Wszystko zapisane'}</p>}
        <ScanField paused={formOpen || camera} onScan={handleValue} />
        {result ?? <div className="rounded-2xl border-2 border-dashed border-navy-600 p-6 text-center text-lg text-navy-200">Skanuj etykiety jedna po drugiej: kod kreskowy albo QR. Nie trzeba nic klikać.</div>}
        {ambiguous.map(({ code, options }) => (
          <div key={code} role="group" aria-label={`Wybierz wyrób ${code}`} className="flex flex-wrap items-center gap-2 rounded-xl border-2 border-red-500 p-3">
            <span className="mr-auto font-mono text-xl font-bold text-white">{code}</span>
            {options.map(o => (
              <button key={o.choice} onClick={() => chooseKind(code, o.choice)} className={cn(o.counted ? 'btn-secondary' : 'btn-primary', 'flex-col !gap-0 text-left')}>
                <span>{o.product ?? 'Nieznany wyrób'}{o.quantity ? ` · ${num(o.quantity)} szt.` : ''}</span>
                {(o.order_number || o.counted) && <span className="text-xs opacity-80">{[o.order_number, o.counted && 'już policzony'].filter(Boolean).join(' · ')}</span>}
              </button>
            ))}
            <button onClick={() => setAmbiguous(list => list.filter(a => a.code !== code))} className="btn-secondary">Pomiń</button>
          </div>
        ))}
      </section>

      {error && <p role="alert" className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-300">{error}</p>}

      {missing.length > 0 && (
        <section className="card space-y-2" aria-label="Do uzupełnienia">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-bold text-amber-300">Do uzupełnienia: {summary?.incomplete ?? missing.length}</h2>
            <div className="flex gap-2">
              <button className="btn-secondary" onClick={() => setSelected(new Set(selected.size === missing.length ? [] : missing.map(i => i.id)))}>{selected.size === missing.length ? 'Odznacz' : 'Zaznacz wszystkie'}</button>
              <button className="btn-primary" disabled={selected.size === 0} onClick={() => setForm({ key: 0, ids: [...selected] })}>Uzupełnij zaznaczone ({selected.size})</button>
            </div>
          </div>
          <p className="text-xs text-navy-400">Tych kodów nie ma w systemie. Zaznacz takie same opakowania i podaj wyrób oraz liczbę sztuk.</p>
          <ul className="max-h-72 divide-y divide-navy-800 overflow-y-auto">{missing.map(i => (
            <li key={i.id}><label className="flex items-center gap-3 py-2 text-sm">
              <input type="checkbox" className="h-5 w-5" checked={selected.has(i.id)} onChange={() => setSelected(prev => { const next = new Set(prev); if (!next.delete(i.id)) next.add(i.id); return next })} />
              <span className="break-all font-mono text-white">{itemCode(i)}</span>
              <span className="text-navy-400">{i.product ?? ''} {i.packages > 1 ? `× ${i.packages}` : ''} · {i.person} {time(i.scanned_at)}</span>
            </label></li>
          ))}</ul>
        </section>
      )}

      {summary && (
        <section className="card space-y-3" aria-label="Wynik">
          <div className="flex flex-wrap items-end gap-x-8 gap-y-2">
            <div><div className="text-xs uppercase text-navy-400">Opakowania</div><div className="font-mono text-3xl font-bold text-white">{num(summary.packages)}</div></div>
            <div><div className="text-xs uppercase text-navy-400">Sztuki</div><div className="font-mono text-3xl font-bold text-white">{num(summary.pieces)}</div></div>
            {held > 0 && <div><div className="text-xs uppercase text-red-300">W tym wstrzymane sztuki</div><div className="font-mono text-3xl font-bold text-red-300">{num(held)}</div></div>}
            {summary.people.map(p => <div key={p.person} className="text-sm text-navy-300">{p.person}: <b className="text-white">{num(p.packages)}</b></div>)}
          </div>
          <SummaryTable summary={summary} />
          <div className="flex flex-wrap justify-between gap-2">
            <ExportButtons session={session} summary={summary} onError={setError} />
            <button disabled={busy || queue.pending > 0 || ambiguous.length > 0} onClick={() => void finish()} className="btn-danger">Zakończ inwentaryzację</button>
          </div>
        </section>
      )}

      <section className="card" aria-label="Ostatnie skany">
        <h2 className="mb-2 text-base font-bold text-white">Ostatnie skany obu osób</h2>
        <ul className="divide-y divide-navy-800">{recent.map(i => (
          <li key={i.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
            <span className="font-mono text-navy-400">{time(i.scanned_at)}</span>
            <span className="break-all font-mono font-bold text-white">{itemCode(i)}</span>
            <span className="text-navy-200">{itemName(i)} · {i.quantity == null ? '?' : num(i.quantity)} szt.{i.packages > 1 ? ` × ${i.packages}` : ''}</span>
            <StatusBadge status={i.status} />
            <span className="text-navy-400">{i.person}</span>
            <span className="ml-auto flex gap-3">
              <button className="py-1 text-brand underline" onClick={() => setForm({ key: 0, ids: [i.id], item: i })}>Popraw</button>
              <button className="py-1 text-red-300 underline" onClick={() => void remove(i)}>Usuń</button>
            </span>
          </li>
        ))}</ul>
      </section>

      {form && <ItemForm key={form.key} hints={hints} initial={form.item} withPackages={form.ids.length === 0} onSave={saveForm} onCancel={() => setForm(null)}
        title={form.ids.length === 0 ? 'Dodaj bez kodu' : form.item ? `Popraw ${itemCode(form.item)}` : `Uzupełnij pozycje: ${form.ids.length}`} />}
      {camera && <DrenBarcodeScanner label="inwentaryzacja" continuous onClose={() => setCamera(false)} onDetected={v => handleValue(v, true)}
        hint="Kieruj aparat na kolejne etykiety. Aparat zostaje włączony.">{result}</DrenBarcodeScanner>}
    </div>
  )
}

function ClosedSession({ session, canReopen, onReopened }: { session: InventorySession; canReopen: boolean; onReopened: () => void }) {
  const [summary, setSummary] = useState<InventorySummary | null>(null)
  const [error, setError] = useState('')
  const open = () => { if (!summary) void fetchSummary(session.id).then(setSummary, e => setError(e instanceof Error ? e.message : 'Błąd odczytu.')) }
  const reopen = async () => {
    const { error: failure } = await supabase.rpc('inventory_set_closed', { p_session: session.id, p_closed: false })
    if (failure) setError(failure.message); else onReopened()
  }
  return (
    <details className="rounded-xl border border-navy-700 p-3" onToggle={e => { if (e.currentTarget.open) open() }}>
      <summary className="cursor-pointer text-white">{session.name} <span className="text-xs text-navy-400">zakończona {session.closed_at && dateTime(session.closed_at)}</span></summary>
      {error && <p role="alert" className="mt-2 text-sm text-red-300">{error}</p>}
      {summary && <div className="mt-3 space-y-3">
        <p className="text-sm text-navy-200">Opakowania: <b>{num(summary.packages)}</b> · Sztuki: <b>{num(summary.pieces)}</b>{summary.incomplete > 0 && <span className="text-amber-300"> · nieuzupełnione: {summary.incomplete}</span>}</p>
        <SummaryTable summary={summary} />
        <ExportButtons session={session} summary={summary} onError={setError} />
        {canReopen && <button onClick={() => void reopen()} className="btn-secondary">Otwórz ponownie</button>}
      </div>}
    </details>
  )
}

// Inwentaryzacja magazynu: kilka osób skanuje naraz, a baza pilnuje, żeby pojemnik policzył się tylko raz (migracja 102).
export default function ManagerInventory() {
  const { profile } = useAuthStore()
  const [sessions, setSessions] = useState<InventorySession[] | null>(null)
  const [person, setPerson] = useState('')
  const [draft, setDraft] = useState(() => localStorage.getItem(PERSON_KEY) ?? profile?.full_name ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    const { data, error: failure } = await supabase.from('inventory_sessions').select('*').order('started_at', { ascending: false }).limit(50)
    if (failure) { setError(`Nie udało się wczytać inwentaryzacji: ${failure.message}`); return }
    setError('')
    setSessions((data ?? []) as InventorySession[])
  }, [])
  useEffect(() => { void load() }, [load])

  const current = sessions?.find(s => !s.closed_at)
  const start = async (event: FormEvent) => {
    event.preventDefault()
    const name = draft.trim()
    if (!name) return
    setBusy(true)
    // Także przy dołączaniu: gdy ktoś właśnie zaczął, baza oddaje tę samą otwartą inwentaryzację.
    const { error: failure } = await supabase.rpc('inventory_start', { p_name: '' })
    setBusy(false)
    if (failure) { setError(failure.message); return }
    localStorage.setItem(PERSON_KEY, name)
    setPerson(name)
    await load()
  }

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold text-white">Inwentaryzacja</h1>
        <p className="text-sm text-navy-400">Skanujcie w kilka osób naraz. Każdy pojemnik liczy się tylko raz.</p>
      </div>
      {error && <p role="alert" className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-300">{error}</p>}
      {current && person ? (
        <ScanStation key={current.id} session={current} person={person} onChangePerson={() => setPerson('')} onSessionChanged={load} />
      ) : sessions && (
        <form onSubmit={e => void start(e)} className="card max-w-lg space-y-3">
          <h2 className="text-lg font-bold text-white">{current ? `Trwa: ${current.name}` : 'Nowa inwentaryzacja'}</h2>
          <label className="label">Kto skanuje na tym urządzeniu?
            <input className="input mt-1 normal-case" maxLength={60} value={draft} onChange={e => setDraft(e.target.value)} />
          </label>
          <button disabled={busy || !draft.trim()} className="btn-primary w-full py-4 text-lg">{current ? 'Dołącz i skanuj' : 'Rozpocznij i skanuj'}</button>
        </form>
      )}
      {sessions?.some(s => s.closed_at) && (
        <section className="card space-y-2" aria-label="Zakończone">
          <h2 className="text-base font-bold text-white">Zakończone inwentaryzacje</h2>
          {sessions.filter(s => s.closed_at).map(s => <ClosedSession key={s.id} session={s} canReopen={!current} onReopened={() => void load()} />)}
        </section>
      )}
    </div>
  )
}
