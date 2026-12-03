// Zasady wyświetlania powiadomień o zmianie serii półfabrykatu (ProductionJobNotifications).

/** Pokazujemy tylko powiadomienia z ostatnich minut - starsze są nieaktualne i oznaczane jako odczytane. */
export const FRESH_MINUTES = 15
/** Po tylu sekundach od pojawienia się na ekranie powiadomienie znika samo (i jest oznaczane jako odczytane). */
export const AUTO_HIDE_SECONDS = 30
/** Co ile sekund sprawdzamy nowe powiadomienia (działa także bez Realtime w bazie). */
export const POLL_SECONDS = 10
/** Ile powiadomień naraz na ekranie - reszta czeka w kolejce. */
export const MAX_VISIBLE = 3

export function freshSince(now: Date = new Date()): string {
  return new Date(now.getTime() - FRESH_MINUTES * 60_000).toISOString()
}

export function isFresh(createdAt: string, now: Date = new Date()): boolean {
  const t = new Date(createdAt).getTime()
  return !Number.isNaN(t) && now.getTime() - t <= FRESH_MINUTES * 60_000
}

/** Ile ms zostało do automatycznego ukrycia powiadomienia, które pojawiło się na ekranie o `shownAt`. */
export function hideInMs(shownAt: number, now: number = Date.now()): number {
  return Math.max(0, shownAt + AUTO_HIDE_SECONDS * 1000 - now)
}
