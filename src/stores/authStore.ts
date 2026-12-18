import { create } from 'zustand'
import type { User, Session } from '@supabase/supabase-js'
import { supabase, logAudit } from '@/lib/supabase'
import type { Profile, UserRole } from '@/types/database'
import { clearLocalChatPush, disableChatPush } from '@/lib/chatPush'
import { canChooseFunction, roleChoiceKey, roleChoiceState, type AccountFunction } from '@/lib/accountRoles'

interface AuthState {
  user: User | null
  session: Session | null
  profile: Profile | null
  isLoading: boolean
  isInitialized: boolean
  roleChoiceRequired: boolean
  requestRoleChoice: () => void
  selectFunction: (role: AccountFunction) => Promise<{ error: string | null }>
  initialize: () => Promise<void>
  signIn: (email: string, password: string) => Promise<{ error: string | null }>
  signInWithRfid: (rfidUid: string) => Promise<{ error: string | null; fullName?: string }>
  signOut: () => Promise<void>
  refreshProfile: () => Promise<void>
  hasRole: (role: UserRole | UserRole[]) => boolean
}

let authListenerSet = false
let initInFlight: Promise<void> | null = null
let profileRevision = 0
const AUTH_TIMEOUT_MS = 10000

function withTimeout<T>(promise: PromiseLike<T>, message: string): Promise<T> {
  let timeoutId: ReturnType<typeof setTimeout>
  const timeout = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => reject(new Error(message)), AUTH_TIMEOUT_MS)
  })
  return Promise.race([Promise.resolve(promise), timeout]).finally(() => clearTimeout(timeoutId))
}

async function loadProfile(userId: string) {
  const { data, error } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', userId)
    .maybeSingle()

  if (error) throw error
  return data as Profile | null
}

function isUsableProfile(profile: Profile | null) {
  return !!profile && profile.is_active && !profile.deleted_at
}

function mapAuthError(message: string) {
  const normalized = message.toLowerCase()
  if (
    normalized.includes('invalid login credentials') ||
    normalized.includes('invalid_grant') ||
    normalized.includes('email not confirmed') ||
    normalized.includes('invalid credentials')
  ) {
    return 'Nieprawidlowy e-mail lub haslo.'
  }

  return message || 'Blad logowania.'
}

export const useAuthStore = create<AuthState>()((set, get) => ({
  user: null,
  session: null,
  profile: null,
  isLoading: false,
  isInitialized: false,
  roleChoiceRequired: false,
  requestRoleChoice: () => { if (canChooseFunction(get().profile)) set({ roleChoiceRequired: true }) },
  selectFunction: async role => {
    const profile = get().profile
    if (!canChooseFunction(profile)) return { error: 'Nie masz przypisanych obu funkcji.' }
    profileRevision++
    try {
      const { data, error } = await supabase.rpc('switch_operator_manager_role', { p_role: role })
      if (error) return { error: 'Nie udało się zmienić funkcji. Sprawdź połączenie lub skontaktuj się z administratorem.' }
      const updated = data as Profile | null
      if (!updated || updated.id !== profile!.id || updated.role !== role || !canChooseFunction(updated)) {
        return { error: 'Nie udało się potwierdzić wybranej funkcji. Spróbuj ponownie.' }
      }
      if (get().user?.id !== updated.id) return { error: 'Sesja użytkownika uległa zmianie. Zaloguj się ponownie.' }
      sessionStorage.setItem(roleChoiceKey(updated.id), role)
      set({ profile: updated, roleChoiceRequired: false })
      return { error: null }
    } catch {
      return { error: 'Nie udało się połączyć z serwerem. Spróbuj ponownie.' }
    }
  },

  initialize: async () => {
    if (get().isInitialized) return
    if (initInFlight) return initInFlight

    initInFlight = (async () => {
      set({ isLoading: true })

      try {
        const { data: { session } } = await withTimeout(
          supabase.auth.getSession(),
          'Sprawdzanie sesji trwa zbyt dlugo.'
        )
        if (session?.user) {
          const profile = await withTimeout(
            loadProfile(session.user.id),
            'Ladowanie profilu trwa zbyt dlugo.'
          )
          if (isUsableProfile(profile)) {
            set({ user: session.user, session, profile, ...roleChoiceState(profile) })
          } else {
            await supabase.auth.signOut({ scope: 'local' }).catch(() => undefined)
            set({ user: null, session: null, profile: null })
          }
        } else {
          set({ user: null, session: null, profile: null })
        }
      } catch {
        await supabase.auth.signOut({ scope: 'local' }).catch(() => undefined)
        set({ user: null, session: null, profile: null })
      } finally {
        set({ isLoading: false, isInitialized: true })
        initInFlight = null
      }
    })()

    await initInFlight

    if (!authListenerSet) {
      authListenerSet = true
      supabase.auth.onAuthStateChange((event, session) => {
        if (event === 'SIGNED_OUT') {
          void clearLocalChatPush().catch(() => undefined)
          set({ user: null, session: null, profile: null, isInitialized: true })
          return
        }

        if (session?.user && ['SIGNED_IN', 'TOKEN_REFRESHED', 'USER_UPDATED'].includes(event)) {
          const currentProfile = get().profile
          set({
            user: session.user,
            session,
            profile: currentProfile?.id === session.user.id ? currentProfile : null,
            isInitialized: true
          })

          window.setTimeout(() => {
            const revision = profileRevision
            loadProfile(session.user.id)
              .then(profile => {
                if (get().user?.id !== session.user.id || revision !== profileRevision) return
                set({
                  user: session.user,
                  session,
                  profile: isUsableProfile(profile) ? profile : null,
                  ...roleChoiceState(profile),
                  isInitialized: true
                })
              })
              .catch(() => {
                if (get().user?.id !== session.user.id || revision !== profileRevision) return
                set({ user: session.user, session, profile: currentProfile?.id === session.user.id ? currentProfile : null, isInitialized: true })
              })
          }, 0)
        }
      })
    }
  },

  signIn: async (email, password) => {
    profileRevision++
    set({
      isLoading: false,
      user: null,
      session: null,
      profile: null,
      isInitialized: true
    })

    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: email.trim().toLowerCase(),
        password
      })
      if (error) return { error: mapAuthError(error.message) }
      if (!data.session) return { error: 'Brak sesji po zalogowaniu.' }

      const profile = await loadProfile(data.user.id)
      if (!profile) {
        await supabase.auth.signOut({ scope: 'local' })
        return { error: 'Konto istnieje, ale nie ma profilu w systemie. Sprawdz panel admina.' }
      }

      if (!isUsableProfile(profile)) {
        await supabase.auth.signOut({ scope: 'local' })
        return { error: 'Konto jest nieaktywne. Skontaktuj sie z administratorem.' }
      }

      sessionStorage.removeItem(roleChoiceKey(profile.id))
      set({
        user: data.user,
        session: data.session,
        profile,
        ...roleChoiceState(profile),
        isLoading: false,
        isInitialized: true
      })

      await logAudit('login')
      return { error: null }
    } catch (e: unknown) {
      return { error: e instanceof Error ? mapAuthError(e.message) : 'Blad logowania.' }
    } finally {
      set({ isLoading: false })
    }
  },

  signInWithRfid: async (rfidUid) => {
    profileRevision++
    const cleanUid = rfidUid.trim()
    if (!cleanUid) return { error: 'Nie odczytano identyfikatora RFID.' }

    set({
      isLoading: false,
      user: null,
      session: null,
      profile: null,
      isInitialized: true
    })

    try {
      const { data: loginData, error: functionError } = await supabase.functions.invoke<{
        email: string
        token_hash: string
        full_name: string
        role: string
        error?: string
      }>('rfid-login', {
        body: { rfid_uid: cleanUid }
      })

      if (functionError) return { error: mapAuthError(functionError.message) }
      if (!loginData?.token_hash) return { error: loginData?.error || 'Nieznany identyfikator RFID.' }

      const { data, error } = await supabase.auth.verifyOtp({
        type: 'magiclink',
        token_hash: loginData.token_hash
      })
      if (error) return { error: mapAuthError(error.message) }
      if (!data.session) return { error: 'Brak sesji po logowaniu RFID.' }
      if (!data.user) return { error: 'Brak uzytkownika po logowaniu RFID.' }

      const profile = await loadProfile(data.user.id)
      if (!profile) {
        await supabase.auth.signOut({ scope: 'local' })
        return { error: 'Konto istnieje, ale nie ma profilu w systemie. Sprawdz panel admina.' }
      }

      if (!isUsableProfile(profile)) {
        await supabase.auth.signOut({ scope: 'local' })
        return { error: 'Konto jest nieaktywne. Skontaktuj sie z administratorem.' }
      }

      sessionStorage.removeItem(roleChoiceKey(profile.id))
      set({
        user: data.user,
        session: data.session,
        profile,
        ...roleChoiceState(profile),
        isLoading: false,
        isInitialized: true
      })

      await logAudit('login', 'profiles', profile.id, undefined, { method: 'rfid' })
      return { error: null, fullName: profile.full_name }
    } catch (e: unknown) {
      return { error: e instanceof Error ? mapAuthError(e.message) : 'Blad logowania RFID.' }
    } finally {
      set({ isLoading: false })
    }
  },

  signOut: async () => {
    profileRevision++
    const currentProfile = get().profile
    if (currentProfile) sessionStorage.removeItem(roleChoiceKey(currentProfile.id))
    await disableChatPush().catch(() => undefined)
    await logAudit('logout')
    await supabase.auth.signOut({ scope: 'local' })
    set({ user: null, session: null, profile: null, isInitialized: true })
  },

  refreshProfile: async () => {
    const { user } = get()
    if (!user) return
    const revision = profileRevision
    const profile = await loadProfile(user.id)
    if (get().user?.id === user.id && revision === profileRevision && profile) set({ profile, ...roleChoiceState(profile) })
  },

  hasRole: (role) => {
    const { profile } = get()
    if (!profile) return false
    if (Array.isArray(role)) return role.includes(profile.role)
    return profile.role === role
  }
}))
