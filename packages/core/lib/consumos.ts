// Consumos reales (tabla `consumos`). Se registran a mano, con foto de ticket,
// con captura de movimientos o desde el resumen de la tarjeta, y llenan el
// cupo de lo planificado en su categoría (ver planVsReal.ts). No son
// movimientos: no cambian caja, asignaciones ni el pago de la tarjeta.
import { supabase } from './supabase'
import { offerUndo } from './undo'
import { updateSettings } from './settings'
import { SHARED_USER_ID, shiftMonth } from './constants'
import { useSettingsStore } from '../store/useSettingsStore'
import { Consumo, Settings } from '../types'

/** Lo real con tarjeta cambia el pago estimado de la tarjeta: recalcularlo */
function recalcularPagos() {
  import('./tarjetas').then((m) => m.programarSyncPagos()).catch(() => { /* no bloqueante */ })
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function rowToConsumo(r: Record<string, any>): Consumo {
  return {
    id: r.id, fecha: r.fecha, monto: Number(r.monto), moneda: r.moneda, categoria: r.categoria,
    comercio: r.comercio ?? '', descripcion: r.descripcion ?? '', medio: r.medio ?? null,
    tarjetaId: r.tarjeta_id ?? null, fuente: r.fuente ?? 'manual', creadoPor: r.creado_por ?? 'shared',
  }
}

function consumoToRow(c: Omit<Consumo, 'id'>) {
  return {
    fecha: c.fecha, monto: c.monto, moneda: c.moneda, categoria: c.categoria, comercio: c.comercio,
    descripcion: c.descripcion, medio: c.medio, tarjeta_id: c.tarjetaId, fuente: c.fuente, creado_por: c.creadoPor,
  }
}

/** Consumos desde el primer día de `desdeMes` (YYYY-MM) */
export async function fetchConsumos(desdeMes: string, hastaMes?: string): Promise<Consumo[]> {
  let q = supabase.from('consumos').select('*').gte('fecha', `${desdeMes}-01`).order('fecha', { ascending: false })
  if (hastaMes) q = q.lt('fecha', `${shiftMonth(hastaMes, 1)}-01`)
  const { data, error } = await q
  if (error) throw error
  return (data ?? []).map(rowToConsumo)
}

/** Consumos desde `desdeMes`, con cambios en vivo */
// Una sola conexión en tiempo real y una sola consulta por "desde mes" para
// toda la app: antes cada pantalla abría la suya y recargaba todo a cada cambio.
interface GrupoConsumos {
  oyentes: Set<(c: Consumo[]) => void>
  ultimo: Consumo[] | null
}
const grupos = new Map<string, GrupoConsumos>()
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let canalConsumos: any = null
let timerConsumos: ReturnType<typeof setTimeout> | null = null

function emitirGrupo(g: GrupoConsumos) {
  if (g.ultimo) for (const cb of g.oyentes) cb(g.ultimo)
}

function cargarGrupo(desdeMes: string) {
  fetchConsumos(desdeMes)
    .then((c) => {
      const g = grupos.get(desdeMes)
      if (!g) return
      g.ultimo = c
      emitirGrupo(g)
    })
    .catch((e) => console.error('[consumos]', e))
}

/** Varios cambios seguidos (p. ej. una carga de resumen) → una sola recarga */
function recargarGrupos() {
  if (timerConsumos) clearTimeout(timerConsumos)
  timerConsumos = setTimeout(() => {
    timerConsumos = null
    for (const desde of grupos.keys()) cargarGrupo(desde)
  }, 250)
}

/** Cambio propio: se ve al instante en todas las pantallas, antes del servidor */
function aplicarLocal(cambio: (lista: Consumo[]) => Consumo[]) {
  for (const g of grupos.values()) {
    if (!g.ultimo) continue
    g.ultimo = cambio(g.ultimo)
    emitirGrupo(g)
  }
}

export function subscribeToConsumos(desdeMes: string, callback: (c: Consumo[]) => void): () => void {
  let g = grupos.get(desdeMes)
  const nuevo = !g
  if (!g) {
    g = { oyentes: new Set(), ultimo: null }
    grupos.set(desdeMes, g)
  }
  g.oyentes.add(callback)
  if (nuevo) cargarGrupo(desdeMes)
  else if (g.ultimo) callback(g.ultimo)

  if (!canalConsumos) {
    let conectado = false
    canalConsumos = supabase
      .channel(`consumos-${crypto.randomUUID()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'consumos' }, recargarGrupos)
      .subscribe((status: string) => {
        // Al reconectar se pudieron perder eventos
        if (status === 'SUBSCRIBED') {
          if (conectado) recargarGrupos()
          conectado = true
        }
      })
  }

  return () => {
    const grupo = grupos.get(desdeMes)
    if (grupo) {
      grupo.oyentes.delete(callback)
      if (grupo.oyentes.size === 0) grupos.delete(desdeMes)
    }
    if (grupos.size === 0 && canalConsumos) {
      if (timerConsumos) { clearTimeout(timerConsumos); timerConsumos = null }
      supabase.removeChannel(canalConsumos)
      canalConsumos = null
    }
  }
}

/** Guarda varios consumos juntos y ofrece deshacer */
export async function agregarConsumos(cs: Omit<Consumo, 'id'>[], mensaje?: string): Promise<number> {
  if (cs.length === 0) return 0
  const { data, error } = await supabase.from('consumos').insert(cs.map(consumoToRow)).select('id')
  if (error) throw error
  const ids = (data ?? []).map((r) => r.id as string)
  recalcularPagos()
  offerUndo(mensaje ?? `${ids.length} consumo${ids.length !== 1 ? 's' : ''} registrado${ids.length !== 1 ? 's' : ''}`, async () => {
    await supabase.from('consumos').delete().in('id', ids)
    recalcularPagos()
  })
  return ids.length
}

export async function actualizarConsumo(id: string, cambios: Partial<Omit<Consumo, 'id'>>) {
  const row: Record<string, unknown> = {}
  if (cambios.fecha !== undefined) row.fecha = cambios.fecha
  if (cambios.monto !== undefined) row.monto = cambios.monto
  if (cambios.moneda !== undefined) row.moneda = cambios.moneda
  if (cambios.categoria !== undefined) row.categoria = cambios.categoria
  if (cambios.comercio !== undefined) row.comercio = cambios.comercio
  if (cambios.descripcion !== undefined) row.descripcion = cambios.descripcion
  if (cambios.medio !== undefined) row.medio = cambios.medio
  if (cambios.tarjetaId !== undefined) row.tarjeta_id = cambios.tarjetaId
  aplicarLocal((l) => l.map((c) => (c.id === id ? { ...c, ...cambios } : c)))
  const { error } = await supabase.from('consumos').update(row).eq('id', id)
  if (error) {
    recargarGrupos()
    throw error
  }
  recalcularPagos()
}

export async function borrarConsumo(c: Consumo) {
  aplicarLocal((l) => l.filter((x) => x.id !== c.id))
  const { error } = await supabase.from('consumos').delete().eq('id', c.id!)
  if (error) {
    recargarGrupos()
    throw error
  }
  recalcularPagos()
  offerUndo(`"${c.comercio || 'Consumo'}" eliminado`, async () => {
    const { id: _id, ...resto } = c
    await supabase.from('consumos').insert({ id: c.id, ...consumoToRow(resto) })
    recalcularPagos()
  })
}

/** Crea una subcategoría de gasto dentro de un grupo y devuelve su id */
export function crearCategoriaGasto(s: Settings, nombre: string, grupoId: string): Promise<string> {
  return crearSubcategoria(s, 'gasto', nombre, grupoId)
}

/**
 * Crea una subcategoría dentro de un grupo (de gasto o de ingreso) y devuelve
 * su id. Si ya existe una con el mismo nombre en el grupo, devuelve esa.
 */
export async function crearSubcategoria(
  s: Settings, tipo: 'gasto' | 'ingreso', nombre: string, grupoId: string,
): Promise<string> {
  const n = nombre.trim()
  if (!n) throw new Error('falta el nombre')
  const key = tipo === 'gasto' ? 'categoriasGasto' : 'categoriasIngreso'
  const grupos = s[key].map((g) => ({ ...g, subcategorias: [...g.subcategorias] }))
  const g = grupos.find((x) => x.id === grupoId)
  if (!g) throw new Error('grupo inexistente')
  const existente = g.subcategorias.find((c) => c.nombre.trim().toLowerCase() === n.toLowerCase())
  if (existente) {
    if (existente.activa) return existente.id
    // Estaba desactivada: se reactiva en vez de duplicarla
    existente.activa = true
  } else {
    const base = n.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '') || 'categoria'
    g.subcategorias.push({ id: `${base}_${Date.now().toString(36)}`, nombre: n, color: g.color, activa: true })
  }
  const id = g.subcategorias.find((c) => c.nombre.trim().toLowerCase() === n.toLowerCase())!.id
  await updateSettings(SHARED_USER_ID, { [key]: grupos })
  const actual = useSettingsStore.getState().settings ?? s
  useSettingsStore.getState().setSettings({ ...actual, [key]: grupos })
  return id
}
