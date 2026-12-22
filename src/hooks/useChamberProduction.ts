import { useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { isRunCurrent, type ChamberContainer, type ChamberRun, type ChamberSettings } from '@/lib/chamberProduction'

export const CHAMBER_SELECT = '*, batches:chamber_container_batches(component_key, batch_number, from_start, added_at), operator:profiles!operator_id(full_name), machine:machines(name, code)'

/** Automaty z włączoną produkcją komory. Każdy błąd (np. brak migracji 101) = wyłączone, aplikacja działa jak dotąd. */
export async function fetchChamberMachineIds(): Promise<string[]> {
  try {
    const { data, error } = await supabase.from('chamber_machine_settings').select('machine_id').eq('enabled', true)
    return error ? [] : ((data ?? []) as Pick<ChamberSettings, 'machine_id'>[]).map(r => r.machine_id)
  } catch {
    return []
  }
}

export function useChamberMachineIds(active = true): string[] {
  const [ids, setIds] = useState<string[]>([])
  useEffect(() => {
    let alive = true
    if (active) void fetchChamberMachineIds().then(list => { if (alive) setIds(list) })
    else setIds([])
    return () => { alive = false }
  }, [active])
  return ids
}

/** Trwająca praca przy komorach: operatora albo (gdy podano automat) na automacie. */
export async function fetchCurrentRun(by: { operatorId: string } | { machineId: string }): Promise<ChamberRun | null> {
  const query = supabase.from('chamber_runs').select('*').is('ended_at', null)
  const { data, error } = await ('operatorId' in by ? query.eq('operator_id', by.operatorId) : query.eq('machine_id', by.machineId))
    .order('started_at', { ascending: false }).limit(1).maybeSingle()
  if (error) throw new Error(error.message)
  const run = data as ChamberRun | null
  return run && isRunCurrent(run) ? run : null
}

export async function fetchOpenAndRecent(machineId: string): Promise<ChamberContainer[]> {
  const { data, error } = await supabase.from('chamber_containers').select(CHAMBER_SELECT)
    .eq('machine_id', machineId).order('created_at', { ascending: false }).order('container_no', { ascending: false }).limit(30)
  if (error) throw new Error(error.message)
  return (data ?? []) as ChamberContainer[]
}
