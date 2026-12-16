import { Category, CategoryGroup, Settings } from '../types'

export const SHARED_USER_ID = 'shared'

export const SHARED_USERS = [
  { id: 'javier', nombre: 'Javier' },
  { id: 'mary',   nombre: 'Mary'   },
]

// ── Defaults de categorías en formato árbol ────────────────────────────────

export const DEFAULT_GASTO_CATEGORY_GROUPS: CategoryGroup[] = [
  {
    id: 'grp_esenciales', nombre: 'Esenciales', color: '#3B82F6', activa: true,
    subcategorias: [
      { id: 'vivienda',      nombre: 'Vivienda',      color: '#3B82F6', activa: true },
      { id: 'alimentacion',  nombre: 'Alimentación',  color: '#22C55E', activa: true },
      { id: 'salud',         nombre: 'Salud',          color: '#EF4444', activa: true },
      { id: 'educacion',     nombre: 'Educación',      color: '#6366F1', activa: true },
      { id: 'servicios',     nombre: 'Servicios',      color: '#06B6D4', activa: true },
    ],
  },
  {
    id: 'grp_variable', nombre: 'Variable', color: '#F97316', activa: true,
    subcategorias: [
      { id: 'transporte',      nombre: 'Transporte',      color: '#F97316', activa: true },
      { id: 'entretenimiento', nombre: 'Entretenimiento', color: '#A855F7', activa: true },
      { id: 'ropa',            nombre: 'Ropa',             color: '#EC4899', activa: true },
    ],
  },
  {
    id: 'grp_financiero', nombre: 'Financiero', color: '#8B5CF6', activa: true,
    subcategorias: [
      { id: 'ahorro', nombre: 'Ahorro', color: '#8B5CF6', activa: true },
    ],
  },
  {
    id: 'grp_otros_gasto', nombre: 'Otros', color: '#94A3B8', activa: true,
    subcategorias: [
      { id: 'otros_gasto', nombre: 'Otros', color: '#94A3B8', activa: true },
    ],
  },
]

export const DEFAULT_INGRESO_CATEGORY_GROUPS: CategoryGroup[] = [
  {
    id: 'grp_laboral', nombre: 'Laboral', color: '#22C55E', activa: true,
    subcategorias: [
      { id: 'sueldo',    nombre: 'Sueldo',    color: '#22C55E', activa: true },
      { id: 'freelance', nombre: 'Freelance', color: '#06B6D4', activa: true },
    ],
  },
  {
    id: 'grp_pasivo_ing', nombre: 'Pasivo', color: '#F59E0B', activa: true,
    subcategorias: [
      { id: 'inversiones', nombre: 'Inversiones', color: '#F59E0B', activa: true },
    ],
  },
  {
    id: 'grp_otros_ingreso', nombre: 'Otros', color: '#94A3B8', activa: true,
    subcategorias: [
      { id: 'regalo',       nombre: 'Regalo', color: '#EC4899', activa: true },
      { id: 'otros_ingreso', nombre: 'Otros', color: '#94A3B8', activa: true },
    ],
  },
]

// Lista plana de todos los defaults (para backward-compat con getCategoryById)
function flattenGroups(groups: CategoryGroup[]): Category[] {
  return groups.flatMap((g) => [
    { id: g.id, nombre: g.nombre, color: g.color, activa: g.activa },
    ...g.subcategorias,
  ])
}

const ALL_DEFAULT_CATEGORIES: Category[] = [
  ...flattenGroups(DEFAULT_GASTO_CATEGORY_GROUPS),
  ...flattenGroups(DEFAULT_INGRESO_CATEGORY_GROUPS),
  // Categoría de los pagos automáticos de tarjeta (fuera de los grupos: no se elige a mano)
  { id: 'pago_tarjeta', nombre: 'Pago de tarjeta', color: '#64748B', activa: true, icono: 'card' },
]

/** Busca en los defaults. Para categorías custom usá getCatFromSettings. */
export function getCategoryById(id: string): Category | undefined {
  return ALL_DEFAULT_CATEGORIES.find((c) => c.id === id)
}

// Índice id → categoría memoizado por objeto settings: getCatFromSettings se
// llama por fila en cada render, y el scan lineal de grupos se notaba.
const catIndexCache = new WeakMap<object, Map<string, Category>>()
const DEFAULT_INDEX_KEY = {}

function getCatIndex(settings: Settings | null): Map<string, Category> {
  const key: object = settings ?? DEFAULT_INDEX_KEY
  let index = catIndexCache.get(key)
  if (!index) {
    index = new Map()
    const allGroups = [
      ...(settings?.categoriasGasto   ?? DEFAULT_GASTO_CATEGORY_GROUPS),
      ...(settings?.categoriasIngreso ?? DEFAULT_INGRESO_CATEGORY_GROUPS),
    ]
    // Mismo orden de precedencia que el scan original: grupo, luego sus subs
    for (const g of allGroups) {
      if (!index.has(g.id)) index.set(g.id, { id: g.id, nombre: g.nombre, color: g.color, activa: g.activa, icono: g.icono })
      for (const sub of g.subcategorias) {
        if (!index.has(sub.id)) index.set(sub.id, sub)
      }
    }
    catIndexCache.set(key, index)
  }
  return index
}

/** Busca en settings (incluye custom) con fallback a defaults. */
export function getCatFromSettings(id: string, settings: Settings | null): Category | undefined {
  return getCatIndex(settings).get(id) ?? getCategoryById(id)
}

/** Dado un ID de subcategoría, retorna el grupo padre (buscando en settings). */
export function getParentGroup(subId: string, groups: CategoryGroup[]): CategoryGroup | undefined {
  return groups.find((g) => g.subcategorias.some((s) => s.id === subId))
}

/** Montos siempre sin decimales (los centavos no se muestran en ninguna parte) */
export function formatAmount(monto: number, moneda: string): string {
  const entero = Math.round(monto) || 0 // evita "-0"
  const num = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 0 }).format(entero)
  return `${moneda} ${num}`
}

/** Número sin decimales con separador de miles (tipos de cambio, metas) */
export function formatEntero(n: number): string {
  return new Intl.NumberFormat('es-AR', { maximumFractionDigits: 0 }).format(Math.round(n) || 0)
}

export function getCurrentMonth(): string {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
}

/**
 * Fecha en formato 'YYYY-MM-DD' usando la zona horaria LOCAL.
 * No usar new Date().toISOString() para esto: toISOString() es UTC, y en
 * Argentina (UTC-3) después de las 21:00 devuelve la fecha de mañana.
 */
export function toLocalDateString(d: Date = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** Porcentaje con coma decimal (es-AR): 6,59% */
export function formatPct(n: number, decimales = 1): string {
  return `${n.toLocaleString('es-AR', { maximumFractionDigits: decimales })}%`
}

const MESES_CORTOS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic']

/**
 * Fecha corta igual en toda la app: "9 dic". Acepta una fecha o un día
 * 'YYYY-MM-DD' (se lee como fecha local, sin corrimiento por zona horaria).
 */
export function fechaCorta(fecha: Date | string): string {
  const d = typeof fecha === 'string' ? new Date(`${fecha.slice(0, 10)}T12:00:00`) : fecha
  return `${d.getDate()} ${MESES_CORTOS[d.getMonth()]}`
}

export function monthLabel(month: string): string {
  const [year, mon] = month.split('-').map(Number)
  const d = new Date(year, mon - 1, 1)
  return d.toLocaleDateString('es-AR', { month: 'long', year: 'numeric' })
}

export function shiftMonth(month: string, delta: number): string {
  const [year, mon] = month.split('-').map(Number)
  const d = new Date(year, mon - 1 + delta, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}
