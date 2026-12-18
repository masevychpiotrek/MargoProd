import { useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { fetchFeatureFlag } from '@/hooks/useFeatureFlag'

// Skanowanie półfabrykatów (migracja 099) działa tylko gdy: admin uruchomił funkcję ORAZ jest włączona na danym
// automacie (Konfiguracja maszyn). Każdy błąd odczytu (np. brak migracji) = wyłączone, ekran działa jak dotąd.
export async function fetchMachineScanEnabled(machineId: string): Promise<boolean> {
  try {
    const { data, error } = await supabase.from('machine_scan_settings').select('enabled').eq('machine_id', machineId).maybeSingle()
    if (error || !data) return false
    return data.enabled === true
  } catch {
    return false
  }
}

export function useSemiProductScanning(machineId: string | null | undefined): boolean {
  const [enabled, setEnabled] = useState(false)
  useEffect(() => {
    let alive = true
    setEnabled(false)
    if (!machineId) return
    void Promise.all([fetchFeatureFlag('semi_product_scanning'), fetchMachineScanEnabled(machineId)])
      .then(([flag, machine]) => { if (alive) setEnabled(flag && machine) })
    return () => { alive = false }
  }, [machineId])
  return enabled
}
