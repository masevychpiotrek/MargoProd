import { useCallback, useEffect, useRef, useState } from 'react'
import { Keyboard } from 'lucide-react'
import { scanIdleDelay } from '@/lib/inventory'
import { isEditableTarget } from '@/lib/semiProductScan'

/**
 * Pole, do którego pisze czytnik. Prawdziwe pole (a nie sam nasłuch klawiszy) przyjmuje każdy czytnik: wolny, bez Entera
 * na końcu, a także wbudowany w terminal z Androidem. `paused` = otwarte okno edycji albo aparat.
 */
export default function ScanField({ paused, onScan }: { paused: boolean; onScan: (value: string) => void }) {
  const ref = useRef<HTMLInputElement>(null)
  const started = useRef(0)
  const timer = useRef<number>()
  const [keyboard, setKeyboard] = useState(false)
  const callback = useRef(onScan)
  callback.current = onScan

  const submit = useCallback(() => {
    window.clearTimeout(timer.current)
    const value = ref.current?.value.trim() ?? ''
    if (ref.current) ref.current.value = ''
    if (value) callback.current(value)
  }, [])

  const onInput = () => {
    window.clearTimeout(timer.current)
    const value = ref.current!.value
    const now = performance.now()
    if (value.length <= 1) started.current = now
    const delay = scanIdleDelay(value, now - started.current)
    if (delay !== null) timer.current = window.setTimeout(submit, delay)
  }

  useEffect(() => {
    if (paused) return
    ref.current?.focus({ preventScroll: true })
    // Fokus jest na przycisku albo nigdzie: pierwszy znak skanu przenosi go do pola, zanim znak zostanie wpisany.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.length !== 1 || event.key === ' ' || event.ctrlKey || event.metaKey || isEditableTarget(event.target)) return
      ref.current?.focus({ preventScroll: true })
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [paused])
  useEffect(() => () => window.clearTimeout(timer.current), [])

  return (
    <form className="flex gap-2" onSubmit={e => { e.preventDefault(); submit(); ref.current?.focus({ preventScroll: true }) }}>
      <input ref={ref} aria-label="Pole skanera" className="input min-w-0 flex-1 font-mono" placeholder="Skanuj kod kreskowy albo QR"
        inputMode={keyboard ? 'text' : 'none'} autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
        onInput={onInput} onKeyDown={e => { if (e.key === 'Tab' && ref.current?.value) { e.preventDefault(); submit() } }} />
      <button type="button" aria-label="Wpisz ręcznie" aria-pressed={keyboard} className="btn-secondary"
        onClick={() => { setKeyboard(k => !k); ref.current?.blur(); window.setTimeout(() => ref.current?.focus(), 50) }}><Keyboard size={18} /></button>
      <button className="btn-secondary">Dodaj</button>
    </form>
  )
}
