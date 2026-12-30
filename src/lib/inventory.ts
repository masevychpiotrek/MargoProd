// Inwentaryzacja magazynu skanerem (migracja 102). Czyste funkcje - bez bazy, testowane w tests/inventory.test.mjs.
import { looksLikeSlotCode } from '@/lib/semiProductScan'

export type InventoryKind = 'kit' | 'chamber'
/** Wybór osoby, gdy jeden numer mają różne pojemniki: 'kit', 'chamber' albo 'label:<id>' (etykieta z importu). */
export interface InventoryOption { choice: string; product: string | null; quantity: number | null; order_number: string | null; counted: boolean }
/** Status jakościowy (migracja 104). Bez niej baza go nie podaje, a wstrzymanych jeszcze nie ma. */
export type InventoryStatus = 'released' | 'held'
export const statusLabel = (status?: InventoryStatus) => status === 'held' ? 'Wstrzymany' : 'Zwolniony'
export interface InventorySession { id: string; name: string; started_at: string; closed_at: string | null }
export interface InventoryItem {
  id: string; session_id: string; kind: InventoryKind | 'other' | 'manual'; code: string | null; product: string | null
  quantity: number | null; packages: number; order_number: string | null; scanned_at: string; person: string
  status?: InventoryStatus
}
export interface InventorySummary {
  packages: number; pieces: number; incomplete: number
  products: { product: string; status?: InventoryStatus; packages: number; pieces: number }[]
  people: { person: string; packages: number }[]
}
export type InventoryScanResult =
  | { result: 'added' | 'duplicate' | 'completed'; item: InventoryItem }
  | { result: 'ambiguous'; code: string; options?: InventoryOption[] }
  | { result: 'closed' }

export type ParsedScan = { ok: true; code: string; kind: InventoryKind | null; order: string | null } | { ok: false; message: string }

/** Długi numer pojemnika ze zlecenia, np. Z/24/03/25/96/11/02 albo Z/11/08/25/D/4/2: zawsze siedem członów. */
const ORDER_CONTAINER = /^Z(\/[A-Z0-9]+){6}$/i

/** Kod z etykiety: QR komory, QR wyrobu, kod kreskowy serii albo dowolny inny kod. */
export function parseInventoryScan(raw: string): ParsedScan {
  const text = raw.trim()
  const chamber = /SER\.KOMORY:([^;]+)/i.exec(text)
  if (chamber) return { ok: true, code: chamber[1].trim().toUpperCase(), kind: 'chamber', order: null }
  const order = /ZLEC:([^;]+)/i.exec(text)?.[1].trim() || null
  const series = /(?:^|;)SERIA:([^;]+)/i.exec(text)?.[1].trim()
  if (order || series) {
    // Etykieta bez nadanej serii: wszystkie takie mają ten sam kod, więc nie da się ich policzyć skanem.
    if (!series || series === '-') return { ok: false, message: 'Etykieta nie ma numeru serii. Dodaj ten pojemnik przez „Dodaj bez kodu”.' }
    return { ok: true, code: series.toUpperCase(), kind: 'kit', order }
  }
  // Czytnik z inną klawiaturą potrafi zamienić „:” na inny znak; sama seria jest wtedy nadal czytelna.
  const loose = /(SER.?KOMORY|SERIA)[^A-Z0-9]{1,2}((?:[A-Z]-)?\d{5,7})(?![A-Z0-9])/i.exec(text)
  if (loose) return { ok: true, code: loose[2].toUpperCase(), kind: /KOMORY/i.test(loose[1]) ? 'chamber' : 'kit', order: null }
  // Urwany początek kodu QR: bez serii nie wiadomo, co to za pojemnik, a policzony jako „inny kod” zawyżyłby stan.
  if (/^ZLEC|^KOMORA IS PRO/i.test(text) || (text.includes(';') && text.includes(':'))) {
    return { ok: false, message: 'Kod QR odczytany niecały, bez numeru serii. Zeskanuj ponownie.' }
  }
  // Kawałek długiego numeru policzony jako „inny kod” byłby dodatkowym, nieistniejącym pojemnikiem.
  if (text.startsWith('/') || (/^Z\//i.test(text) && !ORDER_CONTAINER.test(text))) {
    return { ok: false, message: 'Kod odczytany niecały. Zeskanuj ponownie.' }
  }
  if (looksLikeSlotCode(text)) return { ok: false, message: 'To etykieta miejsca przy automacie, a nie pojemnika.' }
  if (text.length < 3 || text.length > 200 || /[\x00-\x1f]/.test(text)) return { ok: false, message: 'Nieczytelny kod. Zeskanuj ponownie.' }
  return { ok: true, code: text.toUpperCase(), kind: null, order: null }
}

/**
 * Po ilu ms ciszy uznać wpis za cały skan, gdy czytnik nie wysyła Entera. null = to wygląda na ręczne pisanie,
 * czekamy na Enter albo „Dodaj”. Kod QR i długi numer ze zlecenia bywają wysyłane z przerwami, więc dostają więcej czasu.
 */
export function scanIdleDelay(value: string, elapsedMs: number): number | null {
  const text = value.trim()
  if (/^(ZLEC|KOMORA IS)/i.test(text)) return /(SERIA|KOMORY):[^;]+;/i.test(text) ? 900 : 3000
  if (/^Z\//i.test(text)) return ORDER_CONTAINER.test(text) ? 900 : 3000
  return text.length >= 5 && elapsedMs / text.length <= 80 ? 300 : null
}

/** Skan czekający na wysłanie. `id` nadaje urządzenie, więc ponowna wysyłka po zerwaniu sieci nie liczy się drugi raz. */
export interface QueuedScan { id: string; session: string; code: string; kind: string | null; order: string | null; person: string }

const QUEUE_KEY = 'margoline.inventoryQueue'
type Store = Pick<Storage, 'getItem' | 'setItem'>

export function loadQueue(store: Store): QueuedScan[] {
  try {
    const value: unknown = JSON.parse(store.getItem(QUEUE_KEY) ?? '[]')
    return Array.isArray(value) ? value as QueuedScan[] : []
  } catch { return [] }
}
export function saveQueue(store: Store, queue: QueuedScan[]) {
  try { store.setItem(QUEUE_KEY, JSON.stringify(queue)) } catch { /* pełna pamięć: kolejka działa dalej w oknie */ }
}

/** crypto.randomUUID działa tylko w HTTPS / localhost; getRandomValues wszędzie. */
export function newId(): string {
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const h = Array.from(b, x => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}
