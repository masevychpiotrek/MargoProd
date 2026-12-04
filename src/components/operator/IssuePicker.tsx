import { cn } from '@/lib/utils'
import {
  ALL_STATION_NUMBERS, DOWNTIME_ACTIONS, EMPTY_SELECTION, MINUTE_CHIPS, REJECT_ACTIONS, REJECT_STATIONS_CODE, STATION_NAMES,
  causeAppliesToStation, stationText,
  type IssuePreset, type IssueSelection
} from '@/lib/issuePresets'
import type { ReportIssueType } from '@/lib/issueReports'

// Wybór przyczyny klikając zamiast pisania:
//   przestój: obszar maszyny → (co się stało) → stacja z tego obszaru → (opis tylko przy „Inne”)
//   odrzut:   która kontrola odrzuca → przyczyna podpowiadana dla tej kontroli → (opis tylko przy „Inne”)
export default function IssuePicker({
  kind, presets, value, onChange, required, previous, previousLabel, sameAs, sameAsLabel, minutesRequired = false, maxMinutes = 60
}: {
  kind: ReportIssueType
  presets: IssuePreset[]
  value: IssueSelection
  onChange: (next: IssueSelection) => void
  required: boolean
  previous?: IssueSelection | null
  previousLabel?: string
  sameAs?: IssueSelection | null
  sameAsLabel?: string
  minutesRequired?: boolean
  maxMinutes?: number
}) {
  const allCauses = presets.filter(p => p.code !== REJECT_STATIONS_CODE)
  const causes = kind === 'reject' ? allCauses.filter(p => causeAppliesToStation(p, value.station)) : allCauses
  const selected = allCauses.find(p => p.code === value.code)
  const controlStations = presets.find(p => p.code === REJECT_STATIONS_CODE)?.station_hints ?? []

  const pickCause = (preset: IssuePreset) => {
    if (value.code === preset.code) {
      onChange(kind === 'reject' ? { ...value, code: null, option: null } : { ...EMPTY_SELECTION, note: value.note, minutes: value.minutes })
      return
    }
    // Przestój: stacja zostaje tylko, jeśli należy do nowego obszaru.
    const keepStation = kind === 'reject' ||
      (preset.station_mode !== 'none' && (preset.station_hints.length === 0 || (value.station !== null && preset.station_hints.includes(value.station))))
    // Czas postoju zostaje (to ten sam postój), „co zrobiono” i status dotyczyły poprzedniej przyczyny.
    onChange({ ...value, code: preset.code, option: null, station: keepStation ? value.station : null, action: null, resolved: null })
  }

  const pickStation = (station: number | null) => {
    // Odrzut: zmiana kontroli kasuje przyczynę, która do niej nie pasuje.
    if (kind === 'reject' && selected && !causeAppliesToStation(selected, station)) {
      onChange({ ...value, station, code: null, option: null })
      return
    }
    onChange({ ...value, station })
  }

  const showStations = kind === 'reject' || (selected && selected.station_mode !== 'none')
  const stationHints = kind === 'reject' ? controlStations : (selected?.station_hints ?? [])
  const stationRequired = kind === 'reject' || selected?.station_mode === 'required'
  const noteRequired = Boolean(selected?.needs_note)
  const missingStation = required && stationRequired && showStations && !value.station

  const stationBlock = showStations && (
    <div>
      <div className={cn('text-xs mb-1.5', missingStation ? 'text-red-300 font-semibold' : 'text-navy-400')}>
        {kind === 'reject' ? 'Która kontrola odrzuca?' : 'Stacja'}{stationRequired ? ' *' : ' (opcjonalnie)'}
      </div>
      <StationChips hints={stationHints} value={value.station} onChange={pickStation} large={kind === 'reject'} />
    </div>
  )

  return (
    <div className="space-y-3">
      {(previous || sameAs) && (
        <div className="flex flex-wrap gap-2">
          {previous && (
            <button type="button" onClick={() => onChange(previous)}
              className="rounded-lg border border-brand/40 bg-brand/10 px-3 py-2 text-xs font-bold text-brand hover:bg-brand/20">
              ↺ Jak w poprzedniej godzinie{previousLabel ? `: ${previousLabel}` : ''}
            </button>
          )}
          {sameAs && (
            <button type="button" onClick={() => onChange(sameAs)}
              className="rounded-lg border border-brand/40 bg-brand/10 px-3 py-2 text-xs font-bold text-brand hover:bg-brand/20">
              = Ta sama przyczyna co przestój{sameAsLabel ? `: ${sameAsLabel}` : ''}
            </button>
          )}
        </div>
      )}

      {kind === 'reject' && stationBlock}

      <div>
        {kind === 'reject' && (
          <div className="text-xs text-navy-400 mb-1.5">
            Przyczyna, jeśli znana (opcjonalnie){value.station ? ` – podpowiedzi dla st. ${value.station}` : ''}
          </div>
        )}
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          {causes.map(p => (
            <button key={p.code} type="button" onClick={() => pickCause(p)} data-issue-code={p.code}
              className={cn(
                'flex items-center gap-2 rounded-xl border px-3 py-3 text-left text-sm font-semibold transition-colors min-h-[52px]',
                value.code === p.code
                  ? 'border-brand bg-brand/15 text-white'
                  : 'border-navy-600 bg-navy-900 text-navy-200 hover:border-navy-400'
              )}>
              {p.icon && <span className="text-lg leading-none shrink-0">{p.icon}</span>}
              <span className="leading-tight">{p.label}</span>
            </button>
          ))}
        </div>
      </div>

      {selected && selected.options.length > 0 && (
        <div>
          {kind === 'downtime' && <div className="text-xs text-navy-400 mb-1.5">Co się stało? (opcjonalnie)</div>}
          <div className="flex flex-wrap gap-2">
            {selected.options.map(o => (
              <button key={o} type="button" onClick={() => onChange({ ...value, option: value.option === o ? null : o })}
                className={cn(
                  'rounded-full border px-3 py-1.5 text-xs font-semibold',
                  value.option === o ? 'border-brand bg-brand/20 text-white' : 'border-navy-600 text-navy-300 hover:border-navy-400'
                )}>
                {o}
              </button>
            ))}
          </div>
        </div>
      )}

      {kind === 'downtime' && stationBlock}

      {(selected || (kind === 'reject' && value.station)) && (
        <FollowUp kind={kind} value={value} onChange={onChange} minutesRequired={required && minutesRequired} maxMinutes={maxMinutes} />
      )}

      {(selected || (kind === 'reject' && value.station)) && (
        <input
          value={value.note}
          onChange={e => onChange({ ...value, note: e.target.value })}
          placeholder={noteRequired ? 'Krótko, co się stało (wymagane)' : 'Dopisek (opcjonalnie)'}
          className={cn('input text-sm w-full', required && noteRequired && !value.note.trim() && 'border-red-500/60')}
        />
      )}
    </div>
  )
}

function StationChips({ hints, value, onChange, large }: { hints: number[]; value: number | null; onChange: (v: number | null) => void; large?: boolean }) {
  const others = ALL_STATION_NUMBERS.filter(n => !hints.includes(n))
  const otherSelected = value !== null && !hints.includes(value)
  return (
    <div className="flex flex-wrap gap-2 items-center">
      {hints.map(n => (
        <button key={n} type="button" onClick={() => onChange(value === n ? null : n)}
          className={cn(
            'rounded-lg border text-left',
            large ? 'px-3 py-2.5' : 'px-2.5 py-1.5',
            value === n ? 'border-brand bg-brand/20 text-white' : 'border-navy-600 bg-navy-900 text-navy-200 hover:border-navy-400'
          )}>
          <span className={cn('font-bold font-mono', large ? 'text-base' : 'text-sm')}>{n}</span>
          {STATION_NAMES[n] && <span className="ml-1.5 text-xs opacity-80">{STATION_NAMES[n]}</span>}
        </button>
      ))}
      <select
        value={otherSelected ? String(value) : ''}
        onChange={e => onChange(e.target.value ? parseInt(e.target.value) : null)}
        className={cn('input w-auto text-sm py-2', otherSelected && 'border-brand text-white')}>
        <option value="">{hints.length ? 'inna stacja…' : 'wybierz stację…'}</option>
        {others.map(n => <option key={n} value={n}>Stacja {stationText(n)}</option>)}
      </select>
    </div>
  )
}

// Ile minut stał (przestój) · Co zrobiono? · Czy rozwiązane?
function FollowUp({ kind, value, onChange, minutesRequired, maxMinutes }: {
  kind: ReportIssueType; value: IssueSelection; onChange: (v: IssueSelection) => void; minutesRequired: boolean; maxMinutes: number
}) {
  const actions = kind === 'downtime' ? DOWNTIME_ACTIONS : REJECT_ACTIONS
  const chips = MINUTE_CHIPS.filter(m => m <= maxMinutes)
  const customMinutes = value.minutes !== null && !chips.includes(value.minutes)
  const chip = (active: boolean) => cn(
    'rounded-full border px-3 py-1.5 text-xs font-semibold',
    active ? 'border-brand bg-brand/20 text-white' : 'border-navy-600 text-navy-300 hover:border-navy-400'
  )
  return (
    <div className="space-y-3 rounded-xl border border-navy-700 bg-navy-900/50 p-3">
      {kind === 'downtime' && (
        <div>
          <div className={cn('text-xs mb-1.5', minutesRequired && !value.minutes ? 'text-red-300 font-semibold' : 'text-navy-400')}>
            Ile minut stał?{minutesRequired ? ' *' : ' (opcjonalnie)'}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {chips.map(m => (
              <button key={m} type="button" className={chip(value.minutes === m)}
                onClick={() => onChange({ ...value, minutes: value.minutes === m ? null : m })}>{m} min</button>
            ))}
            <input type="number" min={1} max={maxMinutes} placeholder="inne"
              value={customMinutes ? String(value.minutes) : ''}
              onChange={e => onChange({ ...value, minutes: e.target.value ? Math.max(0, parseInt(e.target.value) || 0) || null : null })}
              className={cn('input w-20 text-xs py-1.5', customMinutes && 'border-brand text-white')} />
          </div>
        </div>
      )}
      <div>
        <div className="text-xs text-navy-400 mb-1.5">Co zrobiono? (opcjonalnie)</div>
        <div className="flex flex-wrap gap-2">
          {actions.map(a => (
            <button key={a} type="button" className={chip(value.action === a)}
              onClick={() => onChange({ ...value, action: value.action === a ? null : a })}>{a}</button>
          ))}
        </div>
      </div>
      <div>
        <div className="text-xs text-navy-400 mb-1.5">Czy rozwiązane? (opcjonalnie)</div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={chip(value.resolved === true)}
            onClick={() => onChange({ ...value, resolved: value.resolved === true ? null : true })}>✅ Rozwiązane</button>
          <button type="button" className={chip(value.resolved === false)}
            onClick={() => onChange({ ...value, resolved: value.resolved === false ? null : false })}>⚠ Nadal występuje</button>
        </div>
      </div>
    </div>
  )
}
