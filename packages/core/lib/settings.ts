import { supabase, SHARED_UUID } from './supabase'
import { Settings, CategoryGroup, Category, Tarjeta } from '../types'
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

export async function getOrInitSettings(_userId: string): Promise<Settings> {
  const { data, error } = await supabase
    .from('configuracion')
    .select('*')
    .eq('user_id', SHARED_UUID)
    .maybeSingle()

  if (error) {
    console.error('[settings] fetch error:', error)
    return DEFAULT_SETTINGS
  }

  if (!data) {
    const { error: insErr } = await supabase
      .from('configuracion')
      .insert(settingsToRow(DEFAULT_SETTINGS))
    if (insErr) console.error('[settings] init error:', insErr)
    return DEFAULT_SETTINGS
  }

  return rowToSettings(data)
}

export function subscribeToSettings(
  _userId: string,
  callback: (s: Settings) => void
): () => void {
  let active = true

  async function fetchAndNotify() {
    const { data, error } = await supabase
      .from('configuracion')
      .select('*')
      .eq('user_id', SHARED_UUID)
      .maybeSingle()

    if (!active) return

    if (!error && data) callback(rowToSettings(data))
  }

  fetchAndNotify()

  const channel = supabase
    .channel(`configuracion-${crypto.randomUUID()}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'configuracion' }, fetchAndNotify)
    .subscribe()

  return () => { active = false; supabase.removeChannel(channel) }
}

export async function updateSettings(_userId: string, partial: Partial<Settings>) {
  const current = await getOrInitSettings(_userId)
  const merged  = { ...current, ...partial }
  const { error } = await supabase
    .from('configuracion')
    .upsert(settingsToRow(merged), { onConflict: 'user_id' })
  if (error) throw error
}
