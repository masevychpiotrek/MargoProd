import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { loadQueue, saveQueue, type InventoryScanResult, type QueuedScan } from '@/lib/inventory'

const RETRY_MS = 3000
const TIMEOUT_MS = 15_000

/**
 * Kolejka skanów: zapisana na urządzeniu, wysyłana po kolei. Skan znika z niej dopiero po odpowiedzi bazy, więc
 * brak Wi-Fi między regałami ani odświeżenie strony niczego nie gubi.
 */
export function useInventoryQueue(onResult: (scan: QueuedScan, result: Exclude<InventoryScanResult, { result: 'closed' }>) => void) {
  const queue = useRef<QueuedScan[]>(loadQueue(localStorage))
  const [pending, setPending] = useState(queue.current.length)
  const [error, setError] = useState('')
  /** Inwentaryzacja zakończona, a na tym urządzeniu zostały niewysłane skany. */
  const [closed, setClosed] = useState(false)
  const sending = useRef(false)
  const alive = useRef(true)
  const timer = useRef<number>()
  const callback = useRef(onResult)
  callback.current = onResult

  const store = useCallback(() => { saveQueue(localStorage, queue.current); setPending(queue.current.length) }, [])

  const flush = useCallback(async () => {
    if (sending.current) return
    sending.current = true
    window.clearTimeout(timer.current)
    try {
      while (alive.current && queue.current.length > 0) {
        const scan = queue.current[0]
        const { data, error: failure } = await supabase.rpc('inventory_scan', {
          p_session: scan.session, p_scan: scan.id, p_code: scan.code, p_kind: scan.kind, p_order: scan.order, p_person: scan.person
        }).abortSignal(AbortSignal.timeout(TIMEOUT_MS))
        if (failure || !data) throw new Error(failure?.message || 'brak odpowiedzi')
        const result = data as InventoryScanResult
        if (result.result === 'closed') { setClosed(true); setError(''); return }
        queue.current = queue.current.filter(s => s.id !== scan.id)
        store()
        setError(''); setClosed(false)
        callback.current(scan, result)
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'brak połączenia')
      if (alive.current) timer.current = window.setTimeout(() => { void flush() }, RETRY_MS)
    } finally {
      sending.current = false
    }
  }, [store])

  useEffect(() => {
    alive.current = true
    void flush()
    const online = () => { void flush() }
    window.addEventListener('online', online)
    return () => { alive.current = false; window.clearTimeout(timer.current); window.removeEventListener('online', online) }
  }, [flush])

  const push = useCallback((scan: QueuedScan) => { queue.current = [...queue.current, scan]; store(); void flush() }, [flush, store])
  const discard = useCallback(() => { queue.current = []; store(); setClosed(false); setError('') }, [store])
  return { pending, error, closed, push, discard, retry: flush }
}
