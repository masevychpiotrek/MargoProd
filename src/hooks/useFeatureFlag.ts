import { useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'

// Przełączniki funkcji z tabeli app_feature_flags (migracja 087), włączane przez admina.
// Każdy błąd odczytu (brak tabeli, brak sieci, brak wiersza) = funkcja WYŁĄCZONA — nowa funkcja nigdy
// nie pojawi się przypadkiem, np. gdy frontend wdrożono przed migracją.
export type FeatureFlagKey = 'label_printing' | 'semi_product_scanning'

export async function fetchFeatureFlag(key: FeatureFlagKey): Promise<boolean> {
  try {
    const { data, error } = await supabase.from('app_feature_flags').select('enabled').eq('key', key).maybeSingle()
    if (error || !data) return false
    return data.enabled === true
  } catch {
    return false
  }
}

export function useFeatureFlag(key: FeatureFlagKey): boolean {
  const [enabled, setEnabled] = useState(false)
  useEffect(() => {
    let alive = true
    void fetchFeatureFlag(key).then(value => { if (alive) setEnabled(value) })
    return () => { alive = false }
  }, [key])
  return enabled
}
