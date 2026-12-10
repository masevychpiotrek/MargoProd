import { useEffect, useState } from 'react'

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
  return <Garland />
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
