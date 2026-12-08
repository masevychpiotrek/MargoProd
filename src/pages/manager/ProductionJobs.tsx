import { Fragment, useEffect, useRef, useState } from 'react'
import { supabase } from '@/lib/supabase'
import JobLabelPrint from '@/components/JobLabelPrint'
import JobPrintHistory from '@/components/manager/JobPrintHistory'
import NewMachineJob from '@/components/manager/NewMachineJob'
import ProductionBoard, { fetchContainerCounts } from '@/components/manager/ProductionBoard'
import JobProgressBar from '@/components/manager/JobProgressBar'
import MachineLabelSettings from '@/components/admin/MachineLabelSettings'
import { useLabelPrinting } from '@/hooks/useLabelPrinting'
import { cn } from '@/lib/utils'
import { ASSORTMENTS, calculateQty, collectComponentBatches, formatJobCopyText, STANDARD_COMPONENTS, DREN_COMPONENTS, productionJobPeriod, compareProductionJobs, formatBatchCell, batchCellHtml, formatDateTime } from '@/lib/productionJobs'
import type { ProductionJob, ProductionJobComponent, ProductionJobComponentHistory } from '@/types/database'

type JobRow = ProductionJob & {
  machine?: { name: string; code?: string } | { name: string; code?: string }[] | null
  operator?: { full_name: string } | { full_name: string }[] | null
}

type HistoryRow = ProductionJobComponentHistory & {
  changed_by_profile?: { full_name: string } | { full_name: string }[] | null
}

function one<T>(value: T | T[] | null | undefined): T | undefined {
  return Array.isArray(value) ? value[0] : value ?? undefined
}

const NAVY = 'FF1A2744'
const GOLD = 'FFC9A84C'
const THIN_BORDER = {
  top: { style: 'thin' as const, color: { argb: 'FFD1D5DB' } },
  bottom: { style: 'thin' as const, color: { argb: 'FFD1D5DB' } },
  left: { style: 'thin' as const, color: { argb: 'FFD1D5DB' } },
  right: { style: 'thin' as const, color: { argb: 'FFD1D5DB' } }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type EJS = any
declare global {
  interface Window { ExcelJS?: EJS }
}

function loadExcelJS(): Promise<EJS> {
  return new Promise((resolve, reject) => {
    if (window.ExcelJS) { resolve(window.ExcelJS); return }
    const s = document.createElement('script')
    s.src = 'https://cdnjs.cloudflare.com/ajax/libs/exceljs/4.4.0/exceljs.min.js'
    s.onload = () => resolve(window.ExcelJS!)
    s.onerror = () => reject(new Error('Nie udało się załadować ExcelJS'))
    document.head.appendChild(s)
  })
}

async function fetchJobs() {
  const jobs: JobRow[] = []
  for (let offset = 0; ; offset += 1000) {
  const { data, error } = await supabase
    .from('production_jobs')
    .select('*, machine:machines(name, code), operator:profiles!operator_id(full_name)')
    .order('started_at', { ascending: false })
    .order('id')
    .range(offset, offset + 999)
  if (error) throw error
  jobs.push(...(data ?? []) as JobRow[])
  if (!data || data.length < 1000) return jobs
  }
}

/** Zakresy serii pojemników w zleceniach (migracja 095), np. „41101-41122, 41201-41288”. Brak funkcji = pusto. */
async function fetchSeriesRanges(jobIds: string[]): Promise<Record<string, { ranges: string; containers: number }>> {
  const out: Record<string, { ranges: string; containers: number }> = {}
  for (let start = 0; start < jobIds.length; start += 500) {
    const { data, error } = await supabase.rpc('production_job_series_ranges', { p_jobs: jobIds.slice(start, start + 500) })
    if (error) return out
    for (const row of (data ?? []) as { job_id: string; ranges: string; containers: number }[]) out[row.job_id] = { ranges: row.ranges, containers: row.containers }
  }
  return out
}

async function fetchComponents(jobId: string) {
  return fetchComponentsForJobs([jobId])
}

async function fetchHistory(jobId: string) {
  return fetchHistoryForJobs([jobId])
}

// Zbiorcze pobranie dla kopiowania wielu zleceń naraz (np. całego asortymentu) - jedno
// zapytanie na wiele job_id zamiast N osobnych zapytań per zlecenie.
async function fetchComponentsForJobs(jobIds: string[]) {
  const rows: ProductionJobComponent[] = []
  for (let start = 0; start < jobIds.length; start += 100) {
  for (let offset = 0; ; offset += 1000) {
  const { data, error } = await supabase
    .from('production_job_components')
    .select('*')
    .in('job_id', jobIds.slice(start, start + 100))
    .order('sort_order')
    .order('id')
    .range(offset, offset + 999)
  if (error) throw error
  rows.push(...(data ?? []) as ProductionJobComponent[])
  if (!data || data.length < 1000) break
  }
  }
  return rows
}

async function fetchHistoryForJobs(jobIds: string[]) {
  const rows: HistoryRow[] = []
  for (let start = 0; start < jobIds.length; start += 100) {
  for (let offset = 0; ; offset += 1000) {
  const { data, error } = await supabase
    .from('production_job_component_history')
    .select('*, changed_by_profile:profiles!changed_by(full_name)')
    .in('job_id', jobIds.slice(start, start + 100))
    .order('changed_at', { ascending: false })
    .order('id')
    .range(offset, offset + 999)
  if (error) throw error
  rows.push(...(data ?? []) as HistoryRow[])
  if (!data || data.length < 1000) break
  }
  }
  return rows
}

export default function ManagerProductionJobs() {
  const [jobs, setJobs] = useState<JobRow[]>([])
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [filterAssortment, setFilterAssortment] = useState('')
  const [filterMonth, setFilterMonth] = useState('')
  const [loadError, setLoadError] = useState('')
  const [copiedComponent, setCopiedComponent] = useState<string | null>(null)
  const [componentCopyError, setComponentCopyError] = useState(false)

  const [selectedJob, setSelectedJob] = useState<JobRow | null>(null)
  // Drukowanie etykiet: globalny przełącznik admina (087) + etykiety włączone na automacie zlecenia (088).
  const labelPrinting = useLabelPrinting(selectedJob?.machine_id)
  const [components, setComponents] = useState<ProductionJobComponent[]>([])
  const [history, setHistory] = useState<HistoryRow[]>([])
  const [detailProgress, setDetailProgress] = useState<number | null>(null)
  // Pasek realizacji trwających zleceń (z panelu „Na produkcji teraz”) i odświeżenie kolejki po zmianach.
  const [progress, setProgress] = useState<Record<string, number>>({})
  const [boardKey, setBoardKey] = useState(0)
  const [seriesRanges, setSeriesRanges] = useState<Record<string, { ranges: string; containers: number }>>({})
  const [rangesCopied, setRangesCopied] = useState(false)
  const seriesOf = (job: JobRow) => seriesRanges[job.id]?.ranges || job.series_number || '—'
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState('')
  const [correction, setCorrection] = useState<{ order: string; assortment: string; labels: string; reason: string } | null>(null)
  const [correctionError, setCorrectionError] = useState('')
  const [correcting, setCorrecting] = useState(false)
  const detailRequest = useRef(0)
  const [copyStatus, setCopyStatus] = useState<'idle' | 'ok' | 'fail'>('idle')
  const [fallbackText, setFallbackText] = useState<string | null>(null)

  // Zbiorcze kopiowanie wszystkich (aktualnie widocznych po filtrach) zleceń naraz -
  // zamiast otwierać każde zlecenie z osobna i klikać "Kopiuj" pojedynczo, np. dla
  // wszystkich zleceń danego asortymentu w wybranym okresie.
  const [bulkCopyStatus, setBulkCopyStatus] = useState<'idle' | 'loading' | 'ok' | 'fail'>('idle')
  const [bulkFallbackText, setBulkFallbackText] = useState<string | null>(null)

  // Eksport do prawdziwego pliku XLSX - zamiast tekstu do wklejenia (ktory przy kilku
  // zleceniach tego samego asortymentu zlewal sie w jedna, nieczytelna mase), kazde
  // zlecenie dostaje wlasna, wyraznie oddzielona kolumne. Wzorzec 1:1 z
  // ShiftStatPhotos.tsx (kolumny=instancje, wiersze=parametry, zlota linia miedzy
  // grupami - tu grupa to asortyment zamiast automatu).
  const [exportingExcel, setExportingExcel] = useState(false)
  const [exportError, setExportError] = useState('')

  useEffect(() => { load() }, [])

  const load = async () => {
    setLoading(true)
    setLoadError('')
    try {
      const list = await fetchJobs()
      setJobs(list)
      void fetchSeriesRanges(list.map(j => j.id)).then(setSeriesRanges)
    } catch {
      setLoadError('Nie udało się pobrać zleceń. Spróbuj ponownie.')
    } finally {
      setLoading(false)
    }
  }

  const openDetail = async (job: JobRow) => {
    const request = ++detailRequest.current
    setCorrection(null)
    setCorrectionError('')
    setSelectedJob(job)
    setDetailLoading(true)
    setDetailError('')
    setComponents([])
    setHistory([])
    setDetailProgress(null)
    setCopiedComponent(null)
    setComponentCopyError(false)
    setCopyStatus('idle')
    setFallbackText(null)
    try {
      const [comps, hist, counts] = await Promise.all([fetchComponents(job.id), fetchHistory(job.id), fetchContainerCounts([job.id])])
      if (request !== detailRequest.current) return
      setComponents(comps)
      setHistory(hist)
      setDetailProgress(counts[job.id] ?? 0)
    } catch {
      if (request === detailRequest.current) setDetailError('Nie udało się pobrać półfabrykatów tego zlecenia. Spróbuj ponownie.')
    } finally {
      if (request === detailRequest.current) setDetailLoading(false)
    }
  }

  const saveCorrection = async () => {
    if (!selectedJob || !correction || correcting) return
    setCorrecting(true)
    setCorrectionError('')
    try {
      const { data, error } = await supabase.rpc('production_job_correct', {
        p_job: selectedJob.id, p_expected_updated_at: selectedJob.updated_at,
        p_order: correction.order.trim(), p_assortment: correction.assortment,
        p_labels: Number(correction.labels), p_reason: correction.reason.trim()
      })
      if (error) throw error
      if (!data) throw new Error('Nie zapisano korekty.')
      const updated = { ...selectedJob, ...data } as JobRow
      setJobs(prev => prev.map(job => job.id === updated.id ? updated : job))
      setSelectedJob(updated)
      setCorrection(null)
      setCopyStatus('idle')
      setFallbackText(null)
    } catch (error) {
      setCorrectionError(error && typeof error === 'object' && 'message' in error
        ? String(error.message) : 'Nie udało się zapisać korekty.')
    } finally { setCorrecting(false) }
  }

  // Lista asortymentów do filtra brana z faktycznie załadowanych zleceń (nie ze stałej
  // ASSORTMENTS) - zawsze zgodna z tym, co realnie jest w bazie, nawet jeśli lista
  // asortymentów się kiedyś zmieni.
  const assortmentOptions = [...new Set(jobs.map(j => j.assortment_name))].sort((a, b) => a.localeCompare(b, 'pl'))

  const monthOptions = [...new Set(jobs.map(j => productionJobPeriod(j.order_number)?.key).filter((key): key is string => !!key))].sort().reverse()

  const filtered = jobs.filter(j => {
    if (filterMonth && productionJobPeriod(j.order_number)?.key !== filterMonth) return false
    if (filterAssortment && j.assortment_name !== filterAssortment) return false
    const q = search.trim().toLowerCase()
    if (!q) return true
    return j.order_number.toLowerCase().includes(q) ||
      (j.series_number ?? '').toLowerCase().includes(q) ||
      (seriesRanges[j.id]?.ranges ?? '').toLowerCase().includes(q) ||
      j.assortment_name.toLowerCase().includes(q) ||
      (one(j.machine)?.name ?? '').toLowerCase().includes(q)
  }).sort(compareProductionJobs)

  const batchGroups = collectComponentBatches(
    components.filter(component => component.job_id === selectedJob?.id),
    history.filter(entry => entry.job_id === selectedJob?.id)
  ).filter(group => group.batches.length > 0)

  const copyComponentBatches = async (key: string, batches: string[]) => {
    setCopiedComponent(null)
    setComponentCopyError(false)
    try {
      const text = formatBatchCell(batches)
      if (typeof ClipboardItem !== 'undefined' && navigator.clipboard.write) {
        try {
          await navigator.clipboard.write([new ClipboardItem({
            'text/plain': new Blob([text], { type: 'text/plain' }),
            'text/html': new Blob([batchCellHtml(batches)], { type: 'text/html' })
          })])
        } catch {
          await navigator.clipboard.writeText(text)
        }
      } else {
        await navigator.clipboard.writeText(text)
      }
      setCopiedComponent(key)
    } catch {
      setComponentCopyError(true)
    }
  }

  // Kopiuje dane WSZYSTKICH aktualnie widocznych (po filtrach: asortyment + szukajka)
  // zleceń naraz, jeden blok pod drugim - dokładnie ten sam format co pojedyncze
  // "Kopiuj dane zlecenia", tylko dla całego asortymentu (lub innego zestawu z filtra)
  // zamiast otwierania każdego zlecenia z osobna.
  const handleBulkCopy = async () => {
    if (filtered.length === 0) return
    setBulkCopyStatus('loading')
    setBulkFallbackText(null)
    try {
      const jobIds = filtered.map(j => j.id)
      const [allComponents, allHistory] = await Promise.all([
        fetchComponentsForJobs(jobIds),
        fetchHistoryForJobs(jobIds)
      ])
      const componentsByJob = new Map<string, ProductionJobComponent[]>()
      allComponents.forEach(c => {
        const arr = componentsByJob.get(c.job_id) ?? []
        arr.push(c)
        componentsByJob.set(c.job_id, arr)
      })
      const historyByJob = new Map<string, HistoryRow[]>()
      allHistory.forEach(h => {
        const arr = historyByJob.get(h.job_id) ?? []
        arr.push(h)
        historyByJob.set(h.job_id, arr)
      })

      const blocks = filtered.map(job => {
        const comps = componentsByJob.get(job.id) ?? []
        const hist = historyByJob.get(job.id) ?? []
        return formatJobCopyText({
          job,
          machineName: one(job.machine)?.name ?? '—',
          operatorName: one(job.operator)?.full_name ?? '—',
          components: comps,
          history: hist.map(h => ({
            ...h,
            component_label: comps.find(c => c.id === h.component_id)?.component_label,
            changed_by_name: one(h.changed_by_profile)?.full_name ?? '—'
          }))
        })
      })

      const divider = '\n\n' + '='.repeat(40) + '\n\n'
      const header = `Zbiorczy eksport zleceń${filterAssortment ? ` — asortyment: ${filterAssortment}` : ''} (${filtered.length} zleceń)\n${'='.repeat(40)}\n\n`
      const text = header + blocks.join(divider)

      try {
        await navigator.clipboard.writeText(text)
        setBulkCopyStatus('ok')
        setBulkFallbackText(null)
      } catch {
        setBulkCopyStatus('fail')
        setBulkFallbackText(text)
      }
    } catch {
      // blad pobrania danych (np. siec) - nie mamy tekstu do fallbacku, tylko status
      setBulkCopyStatus('fail')
    } finally {
      setTimeout(() => setBulkCopyStatus('idle'), 2500)
    }
  }

  const handleExportExcel = async () => {
    if (filtered.length === 0) return
    setExportingExcel(true)
    setExportError('')
    try {
      const jobIds = filtered.map(j => j.id)
      const [ExcelJS, allComponents, allHistory] = await Promise.all([
        loadExcelJS(),
        fetchComponentsForJobs(jobIds),
        fetchHistoryForJobs(jobIds)
      ])
      const componentsByJob = new Map<string, ProductionJobComponent[]>()
      allComponents.forEach(c => {
        const arr = componentsByJob.get(c.job_id) ?? []
        arr.push(c)
        componentsByJob.set(c.job_id, arr)
      })

      // Same month/year ordering as the list, including exports.
      const sortedJobs = filtered.slice().sort(compareProductionJobs)

      const wb = new ExcelJS.Workbook()
      wb.creator = 'MargoLine MES'
      wb.created = new Date()

      // Podsumowanie - jeden wiersz na zlecenie, chronologicznie: dnia po dniu,
      // zmiana po zmianie, jaki automat montowal jaki asortyment i ile sztuk -
      // ten sam widok co glowna tabela na ekranie, ale w jednym, czytelnym arkuszu
      // zamiast rozproszony po kolumnach w arkuszu "Zlecenia" (kszaltki).
      const summaryWs = wb.addWorksheet('Podsumowanie')
      const summaryColumns = ['Data', 'Zmiana', 'Automat', 'Asortyment', 'Ilość szt.', 'Numer zlecenia', 'Seria', 'Operator', 'Status']
      const summaryWidths = [12, 9, 16, 22, 12, 16, 14, 20, 14]
      summaryWs.mergeCells(1, 1, 1, summaryColumns.length)
      const summaryTitle = summaryWs.getCell(1, 1)
      summaryTitle.value = 'Podsumowanie produkcji — miesiące zleceń od najnowszych'
      summaryTitle.font = { name: 'Arial', bold: true, size: 13, color: { argb: GOLD } }
      summaryTitle.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } }
      summaryTitle.alignment = { horizontal: 'center', vertical: 'middle' }
      summaryWs.getRow(1).height = 26

      const summaryHeaderRow = 3
      summaryColumns.forEach((label, ci) => {
        const cell = summaryWs.getCell(summaryHeaderRow, ci + 1)
        cell.value = label
        cell.font = { name: 'Arial', bold: true, color: { argb: GOLD }, size: 9 }
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } }
        cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
        summaryWs.getColumn(ci + 1).width = summaryWidths[ci]
      })

      const chronological = filtered.slice().sort(compareProductionJobs)
      let summaryRow = summaryHeaderRow + 1
      chronological.forEach((job, ri) => {
        const stripeColor = ri % 2 === 0 ? 'FFF3F4F6' : 'FFFFFFFF'
        const cells: (string | number)[] = [
          new Date(job.started_at).toLocaleDateString('pl-PL', { day: '2-digit', month: '2-digit', year: 'numeric' }),
          job.shift_type ?? '—',
          one(job.machine)?.name ?? '—',
          job.assortment_name,
          job.calculated_qty.toLocaleString('pl-PL'),
          job.order_number,
          seriesOf(job),
          one(job.operator)?.full_name ?? '—',
          job.status === 'confirmed' ? 'Zatwierdzone' : 'W trakcie'
        ]
        cells.forEach((value, ci) => {
          const cell = summaryWs.getCell(summaryRow, ci + 1)
          cell.value = value
          cell.font = { name: 'Arial', size: 9, bold: ci === 4 }
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: stripeColor } }
          cell.alignment = { horizontal: ci === 4 ? 'right' : 'left', vertical: 'middle' }
          cell.border = THIN_BORDER
        })
        summaryRow += 1
      })
      summaryWs.views = [{ state: 'frozen', ySplit: summaryHeaderRow }]

      const ws = wb.addWorksheet('Zlecenia')

      const metaLabels = ['Numer zlecenia', 'Seria', 'Automat', 'Zmiana', 'Operator', 'Start', 'Ilość szt.', 'Status']
      const firstDataCol = 2
      const titleText = filterAssortment ? `Zlecenia produkcyjne — ${filterAssortment}` : 'Zlecenia produkcyjne'

      ws.mergeCells(1, 1, 1, Math.max(sortedJobs.length + 1, 2))
      const title = ws.getCell(1, 1)
      title.value = titleText
      title.font = { name: 'Arial', bold: true, size: 13, color: { argb: GOLD } }
      title.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } }
      title.alignment = { horizontal: 'center', vertical: 'middle' }
      ws.getRow(1).height = 26

      if (sortedJobs.length === 0) {
        const cell = ws.getCell(3, 1)
        cell.value = 'Brak zleceń dla wybranych filtrów.'
        cell.font = { name: 'Arial', italic: true, size: 9, color: { argb: 'FF6B7280' } }
      } else {
        const metaHeaderRow = 3
        const standardStartRow = metaHeaderRow + metaLabels.length + 1
        const drenStartRow = standardStartRow + 1 + STANDARD_COMPONENTS.length + 1

        ws.getColumn(1).width = 26
        sortedJobs.forEach((_, ci) => { ws.getColumn(firstDataCol + ci).width = 18 })

        // Gruba zlota linia na koncu bloku kolumn kazdego asortymentu - oddziela
        // wizualnie np. "IS PRO 150 cm" od "IS PRO AIR PASS 150 cm".
        const groupEndBorder = { style: 'medium' as const, color: { argb: GOLD } }
        const isLastOfGroup = sortedJobs.map((job, ci) => {
          const next = sortedJobs[ci + 1]
          return !next || next.assortment_name !== job.assortment_name
        })

        metaLabels.forEach((label, ri) => {
          const cell = ws.getCell(metaHeaderRow + ri, 1)
          cell.value = label
          cell.font = { name: 'Arial', bold: true, color: { argb: GOLD }, size: 9 }
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } }
          cell.alignment = { vertical: 'middle' }
        })

        sortedJobs.forEach((job, ci) => {
          const col = firstDataCol + ci
          const metaValues = [
            job.order_number,
            seriesOf(job),
            one(job.machine)?.name ?? '—',
            job.shift_type ?? '—',
            one(job.operator)?.full_name ?? '—',
            new Date(job.started_at).toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
            job.calculated_qty.toLocaleString('pl-PL'),
            job.status === 'confirmed' ? 'Zatwierdzone' : 'W trakcie'
          ]
          metaValues.forEach((value, ri) => {
            const cell = ws.getCell(metaHeaderRow + ri, col)
            cell.value = value
            cell.font = { name: 'Arial', bold: true, size: 9, color: { argb: 'FFE5E9F2' } }
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF24345A' } }
            cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
            if (isLastOfGroup[ci]) cell.border = { right: groupEndBorder }
          })
        })

        const renderSection = (sectionTitle: string, startRow: number, defs: typeof STANDARD_COMPONENTS) => {
          const sectionCell = ws.getCell(startRow, 1)
          sectionCell.value = sectionTitle
          sectionCell.font = { name: 'Arial', bold: true, color: { argb: GOLD }, size: 9 }
          sectionCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } }
          sortedJobs.forEach((_, ci) => {
            const cell = ws.getCell(startRow, firstDataCol + ci)
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } }
            if (isLastOfGroup[ci]) cell.border = { right: groupEndBorder }
          })

          defs.forEach((def, ri) => {
            const row = startRow + 1 + ri
            const stripeColor = ri % 2 === 0 ? 'FFF3F4F6' : 'FFFFFFFF'

            const labelCell = ws.getCell(row, 1)
            labelCell.value = def.label
            labelCell.font = { name: 'Arial', bold: true, size: 9 }
            labelCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: stripeColor } }
            labelCell.alignment = { vertical: 'middle' }
            labelCell.border = THIN_BORDER

            sortedJobs.forEach((job, ci) => {
              const col = firstDataCol + ci
              const comp = componentsByJob.get(job.id)?.find(c => c.component_key === def.key)
              const cell = ws.getCell(row, col)
              const batches = comp ? collectComponentBatches([comp], allHistory)[0]?.batches ?? [] : []
              cell.value = batches.join('\n')
              ws.getRow(row).height = Math.max(ws.getRow(row).height ?? 20, batches.length * 14 + 8)
              cell.font = { name: 'Arial', size: 9 }
              cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: stripeColor } }
              cell.alignment = { horizontal: 'left', vertical: 'middle', wrapText: true }
              cell.border = isLastOfGroup[ci] ? { ...THIN_BORDER, right: groupEndBorder } : THIN_BORDER
            })
          })
        }

        renderSection('Półfabrykaty', standardStartRow, STANDARD_COMPONENTS)
        renderSection('Dren', drenStartRow, DREN_COMPONENTS)

        ws.views = [{ state: 'frozen', xSplit: 1, ySplit: metaHeaderRow - 1 }]
      }

      const buffer = await wb.xlsx.writeBuffer()
      const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `Zlecenia-produkcyjne_${new Date().toISOString().slice(0, 10)}.xlsx`
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
    } catch (e) {
      setExportError(e instanceof Error ? e.message : 'Nie udało się przygotować pliku Excel.')
    } finally {
      setExportingExcel(false)
    }
  }

  const handleCopy = async () => {
    if (!selectedJob) return
    const text = formatJobCopyText({
      job: selectedJob,
      machineName: one(selectedJob.machine)?.name ?? '—',
      operatorName: one(selectedJob.operator)?.full_name ?? '—',
      components,
      history: history.map(h => ({
        ...h,
        component_label: components.find(c => c.id === h.component_id)?.component_label,
        changed_by_name: one(h.changed_by_profile)?.full_name ?? '—'
      }))
    })
    try {
      await navigator.clipboard.writeText(text)
      setCopyStatus('ok')
      setFallbackText(null)
    } catch {
      setCopyStatus('fail')
      setFallbackText(text)
    }
    setTimeout(() => setCopyStatus('idle'), 2500)
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white">Zlecenia produkcyjne</h1>
          <p className="text-navy-400 mt-1">{jobs.length} zleceń</p>
        </div>
      </div>

      <NewMachineJob jobs={jobs} onCreated={() => { void load(); setBoardKey(k => k + 1) }} onQueued={() => setBoardKey(k => k + 1)} />

      <ProductionBoard jobs={jobs} refreshKey={boardKey} onChanged={() => { void load() }} onProgress={setProgress}
        onOpenJob={id => { const job = jobs.find(j => j.id === id); if (job) void openDetail(job) }} />

      <div className="flex flex-wrap items-center gap-3">
        <select aria-label="Miesiąc z numeru zlecenia" value={filterMonth} onChange={e => setFilterMonth(e.target.value)} className="input w-auto">
          <option value="">Wszystkie miesiące</option>
          {monthOptions.map(month => <option key={month} value={month}>{month.slice(5)}/{month.slice(0, 4)}</option>)}
        </select>
        <input
          value={search} onChange={e => setSearch(e.target.value)}
          placeholder="Szukaj po numerze zlecenia, serii, asortymencie, automacie..."
          className="input w-full max-w-md"
        />
        <select value={filterAssortment} onChange={e => setFilterAssortment(e.target.value)} className="input w-auto">
          <option value="">Wszystkie asortymenty</option>
          {assortmentOptions.map(a => <option key={a} value={a}>{a}</option>)}
        </select>
        <button
          onClick={handleExportExcel}
          disabled={exportingExcel || filtered.length === 0}
          className="btn-primary whitespace-nowrap disabled:opacity-40"
        >
          {exportingExcel ? 'Generowanie...' : `📊 Eksportuj do Excela (${filtered.length})`}
        </button>
        <button
          onClick={handleBulkCopy}
          disabled={bulkCopyStatus === 'loading' || filtered.length === 0}
          className="btn-secondary whitespace-nowrap disabled:opacity-40"
        >
          {bulkCopyStatus === 'loading' ? 'Pobieranie...'
            : bulkCopyStatus === 'ok' ? 'Skopiowano ✓'
            : bulkCopyStatus === 'fail' ? 'Nie udało się — zaznacz poniżej'
            : `Kopiuj wszystkie widoczne (${filtered.length})`}
        </button>
      </div>

      {exportError && (
        <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-300">{exportError}</div>
      )}

      {bulkFallbackText && (
        <textarea readOnly value={bulkFallbackText} onClick={e => (e.target as HTMLTextAreaElement).select()}
          className="input font-mono text-xs min-h-[160px] w-full" />
      )}

      {loadError && (
        <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-300">
          {loadError} <button onClick={load} className="underline">Ponów pobieranie</button>
        </div>
      )}

      <p className="text-sm text-navy-400">Miesiące od najnowszych według numeru zlecenia: Z/numer/miesiąc/rok. Wybierz zlecenie, aby skopiować serie do Excela.</p>

      <div className="card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-navy-700">
                {['Numer zlecenia', 'Seria', 'Automat', 'Zmiana', 'Operator', 'Asortyment', 'Ilość szt.', 'Realizacja', 'Start', 'Status'].map(h => (
                  <th key={h} className="text-left py-3 px-4 text-xs font-bold text-navy-400 uppercase tracking-wider whitespace-nowrap">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={10} className="text-center py-8 text-navy-500">Ładowanie...</td></tr>
              ) : filtered.length === 0 ? (
                <tr><td colSpan={10} className="text-center py-8 text-navy-500">Brak zleceń</td></tr>
              ) : filtered.map((job, index) => (
                <Fragment key={job.id}>
                {(index === 0 || productionJobPeriod(filtered[index - 1].order_number)?.key !== productionJobPeriod(job.order_number)?.key) && (
                  <tr className="bg-navy-700/50"><td colSpan={10} className="px-4 py-3 font-bold text-brand">{productionJobPeriod(job.order_number)?.label ?? 'Bez rozpoznanego miesiąca'}</td></tr>
                )}
                <tr key={job.id} onClick={() => openDetail(job)}
                  className="border-b border-navy-800 hover:bg-navy-800/50 cursor-pointer">
                  <td className="py-2.5 px-4 font-mono text-white">{job.order_number}</td>
                  <td className="py-2.5 px-4 font-mono text-navy-300 text-xs max-w-[220px]">{seriesOf(job)}</td>
                  <td className="py-2.5 px-4"><span className="status-info text-xs">{one(job.machine)?.name ?? '—'}</span></td>
                  <td className="py-2.5 px-4 font-bold text-white">{job.shift_type}</td>
                  <td className="py-2.5 px-4 text-navy-200">{one(job.operator)?.full_name ?? '—'}</td>
                  <td className="py-2.5 px-4 text-navy-200">{job.assortment_name}</td>
                  <td className="py-2.5 px-4 font-mono font-bold text-white">{job.calculated_qty.toLocaleString('pl-PL')}</td>
                  <td className="py-2.5 px-4">{progress[job.id] !== undefined && job.status === 'active'
                    ? <JobProgressBar compact used={progress[job.id]} total={job.label_count} multiplier={job.multiplier} />
                    : <span className="text-navy-600">—</span>}</td>
                  <td className="py-2.5 px-4 font-mono text-xs text-navy-400">{new Date(job.started_at).toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</td>
                  <td className="py-2.5 px-4">
                    <span className={cn(
                      'text-[10px] font-bold uppercase tracking-wider px-2 py-1 rounded-lg border',
                      job.status === 'confirmed' ? 'border-green-500/30 bg-green-500/10 text-green-400' : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                    )}>
                      {job.status === 'confirmed' ? 'Zatwierdzone' : 'W trakcie'}
                    </span>
                    {job.status === 'confirmed' && job.confirmed_at && (
                      <time dateTime={job.confirmed_at} className="mt-1 block whitespace-nowrap text-xs text-navy-300">
                        {formatDateTime(job.confirmed_at)}
                      </time>
                    )}
                  </td>
                </tr>
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {selectedJob && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: 'rgba(7,8,13,0.85)', backdropFilter: 'blur(8px)' }}>
          <div className="bg-navy-800 border border-navy-600 rounded-2xl p-6 w-full max-w-3xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between mb-4">
              <div>
                <h2 className="text-xl font-bold text-white">{selectedJob.order_number}</h2>
                <p className="text-navy-400 text-sm font-mono">{seriesOf(selectedJob)}</p>
              </div>
              <button onClick={() => { detailRequest.current++; setSelectedJob(null) }} disabled={correcting} aria-label="Zamknij zlecenie" className="text-navy-400 hover:text-white text-xl leading-none">✕</button>
            </div>

            {detailLoading ? (
              <div className="text-center py-8 text-navy-500">Ładowanie...</div>
            ) : detailError ? (
              <div role="alert" className="space-y-3 text-sm text-red-300">
                <p>{detailError}</p>
                <button onClick={() => openDetail(selectedJob)} className="btn-secondary">Ponów pobieranie</button>
              </div>
            ) : (
              <div className="space-y-5">
                {labelPrinting && detailProgress !== null && (
                  <div className="rounded-xl border border-navy-600 bg-navy-900/60 p-4" aria-label="Realizacja zlecenia w oknie">
                    <JobProgressBar used={detailProgress} total={selectedJob.label_count} multiplier={selectedJob.multiplier} />
                  </div>
                )}
                {labelPrinting && (
                  <div className="space-y-3">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-navy-400">Etykiety</h3>
                    <JobPrintHistory key={`h-${selectedJob.id}`} jobId={selectedJob.id} job={{ ...selectedJob, machineName: one(selectedJob.machine)?.name ?? '—', machineCode: one(selectedJob.machine)?.code, operatorName: one(selectedJob.operator)?.full_name ?? '' }} components={components} />
                    <JobLabelPrint key={selectedJob.id} jobId={selectedJob.id} job={{ ...selectedJob, machineName: one(selectedJob.machine)?.name ?? '—', machineCode: one(selectedJob.machine)?.code, operatorName: one(selectedJob.operator)?.full_name ?? '' }} components={components} />
                    {/* Kierownik może poprawić numer dnia produkcyjnego (serii) automatu tego zlecenia. */}
                    <details className="rounded-xl border border-navy-700 px-4 py-3">
                    <summary className="cursor-pointer text-sm font-semibold text-navy-300 hover:text-white select-none">Dzień produkcyjny (seria) automatu</summary>
                    <MachineLabelSettings key={selectedJob.machine_id} machineId={selectedJob.machine_id} machineName={one(selectedJob.machine)?.name ?? 'automat'} />
                    </details>
                  </div>
                )}
                <div className="space-y-3">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-navy-400">Dane zlecenia</h3>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-sm">
                  {seriesRanges[selectedJob.id] && (
                    <div className="col-span-2 sm:col-span-3 rounded-xl border border-brand/30 bg-brand/5 p-3" aria-label="Serie wyrobu w zleceniu">
                      <div className="flex items-center justify-between gap-3">
                        <div className="text-navy-400 text-xs">Serie wyrobu (pojemniki) — {seriesRanges[selectedJob.id].containers} szt. etykiet</div>
                        <button className="btn-secondary text-xs px-2 py-1" onClick={() => {
                          void navigator.clipboard.writeText(seriesRanges[selectedJob.id].ranges).then(() => { setRangesCopied(true); setTimeout(() => setRangesCopied(false), 2000) })
                        }}>{rangesCopied ? 'Skopiowano ✓' : 'Kopiuj'}</button>
                      </div>
                      <div className="font-mono text-white font-bold mt-1 break-words">{seriesRanges[selectedJob.id].ranges}</div>
                    </div>
                  )}
                  <div><div className="text-navy-500 text-xs">Automat</div><div className="text-white">{one(selectedJob.machine)?.name ?? '—'}</div></div>
                  <div><div className="text-navy-500 text-xs">Zmiana</div><div className="text-white">{selectedJob.shift_type}</div></div>
                  <div><div className="text-navy-500 text-xs">Operator</div><div className="text-white">{one(selectedJob.operator)?.full_name ?? '—'}</div></div>
                  <div><div className="text-navy-500 text-xs">Asortyment</div><div className="text-white">{selectedJob.assortment_name}</div></div>
                  <div><div className="text-navy-500 text-xs">Liczba etykiet</div><div className="font-mono text-white">{selectedJob.label_count}</div></div>
                  <div><div className="text-navy-500 text-xs">Przelicznik</div><div className="font-mono text-white">{selectedJob.multiplier}</div></div>
                  <div><div className="text-navy-500 text-xs">Ilość sztuk</div><div className="font-mono text-brand font-bold">{selectedJob.calculated_qty.toLocaleString('pl-PL')}</div></div>
                  <div className="col-span-2"><div className="text-navy-500 text-xs">Start</div><div className="text-white">{new Date(selectedJob.started_at).toLocaleString('pl-PL')}</div></div>
                  {selectedJob.status === 'confirmed' && selectedJob.confirmed_at && (
                    <div className="col-span-2">
                      <div className="text-navy-500 text-xs">Data zatwierdzenia</div>
                      <time dateTime={selectedJob.confirmed_at} className="text-white">{formatDateTime(selectedJob.confirmed_at)}</time>
                    </div>
                  )}
                </div>

                <div className="rounded-xl border border-navy-600 p-4 space-y-3">
                  {!correction ? <button className="btn-secondary" onClick={() => {
                    setCorrectionError('')
                    setCorrection({ order: selectedJob.order_number, assortment: selectedJob.assortment_name, labels: String(selectedJob.label_count), reason: '' })
                  }}>Korekta zlecenia</button> : <form className="space-y-3" onSubmit={event => { event.preventDefault(); void saveCorrection() }}>
                    <h3 className="font-bold text-white">Korekta zlecenia</h3>
                    <label className="label">Numer zlecenia<input required disabled={correcting} className="input mt-1" value={correction.order} onChange={e => setCorrection({ ...correction, order: e.target.value })} /></label>
                    <label className="label">Asortyment<select required disabled={correcting} className="input mt-1" value={correction.assortment} onChange={e => setCorrection({ ...correction, assortment: e.target.value })}>
                      <option value="">Wybierz asortyment...</option>
                      {ASSORTMENTS.map(a => <option key={a.name} value={a.name}>{a.name}</option>)}
                    </select></label>
                    <label className="label">Liczba etykiet<input required disabled={correcting} type="number" min="1" step="1" className="input mt-1" value={correction.labels} onChange={e => setCorrection({ ...correction, labels: e.target.value })} /></label>
                    <p className="text-sm text-brand">Ilość sztuk: {calculateQty(Number(correction.labels) || 0, ASSORTMENTS.find(a => a.name === correction.assortment)?.multiplier ?? 0).toLocaleString('pl-PL')}</p>
                    <label className="label">Powód korekty<textarea required minLength={15} disabled={correcting} className="input mt-1" value={correction.reason} onChange={e => setCorrection({ ...correction, reason: e.target.value })} placeholder="Minimum 15 znaków" /></label>
                    <p className="text-xs text-navy-400">Korekta obejmuje również zatwierdzone zlecenia. Powód i poprzednie dane zostaną zapisane w rejestrze zmian.</p>
                    <div className="flex gap-2"><button disabled={correcting} className="btn-primary">{correcting ? 'Zapisywanie...' : 'Zapisz korektę'}</button><button type="button" disabled={correcting} className="btn-secondary" onClick={() => setCorrection(null)}>Anuluj</button></div>
                  </form>}
                  {correctionError && <p role="alert" className="text-sm text-red-300">{correctionError}</p>}
                </div>
                </div>
                <div>
                  <h3 className="text-base font-bold text-white mb-1">Półfabrykaty użyte w tym zleceniu</h3>
                  <p className="text-sm text-navy-400 mb-3">Serie posortowane rosnąco, bez powtórzeń — także z wymian. Przycisk kopiuje wszystkie serie półfabrykatu do jednej komórki Excela, oddzielone średnikami. Dren zbiera serie ze wszystkich stacji tego zlecenia.</p>
                  {componentCopyError && <p role="alert" className="text-sm text-amber-300 mb-3">Nie udało się skopiować. Kliknij pole z numerami i skopiuj zaznaczony tekst ręcznie.</p>}
                  <div className="space-y-3">
                    {batchGroups.length === 0 && <p className="text-sm text-navy-400">Nie wpisano jeszcze numerów serii półfabrykatów dla tego zlecenia.</p>}
                    {batchGroups.map(group => (
                      <div key={group.key} className="rounded-xl border border-navy-700 p-3 space-y-2">
                        <div className="flex items-center justify-between gap-3">
                          <span className="text-sm font-semibold text-white">{group.label}</span>
                          <button className="btn-secondary text-xs shrink-0"
                            onClick={() => copyComponentBatches(group.key, group.batches)}>
                            {copiedComponent === group.key ? 'Skopiowano ✓' : 'Kopiuj do komórki Excela'}
                          </button>
                        </div>
                        <textarea readOnly aria-label={`Numery serii: ${group.label}`} value={formatBatchCell(group.batches)} rows={2}
                          onClick={event => event.currentTarget.select()} className="input font-mono text-sm w-full" />
                      </div>
                    ))}
                  </div>
                </div>
                {history.length > 0 && (
                  <details className="rounded-xl border border-navy-700 px-4 py-3 group">
                    <summary className="cursor-pointer text-sm font-semibold text-navy-300 hover:text-white select-none">Historia wymian półfabrykatów ({history.length})</summary>
                    <div className="mt-3">
                    <div className="space-y-1.5">
                      {history.map(h => (
                        <div key={h.id} className="text-xs text-navy-300">
                          {new Date(h.changed_at).toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}{' '}
                          <span className="text-white font-semibold">{components.find(c => c.id === h.component_id)?.component_label ?? '—'}</span>
                          {' '}z <span className="font-mono">{h.previous_batch_number ?? '—'}</span> na <span className="font-mono text-white">{h.new_batch_number}</span>
                          {' '}· {one(h.changed_by_profile)?.full_name ?? '—'}
                        </div>
                      ))}
                    </div>
                  </div>
                  </details>
                )}

                <button onClick={handleCopy} className="btn-primary w-full py-3">
                  {copyStatus === 'ok' ? 'Skopiowano ✓' : copyStatus === 'fail' ? 'Nie udało się skopiować — zaznacz poniżej' : 'Kopiuj dane zlecenia'}
                </button>

                {fallbackText && (
                  <textarea readOnly value={fallbackText} onClick={e => (e.target as HTMLTextAreaElement).select()}
                    className="input font-mono text-xs min-h-[160px]" />
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

