import { useEffect, useRef, useState, type ReactNode } from 'react'
import { X } from 'lucide-react'
import type { IScannerControls } from '@zxing/browser'
import { isPlausibleBatchNumber } from '@/lib/productionJobs'
import { AIM_AREA, decodeBarcodeOrientations } from '@/lib/barcodeOrientation'

// Kody czytane systemowym czytnikiem przeglądarki (BarcodeDetector: Chrome na Androidzie, Safari na iPadOS 17+):
// kody kreskowe serii (półfabrykaty, dreny) + QR etykiet miejsc poka-yoke.
const NATIVE_FORMATS = ['code_128', 'code_39', 'code_93', 'codabar', 'ean_13', 'ean_8', 'itf', 'upc_a', 'upc_e', 'qr_code']

interface NativeBarcodeDetector { detect(source: HTMLVideoElement): Promise<{ rawValue: string }[]> }
interface NativeBarcodeDetectorClass {
  new (options: { formats: string[] }): NativeBarcodeDetector
  getSupportedFormats?: () => Promise<string[]>
}

/** Systemowy czytnik kodów, jeśli przeglądarka go ma i obsługuje Code 128; inaczej null (zostaje zxing). */
async function nativeDetector(): Promise<NativeBarcodeDetector | null> {
  const Detector = (window as unknown as { BarcodeDetector?: NativeBarcodeDetectorClass }).BarcodeDetector
  if (!Detector) return null
  try {
    const supported = await Detector.getSupportedFormats?.() ?? NATIVE_FORMATS
    const formats = NATIVE_FORMATS.filter(format => supported.includes(format))
    return formats.includes('code_128') ? new Detector({ formats }) : null
  } catch {
    return null
  }
}

// continuous = skanowanie poka-yoke (migracja 099): aparat zostaje włączony, każdy odczytany kod (etykieta miejsca
// albo seria) trafia do onDetected; ten sam kod jest pomijany przez 2,5 s, żeby jedna etykieta nie liczyła się kilka razy.
export default function DrenBarcodeScanner({ label, onDetected, onClose, continuous = false, hint, children }: {
  label: string
  onDetected: (value: string) => void
  onClose: () => void
  continuous?: boolean
  hint?: string
  children?: ReactNode
}) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const [error, setError] = useState('')
  const [ready, setReady] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const callbacks = useRef({ onDetected, onClose, continuous })
  callbacks.current = { onDetected, onClose, continuous }

  useEffect(() => {
    let disposed = false
    let detected = false
    let lastValue = ''
    let lastAt = 0
    let stream: MediaStream | undefined
    let controls: IScannerControls | undefined
    const stop = () => {
      controls?.stop()
      stream?.getTracks().forEach(track => track.stop())
    }
    const start = async () => {
      setError('')
      setReady(false)
      try {
        if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
          throw new Error('Aparat wymaga otwarcia aplikacji przez HTTPS w przeglądarce obsługującej kamerę.')
        }
        // Najwyższa rozdzielczość, jaką ma aparat (do 4K): cienkie kreski etykiety mają wtedy więcej pikseli.
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } }
        })
        if (disposed) { stop(); return }
        // Ciągła ostrość (jeśli aparat ją obsługuje) - etykieta trzymana blisko jest wtedy ostra.
        const [track] = stream.getVideoTracks?.() ?? []
        void track?.applyConstraints?.({ advanced: [{ focusMode: 'continuous' }] } as unknown as MediaTrackConstraints)?.catch(() => {})
        // true = skanowanie zakończone (tryb jednorazowy: poprawna seria).
        const handleValue = (raw: string): boolean => {
          if (disposed || detected) return true
          const value = raw.trim()
          if (callbacks.current.continuous) {
            if (!value || /[\r\n\x00-\x1f]/.test(value)) return false
            const now = Date.now()
            if (value === lastValue && now - lastAt < 2500) return false
            lastValue = value
            lastAt = now
            callbacks.current.onDetected(value)
            return false
          }
          if (!isPlausibleBatchNumber(value) || /[\r\n\x00-\x1f]/.test(value)) {
            setError('Kod nie zawiera poprawnego numeru serii. Zeskanuj etykietę ponownie.')
            return false
          }
          detected = true
          stop()
          callbacks.current.onDetected(value)
          return true
        }

        const detector = await nativeDetector()
        if (disposed) { stop(); return }
        if (detector) {
          const video = videoRef.current!
          video.srcObject = stream
          await video.play().catch(() => {})
          if (disposed) { stop(); return }
          let timer: ReturnType<typeof setTimeout> | undefined
          let stopped = false
          const tick = async () => {
            if (stopped || disposed || detected) return
            try {
              if (video.readyState >= 2) {
                for (const code of await detector.detect(video)) {
                  if (handleValue(code.rawValue)) return
                }
              }
            } catch {
              // pojedyncza nieudana klatka - próbuj dalej
            }
            if (!stopped) timer = setTimeout(() => { void tick() }, 120)
          }
          controls = { stop: () => { stopped = true; clearTimeout(timer) } } as IScannerControls
          void tick()
          setReady(true)
          return
        }

        const { BrowserMultiFormatReader, HTMLCanvasElementLuminanceSource } = await import('@zxing/browser')
        const { BarcodeFormat, BinaryBitmap, DecodeHintType, HybridBinarizer, NotFoundException } = await import('@zxing/library')
        if (disposed) { stop(); return }
        class DrenReader extends BrowserMultiFormatReader {
          // Własna bitmapa bez obrotu w bibliotece: obrót z @zxing/browser 0.2.1 rzuca błąd (patrz niżej), obrót o 90°
          // robi decodeBarcodeOrientations.
          private decodeFrame(frame: HTMLCanvasElement) {
            const source = new HTMLCanvasElementLuminanceSource(frame)
            source.isRotateSupported = () => false
            return this.decodeBitmap(new BinaryBitmap(new HybridBinarizer(source)))
          }
          decodeFromCanvas(canvas: HTMLCanvasElement) {
            try {
              return decodeBarcodeOrientations(canvas, frame => this.decodeFrame(frame))
            } catch (cause) {
              // Pętla aparatu w @zxing/browser kończy skanowanie przy każdym błędzie innym niż „nie znaleziono kodu”.
              // Klatka bez kodu nie może zatrzymać aparatu, więc każdy błąd odczytu klatki = próbuj dalej.
              throw cause instanceof NotFoundException ? cause : new NotFoundException()
            }
          }
        }
        // TRY_HARDER: czytnik sprawdza wszystkie linie obrazu, nie tylko ~15 przy środku - cienki kod poza środkiem
        // też się odczyta. Obrót przy tej podpowiedzi jest wyłączony w decodeFrame.
        const formats = [
          BarcodeFormat.CODE_128, BarcodeFormat.CODE_39, BarcodeFormat.CODE_93, BarcodeFormat.CODABAR, BarcodeFormat.EAN_13,
          BarcodeFormat.EAN_8, BarcodeFormat.ITF, BarcodeFormat.UPC_A, BarcodeFormat.UPC_E, BarcodeFormat.QR_CODE,
        ]
        const reader = new DrenReader(new Map<number, unknown>([[DecodeHintType.TRY_HARDER, true], [DecodeHintType.POSSIBLE_FORMATS, formats]]), {
          delayBetweenScanAttempts: 150,
          delayBetweenScanSuccess: 500
        })
        controls = await reader.decodeFromStream(stream, videoRef.current!, (result, _error, scannerControls) => {
          if (!result || disposed || detected) return
          if (handleValue(result.getText())) scannerControls.stop()
        })
        if (disposed || detected) { stop(); return }
        setReady(true)
      } catch (cause) {
        stop()
        if (disposed) return
        const name = cause instanceof Error ? cause.name : ''
        setError(name === 'NotAllowedError'
          ? 'Brak dostępu do aparatu. Zezwól na używanie kamery w ustawieniach przeglądarki i spróbuj ponownie.'
          : name === 'NotFoundError'
            ? 'Nie znaleziono aparatu. Otwórz aplikację na telefonie lub urządzeniu z kamerą.'
            : name === 'NotReadableError'
              ? 'Aparat jest zajęty. Zamknij inne aplikacje korzystające z kamery i spróbuj ponownie.'
              : cause instanceof Error ? cause.message : 'Nie udało się uruchomić aparatu. Spróbuj ponownie.')
      }
    }
    void start()
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') callbacks.current.onClose() }
    const onVisibility = () => { if (document.hidden) callbacks.current.onClose() }
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      disposed = true
      stop()
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [attempt])

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/90">
      <div role="dialog" aria-modal="true" aria-labelledby="dren-scanner-title" className="w-full max-w-lg rounded-2xl border border-navy-600 bg-navy-800 p-5 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <h2 id="dren-scanner-title" className="text-lg font-bold text-white">Skanuj kod — {label}</h2>
          <button onClick={onClose} aria-label="Zamknij skaner" className="btn-secondary p-2" autoFocus><X size={20} /></button>
        </div>
        <p className="text-sm text-navy-300">{hint ?? 'Skieruj aparat na kod kreskowy z numerem serii. Po odczycie sprawdź numer i zatwierdź zapis.'}</p>
        <div className="relative">
          <video ref={videoRef} muted autoPlay playsInline className="w-full rounded-xl bg-black aspect-video object-contain" />
          {/* Celownik: środek kadru, który czytnik dodatkowo sprawdza w powiększeniu. */}
          <div aria-hidden className="pointer-events-none absolute rounded-lg border-2 border-amber-400/80"
            style={{ inset: `${((1 - AIM_AREA) / 2) * 100}%` }} />
        </div>
        {!ready && !error && <p role="status" className="text-sm text-navy-300">Uruchamianie aparatu...</p>}
        {ready && !error && <p role="status" className="text-sm text-navy-300">Umieść kod w żółtej ramce, z jasnym marginesem po obu stronach, i przytrzymaj tablet nieruchomo. Kod może być poziomo lub pionowo.</p>}
        {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
        {children}
        {error && <button onClick={() => setAttempt(value => value + 1)} className="btn-primary w-full">Spróbuj ponownie</button>}
        <button onClick={onClose} className="btn-secondary w-full">{continuous ? 'Zakończ skanowanie' : 'Anuluj skanowanie'}</button>
      </div>
    </div>
  )
}
