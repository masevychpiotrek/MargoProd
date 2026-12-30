// Inwentaryzacja magazynu skanerem (migracja 102). Czyste funkcje - bez bazy, testowane w tests/inventory.test.mjs.
import { looksLikeSlotCode } from '@/lib/semiProductScan'

export type InventoryKind = 'kit' | 'chamber'
export interface InventorySession { id: string; name: string; started_at: string; closed_at: string | null }
export interface InventoryItem {
  id: string; session_id: string; kind: InventoryKind | 'other' | 'manual'; code: string | null; product: string | null
  quantity: number | null; packages: number; order_number: string | null; scanned_at: string; person: string
}
export interface InventorySummary {
  packages: number; pieces: number; incomplete: number
  products: { product: string; packages: number; pieces: number }[]
  people: { person: string; packages: number }[]
}
export type InventoryScanResult =
  | { result: 'added' | 'duplicate' | 'completed'; item: InventoryItem }
  | { result: 'ambiguous'; code: string }
  | { result: 'closed' }

export type ParsedScan = { ok: true; code: string; kind: InventoryKind | null; order: string | null } | { ok: false; message: string }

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
  if (looksLikeSlotCode(text)) return { ok: false, message: 'To etykieta miejsca przy automacie, a nie pojemnika.' }
  if (text.length < 3 || text.length > 200 || /[\x00-\x1f]/.test(text)) return { ok: false, message: 'Nieczytelny kod. Zeskanuj ponownie.' }
  return { ok: true, code: text.toUpperCase(), kind: null, order: null }
}

/** Skan czekający na wysłanie. `id` nadaje urządzenie, więc ponowna wysyłka po zerwaniu sieci nie liczy się drugi raz. */
export interface QueuedScan { id: string; session: string; code: string; kind: InventoryKind | null; order: string | null; person: string }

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
