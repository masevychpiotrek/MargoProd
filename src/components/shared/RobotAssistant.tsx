import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { useShiftStore } from '@/stores/shiftStore'
import { useAuthStore } from '@/stores/authStore'
import { cn } from '@/lib/utils'
import { SantaHat, isChristmasSeason } from './ChristmasTheme'

interface ChatMessage {
  from: 'bot' | 'user'
  text: string
}

interface ValidationEvent {
  message: string
  selector?: string
}

function getHomePosition() {
  const compact = window.innerWidth < 768 || window.matchMedia('(pointer: coarse)').matches
  return compact
    ? { x: Math.max(12, window.innerWidth - 92), y: Math.max(88, window.innerHeight - 112) }
    : { x: Math.max(340, window.innerWidth - 130), y: Math.max(120, window.innerHeight - 150) }
}

function getPageHint(pathname: string, hasShift: boolean) {
  if (pathname.includes('/operator/report')) {
    return 'Kontroluje raport. Wpisuj liczniki narastajaco i trzymaj kolejnosc blokow godzinowych.'
  }
  if (pathname.includes('/operator/shift')) {
    return hasShift
      ? 'Zmiana jest aktywna. Przed zakonczeniem sprawdz, czy wszystkie otwarte bloki maja raport.'
      : 'Wybierz maszyne i zmiane. Ta sama zmiana na tej samej maszynie moze wystartowac tylko raz.'
  }
  if (pathname.includes('/manager')) return 'Widok kierownika. Kontroluj W EPQ, odrzut, alarmy, wydajnosc i braki raportow.'
  if (pathname.includes('/admin')) return 'Strefa administracyjna. Zmiany tutaj wplywaja na prace calego systemu.'
  return hasShift
    ? 'Aktywna zmiana. Raporty wpisuj po kolei.'
    : 'Brak aktywnej zmiany. Zacznij od wyboru maszyny i zmiany.'
}

function answerFor(text: string, hasShift: boolean) {
  const q = text.toLowerCase()
  const has = (...words: string[]) => words.some(w => q.includes(w))

  if (has('raport', 'wynik')) return 'Raport dotyczy konkretnego bloku godziny. Liczniki wpisujesz jako stan calkowity, a system liczy przyrost.'
  if (has('czas', 'godzin', 'minut', '01:00', '60')) return 'W zwyklym raporcie suma czasu pracy, gotowosci i alarmu powinna dac 01:00.'
  if (has('licznik', 'narast', 'mniejsz')) return 'Licznik nie moze byc mniejszy od poprzedniego stanu. To oznaczaloby ujemny przyrost.'
  if (has('koniec', 'zakoncz', 'podsum')) return 'Na koncu zmiany wpisujesz rozliczenie calej zmiany: produkcje, odrzut, czasy i uwagi.'
  if (has('epq', 'wydajn', 'norm')) return 'W EPQ liczymy z dobrych sztuk wzgledem normy czasu rozliczanego. Wydajnosc maszyny liczymy z dobrych i odrzutu.'
  if (has('alarm', 'awaria', 'postoj')) return 'Czas zatrzymania wpisz jako alarm albo postoj. Jesli ma znaczenie, dodaj opis zdarzenia.'
  if (has('zmian', 'start')) return hasShift
    ? 'Masz juz aktywna zmiane. Najpierw ja zakoncz albo kontynuuj raportowanie.'
    : 'Zmiane uruchamiasz dla konkretnej maszyny, daty i typu zmiany.'
  return 'Podaj ekran, komunikat albo pole, ktore budzi watpliwosci. Wtedy wskaze konkretna decyzje.'
}

export default function RobotAssistant() {
  const location = useLocation()
  const { activeShift, activeMachine } = useShiftStore()
  const { profile } = useAuthStore()
  const operatorHasShift = profile?.role === 'operator' && !!activeShift
  const [open, setOpen] = useState(false)
  const [input, setInput] = useState('')
  const [pos, setPos] = useState(getHomePosition)
  const [notice, setNotice] = useState('Gotowy do kontroli.')
  const [focused, setFocused] = useState(false)
  const timerRef = useRef<number | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([
    { from: 'bot', text: 'Jestem kontrolerem raportu. Przy bledzie wskaze konkretne miejsce do poprawy.' }
  ])

  const pageHint = useMemo(
    () => getPageHint(location.pathname, operatorHasShift),
    [location.pathname, operatorHasShift]
  )

  useEffect(() => {
    const resetHome = () => {
      if (!focused && !open) setPos(getHomePosition())
    }
    window.addEventListener('resize', resetHome)
    return () => window.removeEventListener('resize', resetHome)
  }, [focused, open])

  useEffect(() => {
    const onValidation = (event: Event) => {
      const detail = (event as CustomEvent<ValidationEvent>).detail
      const message = detail?.message || 'Sprawdz oznaczone pole.'
      const target = detail?.selector ? document.querySelector(detail.selector) : null

      setNotice(message)
      setFocused(true)
      setOpen(false)

      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' })
        const rect = target.getBoundingClientRect()
        const x = Math.min(window.innerWidth - 104, Math.max(12, rect.right + 12))
        const y = Math.min(window.innerHeight - 112, Math.max(84, rect.top + rect.height / 2 - 42))
        setPos({ x, y })
      } else {
        setPos(getHomePosition())
      }

      if (timerRef.current) window.clearTimeout(timerRef.current)
      timerRef.current = window.setTimeout(() => {
        setFocused(false)
        setNotice('Gotowy do kontroli.')
        setPos(getHomePosition())
      }, 8000)
    }

    window.addEventListener('margoprod:validation-error', onValidation)
    return () => {
      window.removeEventListener('margoprod:validation-error', onValidation)
      if (timerRef.current) window.clearTimeout(timerRef.current)
    }
  }, [])

  const send = (text: string) => {
    const clean = text.trim()
    if (!clean) return
    setMessages(prev => [
      ...prev,
      { from: 'user', text: clean },
      { from: 'bot', text: answerFor(clean, operatorHasShift) }
    ])
    setInput('')
  }

  const quickActions = [
    { label: 'Raport', text: 'Jak wpisac raport?' },
    { label: 'Czasy', text: 'Jak wpisac czasy?' },
    { label: 'Koniec', text: 'Co wpisac na koniec zmiany?' },
    { label: 'W EPQ', text: 'Jak liczymy W EPQ?' }
  ]

  const panelWidth = Math.min(380, window.innerWidth - 24)
  const panelHeight = Math.min(520, window.innerHeight - 96)
  const panelLeft = window.innerWidth < 768 ? 12 : Math.min(Math.max(16, pos.x - 300), window.innerWidth - panelWidth - 16)
  const panelTop = window.innerWidth < 768 ? Math.max(12, window.innerHeight - panelHeight - 88) : Math.min(Math.max(16, pos.y - 24), window.innerHeight - panelHeight - 16)

  return (
    <div
      className="fixed z-50 flex flex-col items-end gap-2 transition-[left,top] duration-300 ease-out"
      style={{ left: pos.x, top: pos.y }}
    >
      {open && (
        <div
          className="fixed flex flex-col overflow-hidden rounded-2xl border border-brand/30 bg-navy-800 shadow-2xl shadow-black/40"
          style={{ left: panelLeft, top: panelTop, width: panelWidth, maxHeight: panelHeight }}
        >
          <div className="shrink-0 border-b border-navy-700 bg-navy-900/70 p-4">
            <div className="flex items-center gap-3">
              <RobotIcon active={focused} small />
              <div className="min-w-0">
                <div className="text-sm font-bold text-white">Kontroler raportu</div>
                <div className="truncate text-xs text-navy-400">
                  {operatorHasShift ? `${activeMachine?.name} - zmiana ${activeShift?.shift_type}` : profile?.role ?? 'asystent'}
                </div>
              </div>
              <button onClick={() => setOpen(false)} className="ml-auto rounded-lg px-2 py-1 text-navy-400 hover:bg-navy-700 hover:text-white">
                x
              </button>
            </div>
            <div className="mt-3 rounded-xl border border-brand/20 bg-brand/10 p-3 text-sm text-amber-100">{pageHint}</div>
          </div>

          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-4">
            {messages.slice(-6).map((m, i) => (
              <div key={i} className={cn('rounded-xl px-3 py-2 text-sm', m.from === 'bot' ? 'bg-navy-900 text-navy-100' : 'ml-8 bg-brand text-navy-950 font-semibold')}>
                {m.text}
              </div>
            ))}
          </div>

          <div className="shrink-0 border-t border-navy-700 p-3">
            <div className="mb-3 flex flex-wrap gap-2">
              {quickActions.map(a => (
                <button key={a.label} onClick={() => send(a.text)} className="rounded-lg border border-navy-600 bg-navy-900 px-3 py-1.5 text-xs font-bold text-navy-200 hover:border-brand hover:text-brand">
                  {a.label}
                </button>
              ))}
            </div>
            <form onSubmit={e => { e.preventDefault(); send(input) }} className="flex gap-2">
              <input value={input} onChange={e => setInput(e.target.value)} placeholder="Zapytaj kontrolera..." className="input py-2" />
              <button className="btn-primary px-3 py-2" type="submit">OK</button>
            </form>
          </div>
        </div>
      )}

      {!open && (
        <div className={cn(
          'max-w-64 rounded-2xl border px-3 py-2 text-xs font-semibold shadow-lg transition-opacity',
          focused ? 'border-red-400/60 bg-red-950/95 text-red-100' : 'border-navy-700 bg-navy-800 text-navy-200'
        )}>
          {notice}
        </div>
      )}

      <button
        onClick={() => setOpen(v => !v)}
        className={cn(
          'group relative h-20 w-20 overflow-visible rounded-3xl transition-transform hover:scale-105 focus:outline-none',
          focused && 'ring-2 ring-red-400/70'
        )}
        aria-label="Otworz kontrolera raportu"
      >
        <RobotIcon active={focused} />
      </button>
    </div>
  )
}

function RobotIcon({ active, small = false }: { active: boolean; small?: boolean }) {
  const scale = small ? 'scale-75' : 'scale-100'
  const xmas = useMemo(() => isChristmasSeason(), [])
  const eye = active ? '#fca5a5' : '#67e8f9'
  const accent = active ? '#f87171' : '#c9a84c'
  return (
    <span className={cn('relative block h-20 w-20 shrink-0', scale)}>
      <svg viewBox="0 0 80 80" className="absolute inset-0 h-full w-full drop-shadow-[0_6px_10px_rgba(0,0,0,0.45)]" aria-hidden="true">
        <defs>
          <linearGradient id="robot-shell" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#2b4675" />
            <stop offset="0.6" stopColor="#13213a" />
            <stop offset="1" stopColor="#0a1222" />
          </linearGradient>
          <pattern id="robot-scarf" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(35)">
            <rect width="8" height="8" fill="#f8fafc" />
            <rect width="5" height="8" fill="#dc2626" />
          </pattern>
        </defs>

        {/* cień */}
        <ellipse cx="40" cy="76" rx="20" ry="3" fill="rgba(0,0,0,0.35)" />

        {/* antena */}
        <line x1="40" y1="5" x2="40" y2="14" stroke={accent} strokeWidth="1.5" />
        <circle cx="40" cy="5" r="3" fill={accent} className={active ? 'animate-pulse' : undefined} />

        {/* ręce */}
        <rect x="14" y="52" width="7" height="14" rx="3.5" fill="url(#robot-shell)" stroke={accent} strokeOpacity="0.4" />
        <rect x="59" y="52" width="7" height="14" rx="3.5" fill="url(#robot-shell)" stroke={accent} strokeOpacity="0.4" />

        {/* korpus */}
        <rect x="23" y="47" width="34" height="25" rx="8" fill="url(#robot-shell)" stroke={accent} strokeOpacity="0.45" />
        {xmas ? (
          <>
            <circle cx="40" cy="58" r="2.4" fill="#ef4444" className="animate-pulse" />
            <circle cx="40" cy="66" r="2.4" fill="#22c55e" />
          </>
        ) : (
          <>
            <circle cx="33" cy="56" r="2" fill={accent} fillOpacity="0.75" />
            <circle cx="47" cy="56" r="2" fill={accent} fillOpacity="0.75" />
            <rect x="32" y="64" width="16" height="2.5" rx="1.25" fill="#1e3354" />
          </>
        )}

        {/* głowa */}
        <rect x="14" y="13" width="52" height="34" rx="12" fill="url(#robot-shell)" stroke={active ? '#f87171' : accent} strokeOpacity={active ? 1 : 0.6} />
        <rect x="20" y="19" width="40" height="20" rx="9" fill={active ? '#450a0a' : '#060c18'} stroke={eye} strokeOpacity="0.25" />
        <circle cx="31" cy="28" r="3.6" fill={eye} />
        <circle cx="49" cy="28" r="3.6" fill={eye} />
        <circle cx="32.2" cy="26.8" r="1.1" fill="#fff" fillOpacity="0.8" />
        <circle cx="50.2" cy="26.8" r="1.1" fill="#fff" fillOpacity="0.8" />
        {active ? (
          <rect x="31" y="34" width="18" height="2.4" rx="1.2" fill={eye} />
        ) : (
          <path d="M34 33.5 Q40 37.5 46 33.5" stroke={accent} strokeWidth="2" fill="none" strokeLinecap="round" />
        )}
        {xmas && !active && (
          <>
            <ellipse cx="24.5" cy="34" rx="3" ry="1.6" fill="#fb7185" fillOpacity="0.55" />
            <ellipse cx="55.5" cy="34" rx="3" ry="1.6" fill="#fb7185" fillOpacity="0.55" />
          </>
        )}

        {/* szalik */}
        {xmas && (
          <>
            <rect x="20" y="44" width="40" height="7" rx="3.5" fill="url(#robot-scarf)" />
            <path d="M48 48 L54 48 L56 63 L50 64 Z" fill="url(#robot-scarf)" />
            <path d="M50 64 l1 3 M52 63.7 l1 3 M54 63.4 l1 3" stroke="#f8fafc" strokeWidth="1" />
          </>
        )}
      </svg>
      {xmas && (
        <SantaHat className="absolute -top-2 left-1/2 -translate-x-[40%] rotate-[12deg] drop-shadow-md" width={36} height={33} />
      )}
    </span>
  )
}
