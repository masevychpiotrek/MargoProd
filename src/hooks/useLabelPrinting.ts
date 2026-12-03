import { useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { fetchFeatureFlag } from '@/hooks/useFeatureFlag'

// Etykiety / pojemniki są widoczne tylko gdy: admin uruchomił drukowanie (087) ORAZ etykiety są włączone
// na danym automacie (088, Konfiguracja maszyn). Każdy błąd odczytu = wyłączone.
export async function fetchMachineLabelEnabled(machineId: string): Promise<boolean> {
  try {
    const { data, error } = await supabase.from('machine_label_settings').select('enabled').eq('machine_id', machineId).maybeSingle()
    if (error || !data) return false
    return data.enabled === true
  } catch {
    return false
  }
}

export function useLabelPrinting(machineId: string | null | undefined): boolean {
  const [enabled, setEnabled] = useState(false)
  useEffect(() => {
    let alive = true
    setEnabled(false)
    if (!machineId) return
    void Promise.all([fetchFeatureFlag('label_printing'), fetchMachineLabelEnabled(machineId)])
      .then(([flag, machine]) => { if (alive) setEnabled(flag && machine) })
    return () => { alive = false }
  }, [machineId])
  return enabled
}
