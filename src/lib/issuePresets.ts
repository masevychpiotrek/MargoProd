// Lista wyboru przyczyn w raporcie godzinowym (migracja 093_issue_presets.sql).
// Operator klika przyczynę zamiast pisać opis - kod pozycji trafia do
// hourly_reports.downtime_category / reject_category, a czytelny opis do *_reason.

import { supabase } from '@/lib/supabase'
import type { ReportIssueType } from '@/lib/issueReports'

export type StationMode = 'required' | 'optional' | 'none'

export interface IssuePreset {
  id: string
  machine_id: string | null
  report_type: ReportIssueType
  code: string
  label: string
  icon: string | null
  options: string[]
  station_hints: number[]
  station_mode: StationMode
  needs_note: boolean
  sort_order: number
  is_active: boolean
}

export interface IssueSelection {
  code: string | null
  option: string | null      // objaw („co się stało”)
  station: number | null
  note: string
  minutes: number | null     // ile minut stał (tylko przestój) → hourly_reports.downtime_min
  action: string | null      // co zrobiono → *_action_taken
  resolved: boolean | null   // czy rozwiązane → *_status
}

export const EMPTY_SELECTION: IssueSelection = { code: null, option: null, station: null, note: '', minutes: null, action: null, resolved: null }

// „Co zrobiono?” - wspólne dla wszystkich obszarów (zapis w *_action_taken).
export const DOWNTIME_ACTIONS = ['Usunięcie zacięcia', 'Regulacja', 'Czyszczenie', 'Wymiana części', 'Wymiana materiału', 'Reset automatu', 'Wezwany UR / mechanik', 'Bez działań']
export const REJECT_ACTIONS = ['Regulacja', 'Czyszczenie', 'Kalibracja kamery', 'Wymiana materiału', 'Zgłoszono do jakości', 'Wezwany UR / mechanik', 'Bez działań']
export const MINUTE_CHIPS = [5, 10, 15, 30, 45, 60]
const UR_ACTION = 'Wezwany UR / mechanik'

// Status zgłoszenia (te same kody co ISSUE_STATUSES w issueReports.ts).
export function statusValue(sel: IssueSelection): string | null {
  if (sel.resolved === null) return null
  if (!sel.resolved) return 'wystepuje_nadal'
  return sel.action === UR_ACTION ? 'rozwiazane_ur' : 'rozwiazane_operator'
}

function resolvedFromStatus(status: string | null | undefined): boolean | null {
  if (!status) return null
  if (status.startsWith('rozwiazane')) return true
  if (status === 'wystepuje_nadal') return false
  return null
}

// Kod specjalny: lista stacji w kroku „Gdzie odrzuca?” (nie jest przyczyną).
export const REJECT_STATIONS_CODE = 'stacje_odrzutu'

export const ALL_STATION_NUMBERS = [...Array.from({ length: 57 }, (_, i) => i + 1), 76, 77]

type DefaultRow = [ReportIssueType, string, string, string, string[], number[], StationMode, boolean]

// Kopia listy domyślnej z migracji 093 - używana, gdy tabela jeszcze nie istnieje
// albo nie udało się jej wczytać (deploy migracji i UI nie jest atomowy).
// Przestoje = obszary maszyny wg instrukcji IR/MA/27 i IR/MA/26.
// Odrzut: station_hints przyczyny = stacje kontrolne, przy których jest podpowiadana (puste = zawsze).
const DEFAULT_ROWS: DefaultRow[] = [
  ['downtime', 'filtr_plynu', 'Filtr płynu', '✂️', ['Filtr się zrywa', 'Zabieraki nie trafiają / nie pobierają', 'Noże / wykrojnik lepią się lub tępe', 'Zły zgrzew filtra', 'Kamera 34 odrzuca', 'Wymiana rolki filtra'], [30, 32, 33, 34], 'required', false],
  ['downtime', 'dren', 'Dren', '🧵', ['Dren się zrywa', 'Źle nawinięty / ułożony', 'Gubi końcówkę przy przekładaniu', 'Zła długość (kontrola 6)', 'Wymiana szpuli'], [1, 2, 3, 4, 5, 6], 'required', false],
  ['downtime', 'igla', 'Igła / filtr powietrza / osłonka', '💉', ['Igła zacina się w szynie', 'Zła orientacja igły', 'Filtr powietrza zrywa się / nie montuje', 'Brak / zła zatyczka', 'Osłonka nie zakłada się', 'Igła źle wciśnięta w komorę'], [48, 50, 51, 53, 38, 41, 49, 52, 54, 56, 57], 'required', false],
  ['downtime', 'komora_kroplowa', 'Komora kroplowa (moduł 2)', '🧪', ['Komora zacina się w szynie', 'Zła orientacja komory', 'Łapki nie odkładają / odkładają krzywo', 'Czujnik nie widzi komory', 'Komora spada przy transferze'], [24, 26, 29, 43, 46, 25, 27, 35, 44], 'required', false],
  ['downtime', 'tasma', 'Taśma zabezpieczająca (papier)', '🔥', ['Taśma przykleja się do stempli', 'Taśma się zrywa', 'Niezgrzana / zły zgrzew', 'Wymiana / zakładanie taśmy'], [17, 18, 19], 'required', false],
  ['downtime', 'wyladunek', 'Kamera końcowa / wyładunek / robot', '🤖', ['Robot staje / błąd robota', 'Chwytak nie pobiera zestawów', 'Niewyładowane zestawy w gniazdach', 'Kamera 20 zatrzymuje'], [20, 21, 22, 23], 'required', false],
  ['downtime', 'regulator', 'Regulator / rolka', '⚙️', ['Regulator zacina się w szynie', 'Regulator nie obraca się', 'Pusta misa / podajnik', 'Rolka nie wciśnięta'], [7, 8], 'required', false],
  ['downtime', 'luer', 'Luer (LLM / LLM-cap)', '🧩', ['LLM / cap zacina się w szynie', 'Chwytak nie łączy / gubi', 'Pusta misa / podajnik', 'Kamera 11 zatrzymuje'], [10, 11], 'required', false],
  ['downtime', 'wozki', 'Wózki / transfer / kolizje', '🛒', ['Kolizja wózka', 'Krzywa bramka – wymiana', 'Błędy transferu', 'Bufor stoi'], [76, 77], 'optional', false],
  ['downtime', 'komora_ociekowa', 'Komora ociekowa', '🫙', ['Komora zacina się w szynie', 'Chwytak gubi komorę', 'Kamera 15 zatrzymuje'], [14, 15, 16, 12], 'required', false],
  ['downtime', 'rozpuszczalnik', 'Rozpuszczalnik (klej)', '💧', ['Zapchana dysza', 'Nie dozuje / za mało', 'Przecieka / zlewa się', 'Brak kleju w zbiorniku', 'Wymiana kleju'], [9, 13, 37], 'required', false],
  ['downtime', 'jakosc', 'Jakość', '🔍', ['Czekanie na decyzję jakości', 'Wstrzymanie przez jakość', 'Sortowanie / przegląd wyrobów', 'Wadliwy komponent z dostawy', 'Pomiary / badania', 'Wycofanie pojemników'], [], 'none', false],
  ['downtime', 'planowane', 'Planowane', '🧹', ['Sprzątanie / czyszczenie', 'TPM', 'Przezbrojenie', 'Próby / testy'], [], 'none', false],
  ['downtime', 'organizacja', 'Organizacja', '👥', ['Późny start', 'Wcześniejszy koniec', 'Brak obsady', 'Szkolenie / zebranie', 'Czekanie na UR', 'Brak materiału'], [], 'none', false],
  ['downtime', 'inne', 'Inne', '✏️', [], [], 'optional', true],
  ['reject', REJECT_STATIONS_CODE, 'Stacje kontrolne', '📍', [], [20, 11, 6, 15], 'required', false],
  ['reject', 'tasma', 'Taśma / zgrzew (st. 17–19)', '🔥', ['Przyklejanie do stempli', 'Niezgrzana', 'Zerwana taśma', 'Źle założona taśma'], [20], 'none', false],
  ['reject', 'dren_wozki', 'Dren 180 cm źle ułożony na wózkach', '🛒', [], [20, 11, 15], 'none', false],
  ['reject', 'luer', 'Montaż LLM / LLM-cap (st. 10)', '🧩', ['Brak LLM / cap', 'Źle założony', 'Zacięcia w szynie'], [11], 'none', false],
  ['reject', 'dren', 'Nawijanie / długość drenu (st. 1–5)', '🧵', ['Za krótki / za długi', 'Zerwany dren', 'Przekładanie końcówki'], [6], 'none', false],
  ['reject', 'komora_ociekowa', 'Montaż komory (st. 14)', '🫙', ['Brak komory', 'Źle włożona', 'Uszkodzona komora'], [15], 'none', false],
  ['reject', 'jakosc', 'Wadliwy komponent z dostawy', '🔍', ['Wypływka na kształtce', 'Zdeformowana komora', 'Wadliwy dren'], [], 'none', false],
  ['reject', 'kamera', 'Kamera – kalibracja / fałszywy odrzut', '📷', ['Źle skalibrowana', 'Fałszywy odrzut', 'Brudny iluminator'], [], 'none', false],
  ['reject', 'nieznana', 'Nie wiem / do sprawdzenia', '❔', [], [], 'none', false],
  ['reject', 'inne', 'Inne', '✏️', [], [], 'none', true]
]

// Funkcje stacji wg instrukcji IR/MA/27 (1–23) i IR/MA/26 (moduł 2: 24–57, 76–77) - te same na A3 i A4.
export const STATION_NAMES: Record<number, string> = {
  1: 'nawijanie drenu', 2: 'nawijanie drenu', 3: 'nawijanie drenu', 4: 'nawijanie drenu',
  5: 'przekładanie końcówki drenu', 6: 'kontrola długości drenu', 7: 'montaż regulatora', 8: 'montaż rolki',
  9: 'rozpuszczalnik', 10: 'montaż LLM / cap', 11: 'kamera LLM', 12: 'przekładanie drenu', 13: 'rozpuszczalnik',
  14: 'montaż komory ociekowej', 15: 'kamera komory', 16: 'zawijanie tuby komory',
  17: 'taśma / zgrzew', 18: 'taśma / zgrzew', 19: 'taśma / zgrzew', 20: 'kamera końcowa',
  21: 'wyładunek / robot', 22: 'wyładunek odrzutu', 23: 'kontrola gniazd wózków',
  24: 'podawanie komory kroplowej', 25: 'kamera komory kroplowej', 26: 'transfer na talerz 1',
  27: 'wyładunek odrzuconej komory', 28: 'czyszczenie komory', 29: 'transfer na talerz 2',
  30: 'wykrawanie filtra płynu', 31: 'pusta', 32: 'zgrzew filtra (prawy)', 33: 'zgrzew filtra (lewy)',
  34: 'kamera zgrzewu filtra', 35: 'obrót komory', 36: 'czyszczenie komory', 37: 'rozpuszczalnik',
  38: 'montaż igły', 39: 'pusta', 40: 'pusta', 41: 'kontrola igły', 42: 'pusta', 43: 'transfer na bufor',
  44: 'wyładunek odrzuconej komory', 45: 'kontrola gniazd talerza', 46: 'wyładunek komory do szyny',
  47: 'kontrola gniazd bufora', 48: 'orientacja igły', 49: 'kamera igły', 50: 'filtr powietrza',
  51: 'zatyczka odpowietrznika', 52: 'kontrola zatyczki i filtra', 53: 'osłonka igły', 54: 'kontrola osłonki',
  55: 'pusta', 56: 'transfer igły', 57: 'wyładunek odrzuconej igły', 76: 'bufor komory', 77: 'bufor wyładunkowy'
}

export function stationText(n: number): string {
  return STATION_NAMES[n] ? `${n} · ${STATION_NAMES[n]}` : String(n)
}

export const DEFAULT_PRESETS: IssuePreset[] = DEFAULT_ROWS.map(([report_type, code, label, icon, options, station_hints, station_mode, needs_note], i) => ({
  id: `default-${report_type}-${code}`,
  machine_id: null, report_type, code, label, icon, options, station_hints, station_mode, needs_note,
  sort_order: (i + 1) * 10, is_active: true
}))

// Etykiety kodów do wyświetlania w panelach kierownika (problemCategoryLabel).
export const PRESET_CATEGORY_LABELS: Record<string, string> = Object.fromEntries(
  DEFAULT_PRESETS.filter(p => p.code !== REJECT_STATIONS_CODE).map(p => [p.code, p.label])
)

function normalizeRow(row: IssuePreset): IssuePreset {
  return {
    ...row,
    options: row.options ?? [],
    station_hints: row.station_hints ?? [],
    station_mode: (row.station_mode ?? 'required') as StationMode
  }
}

// Lista dla automatu: jeśli automat ma własne pozycje danego typu - tylko one,
// w przeciwnym razie lista domyślna (machine_id IS NULL).
export function resolvePresets(rows: IssuePreset[], machineId: string | null | undefined, type: ReportIssueType, includeInactive = false): IssuePreset[] {
  const ofType = rows.filter(r => r.report_type === type)
  const own = machineId ? ofType.filter(r => r.machine_id === machineId) : []
  const base = own.length ? own : ofType.filter(r => r.machine_id === null)
  return base
    .filter(r => includeInactive || r.is_active)
    .sort((a, b) => a.sort_order - b.sort_order || a.label.localeCompare(b.label, 'pl'))
}

export async function loadIssuePresets(machineId: string | null | undefined): Promise<{ rows: IssuePreset[]; fallback: boolean }> {
  let query = supabase.from('issue_presets').select('*')
  query = machineId ? query.or(`machine_id.is.null,machine_id.eq.${machineId}`) : query.is('machine_id', null)
  const { data, error } = await query
  if (error || !data || data.length === 0) return { rows: DEFAULT_PRESETS, fallback: true }
  return { rows: (data as IssuePreset[]).map(normalizeRow), fallback: false }
}

export function stationValue(station: number | null): string | null {
  return station ? `st_${station}` : null
}

export function stationFromValue(value: string | null | undefined): number | null {
  const m = value?.match(/^st_(\d+)$/)
  return m ? parseInt(m[1]) : null
}

// Czytelny opis zapisywany w downtime_reason / reject_reason - widoczny w raportach,
// alertach i mailach zmianowych tak samo jak dotychczasowe opisy.
//   przestój: „Filtr płynu – Filtr się zrywa · st. 30 (wykrawanie filtra płynu) · 15 min · Zrobiono: Wymiana części (rozwiązane)”
//   odrzut:   „Odrzut st. 20 (kamera końcowa) · Taśma / zgrzew (st. 17–19) – Niezgrzana”
export function describeSelection(preset: IssuePreset | undefined, sel: IssueSelection, kind: ReportIssueType): string {
  const cause = preset && preset.code !== 'inne' ? (sel.option ? `${preset.label} – ${sel.option}` : preset.label) : ''
  const station = sel.station ? `st. ${sel.station}${STATION_NAMES[sel.station] ? ` (${STATION_NAMES[sel.station]})` : ''}` : ''
  const parts = kind === 'reject'
    ? [station ? `Odrzut ${station}` : '', cause]
    : [cause, station, sel.minutes ? `${sel.minutes} min` : '']
  const status = sel.resolved === null ? '' : sel.resolved ? 'rozwiązane' : 'nadal występuje'
  if (sel.action) parts.push(`Zrobiono: ${sel.action}${status ? ` (${status})` : ''}`)
  else if (status) parts.push(status)
  let text = parts.filter(Boolean).join(' · ')
  const note = sel.note.trim()
  if (note) text = text ? `${text}. ${note}` : note
  return text
}

// Odrzut: przyczyny podpowiadane dla wybranej stacji kontrolnej (puste station_hints = zawsze).
export function causeAppliesToStation(preset: IssuePreset, station: number | null): boolean {
  return !station || preset.station_hints.length === 0 || preset.station_hints.includes(station)
}

export function selectionIsEmpty(sel: IssueSelection): boolean {
  return !sel.code && !sel.station && !sel.note.trim()
}

export interface StoredIssue {
  category?: string | null
  problemName?: string | null
  station?: string | null
  reason?: string | null
  validatedBy?: string | null
  minutes?: number | null
  action?: string | null
  status?: string | null
}

export function storedIssue(report: Record<string, unknown>, kind: ReportIssueType): StoredIssue {
  const g = (k: string) => report[`${kind}_${k}`] as string | null | undefined
  return {
    category: g('category'), problemName: g('problem_name'), station: g('station'), reason: g('reason'),
    validatedBy: g('validated_by'), action: g('action_taken'), status: g('status'),
    minutes: kind === 'downtime' ? (report.downtime_min as number | null | undefined) : null
  }
}

// Odtworzenie wyboru z zapisanego raportu (edycja ostatniego wpisu, „jak w poprzedniej godzinie”).
// Starsze wpisy (opis pisany ręcznie) wracają jako „Inne” z opisem w notatce.
export function selectionFromReport(presets: IssuePreset[], kind: ReportIssueType, r: StoredIssue): IssueSelection {
  const preset = presets.find(p => p.code === r.category && p.code !== REJECT_STATIONS_CODE)
  const st = stationFromValue(r.station)
  if (r.validatedBy === 'preset') {
    const option = preset && r.problemName && preset.options.includes(r.problemName) ? r.problemName : null
    const base: IssueSelection = {
      code: preset?.code ?? null, option, station: st, note: '',
      minutes: r.minutes && r.minutes > 0 ? r.minutes : null,
      action: r.action ?? null, resolved: resolvedFromStatus(r.status)
    }
    const generated = describeSelection(preset, base, kind)
    const reason = r.reason ?? ''
    const rest = reason.startsWith(generated) ? reason.slice(generated.length).replace(/^\.\s*/, '') : ''
    return { ...base, note: rest }
  }
  if (!r.reason?.trim()) return { ...EMPTY_SELECTION }
  const inne = presets.find(p => p.code === 'inne')
  return { ...EMPTY_SELECTION, code: inne?.code ?? null, station: st, note: r.reason.trim() }
}

export interface SelectionCheck { ok: boolean; message: string | null }

export function checkSelection(preset: IssuePreset | undefined, sel: IssueSelection, kind: ReportIssueType, label: string, requireMinutes = false, maxMinutes = 60): SelectionCheck {
  if (kind === 'reject') {
    if (!sel.station) return { ok: false, message: `${label}: wskaż stację, na której odrzuca` }
  } else if (!preset) {
    return { ok: false, message: `${label}: wybierz przyczynę` }
  }
  if (preset?.station_mode === 'required' && kind === 'downtime' && !sel.station) return { ok: false, message: `${label}: wybierz stację` }
  if (preset?.needs_note && !sel.note.trim()) return { ok: false, message: `${label}: dopisz krótko, co się stało` }
  if (kind === 'downtime' && requireMinutes && !sel.minutes) return { ok: false, message: `${label}: zaznacz, ile minut trwał postój` }
  if (kind === 'downtime' && sel.minutes !== null && (sel.minutes < 1 || sel.minutes > maxMinutes)) {
    return { ok: false, message: `${label}: czas postoju musi być od 1 do ${maxMinutes} min` }
  }
  return { ok: true, message: null }
}
