import { useEffect, useState } from 'react'
import { supabase, logAudit } from '@/lib/supabase'
import { ROLE_LABELS, OPERATOR_BI_GEN1_LABEL, SYRINGE_OPERATOR_MANAGER_LABEL, cn } from '@/lib/utils'
import type { Profile, UserRole } from '@/types/database'
import RFIDModal from '@/components/admin/RFIDModal'

interface UserRow extends Profile {
  email?: string
}

function isValidEmail(value: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())
}

const ROLES: UserRole[] = ['operator', 'syringe_operator', 'manager', 'specialist', 'viewer', 'executive', 'admin']
type RoleOption = UserRole | 'operator_manager' | 'operator_bi_gen1' | 'syringe_operator_manager'
const roleOptionOf = (u: Profile): RoleOption =>
  u.operator_manager_access ? (u.operator_line === 'sa' ? 'syringe_operator_manager' : 'operator_manager')
    : u.role === 'operator' && u.operator_line === 'bi' ? 'operator_bi_gen1' : u.role
const roleOptionLabel = (option: RoleOption) =>
  option === 'operator_manager' ? 'Operator i kierownik' : option === 'operator_bi_gen1' ? OPERATOR_BI_GEN1_LABEL
    : option === 'syringe_operator_manager' ? SYRINGE_OPERATOR_MANAGER_LABEL : ROLE_LABELS[option]
/** Rola konta przy tworzeniu: funkcja operatorska (dla kont z dwiema funkcjami). */
const accountRoleOf = (option: RoleOption): UserRole =>
  option === 'operator_manager' || option === 'operator_bi_gen1' ? 'operator' : option === 'syringe_operator_manager' ? 'syringe_operator' : option
/** Funkcja ustawiana przy zmianie: konto z dwiema funkcjami zachowuje aktywnego „kierownika”. */
const nextRoleOf = (user: Profile, option: RoleOption): UserRole =>
  (option === 'operator_manager' || option === 'syringe_operator_manager') && user.role === 'manager' ? 'manager' : accountRoleOf(option)
const lineOf = (option: RoleOption) => option === 'operator_bi_gen1' ? 'bi' as const : option === 'syringe_operator_manager' ? 'sa' as const : null
const OPERATORS = [
  'Marcel Pełczyński','Miłosz Pełczyński','Patryk Grelak','Damian Wiącek',
  'Agnieszka Kowalik','Kacper Wojciechowski','Michał Broniek','Szymon Jaślikowski',
  'Iwona Cichosz','Fabian Szlendak','Jakub Chodun','Mateusz Hulak',
  'Konrad Wabik','Michał Caban','Jakub Wadowski'
]

function shouldTryCreateUserRpcFallback(message: string, role: UserRole) {
  return role === 'syringe_operator' && /rola|role/i.test(message)
}

export default function AdminUsers() {
  const [users, setUsers] = useState<UserRow[]>([])
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [showAdd, setShowAdd] = useState(false)
  const [resetUser, setResetUser] = useState<UserRow | null>(null)
  const [rfidUser, setRfidUser] = useState<UserRow | null>(null)
  const [editUser, setEditUser] = useState<UserRow | null>(null)
  const [editForm, setEditForm] = useState({ full_name: '', phone: '', department: '' })
  const [editError, setEditError] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState('')
  const [userError, setUserError] = useState('')
  const [savingRole, setSavingRole] = useState<string | null>(null)

  // New user form
  const [newName, setNewName] = useState('')
  const [newEmail, setNewEmail] = useState('')
  const [newRole, setNewRole] = useState<RoleOption>('operator')
  const [newPass, setNewPass] = useState('Margomed123')
  const [addUserError, setAddUserError] = useState('')

  useEffect(() => { loadUsers() }, [])

  const loadUsers = async () => {
    setLoading(true)
    const { data } = await supabase.from('profiles').select('*').is('deleted_at', null).order('full_name')
    if (data) setUsers(data as UserRow[])
    setLoading(false)
  }

  const filtered = users.filter(u =>
    u.full_name.toLowerCase().includes(search.toLowerCase()) ||
    (u.email ?? '').toLowerCase().includes(search.toLowerCase())
  )

  const handleToggleActive = async (user: UserRow) => {
    await supabase.from('profiles').update({ is_active: !user.is_active }).eq('id', user.id)
    await logAudit('user_update', 'profiles', user.id, { is_active: user.is_active }, { is_active: !user.is_active, full_name: user.full_name })
    setMsg(user.is_active ? `Konto ${user.full_name} dezaktywowane` : `Konto ${user.full_name} aktywowane`)
    loadUsers()
    setTimeout(() => setMsg(''), 3000)
  }

  const handleRoleChange = async (user: UserRow, option: RoleOption) => {
    if (savingRole) return
    setSavingRole(user.id)
    setUserError('')
    const role = nextRoleOf(user, option)
    const payload = { role, operator_manager_access: option === 'operator_manager' || option === 'syringe_operator_manager', operator_line: lineOf(option) }
    try {
      const { error } = await supabase.from('profiles').update(payload).eq('id', user.id)
      if (error) { setUserError(`Nie udało się zmienić funkcji: ${error.message}`); return }
      await logAudit('user_update', 'profiles', user.id, { role: user.role, operator_manager_access: user.operator_manager_access, operator_line: user.operator_line ?? null, full_name: user.full_name }, payload)
      setMsg(`Funkcja ${user.full_name}: ${roleOptionLabel(option)}`)
      await loadUsers()
    } catch { setUserError('Nie udało się zapisać funkcji. Sprawdź połączenie i spróbuj ponownie.') }
    finally { setSavingRole(null) }
    setTimeout(() => setMsg(''), 3000)
  }

  const handleResetPassword = async () => {
    if (!resetUser || !newPassword.trim()) return
    setSaving(true)
    const { error } = await supabase.rpc('reset_user_password', {
      p_user_id: resetUser.id,
      p_password: newPassword
    })
    if (error) {
      // Fallback: use admin SQL
      await supabase.from('audit_logs').insert({
        user_id: resetUser.id,
        action: 'password_change',
        table_name: 'auth.users',
        record_id: resetUser.id
      })
      setMsg(`Hasło ${resetUser.full_name} zostało zaznaczone do resetu — wykonaj w SQL Editor`)
    } else {
      await supabase.from('profiles').update({ must_change_password: true }).eq('id', resetUser.id)
      setMsg(`Haslo ${resetUser.full_name} zmienione pomyslnie. Uzytkownik bedzie musial ustawic nowe haslo po logowaniu.`)
    }
    setResetUser(null)
    setNewPassword('')
    setSaving(false)
    setTimeout(() => setMsg(''), 4000)
  }

  const handleAddUser = async () => {
    setAddUserError('')
    const email = newEmail.trim().toLowerCase()
    if (!newName.trim() || !email || !newPass) {
      setAddUserError('Uzupelnij imie i nazwisko, e-mail oraz haslo.')
      return
    }
    if (!isValidEmail(email)) {
      setAddUserError('Wpisz poprawny adres e-mail, np. j.chargot@margomed.com')
      return
    }
    setSaving(true)
    setUserError('')
    const accountRole = accountRoleOf(newRole)
    const { data: createResult, error } = await supabase.functions.invoke<{ id?: string; error?: string }>('admin-create-user', {
      body: {
        email,
        password: newPass,
        full_name: newName.trim(),
        role: accountRole
      }
    })
    let createdId = createResult?.id
    const createErrorMessage = createResult?.error || error?.message || ''

    if (createErrorMessage) {
      if (shouldTryCreateUserRpcFallback(createErrorMessage, accountRole)) {
        const { data: fallbackId, error: fallbackError } = await supabase.rpc('admin_create_user_with_profile', {
          p_email: email,
          p_password: newPass,
          p_name: newName.trim(),
          p_role: accountRole
        })
        if (fallbackError || !fallbackId) {
          setAddUserError(fallbackError?.message || createErrorMessage || 'Nie udalo sie utworzyc konta.')
          setSaving(false)
          return
        }
        createdId = String(fallbackId)
      } else {
        setAddUserError(createErrorMessage || 'Nie udalo sie utworzyc konta.')
        setSaving(false)
        return
      }
    }
    if (!createdId) {
      setAddUserError('Nie udało się potwierdzić utworzenia konta. Odśwież listę użytkowników przed ponowną próbą.')
      setSaving(false)
      return
    }
    if (newRole === 'operator_manager') {
      const { error: accessError } = await supabase.from('profiles').update({ operator_manager_access: true }).eq('id', createdId!)
      if (accessError) setUserError(`Konto zostało utworzone jako operator, ale nie udało się nadać funkcji kierownika: ${accessError.message}. Ustaw „Operator i kierownik” na liście użytkowników.`)
    }
    if (newRole === 'syringe_operator_manager') {
      const { error: accessError } = await supabase.from('profiles').update({ operator_manager_access: true, operator_line: 'sa' }).eq('id', createdId!)
      if (accessError) setUserError(`Konto zostało utworzone jako operator linii strzykawkowych, ale nie udało się nadać funkcji kierownika: ${accessError.message}. Ustaw „${SYRINGE_OPERATOR_MANAGER_LABEL}” na liście użytkowników.`)
    }
    if (newRole === 'operator_bi_gen1') {
      const { error: lineError } = await supabase.from('profiles').update({ operator_line: 'bi' }).eq('id', createdId!)
      if (lineError) setUserError(`Konto zostało utworzone jako operator, ale nie udało się oznaczyć go jako ${OPERATOR_BI_GEN1_LABEL}: ${lineError.message}. Ustaw „${OPERATOR_BI_GEN1_LABEL}” na liście użytkowników.`)
    }
    await logAudit('user_create', 'profiles', createdId, undefined, { full_name: newName.trim(), email, role: accountRole, requested_functions: newRole })
    setMsg(`Uzytkownik ${newName.trim()} zostal dodany. Przy pierwszym logowaniu system wymusi zmiane hasla.`)
    setShowAdd(false)
    setNewName(''); setNewEmail(''); setNewPass('Margomed123'); setNewRole('operator')
    await loadUsers()
    setSaving(false)
    setTimeout(() => setMsg(''), 4000)
  }

  const openEditUser = (user: UserRow) => {
    setEditUser(user)
    setEditForm({ full_name: user.full_name ?? '', phone: user.phone ?? '', department: user.department ?? '' })
    setEditError('')
  }

  const handleSaveEditUser = async () => {
    if (!editUser) return
    const fullName = editForm.full_name.trim()
    if (!fullName) {
      setEditError('Wpisz imię i nazwisko.')
      return
    }
    setSaving(true)
    const payload = { full_name: fullName, phone: editForm.phone.trim() || null, department: editForm.department.trim() }
    const { error } = await supabase.from('profiles').update(payload).eq('id', editUser.id)
    setSaving(false)
    if (error) {
      setEditError(error.message || 'Nie udało się zapisać zmian.')
      return
    }
    await logAudit(
      'user_update',
      'profiles',
      editUser.id,
      { full_name: editUser.full_name, phone: editUser.phone, department: editUser.department },
      payload
    )
    setMsg(`Dane użytkownika ${fullName} zostały zaktualizowane.`)
    setEditUser(null)
    await loadUsers()
    setTimeout(() => setMsg(''), 3000)
  }

  const handleDeleteUser = async (user: UserRow) => {
    if (!confirm(`Usunac uzytkownika ${user.full_name}? Konto zniknie z panelu i zostanie zablokowane, ale historia produkcji zostanie zachowana.`)) return
    setSaving(true)
    const { error } = await supabase.rpc('admin_soft_delete_user', { p_user_id: user.id })
    setSaving(false)
    if (error) {
      setMsg(`Blad usuwania: ${error.message}`)
      setTimeout(() => setMsg(''), 5000)
      return
    }
    await logAudit('user_delete', 'profiles', user.id, { full_name: user.full_name, role: user.role }, undefined)
    setMsg(`Uzytkownik ${user.full_name} usuniety`)
    loadUsers()
    setTimeout(() => setMsg(''), 3000)
  }
  const handleRfidSaved = (userId: string, rfidUid: string | null) => {
    setUsers(prev => prev.map(user =>
      user.id === userId ? { ...user, rfid_uid: rfidUid } : user
    ))
    setMsg(rfidUid ? 'Karta RFID zostala przypisana.' : 'Karta RFID zostala usunieta.')
    setTimeout(() => setMsg(''), 3000)
  }

  const roleColor = (role: UserRole) => ({
    admin:            'bg-purple-500/15 text-purple-400 border-purple-500/20',
    manager:          'bg-blue-500/15 text-blue-400 border-blue-500/20',
    specialist:       'bg-amber-500/15 text-amber-400 border-amber-500/20',
    viewer:           'bg-cyan-500/15 text-cyan-300 border-cyan-500/20',
    executive:        'bg-indigo-500/15 text-indigo-300 border-indigo-500/20',
    operator:         'bg-green-500/15 text-green-400 border-green-500/20',
    syringe_operator: 'bg-teal-500/15 text-teal-300 border-teal-500/20'
  }[role] ?? 'bg-navy-700 text-navy-300 border-navy-600')

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white">Użytkownicy</h1>
          <p className="text-navy-400 mt-1">{users.length} kont w systemie</p>
        </div>
        <button onClick={() => setShowAdd(true)} className="btn-primary px-5 py-2.5">
          + Dodaj użytkownika
        </button>
      </div>

      {/* Success message */}
      {msg && (
        <div className="bg-green-500/10 border border-green-500/30 rounded-xl px-4 py-3 text-green-400 text-sm">{msg}</div>
      )}
      {userError && <div role="alert" className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-red-300 text-sm">{userError}</div>}

      {/* Search */}
      <input
        value={search} onChange={e => setSearch(e.target.value)}
        placeholder="Szukaj po nazwie lub emailu..."
        className="input w-full max-w-sm"
      />

      {/* Users table */}
      <div className="card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr className="border-b border-navy-700">
                {['Uzytkownik','Rola','Status','Haslo','RFID','Akcje'].map(h => (
                  <th key={h} className="text-left py-3 px-4 text-xs font-bold text-navy-400 uppercase tracking-wider">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={6} className="text-center py-8 text-navy-500">Ladowanie...</td></tr>
              ) : filtered.map(u => (
                <tr key={u.id} className="border-b border-navy-800 hover:bg-navy-800/40">
                  <td className="py-3 px-4">
                    <div className="flex items-center gap-3">
                      <div className="w-9 h-9 rounded-xl bg-brand/20 flex items-center justify-center text-brand text-sm font-bold flex-shrink-0">
                        {u.full_name.slice(0,2).toUpperCase()}
                      </div>
                      <div>
                        <div className="font-semibold text-white text-sm">{u.full_name}</div>
                        <div className="text-xs text-navy-400">{u.department}</div>
                      </div>
                    </div>
                  </td>
                  <td className="py-3 px-4">
                    <select
                      value={roleOptionOf(u)}
                      aria-label={`Funkcje: ${u.full_name}`}
                      disabled={!!savingRole}
                      onChange={e => handleRoleChange(u, e.target.value as RoleOption)}
                      className={cn('text-xs font-bold px-2.5 py-1.5 rounded-lg border cursor-pointer outline-none', roleColor(u.role))}
                      style={{ background: 'transparent' }}
                    >
                      {ROLES.map(r => <option key={r} value={r} style={{ background: '#1a2d4a' }}>{ROLE_LABELS[r]}</option>)}
                      <option value="operator_bi_gen1" style={{ background: '#1a2d4a' }}>{OPERATOR_BI_GEN1_LABEL}</option>
                      <option value="operator_manager" style={{ background: '#1a2d4a' }}>Operator i kierownik</option>
                      <option value="syringe_operator_manager" style={{ background: '#1a2d4a' }}>{SYRINGE_OPERATOR_MANAGER_LABEL}</option>
                    </select>
                    {u.operator_manager_access && <div className="text-xs text-navy-400 mt-1">Aktywna funkcja: {ROLE_LABELS[u.role]}</div>}
                  </td>
                  <td className="py-3 px-4">
                    <button onClick={() => handleToggleActive(u)}
                      className={cn('text-xs font-bold px-3 py-1.5 rounded-lg border transition-all',
                        u.is_active
                          ? 'bg-green-500/15 text-green-400 border-green-500/20 hover:bg-red-500/15 hover:text-red-400 hover:border-red-500/20'
                          : 'bg-red-500/15 text-red-400 border-red-500/20 hover:bg-green-500/15 hover:text-green-400 hover:border-green-500/20'
                      )}>
                      {u.is_active ? '✓ Aktywny' : '✕ Nieaktywny'}
                    </button>
                  </td>
                  <td className="py-3 px-4">
                    <span className={cn(
                      'inline-flex rounded-lg border px-3 py-1.5 text-xs font-bold',
                      u.must_change_password
                        ? 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                        : 'border-green-500/20 bg-green-500/10 text-green-400'
                    )}>
                      {u.must_change_password ? 'Wymagana zmiana' : 'OK'}
                    </span>
                  </td>
                  <td className="py-3 px-4">
                    <button
                      onClick={() => setRfidUser(u)}
                      title={u.rfid_uid ? `UID: ${u.rfid_uid}` : 'Brak karty RFID'}
                      className={cn(
                        'inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-bold transition-all',
                        u.rfid_uid
                          ? 'border-green-500/25 bg-green-500/10 text-green-400 hover:bg-green-500/15'
                          : 'border-navy-600 bg-navy-900 text-navy-400 hover:border-brand/40 hover:text-brand'
                      )}
                    >
                      <span className={cn('h-2 w-2 rounded-full', u.rfid_uid ? 'bg-green-400' : 'bg-navy-500')} />
                      {u.rfid_uid ? 'RFID' : 'Dodaj RFID'}
                    </button>
                    {u.rfid_uid && <div className="mt-1 max-w-[120px] truncate font-mono text-[10px] text-navy-500">{u.rfid_uid}</div>}
                  </td>
                  <td className="py-3 px-4">
                    <div className="flex items-center gap-2">
                      <button onClick={() => openEditUser(u)}
                        className="btn-secondary text-xs py-1.5 px-3">
                        ✏️ Edytuj
                      </button>
                      <button onClick={() => { setResetUser(u); setNewPassword('') }}
                        className="btn-secondary text-xs py-1.5 px-3">
                        🔑 Resetuj hasło
                      </button>
                      <button onClick={() => handleDeleteUser(u)}
                        className="btn-danger text-xs py-1.5 px-3">
                        🗑
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Add user modal */}
      {showAdd && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: 'rgba(7,8,13,0.85)', backdropFilter: 'blur(8px)' }}>
          <div className="bg-navy-800 border border-navy-600 rounded-2xl p-6 w-full max-w-md">
            <h2 className="text-xl font-bold text-white mb-5">Dodaj użytkownika</h2>
            <div className="space-y-4">
              <div>
                <label className="label">Imię i nazwisko</label>
                <input value={newName} onChange={e => setNewName(e.target.value)}
                  list="operators-list" placeholder="Imię i nazwisko..."
                  className="input" />
                <datalist id="operators-list">
                  {OPERATORS.map(o => <option key={o} value={o} />)}
                </datalist>
              </div>
              <div>
                <label className="label">E-mail</label>
                <input value={newEmail} onChange={e => setNewEmail(e.target.value)}
                  type="email" placeholder="imie.nazwisko@margomed.pl"
                  className="input" />
              </div>
              <div>
                <label className="label">Rola</label>
                <select value={newRole} onChange={e => setNewRole(e.target.value as RoleOption)} className="input">
                  {ROLES.map(r => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
                  <option value="operator_bi_gen1">{OPERATOR_BI_GEN1_LABEL}</option>
                  <option value="operator_manager">Operator i kierownik</option>
                  <option value="syringe_operator_manager">{SYRINGE_OPERATOR_MANAGER_LABEL}</option>
                </select>
              </div>
              <div>
                <label className="label">Hasło początkowe</label>
                <input value={newPass} onChange={e => setNewPass(e.target.value)}
                  type="text" className="input font-mono" />
              </div>
            </div>
            {addUserError && (
              <div className="mt-4 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm font-semibold text-red-300">
                {addUserError}
              </div>
            )}
            <div className="flex gap-3 mt-6">
              <button onClick={handleAddUser} disabled={saving || !newName || !newEmail}
                className="btn-primary flex-1 py-3">
                {saving ? 'Tworzenie...' : 'Utwórz konto'}
              </button>
              <button onClick={() => setShowAdd(false)} className="btn-secondary px-5 py-3">
                Anuluj
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit user modal */}
      {editUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: 'rgba(7,8,13,0.85)', backdropFilter: 'blur(8px)' }}>
          <div className="bg-navy-800 border border-navy-600 rounded-2xl p-6 w-full max-w-md">
            <h2 className="text-xl font-bold text-white mb-5">Edytuj pracownika</h2>
            <div className="space-y-4">
              <div>
                <label className="label">Imię i nazwisko</label>
                <input value={editForm.full_name} onChange={e => setEditForm(prev => ({ ...prev, full_name: e.target.value }))}
                  placeholder="Imię i nazwisko..."
                  className="input" />
              </div>
              <div>
                <label className="label">Telefon</label>
                <input value={editForm.phone} onChange={e => setEditForm(prev => ({ ...prev, phone: e.target.value }))}
                  placeholder="np. 500 100 200"
                  className="input" />
              </div>
              <div>
                <label className="label">Dział</label>
                <input value={editForm.department} onChange={e => setEditForm(prev => ({ ...prev, department: e.target.value }))}
                  placeholder="np. Produkcja"
                  className="input" />
              </div>
            </div>
            {editError && (
              <div className="mt-4 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm font-semibold text-red-300">
                {editError}
              </div>
            )}
            <div className="flex gap-3 mt-6">
              <button onClick={handleSaveEditUser} disabled={saving || !editForm.full_name.trim()}
                className="btn-primary flex-1 py-3">
                {saving ? 'Zapisywanie...' : 'Zapisz zmiany'}
              </button>
              <button onClick={() => setEditUser(null)} className="btn-secondary px-5 py-3">
                Anuluj
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reset password modal */}
      {resetUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: 'rgba(7,8,13,0.85)', backdropFilter: 'blur(8px)' }}>
          <div className="bg-navy-800 border border-navy-600 rounded-2xl p-6 w-full max-w-md">
            <h2 className="text-xl font-bold text-white mb-2">Resetuj hasło</h2>
            <p className="text-navy-400 text-sm mb-5">{resetUser.full_name}</p>
            <div>
              <label className="label">Nowe hasło</label>
              <input value={newPassword} onChange={e => setNewPassword(e.target.value)}
                type="text" placeholder="Minimum 6 znaków..."
                className="input font-mono" />
            </div>
            <div className="bg-amber-500/10 border border-amber-500/20 rounded-xl p-3 mt-3 text-xs text-amber-400">
              Po resecie wklej w Supabase SQL Editor:<br/>
              <code className="font-mono">UPDATE auth.users SET encrypted_password = crypt('{newPassword || 'NOWE_HASLO'}', gen_salt('bf')) WHERE id = '{resetUser.id}';</code>
            </div>
            <div className="flex gap-3 mt-5">
              <button onClick={handleResetPassword} disabled={saving || !newPassword}
                className="btn-primary flex-1 py-3">
                {saving ? 'Resetowanie...' : 'Resetuj hasło'}
              </button>
              <button onClick={() => { setResetUser(null); setNewPassword('') }} className="btn-secondary px-5 py-3">
                Anuluj
              </button>
            </div>
          </div>
        </div>
      )}

      {rfidUser && (
        <RFIDModal
          userId={rfidUser.id}
          userName={rfidUser.full_name}
          currentRfid={rfidUser.rfid_uid ?? null}
          onClose={() => setRfidUser(null)}
          onSaved={rfid => handleRfidSaved(rfidUser.id, rfid)}
        />
      )}
    </div>
  )
}

