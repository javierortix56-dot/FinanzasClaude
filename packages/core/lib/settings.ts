import { supabase, SHARED_UUID } from './supabase'
import { Settings, CategoryGroup, Category, Tarjeta } from '../types'
import { useUIStore } from '../store/useUIStore'
import { DEFAULT_GASTO_CATEGORY_GROUPS, DEFAULT_INGRESO_CATEGORY_GROUPS } from './constants'

export const DEFAULT_SETTINGS: Settings = {
  monedaBase: 'ARS',
  tipoCambio: {
    ARS_USD: 1200,
    COP_USD: 4100,
  },
  historialTipoCambio: [],
  fuenteCambio: 'mep',
  precioCambio: { ARS: 'venta', COP: 'trm' },
  cambioActualizado: null,
  categoriasGasto:   DEFAULT_GASTO_CATEGORY_GROUPS,
  categoriasIngreso: DEFAULT_INGRESO_CATEGORY_GROUPS,
  tiposActivo:  ['Banco', 'Efectivo', 'Cripto', 'Inversiones', 'Ahorro'],
  tiposPasivo:  ['Tarjeta de crédito', 'Préstamo', 'Deuda'],
  mesesCerrados: [],
  ahorroLinks: [],
  tarjetas: [],
}

// ── Migración de formato viejo (Category[]) → nuevo (CategoryGroup[]) ────────
function isGroup(item: unknown): item is CategoryGroup {
  return typeof item === 'object' && item !== null && 'subcategorias' in item
}

function migrateToGroups(items: unknown[], defaults: CategoryGroup[]): CategoryGroup[] {
  if (!Array.isArray(items) || items.length === 0) return defaults
  if (isGroup(items[0])) return items as CategoryGroup[]
  // Formato viejo: Category[] → cada categoría se convierte en grupo sin subcategorías
  return (items as Category[]).map((c) => ({
    id:            c.id,
    nombre:        c.nombre,
    color:         c.color,
    activa:        c.activa ?? true,
    subcategorias: [],
  }))
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function rowToSettings(row: Record<string, any>): Settings {
  const appSettings  = row.app_settings  ?? {}
  const accountCats  = row.account_cats  ?? {}
  const monthlyRates = row.monthly_rates ?? []
  const latestRate   = monthlyRates.length > 0 ? monthlyRates[monthlyRates.length - 1] : null
  const tipoCambio   = (appSettings.tipoCambio && typeof appSettings.tipoCambio.ARS_USD === 'number')
    ? appSettings.tipoCambio
    : latestRate
      ? { ARS_USD: latestRate.ARS_USD, COP_USD: latestRate.COP_USD }
      : DEFAULT_SETTINGS.tipoCambio

  const monedaBase = ['ARS', 'COP', 'USD'].includes(appSettings.monedaBase)
    ? appSettings.monedaBase
    : 'ARS'

  return {
    monedaBase,
    tipoCambio,
    historialTipoCambio: Array.isArray(row.monthly_rates)  ? row.monthly_rates : [],
    fuenteCambio: ['mep', 'oficial', 'blue', 'manual'].includes(appSettings.fuenteCambio) ? appSettings.fuenteCambio : 'mep',
    precioCambio: {
      ARS: ['compra', 'venta', 'promedio'].includes(appSettings.precioCambio?.ARS) ? appSettings.precioCambio.ARS : 'venta',
      COP: ['trm', 'compra', 'venta', 'promedio'].includes(appSettings.precioCambio?.COP) ? appSettings.precioCambio.COP : 'trm',
    },
    cambioActualizado: typeof appSettings.cambioActualizado === 'string' ? appSettings.cambioActualizado : null,
    categoriasGasto:     migrateToGroups(row.transaction_cats, DEFAULT_GASTO_CATEGORY_GROUPS),
    categoriasIngreso:   migrateToGroups(row.categories,       DEFAULT_INGRESO_CATEGORY_GROUPS),
    tiposActivo:  Array.isArray(accountCats.tiposActivo) ? accountCats.tiposActivo : DEFAULT_SETTINGS.tiposActivo,
    tiposPasivo:  Array.isArray(accountCats.tiposPasivo) ? accountCats.tiposPasivo : DEFAULT_SETTINGS.tiposPasivo,
    mesesCerrados: Array.isArray(row.closed_months) ? row.closed_months : [],
    ahorroLinks: Array.isArray(appSettings.ahorroLinks) ? appSettings.ahorroLinks : [],
    tarjetas: Array.isArray(appSettings.tarjetas)
      ? appSettings.tarjetas.filter((t: Tarjeta) => t && typeof t.id === 'string' && typeof t.nombre === 'string')
      : [],
    hormiga: appSettings.hormiga && appSettings.hormiga.topeUsd > 0
      ? { topeUsd: Number(appSettings.hormiga.topeUsd) }
      : undefined,
    categoriasCupo: Array.isArray(appSettings.categoriasCupo)
      ? appSettings.categoriasCupo.filter((c: unknown) => typeof c === 'string')
      : undefined,
  }
}

function settingsToRow(settings: Settings) {
  return {
    user_id:         SHARED_UUID,
    app_settings:    {
      tipoCambio: settings.tipoCambio,
      ahorroLinks: settings.ahorroLinks ?? [],
      monedaBase: settings.monedaBase ?? 'ARS',
      fuenteCambio: settings.fuenteCambio ?? 'mep',
      precioCambio: settings.precioCambio ?? { ARS: 'venta', COP: 'trm' },
      cambioActualizado: settings.cambioActualizado ?? null,
      ...(settings.hormiga ? { hormiga: settings.hormiga } : {}),
      tarjetas: settings.tarjetas ?? [],
      ...(settings.categoriasCupo ? { categoriasCupo: settings.categoriasCupo } : {}),
    },
    monthly_rates:   settings.historialTipoCambio,
    transaction_cats: settings.categoriasGasto,
    categories:      settings.categoriasIngreso,
    account_cats:    { tiposActivo: settings.tiposActivo, tiposPasivo: settings.tiposPasivo },
    closed_months:   settings.mesesCerrados ?? [],
  }
}

/**
 * true cuando los ajustes reales llegaron del servidor en esta sesión. Hasta
 * entonces la app muestra los del dispositivo (o los de fábrica), que sirven
 * para pintar pero no para escribir: guardarlos pisaría los verdaderos.
 */
let cargados = false

export const ajustesCargados = () => cargados

/**
 * Lee los ajustes; solo si la fila no existe la crea con los de fábrica.
 * Lanza si no se pudieron leer: nunca devuelve los de fábrica por un error.
 */
export async function getOrInitSettings(_userId: string): Promise<Settings> {
  const { data, error } = await supabase
    .from('configuracion')
    .select('*')
    .eq('user_id', SHARED_UUID)
    .maybeSingle()
  if (error) throw error

  if (!data) {
    // Sin permiso (sesión vencida) la lectura también vuelve vacía, sin error:
    // si no se puede crear la fila, no hay ajustes confiables que devolver.
    const { error: insErr } = await supabase
      .from('configuracion')
      .insert(settingsToRow(DEFAULT_SETTINGS))
    if (insErr) throw insErr
    return DEFAULT_SETTINGS
  }

  return rowToSettings(data)
}

const REINTENTO_MIN_MS = 2000
const REINTENTO_MAX_MS = 60_000

/**
 * Carga los ajustes y avisa en cada cambio. Si la lectura falla, reintenta
 * (con espera creciente, o apenas vuelve la conexión). `alCargar` se llama una
 * sola vez, con la primera carga.
 */
export function subscribeToSettings(
  _userId: string,
  callback: (s: Settings) => void,
  alCargar?: (s: Settings) => void,
): () => void {
  let active = true
  let primera = true
  let espera = REINTENTO_MIN_MS
  let timer: ReturnType<typeof setTimeout> | null = null

  async function fetchAndNotify() {
    if (timer) { clearTimeout(timer); timer = null }
    let s: Settings
    try {
      s = await getOrInitSettings(_userId)
    } catch (err) {
      if (!active) return
      console.error('[settings] no se pudieron leer los ajustes, se reintenta:', err)
      if (timer) clearTimeout(timer)
      timer = setTimeout(fetchAndNotify, espera)
      espera = Math.min(espera * 2, REINTENTO_MAX_MS)
      return
    }
    if (!active) return
    espera = REINTENTO_MIN_MS
    cargados = true
    callback(s)
    if (primera) { primera = false; alCargar?.(s) }
  }

  const alVolverConexion = () => { if (timer) fetchAndNotify() }
  if (typeof window !== 'undefined') window.addEventListener('online', alVolverConexion)

  fetchAndNotify()

  const channel = supabase
    .channel(`configuracion-${crypto.randomUUID()}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'configuracion' }, fetchAndNotify)
    .subscribe()

  return () => {
    active = false
    cargados = false
    if (timer) clearTimeout(timer)
    if (typeof window !== 'undefined') window.removeEventListener('online', alVolverConexion)
    supabase.removeChannel(channel)
  }
}

/** Guarda sin avisar en pantalla (procesos automáticos). Lanza si no se pudo. */
export async function guardarSettings(_userId: string, partial: Partial<Settings>) {
  // Los cambios se arman sobre los ajustes en pantalla: si no son los reales,
  // se guardaría, por ejemplo, el árbol de categorías de fábrica.
  if (!cargados) throw new Error('Los ajustes todavía no se cargaron')
  const current = await getOrInitSettings(_userId)
  const merged  = { ...current, ...partial }
  const { error } = await supabase
    .from('configuracion')
    .upsert(settingsToRow(merged), { onConflict: 'user_id' })
  if (error) throw error
}

export async function updateSettings(_userId: string, partial: Partial<Settings>) {
  try {
    await guardarSettings(_userId, partial)
  } catch (err) {
    useUIStore.getState().showToast('No se guardaron los ajustes. Revisa la conexión e intenta de nuevo.', 'error')
    throw err
  }
}
