// Skanowanie półfabrykatów z etykietą miejsca (poka-yoke), migracja 099.
// Etykieta miejsca: Code128 PY-<kod automatu>-<NN>, NN = sort_order pozycji zlecenia (01-20), np. PY-A3-01.
// Operator skanuje etykietę miejsca, potem etykietę półfabrykatu; zapis robi production_job_scan_apply().
import { DREN_COMPONENTS, STANDARD_COMPONENTS, isManualEntryComponent, isPlausibleBatchNumber } from '@/lib/productionJobs'

/** Ile czasu po skanie miejsca czekamy na skan serii; potem trzeba zeskanować miejsce ponownie. */
export const SLOT_ARM_TIMEOUT_MS = 60_000

export interface ScanSlot {
  slot: number
  label: string
  isDren: boolean
  /** Na razie wpisywany ręcznie (MANUAL_ENTRY_COMPONENT_KEYS) - bez etykiety miejsca w domyślnym wydruku. */
  manual: boolean
}

/** Wszystkie miejsca w kolejności etykiet (zgodne z sort_order w production_job_components). */
export const SCAN_SLOTS: ScanSlot[] = [
  ...STANDARD_COMPONENTS.map(c => ({ slot: c.sort_order, label: c.label, isDren: false, manual: isManualEntryComponent(c.key) })),
  ...DREN_COMPONENTS.map(c => ({ slot: c.sort_order, label: c.label, isDren: true, manual: isManualEntryComponent(c.key) }))
].sort((a, b) => a.slot - b.slot)

/** Miejsca skanowane (z etykietą miejsca) - domyślny wydruk etykiet. */
export const SCANNED_SLOTS: ScanSlot[] = SCAN_SLOTS.filter(s => !s.manual)

export function scanSlot(slot: number | null | undefined): ScanSlot | undefined {
  return slot == null ? undefined : SCAN_SLOTS.find(s => s.slot === slot)
}

/** Nazwa miejsca do wyświetlenia, z dopiskiem „Dren” dla stacji drenu. */
export function scanSlotName(slot: number | null | undefined): string {
  const s = scanSlot(slot)
  if (!s) return slot == null ? '—' : `Miejsce ${slot}`
  return s.isDren ? `Dren · ${s.label}` : s.label
}

export function slotCode(machineCode: string, slot: number): string {
  return `PY-${machineCode.trim().toUpperCase()}-${String(slot).padStart(2, '0')}`
}

/**
 * Treść kodu kreskowego na etykiecie: bez myślników (PYA301), żeby kod był krótszy, a kreski grubsze - aparat tabletu
 * czyta go wtedy z większej odległości. Pod kodem drukowany jest czytelny zapis PY-A3-01.
 */
export function slotBarcodeValue(machineCode: string, slot: number): string {
  return `PY${machineCode.trim().toUpperCase()}${String(slot).padStart(2, '0')}`
}

const SLOT_CODE_DASHED = /^PY-([A-Z0-9]{1,8})-(\d{2})$/i
// Zapis bez myślników: kod automatu zaczyna się od litery (A3, A4), dwie ostatnie cyfry to miejsce.
const SLOT_CODE_COMPACT = /^PY([A-Z][A-Z0-9]{0,7})(\d{2})$/i

export function looksLikeSlotCode(value: string): boolean {
  const v = value.trim()
  return /^PY-/i.test(v) || parseSlotCode(v) !== null
}

/** Rozpoznaje kod etykiety miejsca (PY-A3-01 albo PYA301); null = to nie jest poprawny kod miejsca. */
export function parseSlotCode(value: string): { machineCode: string; slot: number; code: string } | null {
  const v = value.trim()
  const match = SLOT_CODE_DASHED.exec(v) ?? SLOT_CODE_COMPACT.exec(v)
  if (!match) return null
  const slot = Number(match[2])
  if (!scanSlot(slot)) return null
  const machineCode = match[1].toUpperCase()
  return { machineCode, slot, code: slotCode(machineCode, slot) }
}

// ─── Przebieg „miejsce → seria” ─────────────────────────────────────────────

export interface ArmedSlot {
  slot: number
  code: string
  at: number
}

export type ScanAction =
  /** Zeskanowano etykietę miejsca - czekamy na serię. */
  | { type: 'armed'; slot: number; code: string }
  /** Seria do zapisu; slot = null - seria bez miejsca (baza zapisze ją jako błąd do przejrzenia). */
  | { type: 'apply'; slot: number | null; code: string | null; batch: string }
  /** Błąd wykryty w aplikacji - zapisywany w bazie jako błędny skan, dane zlecenia bez zmian. */
  | { type: 'error'; slot: number | null; code: string | null; batch: string | null; message: string }

/**
 * Jeden krok skanowania. Każdy błąd kasuje wybrane miejsce: po pomyłce operator musi zacząć od etykiety miejsca.
 * Wybrane miejsce wygasa po SLOT_ARM_TIMEOUT_MS.
 */
export function reduceScan(
  armed: ArmedSlot | null, rawValue: string, now: number, machineCode: string
): { armed: ArmedSlot | null; action: ScanAction } {
  const value = rawValue.trim()
  const active = armed && now - armed.at <= SLOT_ARM_TIMEOUT_MS ? armed : null

  if (looksLikeSlotCode(value)) {
    const parsed = parseSlotCode(value)
    if (!parsed) {
      return { armed: null, action: { type: 'error', slot: null, code: value.slice(0, 32), batch: null, message: `Nieznany kod miejsca „${value.slice(0, 32)}” — nie zapisano.` } }
    }
    if (parsed.machineCode !== machineCode.trim().toUpperCase()) {
      return { armed: null, action: { type: 'error', slot: null, code: parsed.code, batch: null, message: `Etykieta miejsca automatu ${parsed.machineCode}, a to jest automat ${machineCode.trim().toUpperCase()} — nie zapisano.` } }
    }
    return { armed: { slot: parsed.slot, code: parsed.code, at: now }, action: { type: 'armed', slot: parsed.slot, code: parsed.code } }
  }

  if (!isPlausibleBatchNumber(value) || /[\x00-\x1f]/.test(value)) {
    return { armed: null, action: { type: 'error', slot: active?.slot ?? null, code: active?.code ?? null, batch: value.slice(0, 64) || null, message: `„${value.slice(0, 64)}” to nie jest numer serii półfabrykatu — nie zapisano.` } }
  }
  return { armed: null, action: { type: 'apply', slot: active?.slot ?? null, code: active?.code ?? null, batch: value } }
}

// ─── Czytnik jako klawiatura ────────────────────────────────────────────────

/** Maksymalny odstęp między znakami skanera (człowiek pisze wolniej). */
export const SCAN_MAX_KEY_GAP_MS = 60
export const SCAN_MIN_LENGTH = 3

/**
 * Rozpoznaje kod wpisany przez czytnik działający jak klawiatura: seria znaków w krótkich odstępach zakończona
 * Enterem (albo Tabem). Wolne pisanie z klawiatury nigdy nie zostanie uznane za skan.
 */
export class ScanBurstDetector {
  private buffer = ''
  private last = -Infinity

  /** Zwraca zeskanowany kod po Enterze/Tabie kończącym szybką serię, w pozostałych przypadkach null. */
  key(key: string, time: number): string | null {
    const gap = time - this.last
    this.last = time
    if (key === 'Enter' || key === 'Tab') {
      const value = gap <= SCAN_MAX_KEY_GAP_MS * 4 ? this.buffer : ''
      this.buffer = ''
      return value.length >= SCAN_MIN_LENGTH ? value : null
    }
    if (key.length !== 1) { // Shift, Alt itp. - czytnik wysyła je przy wielkich literach
      if (gap > SCAN_MAX_KEY_GAP_MS) this.buffer = ''
      return null
    }
    this.buffer = gap <= SCAN_MAX_KEY_GAP_MS ? this.buffer + key : key
    return null
  }

  /** Czy trwa szybka seria znaków (wtedy klawisz należy do skanu, a nie do strony). */
  inBurst(time: number): boolean {
    return this.buffer.length > 0 && time - this.last <= SCAN_MAX_KEY_GAP_MS * 4
  }

  reset() {
    this.buffer = ''
    this.last = -Infinity
  }
}

/** Element, w którym operator pisze ręcznie - tam czytnik nie jest przechwytywany. */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false
  const el = target as { tagName?: string; isContentEditable?: boolean; type?: string }
  if (el.isContentEditable) return true
  const tag = (el.tagName ?? '').toUpperCase()
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (tag !== 'INPUT') return false
  return !['button', 'checkbox', 'radio', 'submit', 'reset', 'file', 'range', 'color', 'image'].includes((el.type ?? 'text').toLowerCase())
}

// ─── Opis wyniku ────────────────────────────────────────────────────────────

export type ScanResult = 'saved' | 'exchanged' | 'unchanged' | 'error'

export function scanResultText(result: ScanResult, previous?: string | null): string {
  switch (result) {
    case 'saved': return 'zapisano'
    case 'exchanged': return `wymiana z ${previous ?? '—'}`
    case 'unchanged': return 'bez zmian (ta sama seria)'
    default: return 'nie zapisano'
  }
}
