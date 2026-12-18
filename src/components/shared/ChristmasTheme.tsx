import { useEffect, useRef, useState } from 'react'

/** Motyw świąteczny aktywny od 1 grudnia do 6 stycznia. */
export function isChristmasSeason(date = new Date()) {
  const m = date.getMonth()
  const d = date.getDate()
  return m === 11 || (m === 0 && d <= 6)
}

function Garland() {
  const colors = ['#ef4444', '#facc15', '#22c55e', '#3b82f6', '#f472b6']
  const bulbs = Array.from({ length: 40 }, (_, i) => i)
  return (
    <div className="xmas-garland" aria-hidden="true">
      <svg className="xmas-garland-wire" preserveAspectRatio="none" viewBox="0 0 100 10">
        <path d="M0 2 Q 2.5 7 5 2 T 10 2 T 15 2 T 20 2 T 25 2 T 30 2 T 35 2 T 40 2 T 45 2 T 50 2 T 55 2 T 60 2 T 65 2 T 70 2 T 75 2 T 80 2 T 85 2 T 90 2 T 95 2 T 100 2" />
      </svg>
      <div className="xmas-bulbs">
        {bulbs.map(i => (
          <span
            key={i}
            className="xmas-bulb"
            style={{
              ['--bulb' as string]: colors[i % colors.length],
              animationDelay: `${(i % 5) * 0.35}s`,
            }}
          />
        ))}
      </div>
    </div>
  )
}

export default function ChristmasTheme() {
  const [season] = useState(() => isChristmasSeason())

  useEffect(() => {
    if (!season) return
    document.documentElement.classList.add('xmas')
    return () => document.documentElement.classList.remove('xmas')
  }, [season])

  if (!season) return null
  return (
    <>
      <Garland />
      <Snowplow />
    </>
  )
}

/** Wywołanie ręczne (np. do testów): window.dispatchEvent(new Event(PLOW_EVENT)) */
export const PLOW_EVENT = 'margoline-xmas-plow'

const PLOW_SPEED = 110 // px/s
const CAP_HEIGHT = 10
const CORNER = 14

type PlowRun = {
  id: number
  top: number
  left: number
  width: number
  bg: string
  reverse: boolean
}

function pickCard(): Omit<PlowRun, 'id' | 'reverse'> | null {
  // Tylko w zalogowanej części aplikacji (nie na logowaniu / ekranach startowych)
  const shell = document.querySelector('.app-shell')
  if (!shell) return null
  const toolbar = shell.querySelector('.app-toolbar')?.getBoundingClientRect().bottom ?? 0
  const cards = Array.from(shell.querySelectorAll<HTMLElement>('.card')).filter(card => {
    const r = card.getBoundingClientRect()
    if (r.width < 220 || r.width > window.innerWidth || r.height < 40) return false
    if (r.top <= toolbar + 24 || r.top >= window.innerHeight - 40) return false
    const cs = getComputedStyle(card)
    // Karta musi faktycznie mieć śnieżną czapę i pełne (nieprzezroczyste) tło
    if (!cs.backgroundImage.includes('svg')) return false
    const alpha = cs.backgroundColor.match(/rgba?\([^)]*,\s*([\d.]+)\)/)
    if (cs.backgroundColor === 'transparent' || (alpha && parseFloat(alpha[1]) < 0.85)) return false
    // Górna krawędź karty musi być widoczna (nic jej nie przykrywa, nie jest ukryta)
    const probeY = r.top + 4
    for (const x of [r.left + r.width * 0.25, r.left + r.width * 0.5, r.left + r.width * 0.75]) {
      const hit = document.elementFromPoint(x, probeY)
      if (!hit || !card.contains(hit)) return false
    }
    return true
  })
  if (!cards.length) return null
  const card = cards[Math.floor(Math.random() * cards.length)]
  const r = card.getBoundingClientRect()
  const cs = getComputedStyle(card)
  const border = parseFloat(cs.borderTopWidth) || 0
  return {
    top: r.top + border,
    left: r.left + CORNER,
    width: r.width - CORNER * 2,
    bg: cs.backgroundColor,
  }
}

function Snowplow() {
  const [run, setRun] = useState<PlowRun | null>(null)
  const plowRef = useRef<HTMLDivElement>(null)
  const coverRef = useRef<HTMLDivElement>(null)

  // Losowe odpalanie co 25–70 s
  useEffect(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    let timer = 0
    const start = () => {
      if (document.hidden) return
      const target = pickCard()
      if (target) setRun({ ...target, id: Date.now(), reverse: Math.random() < 0.5 })
    }
    const schedule = (min: number, max: number) => {
      timer = window.setTimeout(() => {
        start()
        schedule(25_000, 70_000)
      }, min + Math.random() * (max - min))
    }
    schedule(8_000, 20_000)
    window.addEventListener(PLOW_EVENT, start)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener(PLOW_EVENT, start)
    }
  }, [])

  // Przejazd + odśnieżony pas, który po chwili znów zasypuje
  useEffect(() => {
    if (!run) return
    const plow = plowRef.current
    const cover = coverRef.current
    if (!plow || !cover) return

    const duration = (run.width / PLOW_SPEED) * 1000
    const from = run.reverse ? run.width : 0
    const to = run.reverse ? 0 : run.width
    const plowAnim = plow.animate(
      [{ transform: `translateX(${from}px)` }, { transform: `translateX(${to}px)` }],
      { duration, easing: 'linear', fill: 'forwards' }
    )
    const coverAnim = cover.animate(
      run.reverse
        ? [{ clipPath: 'inset(0 0 0 100%)' }, { clipPath: 'inset(0 0 0 0)' }]
        : [{ clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0 0 0 0)' }],
      { duration, easing: 'linear', fill: 'forwards' }
    )

    let fadeTimer = 0
    plowAnim.finished
      .then(() => {
        plow.style.opacity = '0'
        fadeTimer = window.setTimeout(() => {
          cover.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 4000, fill: 'forwards' })
            .finished.then(() => setRun(null)).catch(() => {})
        }, 15_000)
      })
      .catch(() => {})

    // Strona się przewinęła/zmieniła – sprzątamy, żeby nic nie wisiało w powietrzu
    const cancel = () => setRun(null)
    window.addEventListener('scroll', cancel, { capture: true, passive: true })
    window.addEventListener('resize', cancel)
    return () => {
      plowAnim.cancel()
      coverAnim.cancel()
      window.clearTimeout(fadeTimer)
      window.removeEventListener('scroll', cancel, { capture: true })
      window.removeEventListener('resize', cancel)
    }
  }, [run])

  if (!run) return null

  return (
    <div key={run.id} className="xmas-plow-layer" aria-hidden="true">
      <div
        ref={coverRef}
        className="xmas-plow-cleared"
        style={{ top: run.top, left: run.left, width: run.width, height: CAP_HEIGHT, background: run.bg }}
      />
      <div
        ref={plowRef}
        className={`xmas-plow${run.reverse ? ' xmas-plow--reverse' : ''}`}
        style={{ top: run.top + CAP_HEIGHT - 20, left: run.left - 17 }}
      >
        <span className="xmas-plow-spray">
          <i /><i /><i /><i /><i />
        </span>
        <svg width="34" height="20" viewBox="0 0 34 20">
          {/* kabina */}
          <rect x="4" y="2" width="13" height="10" rx="2" fill="#dc2626" />
          <rect x="7" y="4" width="8" height="5" rx="1" fill="#bae6fd" />
          <rect x="9" y="0" width="4" height="2" rx="1" fill="#f59e0b" className="xmas-plow-beacon" />
          {/* nadwozie */}
          <rect x="1" y="9" width="24" height="6" rx="2" fill="#b91c1c" />
          <rect x="1" y="9" width="24" height="1.5" fill="#ef4444" />
          {/* lemiesz */}
          <path d="M25 8 L30 6 Q34 11 31 17 L25 16 Z" fill="#94a3b8" stroke="#475569" strokeWidth="0.8" />
          {/* koła */}
          <circle cx="7" cy="16" r="3.2" fill="#0f172a" stroke="#64748b" strokeWidth="1" />
          <circle cx="19" cy="16" r="3.2" fill="#0f172a" stroke="#64748b" strokeWidth="1" />
        </svg>
      </div>
    </div>
  )
}

/** Czapka Mikołaja – widoczna tylko w okresie świątecznym (klasa .xmas-hat). */
export function SantaHat({ className, width = 22, height = 20 }: { className?: string; width?: number; height?: number }) {
  return (
    <svg className={`xmas-hat pointer-events-none ${className ?? ''}`} width={width} height={height} viewBox="0 0 22 20" aria-hidden="true">
      <path d="M3 15 C 6 6, 12 2, 18 5 L 15 15 Z" fill="#dc2626" />
      <path d="M6 13 C 8 8, 12 5, 16 6" stroke="#991b1b" strokeWidth="1" fill="none" opacity="0.6" />
      <rect x="1.5" y="13.5" width="15" height="4" rx="2" fill="#f8fafc" />
      <circle cx="18.5" cy="5" r="2.4" fill="#f8fafc" />
    </svg>
  )
}
