import { useEffect, useRef, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { useAuthStore } from '@/stores/authStore'
import type { Notification } from '@/types/database'
import { AUTO_HIDE_SECONDS, MAX_VISIBLE, POLL_SECONDS, freshSince, hideInMs } from './productionJobNotify'

const TYPE = 'production_job_update'

async function fetchFreshUnread(userId: string) {
  const { data } = await supabase
    .from('notifications')
    .select('*')
    .eq('user_id', userId)
    .eq('type', TYPE)
    .eq('is_read', false)
    .gte('created_at', freshSince())
    .order('created_at', { ascending: true })
  return (data ?? []) as Notification[]
}

function markRead(ids: string[]) {
  if (ids.length === 0) return
  // Zapytanie Supabase wysyła się dopiero przy then/await.
  supabase.from('notifications').update({ is_read: true, read_at: new Date().toISOString() }).in('id', ids).then(() => {}, () => {})
}

// Powiadamia operatora (głównie drugiego na zmianie), gdy ktoś zmieni numer serii półfabrykatu w zleceniu
// produkcyjnym (wiersz tworzy trigger na production_job_components, migracja 048).
// - pokazuje tylko świeże powiadomienia (ostatnie minuty); starsze zaległości są po cichu oznaczane jako odczytane,
// - pojawia się na żywo na każdej zakładce: Realtime + sprawdzanie co kilka sekund (gdy Realtime nie działa),
// - znika samo po kilkudziesięciu sekundach albo po kliknięciu „Wpisano”, maks. kilka naraz.
export default function ProductionJobNotifications() {
  const { profile } = useAuthStore()
  const [items, setItems] = useState<Notification[]>([])
  const handled = useRef(new Set<string>())   // już pokazane i ukryte - nie wracają z kolejnego sprawdzenia
  const shownAt = useRef(new Map<string, number>())   // kiedy powiadomienie pojawiło się na ekranie (nie w kolejce)
  const enabled = profile?.role === 'operator'

  const hide = (ids: string[]) => {
    ids.forEach(id => handled.current.add(id))
    setItems(prev => prev.filter(n => !ids.includes(n.id)))
    markRead(ids)
  }

  useEffect(() => {
    if (!enabled || !profile) { setItems([]); return }
    let alive = true

    const add = (rows: Notification[]) => {
      setItems(prev => {
        const known = new Set(prev.map(n => n.id))
        const fresh = rows.filter(r => r.type === TYPE && !known.has(r.id) && !handled.current.has(r.id))
        return fresh.length ? [...prev, ...fresh] : prev
      })
    }

    // Zaległości sprzed okna świeżości (np. sprzed miesiąca) - oznaczamy jako odczytane, nie pokazujemy.
    supabase.from('notifications').update({ is_read: true, read_at: new Date().toISOString() })
      .eq('user_id', profile.id).eq('type', TYPE).eq('is_read', false).lt('created_at', freshSince())
      .then(() => {}, () => {})

    const poll = () => fetchFreshUnread(profile.id).then(rows => { if (alive) add(rows) }).catch(() => {})
    void poll()
    const timer = window.setInterval(poll, POLL_SECONDS * 1000)

    const channel = supabase
      .channel(`production-job-notifications-${profile.id}`)
      .on('postgres_changes', {
        event: 'INSERT', schema: 'public', table: 'notifications', filter: `user_id=eq.${profile.id}`
      }, payload => add([payload.new as Notification]))
      .subscribe()

    return () => { alive = false; window.clearInterval(timer); supabase.removeChannel(channel) }
  }, [enabled, profile?.id])

  const visible = items.slice(0, MAX_VISIBLE)

  // Automatyczne ukrywanie: licznik startuje, gdy powiadomienie faktycznie jest na ekranie.
  useEffect(() => {
    if (visible.length === 0) return
    const now = Date.now()
    const timers = visible.map(n => {
      if (!shownAt.current.has(n.id)) shownAt.current.set(n.id, now)
      return window.setTimeout(() => hide([n.id]), hideInMs(shownAt.current.get(n.id)!, now))
    })
    return () => timers.forEach(t => window.clearTimeout(t))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible.map(n => n.id).join(',')])

  if (!enabled || visible.length === 0) return null

  return (
    <div className="fixed top-4 right-4 z-[60] w-full max-w-sm space-y-2">
      {visible.map(n => (
        <div key={n.id} className="relative overflow-hidden rounded-xl border-2 border-amber-500/50 bg-navy-800 shadow-lg shadow-black/40 p-4 animate-fade-in">
          <div className="flex items-start gap-3">
            <div className="w-2 h-2 rounded-full bg-amber-400 animate-pulse mt-1.5 shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-bold text-amber-300">{n.title}</div>
              {n.body && <div className="text-xs text-navy-300 mt-1">{n.body}</div>}
            </div>
          </div>
          <button onClick={() => hide([n.id])}
            className="w-full mt-3 rounded-lg bg-amber-500 hover:bg-amber-400 text-navy-900 font-bold text-xs py-2">
            Wpisano
          </button>
          {/* pasek odliczania do automatycznego zniknięcia */}
          <div className="absolute left-0 bottom-0 h-1 bg-amber-400/60"
            style={{ animation: `notif-countdown ${AUTO_HIDE_SECONDS}s linear forwards` }} />
        </div>
      ))}
      {items.length > MAX_VISIBLE && (
        <div className="text-right text-xs text-amber-300/80">+{items.length - MAX_VISIBLE} kolejne</div>
      )}
      <style>{'@keyframes notif-countdown { from { width: 100%; } to { width: 0%; } }'}</style>
    </div>
  )
}
