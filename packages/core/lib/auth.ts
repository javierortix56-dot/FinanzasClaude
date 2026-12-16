import type { Session } from '@supabase/supabase-js'
import { supabase } from './supabase'
import { useAuthStore } from '../store/useAuthStore'
import { clearTransactionCache } from '../store/useTransactionStore'
import { clearSettingsCache } from '../store/useSettingsStore'
import { SessionUser } from '../types'

function sessionToUser(session: Session | null): SessionUser | null {
  if (!session?.user?.email) return null
  return {
    id: session.user.id,
    email: session.user.email,
    nombre: (session.user.user_metadata?.nombre as string) ?? '',
  }
}

/**
 * Conecta la sesión de Supabase Auth con useAuthStore.
 * Llamar una sola vez al montar el provider raíz; devuelve el unsubscribe.
 * onAuthStateChange emite INITIAL_SESSION de entrada, así que también
 * resuelve el estado inicial (authReady).
 */
/**
 * Sesión que Supabase dejó guardada en el dispositivo, leída sin red. Con ella
 * la app se muestra al instante con los datos en caché mientras Supabase
 * valida o renueva la sesión; las consultas esperan esa validación igual.
 */
function sesionGuardada(): Session | null {
  try {
    if (typeof localStorage === 'undefined') return null
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (!key || !/^sb-.+-auth-token$/.test(key)) continue
      const s = JSON.parse(localStorage.getItem(key) ?? 'null')
      if (s?.refresh_token && s?.user?.email) return s as Session
    }
  } catch { /* sin acceso a localStorage: se espera a Supabase */ }
  return null
}

export function initAuth(): () => void {
  // Si hay sesión guardada no se espera a la red para mostrar la app. Si
  // resulta inválida, onAuthStateChange la borra y aparece el login.
  const guardada = sesionGuardada()
  if (guardada) {
    const store = useAuthStore.getState()
    store.setUser(sessionToUser(guardada))
    store.setAuthReady(true)
  }
  const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
    const store = useAuthStore.getState()
    store.setUser(sessionToUser(session))
    store.setAuthReady(true)
  })
  return () => subscription.unsubscribe()
}

/** Devuelve null si el login fue exitoso, o un mensaje de error para mostrar. */
export async function signIn(email: string, password: string): Promise<string | null> {
  const { error } = await supabase.auth.signInWithPassword({
    email: email.trim().toLowerCase(),
    password,
  })
  if (!error) return null
  if (error.message.includes('Invalid login credentials')) {
    return 'Email o contraseña incorrectos'
  }
  if (error.message.includes('Email not confirmed')) {
    return 'El email no está confirmado'
  }
  return error.message
}

export async function signOut(): Promise<void> {
  // Borrar los datos financieros persistidos en el dispositivo
  clearTransactionCache()
  clearSettingsCache()
  await supabase.auth.signOut()
}
