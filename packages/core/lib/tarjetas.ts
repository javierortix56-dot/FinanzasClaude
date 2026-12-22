// Tarjetas de crédito (compartido por mobile y desktop).
//
// Un egreso puede asignarse a una tarjeta en lugar de a un ingreso. Esos
// consumos no salen de los ingresos del mes: se suman al PAGO de la tarjeta
// del mes siguiente, que es un egreso automático y obligatorio (uno por
// tarjeta y moneda). Ese pago se asigna a un ingreso como cualquier egreso.
//
// Pago del mes M = consumos de M−1 + cuotas que vencen en M + lo que quedó
// sin pagar del pago de M−1. El monto del movimiento es lo que se abona: por
// defecto el total; si se abona menos, la diferencia pasa al pago de M+1 (con
// intereses estimados según la tasa del resumen). El abono puede ser una lista
// de abonos (pagoTarjeta.abonos), cada uno con fecha, monto, ingreso y si ya se
// pagó: así se paga en partes y en varios movimientos dentro del mes.
//
// Para no contar dos veces el mismo dinero:
//   - caja / balance / ingresos: cuentan los pagos, no los consumos con tarjeta
//   - análisis por categoría y presupuestos: cuentan los consumos, no los pagos
import { supabase } from './supabase'
import { agruparAbonos, fusionarAbonos } from './abonos'
import { rowToTx, txToRow } from './transactions'
import { fetchCuotas, cuotaEnMes, updateCompraCuotas } from './cuotas'
import { ajustesCargados, getOrInitSettings, updateSettings } from './settings'
import { toBase, txMonth } from './currency'
import { shiftMonth, getCurrentMonth, getParentGroup } from './constants'
import { useSettingsStore } from '../store/useSettingsStore'
import { useTransactionStore } from '../store/useTransactionStore'
import { AbonoTarjeta, Asignacion, CompraCuotas, Currency, PagoTarjeta, ResumenDetalle, Settings, Tarjeta, Transaction } from '../types'

/** Categoría fija de los pagos de tarjeta (no aparece en los selectores) */
export const CATEGORIA_PAGO_TARJETA = 'pago_tarjeta'

/** Día del mes en que se registra el pago automático */
const DIA_PAGO = 10

export const COLORES_TARJETA = ['#26363F', '#3F6B4B', '#9C7030', '#8A4A3C', '#3F5F7A', '#5C5953']

// ── Reglas de conteo ─────────────────────────────────────────────────────────

/** Egreso pagado con tarjeta: se paga el mes siguiente */
export function esConsumoTarjeta(t: Transaction): boolean {
  return t.tipo === 'egreso' && !!t.tarjetaId && !t.pagoTarjeta
}

/** Pago automático de una tarjeta */
export function esPagoTarjeta(t: Transaction): boolean {
  return !!t.pagoTarjeta
}

/** Cuenta para caja / balance / ingresos del mes (excluye consumos con tarjeta) */
export function cuentaEnCaja(t: Transaction): boolean {
  return !esConsumoTarjeta(t)
}

/**
 * Cuenta para el plan por categoría (cupos) y el cierre: los pagos de tarjeta
 * quedan afuera porque se muestran aparte. Para sumar gasto por categoría
 * (análisis, inicio, presupuestos) usar `aCategorias`.
 */
export function cuentaEnCategorias(t: Transaction): boolean {
  return !esPagoTarjeta(t)
}

/**
 * Lo que un movimiento aporta al gasto por categoría, en su moneda. Un pago de
 * tarjeta aporta solo lo que no está en otra categoría: los consumos del mes
 * ya cuentan en la suya (mercado, nafta…), así que al pago le toca lo demás
 * (cuotas, saldo anterior e intereses) → la categoría de la tarjeta (Deudas).
 * Se asume que el abono cubre primero los consumos.
 */
export function montoEnCategorias(t: Transaction): number {
  const p = t.pagoTarjeta
  if (!p) return t.monto
  return r2(Math.max(t.monto - p.consumos, 0))
}

/** Movimientos tal como cuentan en las categorías (pagos de tarjeta con su parte de deuda) */
export function aCategorias(txs: Transaction[]): Transaction[] {
  const out: Transaction[] = []
  for (const t of txs) {
    if (!t.pagoTarjeta) { out.push(t); continue }
    const monto = montoEnCategorias(t)
    if (monto > 0) out.push({ ...t, monto })
  }
  return out
}

/**
 * Lo que a un egreso le falta asignar, en su moneda: el monto menos lo asignado
 * a ingresos que existen. Si se dividió y solo una parte tiene ingreso, el resto
 * sigue pendiente (no desaparece). 0 para ingresos y consumos con tarjeta.
 */
export function faltaAsignar(t: Transaction, ingresoIds: ReadonlySet<string | undefined>): number {
  if (t.tipo !== 'egreso' || esConsumoTarjeta(t) || t.monto <= 0) return 0
  const asignado = t.asignaciones.filter((a) => ingresoIds.has(a.ingresoId)).reduce((x, a) => x + a.monto, 0)
  const falta = r2(t.monto - asignado)
  return falta > 0.005 ? falta : 0
}

/** faltaAsignar en la moneda base, con la cotización del mes del egreso */
export function faltaAsignarBase(t: Transaction, ingresoIds: ReadonlySet<string | undefined>, base: Currency, s: Settings): number {
  const falta = faltaAsignar(t, ingresoIds)
  return falta > 0 ? toBase(falta, t.moneda, base, s, txMonth(t)) : 0
}

/**
 * Egreso que todavía necesita un ingreso de respaldo, del todo o en parte: no va
 * a una tarjeta, tiene algo que pagar y lo asignado no cubre su monto.
 */
export function necesitaRespaldo(t: Transaction, ingresoIds: ReadonlySet<string | undefined>): boolean {
  return faltaAsignar(t, ingresoIds) > 0
}

/** Lo que el pago deja para el mes siguiente */
export function saldoQuePasa(t: Transaction): number {
  return t.pagoTarjeta ? r2(t.pagoTarjeta.total - t.monto) : 0
}

// ── Abonos ───────────────────────────────────────────────────────────────────

export const totalAbonos = (abonos: AbonoTarjeta[]) => r2(abonos.reduce((s, a) => s + a.monto, 0))
export const totalPagado = (abonos: AbonoTarjeta[]) => r2(abonos.filter((a) => a.pagado).reduce((s, a) => s + a.monto, 0))

/** El pago queda pagado cuando todos sus abonos se pagaron (y hay algo abonado) */
export const abonosCompletos = (abonos: AbonoTarjeta[]) => abonos.length > 0 && abonos.every((a) => a.pagado)

/** De qué ingresos sale el pago: la suma de los abonos por ingreso */
export function asignacionesDeAbonos(abonos: AbonoTarjeta[]): Asignacion[] {
  const por = new Map<string, number>()
  for (const a of abonos) if (a.ingresoId && a.monto > 0) por.set(a.ingresoId, (por.get(a.ingresoId) ?? 0) + a.monto)
  return [...por].map(([ingresoId, monto]) => ({ ingresoId, monto: r2(monto) }))
}

export const nuevoIdAbono = () => `ab_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`

const isoDia = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

/**
 * Los abonos de un pago. Los pagos guardados antes de que existieran los abonos
 * se leen como abonos implícitos: uno por ingreso asignado (y lo que no tiene
 * ingreso aparte), con la fecha del pago y su estado de pagado.
 */
export function abonosDe(tx: Transaction): AbonoTarjeta[] {
  const p = tx.pagoTarjeta
  if (p?.abonos) return p.abonos
  if (tx.monto <= 0) return []
  const fecha = isoDia(tx.fecha.toDate())
  const asig = tx.asignaciones.filter((a) => a.monto > 0)
  const out: AbonoTarjeta[] = asig.map((a, i) => ({ id: `ab_implicito_${i}`, fecha, monto: r2(a.monto), ingresoId: a.ingresoId, pagado: tx.ejecutado }))
  const resto = r2(tx.monto - asig.reduce((s, a) => s + a.monto, 0))
  if (resto > 0.005) out.push({ id: `ab_implicito_${asig.length}`, fecha, monto: resto, ingresoId: null, pagado: tx.ejecutado })
  return out
}

/**
 * Guarda la lista de abonos de un pago: el monto del movimiento pasa a ser la
 * suma, los ingresos salen de cada abono y queda pagado cuando se pagaron todos.
 * Lo que falta para el total pasa al pago del mes siguiente (en la sincronización).
 */
export async function guardarAbonos(tx: Transaction, abonos: AbonoTarjeta[]): Promise<void> {
  const p = tx.pagoTarjeta
  if (!p || !tx.id) throw new Error('No es un pago de tarjeta')
  // Las partes de un abono que vuelven a quedar en el mismo ingreso (o las dos
  // sin asignar) se unen en un solo abono
  const limpios = fusionarAbonos(abonos.filter((a) => a.monto > 0))
    .sort((a, b) => a.fecha.localeCompare(b.fecha))
  const monto = totalAbonos(limpios)
  const asignaciones = asignacionesDeAbonos(limpios)
  const ejecutado = abonosCompletos(limpios)
  const pagoTarjeta: PagoTarjeta = { ...p, abonos: limpios, abonoManual: Math.abs(monto - p.total) > 0.005 }
  const { data: current } = await supabase.from('movimientos').select('children').eq('id', tx.id).single()
  const { error } = await supabase.from('movimientos').update({
    amount: monto,
    orig_amt: monto,
    executed: ejecutado,
    children: {
      ...(current?.children ?? {}),
      pagoTarjeta,
      asignaciones,
      asignadoA: asignaciones[0]?.ingresoId ?? null,
    },
  }).eq('id', tx.id)
  if (error) throw error
  useTransactionStore.getState().patchTransaction(tx.id, { monto, pagoTarjeta, asignaciones, ejecutado })
  programarSyncPagos(0)
}

// ── Filas por abono ──────────────────────────────────────────────────────────

const diaLocal = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y, m - 1, d)
}

/**
 * Parte cada pago de tarjeta con dos o más abonos en una fila por abono, para
 * listarlos como movimientos: cada fila tiene su monto, su fecha, su estado
 * (pagado o pendiente) y su ingreso. Solo es de pantalla: en la base el pago
 * sigue siendo un movimiento (lo mantiene la sincronización de tarjetas).
 * Los demás movimientos pasan sin cambios.
 */
export function dividirPorAbonos(txs: Transaction[]): Transaction[] {
  const out: Transaction[] = []
  for (const t of txs) {
    // Abonos que no se distinguen (mismo día, estado e ingreso) van en una sola fila
    const abonos = t.pagoTarjeta && t.id ? agruparAbonos(abonosDe(t)) : []
    if (abonos.length < 2) { out.push(t); continue }
    const ordenados = [...abonos].sort((a, b) => a.fecha.localeCompare(b.fecha))
    ordenados.forEach((a, i) => {
      const fecha = diaLocal(a.fecha)
      out.push({
        ...t,
        id: `${t.id}~${a.id}`,
        monto: a.monto,
        fecha: { toDate: () => new Date(fecha) },
        ejecutado: a.pagado,
        asignaciones: a.ingresoId ? [{ ingresoId: a.ingresoId, monto: a.monto }] : [],
        abonoDe: { pagoId: t.id!, abonoId: a.id, abonoIds: a.ids, n: i + 1, de: ordenados.length },
      })
    })
  }
  return out
}

/** El movimiento real detrás de una fila (la fila misma si no es de un abono) */
export function movimientoDeFila(t: Transaction, txs: Transaction[]): Transaction {
  if (!t.abonoDe) return t
  return txs.find((x) => x.id === t.abonoDe!.pagoId) ?? t
}

/** Sufijo para el nombre de una fila de abono: " · 1/2" */
export const etiquetaAbono = (t: Transaction) => (t.abonoDe ? ` · ${t.abonoDe.n}/${t.abonoDe.de}` : '')

/** Abonos para guardar: los implícitos (pagos viejos) reciben un id propio */
const conIdsPropios = (abonos: AbonoTarjeta[]) =>
  abonos.map((a) => (a.id.startsWith('ab_implicito') ? { ...a, id: nuevoIdAbono() } : a))

/** Alterna pagado/pendiente de un abono desde su fila */
export async function alternarAbono(fila: Transaction, txs: Transaction[]): Promise<void> {
  const pago = movimientoDeFila(fila, txs)
  if (!fila.abonoDe || pago === fila) throw new Error('No es la fila de un abono')
  const ids = new Set(fila.abonoDe.abonoIds ?? [fila.abonoDe.abonoId])
  await guardarAbonos(pago, conIdsPropios(abonosDe(pago).map((a) => (ids.has(a.id) ? { ...a, pagado: !a.pagado } : a))))
}

/**
 * Cambia el ingreso de varias filas de abono (asignar, reasignar o desasignar
 * desde la pantalla de asignaciones). Devuelve cómo deshacerlo.
 */
export async function asignarFilasDeAbono(
  cambios: { fila: Transaction; ingresoId: string | null }[],
  txs: Transaction[],
): Promise<() => Promise<void>> {
  const porPago = new Map<string, Map<string, string | null>>()
  for (const { fila, ingresoId } of cambios) {
    if (!fila.abonoDe) continue
    const m = porPago.get(fila.abonoDe.pagoId) ?? new Map()
    for (const id of fila.abonoDe.abonoIds ?? [fila.abonoDe.abonoId]) m.set(id, ingresoId)
    porPago.set(fila.abonoDe.pagoId, m)
  }
  const previos: { pago: Transaction; abonos: AbonoTarjeta[] }[] = []
  for (const [pagoId, m] of porPago) {
    const pago = txs.find((x) => x.id === pagoId)
    if (!pago) continue
    const antes = conIdsPropios(abonosDe(pago))
    previos.push({ pago, abonos: antes })
    const ids = abonosDe(pago).map((a) => a.id)
    await guardarAbonos(pago, antes.map((a, i) => (m.has(ids[i]) ? { ...a, ingresoId: m.get(ids[i]) ?? null } : a)))
  }
  return async () => {
    for (const { pago, abonos } of previos) {
      const actual = useTransactionStore.getState().transactions.find((x) => x.id === pago.id) ?? pago
      await guardarAbonos(actual, abonos)
    }
  }
}

/** Vencimiento del pago (YYYY-MM-DD) si se conoce por un resumen */
export const vencimientoDe = (p: PagoTarjeta) => p.resumen?.vencimiento ?? null

export function tarjetaDe(id: string | null | undefined, s: Settings | null): Tarjeta | undefined {
  return id ? s?.tarjetas?.find((t) => t.id === id) : undefined
}

// ── Cuotas vinculadas ────────────────────────────────────────────────────────

function normalizar(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase()
}

/** Las compras en cuotas guardan el nombre de la tarjeta: se vinculan por nombre */
export function esDeTarjeta(c: CompraCuotas, t: Tarjeta): boolean {
  return normalizar(c.tarjeta) === normalizar(t.nombre)
}

/**
 * Categoría con la que se planifica el pago de la tarjeta: la elegida en la
 * tarjeta o la que se llama igual ("BBVA Visa" en Deudas).
 */
export function categoriaPagoDe(t: Tarjeta, s: Settings): string | null {
  if (t.categoriaPago) return t.categoriaPago
  const n = normalizar(t.nombre)
  for (const g of s.categoriasGasto) {
    for (const c of g.subcategorias) if (normalizar(c.nombre) === n) return c.id
    if (normalizar(g.nombre) === n) return g.id
  }
  return null
}

/**
 * El resumen corresponde a la tarjeta: el emisor indicado en la tarjeta o, sin
 * él, el mismo nombre en cualquier orden, aceptando palabras abreviadas
 * ("Visa BBVA" = "BBVA Visa", "BBVA Master" = "BBVA Mastercard").
 */
export function resumenEsDe(emisor: string, t: Tarjeta): boolean {
  const palabras = (x: string) => normalizar(x).split(/[^a-z0-9]+/).filter((w) => w.length >= 3)
  const e = palabras(emisor)
  if (t.emisorResumen?.trim()) return e.slice().sort().join(' ') === palabras(t.emisorResumen).sort().join(' ')
  const n = palabras(t.nombre)
  if (e.length === 0 || n.length === 0) return false
  return n.every((w) => e.some((x) => x.startsWith(w))) && e.every((x) => n.some((w) => x.startsWith(w)))
}

/** Tarjeta cuyo pago se planifica con esta categoría (p. ej. Deudas › BBVA Visa) */
export function tarjetaDeCategoriaPago(categoria: string | null | undefined, s: Settings | null): Tarjeta | undefined {
  if (!categoria || !s) return undefined
  return (s.tarjetas ?? []).find((t) => categoriaPagoDe(t, s) === categoria)
}

/**
 * La categoría es el pago de una deuda: el pago de una tarjeta configurada o una
 * categoría del grupo "Deudas" (p. ej. una tarjeta que se carga a mano)
 */
export function esPagoDeDeuda(categoria: string | null | undefined, s: Settings | null): boolean {
  if (!categoria || !s) return false
  if (tarjetaDeCategoriaPago(categoria, s)) return true
  const g = s.categoriasGasto.find((x) => x.id === categoria) ?? getParentGroup(categoria, s.categoriasGasto)
  return !!g && normalizar(g.nombre).startsWith('deuda')
}

const diasDelMes = (mes: string) => new Date(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)), 0).getDate()

/**
 * Mes del pago en que entra un consumo hecho el `fecha` (YYYY-MM-DD): el mes
 * siguiente; con día de cierre, si la compra es posterior al cierre, el subsiguiente.
 */
export function mesPagoDeConsumo(fecha: string, t?: Tarjeta | null): string {
  const mes = fecha.slice(0, 7)
  const cierre = t?.diaCierre ? Math.min(t.diaCierre, diasDelMes(mes)) : null
  const despues = cierre !== null && Number(fecha.slice(8, 10)) > cierre
  return shiftMonth(mes, despues ? 2 : 1)
}

/** Rango de fechas (YYYY-MM-DD) de los consumos que entran en el pago de `mes` */
export function periodoDeConsumos(mes: string, t?: Tarjeta | null): { desde: string; hasta: string } {
  const previo = shiftMonth(mes, -1)
  if (!t?.diaCierre) return { desde: `${previo}-01`, hasta: `${previo}-${String(diasDelMes(previo)).padStart(2, '0')}` }
  const anterior = shiftMonth(previo, -1)
  const cierreAnt = Math.min(t.diaCierre, diasDelMes(anterior))
  const cierre = Math.min(t.diaCierre, diasDelMes(previo))
  const desde = cierreAnt >= diasDelMes(anterior) ? `${previo}-01` : `${anterior}-${String(cierreAnt + 1).padStart(2, '0')}`
  return { desde, hasta: `${previo}-${String(cierre).padStart(2, '0')}` }
}

// ── Sincronización de pagos ──────────────────────────────────────────────────

const r2 = (n: number) => Math.round(n * 100) / 100

const monthOf = (t: Transaction) => {
  const d = t.fecha.toDate()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

const dayOf = (t: Transaction) => {
  const d = t.fecha.toDate()
  return `${monthOf(t)}-${String(d.getDate()).padStart(2, '0')}`
}

const maxMes = (...ms: (string | undefined)[]) =>
  ms.filter((m): m is string => !!m).reduce((a, b) => (b > a ? b : a))
const minMes = (...ms: (string | undefined)[]) =>
  ms.filter((m): m is string => !!m).reduce((a, b) => (b < a ? b : a))

/**
 * Ajusta las asignaciones al nuevo monto: si baja, se reducen en proporción;
 * si sube, quedan como estaban y la diferencia queda sin asignar (para elegir
 * de qué ingreso sale, en vez de repartirla sola).
 */
function reescalar(asig: Asignacion[], monto: number): Asignacion[] {
  const total = asig.reduce((s, a) => s + a.monto, 0)
  if (asig.length === 0 || monto <= 0 || total <= 0) return []
  if (monto >= total) return asig
  if (asig.length === 1) return [{ ...asig[0], monto }]
  let resto = monto
  return asig.map((a, i) => {
    const m = i === asig.length - 1 ? r2(resto) : r2((a.monto * monto) / total)
    resto -= m
    return { ...a, monto: m }
  })
}

/** Fecha del pago: el vencimiento del resumen si cae en ese mes; si no, el día de vencimiento de la tarjeta (o el 10) */
function fechaPago(mes: string, vencimiento?: string | null, diaVencimiento?: number) {
  const diaFijo = Math.min(diaVencimiento || DIA_PAGO, diasDelMes(mes))
  const dia = vencimiento && vencimiento.slice(0, 7) === mes ? vencimiento.slice(0, 10) : `${mes}-${String(diaFijo).padStart(2, '0')}`
  return { toDate: () => new Date(`${dia}T12:00:00`) }
}

function descripcionPago(t: Tarjeta, moneda: Currency) {
  return `Pago ${t.nombre}${moneda !== 'ARS' ? ` (${moneda})` : ''}`
}

/**
 * JSON con las claves ordenadas: la base (jsonb) guarda las claves en otro
 * orden, y comparar con JSON.stringify daba siempre distinto. Eso reescribía
 * los pagos en cada sincronización y el realtime volvía a disparar otra.
 */
function canonico(v: unknown): string {
  return JSON.stringify(v, (_k, x) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, (x as Record<string, unknown>)[k]]))
      : x,
  ) ?? 'null'
}

function mismoPago(a: Transaction, b: Transaction): boolean {
  return a.monto === b.monto
    && a.moneda === b.moneda
    && a.descripcion === b.descripcion
    && a.categoria === b.categoria
    && monthOf(a) === monthOf(b)
    && a.fecha.toDate().getDate() === b.fecha.toDate().getDate()
    && canonico(a.pagoTarjeta) === canonico(b.pagoTarjeta)
    && canonico(a.asignaciones ?? []) === canonico(b.asignaciones ?? [])
    && a.ejecutado === b.ejecutado
}

export interface DatosPagos {
  /** Egresos asignados a una tarjeta (lo planificado con tarjeta) */
  consumos: Transaction[]
  /** Pagos automáticos existentes */
  pagos: Transaction[]
  cuotas: CompraCuotas[]
  /** Consumos reales registrados con tarjeta */
  reales: { fecha: string; monto: number; moneda: Currency; categoria: string; tarjeta_id: string }[]
  resumenes: { id: string; emisor: string; periodo: string; detalle: ResumenDetalle | null }[]
  /** Egresos con la categoría de pago de alguna tarjeta, sin unir todavía */
  manuales: Transaction[]
}

/** Un renglón del detalle de consumos: una línea planificada o un consumo registrado */
export interface ItemConsumo {
  id: string
  /** YYYY-MM-DD; null para el resto planificado sin registrar */
  fecha: string | null
  descripcion: string
  monto: number
  /** Planificado (todavía no es un consumo registrado) */
  planificado: boolean
}

/** Lo usado con la tarjeta en una categoría y qué lo compone */
export interface GrupoConsumo {
  categoria: string
  monto: number
  items: ItemConsumo[]
}

/** Lo que compone una categoría, agrupado por comercio */
export interface ComercioAgrupado {
  nombre: string
  monto: number
  /** Cantidad de compras */
  cantidad: number
  planificado: boolean
}

const ALIAS_COMERCIO: Record<string, string> = { ubr: 'uber', meli: 'mercadolibre' }

/**
 * Nombre de comercio para agrupar: sin el prefijo del procesador de pago
 * ("Merpago*", "Dlo*", "Propina*"), la primera palabra y con alias
 * ("Ubr pendingub" → Uber). "Rappi", "Dlo*rappi pro" y "Propina*rappi" → Rappi.
 */
export function claveComercio(descripcion: string): string {
  const base = descripcion.toLowerCase().split('*').pop()!.trim()
  const palabra = base.normalize('NFD').replace(/[\u0300-\u036f]/g, '').match(/[a-z0-9]+/)?.[0] ?? ''
  return ALIAS_COMERCIO[palabra] ?? palabra
}

export function agruparPorComercio(items: ItemConsumo[]): ComercioAgrupado[] {
  const grupos = new Map<string, ComercioAgrupado>()
  for (const it of items) {
    const clave = it.planificado ? (it.fecha ? '~plan' : '~resto') : claveComercio(it.descripcion) || '~sin'
    const nombre = clave === '~plan' ? 'Planificado'
      : clave === '~resto' ? it.descripcion
      : clave === '~sin' ? '(sin descripción)'
      : clave.charAt(0).toUpperCase() + clave.slice(1)
    const g = grupos.get(clave) ?? { nombre, monto: 0, cantidad: 0, planificado: it.planificado }
    g.monto = r2(g.monto + it.monto)
    g.cantidad += 1
    grupos.set(clave, g)
  }
  return [...grupos.values()].sort((a, b) => Number(a.planificado) - Number(b.planificado) || b.monto - a.monto)
}

type Real = DatosPagos['reales'][number] & { id?: string; comercio?: string; descripcion?: string }

/**
 * Lo usado con la tarjeta que entra en el pago de `mes` (consumos de `previo`,
 * o del período de cierre), por categoría: lo REAL (consumos registrados) si
 * el mes ya terminó; mientras está en curso, lo mayor entre lo real y lo
 * planificado. Categorías sin consumos registrados: lo planificado. Es la
 * misma regla para el total del pago y para su detalle, así siempre cierran.
 */
export function desgloseUsado(
  plan: Transaction[], reales: Real[], mes: string, moneda: Currency,
  t: Tarjeta, s: Settings, terminado: boolean,
): GrupoConsumo[] {
  const planes = new Map<string, Transaction[]>()
  for (const c of plan) {
    if (c.moneda !== moneda || mesPagoDeConsumo(dayOf(c), t) !== mes) continue
    planes.set(c.categoria, [...(planes.get(c.categoria) ?? []), c])
  }
  const realesPor = new Map<string, Real[]>()
  for (const c of reales) {
    if (c.moneda !== moneda || mesPagoDeConsumo(c.fecha.slice(0, 10), t) !== mes) continue
    // Un consumo de una subcategoría cuenta en el grupo si lo planificado está en el grupo
    const g = getParentGroup(c.categoria, s.categoriasGasto)
    const k = planes.has(c.categoria) || !g || !planes.has(g.id) ? c.categoria : g.id
    realesPor.set(k, [...(realesPor.get(k) ?? []), c])
  }
  const suma = (xs: { monto: number | string }[]) => r2(xs.reduce((a, x) => a + Number(x.monto), 0))
  const deReal = (c: Real, i: number): ItemConsumo => ({
    id: c.id ?? `real-${i}`, fecha: c.fecha.slice(0, 10),
    descripcion: (c.comercio || c.descripcion || '').trim(), monto: Number(c.monto), planificado: false,
  })
  const dePlan = (c: Transaction): ItemConsumo => ({
    id: c.id ?? `plan-${dayOf(c)}-${c.monto}`, fecha: dayOf(c),
    descripcion: (c.descripcion ?? '').trim(), monto: c.monto, planificado: true,
  })

  const grupos: GrupoConsumo[] = []
  for (const k of new Set([...planes.keys(), ...realesPor.keys()])) {
    const ps = planes.get(k) ?? []
    const rs = realesPor.get(k)
    const p = suma(ps)
    if (rs === undefined) { grupos.push({ categoria: k, monto: p, items: ps.map(dePlan) }); continue }
    const r = suma(rs)
    const items = rs.map(deReal).sort((a, b) => (a.fecha ?? '').localeCompare(b.fecha ?? ''))
    if (terminado || r >= p) { grupos.push({ categoria: k, monto: r, items }); continue }
    // Mes en curso con menos registrado que lo planificado: cuenta lo planificado
    grupos.push({
      categoria: k, monto: p,
      items: [...items, { id: `resto-${k}`, fecha: null, descripcion: 'Resto planificado sin registrar', monto: r2(p - r), planificado: true }],
    })
  }
  return grupos.sort((a, b) => b.monto - a.monto)
}

/** Cálculo puro de los pagos (sin escribir): qué insertar, actualizar y borrar */
export function planificarPagos(s: Settings, d: DatosPagos, mesVisto?: string, hoy = getCurrentMonth()) {
  const tarjetas = s.tarjetas ?? []
  const { consumos, pagos, cuotas, reales, resumenes } = d
  const manuales = [...d.manuales]
  const cerrados = new Set(s.mesesCerrados ?? [])
  const mesVto = (r: { detalle: ResumenDetalle | null }) => r.detalle?.fechaVencimiento?.slice(0, 7) ?? null
  const hasta = maxMes(
    shiftMonth(maxMes(hoy, mesVisto), 1),
    ...consumos.map((c) => mesPagoDeConsumo(dayOf(c), tarjetaDe(c.tarjetaId, s))),
    ...pagos.map((p) => p.pagoTarjeta!.mes),
    // Compras reales con tarjeta: una compra después del cierre se paga dos meses después
    ...reales.map((c) => mesPagoDeConsumo(c.fecha.slice(0, 10), tarjetaDe(c.tarjeta_id, s))),
  )

  const clave = (tarjetaId: string, mes: string, moneda: string) => `${tarjetaId}|${mes}|${moneda}`
  const existentes = new Map<string, Transaction[]>()
  for (const p of pagos) {
    const k = clave(p.pagoTarjeta!.tarjetaId, p.pagoTarjeta!.mes, p.pagoTarjeta!.moneda)
    existentes.set(k, [...(existentes.get(k) ?? []), p])
  }

  const inserts: Transaction[] = []
  const updates: Transaction[] = []
  const borrar: string[] = []

  for (const t of tarjetas) {
    const misConsumos = consumos.filter((c) => c.tarjetaId === t.id)
    const misCuotas = cuotas.filter((c) => esDeTarjeta(c, t))
    const misPagos = pagos.filter((p) => p.pagoTarjeta!.tarjetaId === t.id)
    const misReales = reales.filter((c) => c.tarjeta_id === t.id)
    const misResumenes = resumenes.filter((r) => resumenEsDe(r.emisor, t) && mesVto(r))
    const catPago = categoriaPagoDe(t, s)
    const misManuales = catPago ? manuales.filter((m) => m.categoria === catPago) : []
    if (misConsumos.length === 0 && misCuotas.length === 0 && misPagos.length === 0 && misResumenes.length === 0 && misReales.length === 0) continue

    const montoResumen = (r: (typeof misResumenes)[number], moneda: Currency) =>
      moneda === 'ARS' ? r.detalle?.saldoActualArs ?? null : moneda === 'USD' ? r.detalle?.saldoActualUsd ?? null : null

    const monedas = new Set<Currency>([
      ...misConsumos.map((c) => c.moneda),
      ...misCuotas.map((c) => c.moneda),
      ...misPagos.map((p) => p.pagoTarjeta!.moneda),
      ...misReales.map((c) => c.moneda),
      ...misResumenes.flatMap((r) => (['ARS', 'USD'] as Currency[]).filter((m) => (montoResumen(r, m) ?? 0) > 0)),
    ])
    const desde = minMes(
      t.desde,
      ...misConsumos.map((c) => mesPagoDeConsumo(dayOf(c), t)),
      ...misPagos.map((p) => p.pagoTarjeta!.mes),
      ...misReales.map((c) => mesPagoDeConsumo(c.fecha.slice(0, 10), t)),
      // Solo el mes en curso en adelante: la historia no se reescribe
      ...misResumenes.map((r) => mesVto(r)!).filter((m) => m >= hoy),
    )

    const usadoEn = (mes: string, previo: string, moneda: Currency): number =>
      r2(desgloseUsado(misConsumos, misReales, mes, moneda, t, s, previo < hoy).reduce((a, g) => a + g.monto, 0))

    for (const moneda of monedas) {
      let saldoAnterior = 0
      let interesArrastrado = 0
      for (let mes = desde; mes <= hasta; mes = shiftMonth(mes, 1)) {
        const previo = shiftMonth(mes, -1)
        const k = clave(t.id, mes, moneda)
        const [auto, ...duplicados] = existentes.get(k) ?? []
        existentes.delete(k)
        borrar.push(...duplicados.map((d) => d.id!))
        // Línea planificada a mano para este pago (todavía no unida). Solo del mes
        // en curso en adelante: los pagos pasados quedan como se registraron.
        const manualDelMes = mes >= hoy ? misManuales.find((m) => m.moneda === moneda && monthOf(m) === mes) : undefined

        if (cerrados.has(mes)) {
          // Mes cerrado: se respeta lo que hay; el saldo que pasa sale del pago existente
          saldoAnterior = auto?.pagoTarjeta ? r2(auto.pagoTarjeta.total - auto.monto) : 0
          interesArrastrado = 0
          continue
        }

        const consumosMes = usadoEn(mes, previo, moneda)
        // Cuotas: el cuadro "cuotas a vencer" del último resumen anterior (dato del
        // banco; el mes del cuadro es el del cierre, se paga al mes siguiente). Sin
        // cuadro, las cuotas cargadas a mano con el nombre de la tarjeta.
        const ultimo = misResumenes
          .filter((r) => mesVto(r)! < mes && (r.detalle?.cuotasAVencer?.length ?? 0) > 0)
          .sort((a, b) => b.periodo.localeCompare(a.periodo))[0]
        const delCuadro = moneda === 'ARS'
          ? ultimo?.detalle?.cuotasAVencer.find((c) => !c.desde && c.mes === previo)?.monto
          : undefined
        const cuotasMes = delCuadro !== undefined
          ? r2(delCuadro)
          : mes >= t.desde
            ? r2(misCuotas
                .filter((c) => c.moneda === moneda && cuotaEnMes(c, mes) !== null)
                .reduce((sum, c) => sum + c.montoCuota, 0))
            : 0
        // El resumen que vence este mes manda: su saldo ya incluye cuotas, intereses y lo anterior
        const resumen = mes < hoy ? undefined : misResumenes
          .filter((r) => mesVto(r) === mes && (montoResumen(r, moneda) ?? 0) > 0)
          .sort((a, b) => b.periodo.localeCompare(a.periodo))[0]
        const totalResumen = resumen ? r2(montoResumen(resumen, moneda)!) : null
        const total = totalResumen ?? r2(consumosMes + cuotasMes + saldoAnterior)

        // Si había una línea planificada a mano, se usa esa (con sus asignaciones) y el automático duplicado se borra
        const actual = manualDelMes && total > 0 ? manualDelMes : auto
        if (actual && auto && actual !== auto) borrar.push(auto.id!)

        if (total <= 0) {
          if (auto && actual === auto) borrar.push(auto.id!)
          saldoAnterior = 0
          interesArrastrado = 0
          continue
        }

        // Lo planificado a mano es lo que se va a PAGAR (el abono), no el total:
        // si el resumen trae más, la diferencia pasa al mes siguiente. El total es una
        // estimación (o el saldo del resumen): se puede pagar más, y eso no se recorta.
        const recienUnida = !!manualDelMes && actual === manualDelMes && !manualDelMes.pagoTarjeta
        // Con abonos cargados, el pago es su suma (aunque la lista esté vacía: no se abona nada)
        const abonos = actual?.pagoTarjeta?.abonos
        const manual = !!abonos || recienUnida || !!actual?.pagoTarjeta?.abonoManual
        const abono = abonos ? totalAbonos(abonos) : manual ? Math.max(actual!.monto, 0) : total
        const pasa = r2(Math.max(total - abono, 0))
        // Lo que pasa genera intereses: con la tasa del resumen (TEM + IVA), estimados
        const temUltimo = [...misResumenes].sort((a, b) => b.periodo.localeCompare(a.periodo)).find((r) => r.detalle?.tem != null)?.detalle?.tem ?? null
        const tem = resumen?.detalle?.tem ?? temUltimo ?? (t.temDefecto || null)
        const intereses = pasa > 0 && tem ? r2(pasa * (tem / 100) * 1.21) : 0
        const interesesDeEste = interesArrastrado
        saldoAnterior = r2(pasa + intereses)
        interesArrastrado = intereses
        const planificado = actual?.pagoTarjeta?.planificado ?? (recienUnida ? manualDelMes?.monto : undefined)

        const pagoTarjeta: PagoTarjeta = {
          tarjetaId: t.id, mes, moneda,
          consumos: consumosMes, cuotas: cuotasMes,
          saldoAnterior: r2(Math.max(total - consumosMes - cuotasMes, 0)),
          total,
          abonoManual: manual && Math.abs(abono - total) > 0.005,
          ...(planificado !== undefined ? { planificado } : {}),
          resumen: resumen
            ? {
                id: resumen.id, periodo: resumen.periodo, total: totalResumen!, tem,
                vencimiento: resumen.detalle?.fechaVencimiento ?? null,
                minimo: moneda === 'ARS' ? resumen.detalle?.pagoMinimo ?? null : null,
              }
            : null,
          ...(delCuadro !== undefined ? { cuotasDelResumen: ultimo!.periodo } : {}),
          ...(interesesDeEste > 0 && !resumen ? { interesesEstimados: interesesDeEste } : {}),
          ...(!resumen && tem ? { temEstimada: tem } : {}),
          ...(abonos ? { abonos } : {}),
        }
        // Vencimiento: el del resumen que vence este mes; sin él, el "próximo
        // vencimiento" que informó el resumen anterior. Los meses pasados conservan su fecha.
        const vto = resumen?.detalle?.fechaVencimiento
          ?? misResumenes.map((r) => r.detalle?.proximoVencimiento).find((v) => v?.slice(0, 7) === mes)
          ?? null
        const deseado: Transaction = {
          ...(actual ?? {
            userId: 'shared', tipo: 'egreso', nota: '', tags: [], ejecutado: false,
            asignaciones: [], creadoPor: 'shared', recurrente: false, ahorroAssetId: null,
          }),
          monto: abono,
          moneda,
          categoria: catPago ?? CATEGORIA_PAGO_TARJETA,
          descripcion: descripcionPago(t, moneda),
          fecha: mes < hoy && actual?.pagoTarjeta ? actual.fecha : fechaPago(mes, vto, t.diaVencimiento),
          tarjetaId: null,
          pagoTarjeta,
          asignaciones: abonos ? asignacionesDeAbonos(abonos) : reescalar(actual?.asignaciones ?? [], abono),
          ...(abonos ? { ejecutado: abonosCompletos(abonos) } : {}),
        }
        if (!actual) inserts.push(deseado)
        else if (!mismoPago(actual, deseado)) updates.push(deseado)
        if (actual === manualDelMes) misManuales.splice(misManuales.indexOf(manualDelMes!), 1)
      }
    }
  }

  // Pagos de tarjetas eliminadas: se borran los pendientes; los ya pagados
  // quedan como registro de lo que salió
  for (const resto of existentes.values()) {
    for (const p of resto) if (!p.ejecutado) borrar.push(p.id!)
  }

  return { inserts, updates, borrar }
}

/**
 * Crea, actualiza o borra los pagos automáticos para que reflejen los
 * consumos, las cuotas y los abonos actuales. Es idempotente: si todo está
 * al día no escribe nada.
 *
 * Un solo pago por tarjeta, mes y moneda:
 *   - Lo usado con la tarjeta el mes anterior: por categoría, lo REAL (los
 *     consumos registrados) si ese mes ya terminó; mientras está en curso, lo
 *     mayor entre lo real y lo planificado (las líneas asignadas a la tarjeta).
 *     Categorías sin consumos registrados: lo planificado.
 *   - Más las cuotas que vencen y lo que quedó sin pagar.
 *   - Si hay un resumen de la tarjeta que vence ese mes, el total es el saldo
 *     del resumen (ya incluye todo eso): queda confirmado.
 *   - La línea que se planificó a mano con la categoría de la tarjeta ("BBVA
 *     Visa") se une al pago automático (conserva sus asignaciones y guarda lo
 *     planificado para ver el desvío).
 *   - La confirmación por resumen y la unión de líneas manuales aplican del mes
 *     en curso en adelante; los meses pasados y los cerrados no se reescriben.
 */
export async function syncPagosTarjeta(s: Settings, mesVisto?: string, confirmado = false): Promise<void> {
  const tarjetas = s.tarjetas ?? []
  const categoriasPago = tarjetas.map((t) => categoriaPagoDe(t, s)).filter((c): c is string => !!c)

  const [consRes, pagosRes, cuotas, realRes, resRes, manualRes] = await Promise.all([
    supabase.from('movimientos').select('*').is('deleted_at', null).not('children->>tarjetaId', 'is', null),
    supabase.from('movimientos').select('*').is('deleted_at', null).not('children->>pagoTarjeta', 'is', null)
      .order('created_at', { ascending: true }),
    tarjetas.length ? fetchCuotas() : Promise.resolve([] as CompraCuotas[]),
    tarjetas.length
      ? supabase.from('consumos').select('fecha, monto, moneda, categoria, tarjeta_id').not('tarjeta_id', 'is', null)
      : Promise.resolve({ data: [], error: null }),
    tarjetas.length
      ? supabase.from('resumenes').select('id, emisor, tipo, periodo, detalle').eq('tipo', 'tarjeta')
      : Promise.resolve({ data: [], error: null }),
    categoriasPago.length
      ? supabase.from('movimientos').select('*').is('deleted_at', null).in('category', categoriasPago)
      : Promise.resolve({ data: [], error: null }),
  ])
  if (consRes.error) throw consRes.error
  if (pagosRes.error) throw pagosRes.error
  // Con datos a medias se reescribirían los pagos con montos equivocados: se
  // deja todo como está y se recalcula en la próxima sincronización.
  if (realRes.error) throw realRes.error
  if (resRes.error) throw resRes.error
  if (manualRes.error) throw manualRes.error
  const reales = (realRes.data ?? []) as { fecha: string; monto: number; moneda: Currency; categoria: string; tarjeta_id: string }[]
  const resumenes = (resRes.data ?? []) as { id: string; emisor: string; periodo: string; detalle: ResumenDetalle | null }[]

  const consumos = (consRes.data ?? []).map(rowToTx).filter(esConsumoTarjeta)
  const pagos = (pagosRes.data ?? []).map(rowToTx).filter(esPagoTarjeta)
  const manuales = (manualRes.data ?? []).map(rowToTx)
    .filter((m) => m.tipo === 'egreso' && !m.pagoTarjeta && !m.tarjetaId)
  if (tarjetas.length === 0 && pagos.length === 0) return

  // Pagos pendientes de una tarjeta que no figura en estos ajustes: antes de
  // borrarlos se confirma con el servidor que la tarjeta se eliminó (los ajustes
  // de este dispositivo pueden estar atrasados). Si no se puede leer, no se borra.
  const conocidas = new Set(tarjetas.map((t) => t.id))
  if (!confirmado && pagos.some((p) => !p.ejecutado && !conocidas.has(p.pagoTarjeta!.tarjetaId))) {
    return syncPagosTarjeta(await getOrInitSettings('shared'), mesVisto, true)
  }

  const { inserts, updates, borrar } = planificarPagos(s, { consumos, pagos, cuotas, reales, resumenes, manuales }, mesVisto)

  if (inserts.length) {
    const { error } = await supabase.from('movimientos').insert(inserts.map(txToRow))
    if (error) throw error
  }
  for (const u of updates) {
    const { id, ...rest } = u
    const { error } = await supabase.from('movimientos').update(txToRow(rest)).eq('id', id!)
    if (error) throw error
  }
  if (borrar.length) {
    const { error } = await supabase.from('movimientos')
      .update({ deleted_at: new Date().toISOString() }).in('id', borrar)
    if (error) throw error
    const store = useTransactionStore.getState()
    borrar.forEach((id) => store.removeTransaction(id))
  }
}

let timer: ReturnType<typeof setTimeout> | null = null
let enCurso: Promise<void> | null = null
let pendiente = false
let pausado = false

// Lo último que se vio de cada dato que influye en los pagos: si no cambió, no
// hace falta volver a consultar todo.
const firmasMes = new Map<string, string>()
let firmaAjustes = ''
/** Último mes con sus pagos ya calculados (cada sincronización llega hasta el mes visto) */
let mesCubierto = ''

/** La próxima novedad vuelve a sincronizar (p. ej. porque la última falló) */
function olvidarFirmas() {
  firmasMes.clear()
  firmaAjustes = ''
  mesCubierto = ''
}

/** Movimientos que influyen en los pagos: consumos con tarjeta, los pagos y las líneas con su categoría */
function influyenEnPagos(txs: Transaction[]): Transaction[] {
  const s = useSettingsStore.getState().settings
  const cats = new Set((s?.tarjetas ?? []).map((t) => categoriaPagoDe(t, s!)))
  return txs.filter((t) => t.tarjetaId || t.pagoTarjeta || cats.has(t.categoria))
}

/** Sincroniza si alguno de estos movimientos influye en los pagos */
export function programarSyncSiToca(txs: Transaction[]) {
  if (influyenEnPagos(txs).length > 0) programarSyncPagos()
}

/** Llegaron los movimientos de un mes: sincroniza solo si cambió algo de tarjetas */
export function movimientosActualizados(mes: string, txs: Transaction[]) {
  const firma = JSON.stringify(influyenEnPagos(txs)
    .map((t) => [t.id, dayOf(t), t.tipo, t.monto, t.moneda, t.categoria, t.ejecutado, t.tarjetaId, t.asignaciones, t.pagoTarjeta])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0]))))
  const previa = firmasMes.get(mes)
  firmasMes.set(mes, firma)
  if (mes > mesCubierto || (previa !== undefined && previa !== firma)) programarSyncPagos()
}

/** Llegaron los ajustes: sincroniza solo si cambió algo que usan los pagos (no, p. ej., la cotización) */
export function ajustesActualizados(s: Settings) {
  const firma = JSON.stringify([s.tarjetas, s.categoriasGasto, s.mesesCerrados])
  if (firma === firmaAjustes) return
  firmaAjustes = firma
  programarSyncPagos()
}

/**
 * Programa una sincronización (con espera, para agrupar cambios seguidos). Los
 * providers no la llaman directo: usan movimientosActualizados y ajustesActualizados.
 */
export function programarSyncPagos(delayMs = 1200) {
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => {
    timer = null
    if (enCurso || pausado) { pendiente = true; return }
    // Con ajustes de fábrica o del caché los pagos saldrían mal; al cargarse se vuelve a llamar
    if (!ajustesCargados()) { olvidarFirmas(); return }
    const s = useSettingsStore.getState().settings
    if (!s) return
    const mesVisto = useTransactionStore.getState().currentMonth
    enCurso = syncPagosTarjeta(s, mesVisto)
      .then(() => { mesCubierto = maxMes(mesCubierto, mesVisto, getCurrentMonth()) })
      .catch((err) => {
        console.warn('[tarjetas] no se pudieron sincronizar los pagos:', err)
        olvidarFirmas()
      })
      .finally(() => {
        enCurso = null
        if (pendiente && !pausado) { pendiente = false; programarSyncPagos(0) }
      })
  }, delayMs)
}

/** Ejecuta `fn` sin sincronizaciones de pagos en el medio y recalcula al final */
export async function sinSyncPagos<T>(fn: () => Promise<T>): Promise<T> {
  pausado = true
  try {
    await enCurso
    return await fn()
  } finally {
    pausado = false
    pendiente = false
    programarSyncPagos(0)
  }
}

/**
 * Fija cuánto se abona de un pago. Si es menos que el total, la diferencia
 * pasa al pago del mes siguiente. Se puede abonar más que el total (es una
 * estimación): lo pagado de más no se recorta ni se arrastra.
 */
export async function registrarAbono(tx: Transaction, abono: number): Promise<void> {
  const p = tx.pagoTarjeta
  if (!p || !tx.id) throw new Error('No es un pago de tarjeta')
  const monto = r2(Math.max(abono, 0))
  // Un abono único reemplaza la lista de abonos, si había
  const pagoTarjeta: PagoTarjeta = { ...p, abonoManual: Math.abs(monto - p.total) > 0.005 }
  delete pagoTarjeta.abonos
  const asignaciones = reescalar(tx.asignaciones, monto)
  const { data: current } = await supabase.from('movimientos').select('children').eq('id', tx.id).single()
  const { error } = await supabase.from('movimientos').update({
    amount: monto,
    orig_amt: monto,
    children: {
      ...(current?.children ?? {}),
      pagoTarjeta,
      asignaciones,
      asignadoA: asignaciones[0]?.ingresoId ?? null,
    },
  }).eq('id', tx.id)
  if (error) throw error
  useTransactionStore.getState().patchTransaction(tx.id, { monto, pagoTarjeta, asignaciones })
  programarSyncPagos(0)
}

/** Nueva tarjeta: sus cuotas cuentan desde el pago del mes que viene */
export function nuevaTarjeta(nombre: string, existentes: Tarjeta[]): Tarjeta {
  return {
    id: `tc_${Date.now().toString(36)}`,
    nombre: nombre.trim(),
    color: COLORES_TARJETA[existentes.length % COLORES_TARJETA.length],
    desde: shiftMonth(getCurrentMonth(), 1),
  }
}

/**
 * Quita una tarjeta: sus consumos vuelven a "sin asignar" y sus pagos
 * pendientes se borran en la próxima sincronización.
 */
export async function liberarConsumosDeTarjeta(tarjetaId: string): Promise<number> {
  const { data, error } = await supabase.from('movimientos').select('id, children')
    .is('deleted_at', null).eq('children->>tarjetaId', tarjetaId)
  if (error) throw error
  for (const row of data ?? []) {
    const { error: e } = await supabase.from('movimientos')
      .update({ children: { ...(row.children ?? {}), tarjetaId: null } }).eq('id', row.id)
    if (e) throw e
    useTransactionStore.getState().patchTransaction(row.id as string, { tarjetaId: null })
  }
  return data?.length ?? 0
}

// ── Alta, edición y baja (Ajustes) ───────────────────────────────────────────

async function guardarTarjetas(s: Settings, tarjetas: Tarjeta[]) {
  await updateSettings('shared', { tarjetas })
  useSettingsStore.getState().setSettings({ ...s, tarjetas })
  programarSyncPagos(0)
}

export async function agregarTarjeta(s: Settings, nombre: string): Promise<Tarjeta> {
  const actuales = s.tarjetas ?? []
  if (!nombre.trim()) throw new Error('Falta el nombre')
  if (actuales.some((t) => normalizar(t.nombre) === normalizar(nombre))) throw new Error('Ya existe una tarjeta con ese nombre')
  const t = nuevaTarjeta(nombre, actuales)
  await guardarTarjetas(s, [...actuales, t])
  return t
}

/** Crea la tarjeta de un resumen que no corresponde a ninguna (con el nombre del emisor) */
export async function crearTarjetaDeResumen(s: Settings, emisor: string): Promise<Tarjeta> {
  const actuales = s.tarjetas ?? []
  const nombre = emisor.trim()
  if (!nombre) throw new Error('Falta el nombre')
  if (actuales.some((t) => normalizar(t.nombre) === normalizar(nombre))) throw new Error('Ya existe una tarjeta con ese nombre')
  const t: Tarjeta = { ...nuevaTarjeta(nombre, actuales), emisorResumen: nombre }
  await guardarTarjetas(s, [...actuales, t])
  return t
}

/** Renombra la tarjeta y sus compras en cuotas (que la referencian por nombre) */
export async function renombrarTarjeta(s: Settings, id: string, nombre: string): Promise<void> {
  const actuales = s.tarjetas ?? []
  const vieja = actuales.find((t) => t.id === id)
  if (!vieja || !nombre.trim()) return
  if (actuales.some((t) => t.id !== id && normalizar(t.nombre) === normalizar(nombre))) {
    throw new Error('Ya existe una tarjeta con ese nombre')
  }
  const cuotas = await fetchCuotas()
  for (const c of cuotas.filter((c) => esDeTarjeta(c, vieja))) {
    const { id: cid, ...rest } = c
    await updateCompraCuotas(cid!, { ...rest, tarjeta: nombre.trim() })
  }
  await guardarTarjetas(s, actuales.map((t) => (t.id === id ? { ...t, nombre: nombre.trim() } : t)))
}

export type DatosTarjeta = Pick<Tarjeta, 'categoriaPago' | 'diaCierre' | 'diaVencimiento' | 'limite' | 'temDefecto' | 'emisorResumen'>

const dia = (n: number | undefined, campo: string) => {
  if (n === undefined) return undefined
  if (!Number.isInteger(n) || n < 1 || n > 31) throw new Error(`${campo}: un día entre 1 y 31`)
  return n
}

/** Guarda los datos de la tarjeta (cierre, vencimiento, límite, tasa, categoría de pago, emisor del resumen) */
export async function actualizarTarjeta(s: Settings, id: string, datos: DatosTarjeta): Promise<void> {
  const actuales = s.tarjetas ?? []
  if (!actuales.some((t) => t.id === id)) return
  if (datos.limite !== undefined && !(datos.limite > 0)) throw new Error('El límite tiene que ser mayor a cero')
  if (datos.temDefecto !== undefined && !(datos.temDefecto > 0 && datos.temDefecto < 100)) throw new Error('La tasa mensual tiene que estar entre 0 y 100 %')
  const limpio: DatosTarjeta = {
    categoriaPago: datos.categoriaPago || undefined,
    diaCierre: dia(datos.diaCierre, 'Cierre'),
    diaVencimiento: dia(datos.diaVencimiento, 'Vencimiento'),
    limite: datos.limite,
    temDefecto: datos.temDefecto,
    emisorResumen: datos.emisorResumen?.trim() || undefined,
  }
  const siguiente = actuales.map((t) => {
    if (t.id !== id) return t
    const out: Tarjeta = { id: t.id, nombre: t.nombre, color: t.color, desde: t.desde }
    for (const [k, v] of Object.entries(limpio)) if (v !== undefined) (out as unknown as Record<string, unknown>)[k] = v
    return out
  })
  await guardarTarjetas(s, siguiente)
}

/** Los datos de la tarjeta como texto, para un formulario */
export interface BorradorTarjeta {
  nombre: string
  diaCierre: string
  diaVencimiento: string
  limite: string
  temDefecto: string
  categoriaPago: string
  emisorResumen: string
}

export const borradorTarjeta = (t: Tarjeta): BorradorTarjeta => ({
  nombre: t.nombre,
  diaCierre: t.diaCierre ? String(t.diaCierre) : '',
  diaVencimiento: t.diaVencimiento ? String(t.diaVencimiento) : '',
  limite: t.limite ? String(t.limite) : '',
  temDefecto: t.temDefecto ? String(t.temDefecto).replace('.', ',') : '',
  categoriaPago: t.categoriaPago ?? '',
  emisorResumen: t.emisorResumen ?? '',
})

/** "1.500.000" o "1500000,50" → número (o "6,59" con decimales); vacío → undefined; inválido → NaN */
function numeroDe(v: string, decimales = false): number | undefined {
  const t = v.trim().replace(/\s/g, '')
  if (!t) return undefined
  const n = decimales ? Number(t.replace(',', '.')) : Number(t.replace(/\./g, '').replace(',', '.'))
  return Number.isFinite(n) ? n : NaN
}

/** Guarda el formulario de una tarjeta: nombre (y sus cuotas) y los demás datos */
export async function guardarBorradorTarjeta(s: Settings, t: Tarjeta, b: BorradorTarjeta): Promise<void> {
  const datos: DatosTarjeta = {
    diaCierre: numeroDe(b.diaCierre),
    diaVencimiento: numeroDe(b.diaVencimiento),
    limite: numeroDe(b.limite),
    temDefecto: numeroDe(b.temDefecto, true),
    categoriaPago: b.categoriaPago || undefined,
    emisorResumen: b.emisorResumen,
  }
  // Valida antes de renombrar, para no dejar el cambio a medias
  if (datos.diaCierre !== undefined && !(Number.isInteger(datos.diaCierre) && datos.diaCierre >= 1 && datos.diaCierre <= 31)) throw new Error('Cierre: un día entre 1 y 31')
  if (datos.diaVencimiento !== undefined && !(Number.isInteger(datos.diaVencimiento) && datos.diaVencimiento >= 1 && datos.diaVencimiento <= 31)) throw new Error('Vencimiento: un día entre 1 y 31')
  if (datos.limite !== undefined && !(datos.limite > 0)) throw new Error('El límite tiene que ser mayor a cero')
  if (datos.temDefecto !== undefined && !(datos.temDefecto > 0 && datos.temDefecto < 100)) throw new Error('La tasa mensual tiene que estar entre 0 y 100 %')
  const nombre = b.nombre.trim()
  if (nombre && nombre !== t.nombre) await renombrarTarjeta(s, t.id, nombre)
  const actual = { ...s, tarjetas: (s.tarjetas ?? []).map((x) => (x.id === t.id ? { ...x, nombre: nombre || x.nombre } : x)) }
  await actualizarTarjeta(actual, t.id, datos)
}

/** Una línea con los datos de la tarjeta: cierre, vencimiento, límite y categoría del pago */
export function descripcionTarjeta(t: Tarjeta, s: Settings): string {
  const partes = [
    t.diaCierre ? `Cierra el ${t.diaCierre}` : null,
    `vence el ${t.diaVencimiento ?? DIA_PAGO}`,
    t.limite ? `límite ARS ${Math.round(t.limite).toLocaleString('es-AR')}` : null,
  ].filter(Boolean)
  const cat = categoriaPagoDe(t, s)
  const catNombre = cat
    ? s.categoriasGasto.flatMap((g) => [g, ...g.subcategorias]).find((c) => c.id === cat)?.nombre
    : null
  const texto = partes.join(' · ')
  return `${texto.charAt(0).toUpperCase()}${texto.slice(1)}${catNombre ? ` · pago en ${catNombre}` : ' · sin categoría de pago'}`
}

export async function eliminarTarjeta(s: Settings, id: string): Promise<number> {
  const liberados = await liberarConsumosDeTarjeta(id)
  await guardarTarjetas(s, (s.tarjetas ?? []).filter((t) => t.id !== id))
  return liberados
}

// ── Detalle de un pago ───────────────────────────────────────────────────────

export interface DetallePago {
  /** Lo usado con la tarjeta, por categoría (suma "Consumos de …") */
  consumos: GrupoConsumo[]
  /** Sin número: monto del cuadro del resumen que no se puede atribuir a una compra */
  cuotas: { descripcion: string; numero?: number; totalCuotas?: number; monto: number }[]
}

export async function detallePago(p: PagoTarjeta, s: Settings): Promise<DetallePago> {
  const t = tarjetaDe(p.tarjetaId, s)
  const periodo = periodoDeConsumos(p.mes, t)
  const [consRes, realRes, cuotas] = await Promise.all([
    supabase.from('movimientos').select('*').is('deleted_at', null)
      .eq('children->>tarjetaId', p.tarjetaId).eq('currency', p.moneda)
      .gte('date', periodo.desde).lte('date', periodo.hasta).order('date'),
    supabase.from('consumos').select('id, fecha, monto, moneda, categoria, comercio, descripcion, tarjeta_id')
      .eq('tarjeta_id', p.tarjetaId).eq('moneda', p.moneda)
      .gte('fecha', periodo.desde).lte('fecha', periodo.hasta).order('fecha'),
    fetchCuotas(),
  ])
  if (consRes.error) throw consRes.error
  const plan = (consRes.data ?? []).map(rowToTx).filter(esConsumoTarjeta)
  // Si la tabla de consumos falla se muestra lo planificado, como el cálculo del pago
  const reales = (realRes.error ? [] : realRes.data ?? []) as Real[]
  const previo = shiftMonth(p.mes, -1)
  return {
    consumos: t ? desgloseUsado(plan, reales, p.mes, p.moneda, t, s, previo < getCurrentMonth()) : [],
    // Las cuotas salen del cuadro del banco: se muestran compra por compra con
    // las del resumen; si no se pueden detallar, el monto del cuadro tal cual
    cuotas: p.cuotasDelResumen
      ? await cuotasDelCuadro(p, t)
      : t && p.mes >= t.desde
      ? cuotas
          .filter((c) => esDeTarjeta(c, t) && c.moneda === p.moneda && cuotaEnMes(c, p.mes) !== null)
          .map((c) => ({ descripcion: c.descripcion, numero: cuotaEnMes(c, p.mes)!, totalCuotas: c.totalCuotas, monto: c.montoCuota }))
      : [],
  }
}

/** Meses entre dos 'YYYY-MM' (b − a) */
const mesesEntre = (a: string, b: string) =>
  (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + Number(b.slice(5, 7)) - Number(a.slice(5, 7))

/**
 * Las cuotas del pago compra por compra. El cuadro "cuotas a vencer" del banco
 * solo trae el total por mes, pero el resumen lista cada compra en cuotas
 * (cuota 5 de 12): la que corresponde al pago es la del resumen más los meses
 * que pasaron, mientras no supere el total. La suma da el cuadro; si no, la
 * diferencia se muestra aparte para que el detalle siempre cierre.
 */
async function cuotasDelCuadro(p: PagoTarjeta, t: Tarjeta | undefined): Promise<DetallePago['cuotas']> {
  const respaldo = p.cuotas > 0
    ? [{ descripcion: `Cuadro de cuotas del resumen de ${nombreMes(p.cuotasDelResumen!)}`, monto: p.cuotas }]
    : []
  if (!t || !p.cuotasDelResumen || p.cuotas <= 0) return respaldo
  try {
    const { data: res } = await supabase.from('resumenes').select('id, emisor')
      .eq('tipo', 'tarjeta').eq('periodo', p.cuotasDelResumen)
    const resumen = (res ?? []).find((r) => resumenEsDe(r.emisor as string, t))
    if (!resumen) return respaldo
    const { data: items, error } = await supabase.from('resumen_items')
      .select('comercio, descripcion, monto, moneda, cuota_actual, cuota_total')
      .eq('resumen_id', resumen.id).eq('moneda', p.moneda).gt('cuota_total', 0)
    if (error || !items) return respaldo

    // El cuadro del mes M−1 se paga en M; el resumen es del período `cuotasDelResumen`
    const avance = mesesEntre(p.cuotasDelResumen, shiftMonth(p.mes, -1))
    const lineas = items
      .map((i) => ({
        descripcion: ((i.comercio as string) || (i.descripcion as string) || 'Cuota').trim(),
        numero: Number(i.cuota_actual) + avance,
        totalCuotas: Number(i.cuota_total),
        monto: Number(i.monto),
      }))
      .filter((l) => l.numero <= l.totalCuotas)
      .sort((a, b) => b.monto - a.monto)
    if (lineas.length === 0) return respaldo

    const resto = r2(p.cuotas - lineas.reduce((a, l) => a + l.monto, 0))
    // Cuotas de otras compras que el resumen no detalla
    if (Math.abs(resto) >= 1) lineas.push({ descripcion: resto > 0 ? 'Otras cuotas del cuadro' : 'Ajuste del cuadro', numero: 0, totalCuotas: 0, monto: resto })
    return lineas.map((l) => (l.numero ? l : { descripcion: l.descripcion, monto: l.monto }))
  } catch {
    return respaldo
  }
}

// ── Presentación del pago ────────────────────────────────────────────────────

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']
const nombreMes = (mes: string) => MESES[Number(mes.slice(5, 7)) - 1] ?? mes

/**
 * Desglose del pago: cuotas del mes + consumos del mes anterior + lo que quedó
 * pendiente del mes anterior (+ sus intereses). Sin resumen, el total es la
 * estimación; con resumen, el total es el del banco y el pendiente es lo que
 * falta para llegar a él (incluye intereses, comisiones e impuestos).
 * Las líneas siempre suman el total.
 */
export type ClaveLinea = 'cuotas' | 'consumos' | 'pendiente' | 'intereses' | 'ajuste'

export function presentarPago(p: PagoTarjeta, abono: number) {
  const previo = shiftMonth(p.mes, -1)
  const siguiente = shiftMonth(p.mes, 1)
  const intereses = p.resumen ? 0 : r2(p.interesesEstimados ?? 0)
  const lineas: { clave: ClaveLinea; label: string; monto: number }[] = [
    { clave: 'cuotas', label: `Cuotas de ${nombreMes(p.mes)}`, monto: p.cuotas },
    { clave: 'consumos', label: `Consumos de ${nombreMes(previo)}`, monto: p.consumos },
    {
      clave: 'pendiente',
      label: p.resumen
        ? `Pendiente de ${nombreMes(previo)} (con intereses y cargos del banco)`
        : `Pendiente de ${nombreMes(previo)}`,
      monto: r2(p.saldoAnterior - intereses),
    },
  ]
  if (intereses > 0) lineas.push({ clave: 'intereses', label: 'Intereses estimados del pendiente', monto: intereses })
  // Con resumen: si el banco trae menos que cuotas + consumos registrados, la diferencia se ve
  const ajuste = r2(p.total - lineas.reduce((a, l) => a + l.monto, 0))
  if (Math.abs(ajuste) >= 0.01) lineas.push({ clave: 'ajuste', label: 'Ajuste según el resumen del banco', monto: ajuste })
  const estado = p.resumen
    ? `Total confirmado por el resumen de ${nombreMes(p.resumen.periodo)}`
    : 'Total estimado: se confirma al subir el resumen'
  // Lo que no se paga pasa al mes siguiente y genera intereses
  const pasa = r2(Math.max(p.total - abono, 0))
  const tem = p.resumen?.tem ?? p.temEstimada ?? null
  const saldoPasa = pasa > 0
    ? { monto: pasa, mes: nombreMes(siguiente), intereses: tem ? r2(pasa * (tem / 100) * 1.21) : null, tem }
    : null
  return { lineas, estado, confirmado: !!p.resumen, saldoPasa, planificado: p.planificado ?? null }
}
