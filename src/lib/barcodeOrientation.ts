// Czytnik 1D przeszukuje obraz wzdłuż wierszy, więc kod trzymany pionowo czyta dopiero po obróceniu klatki o 90°.
// Kod mały w kadrze (cienkie kreski, np. etykieta poka-yoke z daleka) czyta się pewniej z wyciętego środka kadru,
// powiększonego 2x - tam celuje operator (ramka na podglądzie aparatu).

/** Część kadru (szerokość i wysokość) wycinana ze środka; ta sama wartość rysuje ramkę celownika na podglądzie. */
export const AIM_AREA = 0.6
// Powyżej tej liczby pikseli wycinek nie jest już powiększany (koszt odczytu na tablecie).
const UPSCALE_MAX_PIXELS = 1_600_000
// Klatki większe niż ok. 1080p (aparat 4K) czytane są tylko ze środka - cały kadr 4K jest za wolny na tablecie.
const FULL_FRAME_MAX_PIXELS = 2_500_000

function rotated(canvas: HTMLCanvasElement): HTMLCanvasElement | null {
  const out = canvas.ownerDocument.createElement('canvas')
  out.width = canvas.height
  out.height = canvas.width
  const context = out.getContext('2d', { willReadFrequently: true })
  if (!context) return null
  context.translate(out.width, 0)
  context.rotate(Math.PI / 2)
  context.drawImage(canvas, 0, 0)
  return out
}

function centerCrop(canvas: HTMLCanvasElement): HTMLCanvasElement | null {
  const sw = Math.round(canvas.width * AIM_AREA)
  const sh = Math.round(canvas.height * AIM_AREA)
  if (sw < 8 || sh < 8) return null
  const scale = sw * sh * 4 <= UPSCALE_MAX_PIXELS ? 2 : 1
  const out = canvas.ownerDocument.createElement('canvas')
  out.width = sw * scale
  out.height = sh * scale
  const context = out.getContext('2d', { willReadFrequently: true })
  if (!context) return null
  context.imageSmoothingEnabled = true
  context.imageSmoothingQuality = 'high'
  context.drawImage(canvas, (canvas.width - sw) / 2, (canvas.height - sh) / 2, sw, sh, 0, 0, out.width, out.height)
  return out
}

/** Próbuje odczytać kod: cały kadr, kadr obrócony, środek kadru (powiększony), środek obrócony. */
export function decodeBarcodeOrientations<T>(canvas: HTMLCanvasElement, decode: (frame: HTMLCanvasElement) => T): T {
  let firstError: unknown
  const attempt = (frame: HTMLCanvasElement | null): { value: T } | null => {
    if (!frame) return null
    try {
      return { value: decode(frame) }
    } catch (error) {
      firstError ??= error
      return null
    }
  }
  if (canvas.width * canvas.height <= FULL_FRAME_MAX_PIXELS) {
    const full = attempt(canvas) ?? attempt(rotated(canvas))
    if (full) return full.value
  }
  const crop = centerCrop(canvas)
  const center = attempt(crop) ?? (crop ? attempt(rotated(crop)) : null)
  if (center) return center.value
  throw firstError ?? new Error('Brak kodu w kadrze.')
}
