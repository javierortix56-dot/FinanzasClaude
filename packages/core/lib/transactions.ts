import { supabase, SHARED_UUID } from './supabase'
import { useTransactionStore } from '../store/useTransactionStore'
import { Asignacion, Transaction } from '../types'
import { reasignarAbonos } from './abonos'

/**
 * Lee las asignaciones de un egreso desde children.
 * Formato nuevo: children.asignaciones = [{ ingresoId, monto }].
 * Formato viejo: children.asignadoA = id único → una asignación por el
 * monto completo del movimiento.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function readAsignaciones(extra: Record<string, any>, monto: number): Asignacion[] {
  if (Array.isArray(extra.asignaciones)) {
    return extra.asignaciones
      .filter((a: unknown): a is Asignacion =>
        !!a && typeof (a as Asignacion).ingresoId === 'string' && Number((a as Asignacion).monto) > 0
      )
      .map((a: Asignacion) => ({ ingresoId: a.ingresoId, monto: Number(a.monto) }))
  }
  if (typeof extra.asignadoA === 'string' && extra.asignadoA) {
    return [{ ingresoId: extra.asignadoA, monto }]
  }
  return []
}

/**
 * Último `children` leído del servidor para cada movimiento. Permite editar en
 * un solo viaje (sin leer antes la fila) sin perder claves que esta versión de
 * la app no conoce.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const childrenConocidos = new Map<string, Record<string, any>>()

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function rowToTx(row: Record<string, any>): Transaction {
  const dateStr = row.date as string
  const extra = row.children ?? {}
  if (row.id) childrenConocidos.set(row.id as string, extra)
  // DB may store 'inc'/'exp' (old app) or 'ingreso'/'egreso' (new)
  const rawType = row.type as string
  const tipo = rawType === 'inc' ? 'ingreso' : rawType === 'exp' ? 'egreso' : rawType as 'ingreso' | 'egreso'
  // Migrated Firebase rows: amount = pre-converted ARS value, orig_amt = original currency value.
  // When orig_amt differs from amount, amount is already in ARS — use it directly.
  const origAmt = row.orig_amt as number | null
  const amount = row.amount as number
  const isPreConverted = origAmt != null && Math.abs(origAmt - amount) > 0.01
  return {
    id: row.id as string,
    userId: 'shared',
    tipo,
    monto: amount,
    moneda: (isPreConverted ? 'ARS' : row.currency) as 'ARS' | 'COP' | 'USD',
    categoria: (row.category as string) ?? '',
    descripcion: (row.description as string) ?? '',
    nota: extra.nota ?? '',
    tags: extra.tags ?? [],
    fecha: { toDate: () => new Date(dateStr + 'T12:00:00') },
    ejecutado: (row.executed as boolean) ?? false,
    asignaciones: readAsignaciones(extra, amount),
    creadoPor: extra.creadoPor ?? 'shared',
    recurrente: extra.recurrente ?? false,
    ahorroAssetId: extra.ahorroAssetId ?? null,
    tarjetaId: typeof extra.tarjetaId === 'string' && extra.tarjetaId ? extra.tarjetaId : null,
    pagoTarjeta: extra.pagoTarjeta && typeof extra.pagoTarjeta.tarjetaId === 'string' ? extra.pagoTarjeta : null,
    montoPlanificado: typeof extra.montoPlanificado === 'number' ? extra.montoPlanificado : null,
    noPlanificado: extra.noPlanificado === true,
  }
}

export function txToRow(tx: Omit<Transaction, 'id'>) {
  return {
    user_id: SHARED_UUID,
    type: tx.tipo,
    amount: tx.monto,
    orig_amt: tx.monto,  // same as amount for new transactions (no pre-conversion)
    currency: tx.moneda,
    category: tx.categoria,
    description: tx.descripcion,
    executed: tx.ejecutado,
    date: tx.fecha.toDate().toISOString().slice(0, 10),
    children: {
      nota: tx.nota,
      tags: tx.tags,
      asignaciones: tx.asignaciones,
      // Espejo legacy para clientes/backups viejos que solo leen asignadoA
      asignadoA: tx.asignaciones[0]?.ingresoId ?? null,
      creadoPor: tx.creadoPor,
      recurrente: tx.recurrente ?? false,
      ahorroAssetId: tx.ahorroAssetId ?? null,
      tarjetaId: tx.tarjetaId ?? null,
      pagoTarjeta: tx.pagoTarjeta ?? null,
      montoPlanificado: tx.montoPlanificado ?? null,
      noPlanificado: tx.noPlanificado ?? false,
    },
  }
}

// ── Suscripción por mes ──────────────────────────────────────────────────────
// La carga inicial trae el mes completo; después cada cambio en vivo se aplica
// solo sobre el movimiento que cambió (antes se recargaba el mes entero). Los
// cambios propios se muestran al instante y quedan "pendientes" hasta que el
// servidor confirma, para que un evento de otro movimiento no los pise.

interface SubMes {
  start: string
  end: string
  actual: Transaction[] | null
  emitir: () => void
}

const suscripciones = new Set<SubMes>()
/** id → versión optimista (null = borrado) mientras el servidor no confirma */
const pendientes = new Map<string, Transaction | null>()

function rangoMes(month: string) {
  const [year, mon] = month.split('-').map(Number)
  const start = `${year}-${String(mon).padStart(2, '0')}-01`
  const lastDay = new Date(year, mon, 0).getDate()
  const end = `${year}-${String(mon).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`
  return { start, end }
}

const fechaStr = (t: Transaction) => t.fecha.toDate().toISOString().slice(0, 10)

/** Lista del mes con los cambios propios todavía sin confirmar encima */
function conPendientes(sub: SubMes, lista: Transaction[]): Transaction[] {
  if (pendientes.size === 0) return lista
  const out = lista.filter((t) => !pendientes.has(t.id!))
  for (const tx of pendientes.values()) {
    if (!tx) continue
    const f = fechaStr(tx)
    if (f >= sub.start && f <= sub.end) out.push(tx)
  }
  return out
}

/** Aplica la versión confirmada de un movimiento (o su baja) a cada mes abierto */
function aplicarConfirmado(id: string, tx: Transaction | null) {
  for (const sub of suscripciones) {
    if (!sub.actual) continue
    const sin = sub.actual.filter((t) => t.id !== id)
    const entra = tx && fechaStr(tx) >= sub.start && fechaStr(tx) <= sub.end
    if (!entra && sin.length === sub.actual.length) continue
    sub.actual = entra ? [...sin, tx!] : sin
    sub.emitir()
  }
}

function emitirTodas() {
  for (const sub of suscripciones) sub.emitir()
}

export function subscribeToTransactions(
  month: string,
  callback: (txs: Transaction[]) => void
): () => void {
  const { start, end } = rangoMes(month)

  // Si la suscripción ya se limpió (p. ej. al cambiar de mes rápido), descartamos
  // un fetch en vuelo para no pisar el estado nuevo con datos viejos.
  let active = true
  const sub: SubMes = {
    start, end, actual: null,
    emitir: () => { if (active && sub.actual) callback(conPendientes(sub, sub.actual)) },
  }
  suscripciones.add(sub)

  async function fetchAndNotify() {
    const { data, error } = await supabase
      .from('movimientos')
      .select('*')
      .is('deleted_at', null)
      .filter('date', 'gte', start)
      .filter('date', 'lte', end)
      .order('date', { ascending: false })

    if (!active) return

    if (error) {
      // No pisar el caché local con una lista vacía por un error transitorio
      // (p. ej. PWA sin conexión): se mantiene lo último conocido.
      console.error('[transactions] fetch error:', error)
      return
    }
    sub.actual = (data ?? []).map(rowToTx)
    sub.emitir()
  }

  // Varios eventos seguidos (p. ej. la sincronización de pagos) → una sola recarga
  let timer: ReturnType<typeof setTimeout> | null = null
  function recargarPronto() {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => { timer = null; fetchAndNotify() }, 300)
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function alCambiar(payload: { eventType: string; new: Record<string, any>; old: Record<string, any> }) {
    if (!sub.actual) { recargarPronto(); return }
    if (payload.eventType === 'DELETE') {
      const id = payload.old?.id as string | undefined
      if (!id) { recargarPronto(); return }
      childrenConocidos.delete(id)
      aplicarConfirmado(id, null)
      return
    }
    const row = payload.new
    if (!row?.id || !row.date) { recargarPronto(); return }
    aplicarConfirmado(row.id as string, row.deleted_at ? null : rowToTx(row))
  }

  fetchAndNotify()

  let conectado = false
  const channel = supabase
    .channel(`movimientos-${month}-${crypto.randomUUID()}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'movimientos' }, alCambiar)
    .subscribe((status) => {
      // Al reconectar (sin red, app en segundo plano) se pudieron perder eventos
      if (status === 'SUBSCRIBED') {
        if (conectado) recargarPronto()
        conectado = true
      }
    })

  return () => {
    active = false
    if (timer) clearTimeout(timer)
    suscripciones.delete(sub)
    supabase.removeChannel(channel)
  }
}

/** Movimiento como está ahora en pantalla (store o algún mes abierto) */
function movimientoLocal(id: string): Transaction | undefined {
  const pend = pendientes.get(id)
  if (pend) return pend
  const enStore = useTransactionStore.getState().transactions.find((t) => t.id === id)
  if (enStore) return enStore
  for (const sub of suscripciones) {
    const t = sub.actual?.find((x) => x.id === id)
    if (t) return t
  }
  return undefined
}

/**
 * Guarda un movimiento nuevo. Se ve al instante: la promesa se resuelve cuando
 * el servidor confirma, y si falla el movimiento desaparece y la promesa falla.
 */
export async function addTransaction(data: Omit<Transaction, 'id'>): Promise<string> {
  if (!data.categoria?.trim()) throw new Error('Falta la categoría')
  const id = crypto.randomUUID()
  const tx: Transaction = { ...data, id }
  const store = useTransactionStore.getState()
  pendientes.set(id, tx)
  store.upsertTransaction(tx)
  emitirTodas()
  try {
    const { data: row, error } = await supabase
      .from('movimientos')
      .insert({ id, ...txToRow(data) })
      .select('*')
      .single()
    if (error) throw error
    pendientes.delete(id)
    aplicarConfirmado(id, rowToTx(row))
    return id
  } catch (e) {
    pendientes.delete(id)
    useTransactionStore.getState().removeTransaction(id)
    emitirTodas()
    throw e
  }
}

/**
 * Edita un movimiento. El cambio se ve al instante y se guarda en un solo viaje;
 * si el servidor falla, se vuelve a la versión anterior y la promesa falla.
 */
export async function updateTransaction(id: string, data: Partial<Omit<Transaction, 'id'>>) {
  if (data.categoria !== undefined && !data.categoria.trim()) throw new Error('Falta la categoría')
  const partial: Record<string, unknown> = {}
  if (data.tipo !== undefined) partial.type = data.tipo
  if (data.monto !== undefined) {
    partial.amount = data.monto
    // orig_amt distinto de amount marca una fila migrada ya convertida a ARS
    // (ver rowToTx). Si no se actualiza junto con amount, al editar el monto
    // la fila pasaba a leerse como ARS aunque se hubiera cargado en COP/USD.
    partial.orig_amt = data.monto
  }
  if (data.moneda !== undefined) partial.currency = data.moneda
  if (data.categoria !== undefined) partial.category = data.categoria
  if (data.descripcion !== undefined) partial.description = data.descripcion
  if (data.ejecutado !== undefined) partial.executed = data.ejecutado
  if (data.fecha !== undefined) partial.date = data.fecha.toDate().toISOString().slice(0, 10)

  const childrenFields: Record<string, unknown> = {}
  if (data.nota !== undefined) childrenFields.nota = data.nota
  if (data.tags !== undefined) childrenFields.tags = data.tags
  if (data.asignaciones !== undefined) {
    childrenFields.asignaciones = data.asignaciones
    childrenFields.asignadoA = data.asignaciones[0]?.ingresoId ?? null
  }
  if (data.creadoPor !== undefined) childrenFields.creadoPor = data.creadoPor
  if (data.recurrente !== undefined) childrenFields.recurrente = data.recurrente
  if (data.ahorroAssetId !== undefined) childrenFields.ahorroAssetId = data.ahorroAssetId
  if (data.tarjetaId !== undefined) childrenFields.tarjetaId = data.tarjetaId
  if (data.pagoTarjeta !== undefined) childrenFields.pagoTarjeta = data.pagoTarjeta
  if (data.montoPlanificado !== undefined) childrenFields.montoPlanificado = data.montoPlanificado
  if (data.noPlanificado !== undefined) childrenFields.noPlanificado = data.noPlanificado

  const previo = movimientoLocal(id)
  const conocidos = childrenConocidos.get(id)
  const usarLocal = Object.keys(childrenFields).length === 0 || conocidos !== undefined

  let patch: Partial<Omit<Transaction, 'id'>> = data
  if (Object.keys(childrenFields).length > 0) {
    // Sin copia local de children (raro): se lee la fila antes, como antes
    const current = usarLocal
      ? { children: conocidos }
      : (await supabase.from('movimientos').select('children').eq('id', id).single()).data
    // Un pago de tarjeta con abonos: si se cambian sus ingresos desde afuera
    // (pantalla de asignaciones, auto-asignar, deshacer), los abonos se reparten
    // entre los ingresos nuevos para que la sincronización no los revierta.
    const pago = current?.children?.pagoTarjeta
    if (data.asignaciones !== undefined && data.pagoTarjeta === undefined && Array.isArray(pago?.abonos)) {
      const pagoTarjeta = { ...pago, abonos: reasignarAbonos(pago.abonos, data.asignaciones) }
      childrenFields.pagoTarjeta = pagoTarjeta
      patch = { ...data, pagoTarjeta }
    }
    partial.children = { ...(current?.children ?? {}), ...childrenFields }
  }

  // Optimista: el cambio se ve antes de que responda el servidor
  if (previo) {
    pendientes.set(id, { ...previo, ...patch })
    useTransactionStore.getState().upsertTransaction({ ...previo, ...patch })
    emitirTodas()
  }
  try {
    const { data: row, error } = await supabase.from('movimientos').update(partial).eq('id', id).select('*').single()
    if (error) throw error
    pendientes.delete(id)
    const confirmado = rowToTx(row)
    useTransactionStore.getState().upsertTransaction(confirmado)
    aplicarConfirmado(id, confirmado)
  } catch (e) {
    pendientes.delete(id)
    if (previo) useTransactionStore.getState().upsertTransaction(previo)
    emitirTodas()
    throw e
  }
}

export async function deleteTransaction(id: string) {
  // Optimista: sacar del store antes del roundtrip; si falla, el realtime
  // (o el catch del caller) lo repone al reconciliar.
  const previo = movimientoLocal(id)
  pendientes.set(id, null)
  useTransactionStore.getState().removeTransaction(id)
  emitirTodas()
  // Soft delete to match existing data pattern
  const { error } = await supabase
    .from('movimientos')
    .update({ deleted_at: new Date().toISOString() })
    .eq('id', id)
  pendientes.delete(id)
  if (error) {
    if (previo) useTransactionStore.getState().upsertTransaction(previo)
    emitirTodas()
    throw error
  }
  aplicarConfirmado(id, null)
}

/** Deshace un soft delete (botón "Deshacer"): vuelve a mostrar el movimiento. */
export async function restoreTransaction(tx: Transaction) {
  useTransactionStore.getState().upsertTransaction(tx)
  const { error } = await supabase.from('movimientos').update({ deleted_at: null }).eq('id', tx.id!)
  if (error) throw error
  aplicarConfirmado(tx.id!, tx)
}

/** Igual que restoreTransaction, para varios movimientos a la vez. */
export async function restoreTransactions(txs: Transaction[]) {
  if (txs.length === 0) return
  const store = useTransactionStore.getState()
  txs.forEach((t) => store.upsertTransaction(t))
  const { error } = await supabase.from('movimientos').update({ deleted_at: null }).in('id', txs.map((t) => t.id!))
  if (error) throw error
  txs.forEach((t) => aplicarConfirmado(t.id!, t))
}

export async function markEjecutado(id: string, ejecutado: boolean) {
  // Optimista: el check cambia al instante
  const previo = movimientoLocal(id)
  if (previo) pendientes.set(id, { ...previo, ejecutado })
  useTransactionStore.getState().patchTransaction(id, { ejecutado })
  emitirTodas()
  const { error } = await supabase.from('movimientos').update({ executed: ejecutado }).eq('id', id)
  pendientes.delete(id)
  if (error) {
    if (previo) useTransactionStore.getState().upsertTransaction(previo)
    emitirTodas()
    throw error
  }
  if (previo) aplicarConfirmado(id, { ...previo, ejecutado })
}

export async function deleteMonthTransactions(month: string): Promise<number> {
  const [year, mon] = month.split('-').map(Number)
  const start = `${year}-${String(mon).padStart(2, '0')}-01`
  const lastDay = new Date(year, mon, 0).getDate()
  const end = `${year}-${String(mon).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`

  const { data, error } = await supabase
    .from('movimientos')
    .select('id')
    .is('deleted_at', null)
    .gte('date', start)
    .lte('date', end)

  if (error) throw error
  if (!data || data.length === 0) return 0

  const { error: delErr } = await supabase
    .from('movimientos')
    .update({ deleted_at: new Date().toISOString() })
    .in('id', data.map((r) => r.id))

  if (delErr) throw delErr
  useTransactionStore.getState().setMonthTransactions(month, [])
  return data.length
}

/**
 * Devuelve cuántos movimientos activos tiene ya un mes determinado.
 * Útil para advertir al usuario antes de clonar o crear recurrentes y evitar duplicados.
 */
export async function countMonthTransactions(month: string): Promise<number> {
  const [year, mon] = month.split('-').map(Number)
  const start = `${year}-${String(mon).padStart(2, '0')}-01`
  const lastDay = new Date(year, mon, 0).getDate()
  const end = `${year}-${String(mon).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`

  const { count, error } = await supabase
    .from('movimientos')
    .select('id', { count: 'exact', head: true })
    .is('deleted_at', null)
    .gte('date', start)
    .lte('date', end)

  if (error) throw error
  return count ?? 0
}

export async function cloneMonthTransactions(fromMonth: string, toMonth: string): Promise<number> {
  const [fy, fm] = fromMonth.split('-').map(Number)
  const [ty, tm] = toMonth.split('-').map(Number)
  const startF = `${fy}-${String(fm).padStart(2, '0')}-01`
  const lastDayF = new Date(fy, fm, 0).getDate()
  const endF = `${fy}-${String(fm).padStart(2, '0')}-${String(lastDayF).padStart(2, '0')}`

  const { data, error } = await supabase
    .from('movimientos')
    .select('*')
    .is('deleted_at', null)
    .gte('date', startF)
    .lte('date', endF)

  if (error) throw error
  // Los pagos de tarjeta no se clonan (se generan solos) ni los gastos no
  // planificados (no son parte del plan)
  const rows = (data ?? []).filter((r) => !r.children?.pagoTarjeta && !r.children?.noPlanificado)
  if (rows.length === 0) return 0

  const inserts = rows.map((row) => {
    const origDate = new Date(row.date + 'T12:00:00')
    const day = Math.min(origDate.getDate(), new Date(ty, tm, 0).getDate())
    const newDate = `${ty}-${String(tm).padStart(2, '0')}-${String(day).padStart(2, '0')}`
    // Se copia lo planificado (si se pagó con otro monto, el original)
    const t = rowToTx(row)
    return { ...txToRow({ ...t, monto: t.montoPlanificado ?? t.monto, montoPlanificado: null, ejecutado: false, asignaciones: [] }), date: newDate }
  })

  const { error: insErr } = await supabase.from('movimientos').insert(inserts)
  if (insErr) throw insErr
  return inserts.length
}

export async function createRecurringTransactions(toMonth: string): Promise<number> {
  const [ty, tm] = toMonth.split('-').map(Number)
  const prevDate = new Date(ty, tm - 2, 1)
  const fy = prevDate.getFullYear()
  const fm = prevDate.getMonth() + 1
  const startF = `${fy}-${String(fm).padStart(2, '0')}-01`
  const lastDayF = new Date(fy, fm, 0).getDate()
  const endF = `${fy}-${String(fm).padStart(2, '0')}-${String(lastDayF).padStart(2, '0')}`

  const { data, error } = await supabase
    .from('movimientos')
    .select('*')
    .is('deleted_at', null)
    .gte('date', startF)
    .lte('date', endF)

  if (error) throw error
  const recurring = (data ?? []).filter((r) => r.children?.recurrente === true && !r.children?.pagoTarjeta && !r.children?.noPlanificado)
  if (recurring.length === 0) return 0

  const inserts = recurring.map((row) => {
    const origDate = new Date(row.date + 'T12:00:00')
    const day = Math.min(origDate.getDate(), new Date(ty, tm, 0).getDate())
    const newDate = `${ty}-${String(tm).padStart(2, '0')}-${String(day).padStart(2, '0')}`
    const t = rowToTx(row)
    return { ...txToRow({ ...t, monto: t.montoPlanificado ?? t.monto, montoPlanificado: null, ejecutado: false, asignaciones: [] }), date: newDate }
  })

  const { error: insErr } = await supabase.from('movimientos').insert(inserts)
  if (insErr) throw insErr
  return inserts.length
}

export async function cloneTransactionToMonth(txId: string, toMonth: string): Promise<string> {
  const { data: row, error } = await supabase.from('movimientos').select('*').eq('id', txId).single()
  if (error) throw error
  if (row.children?.pagoTarjeta) throw new Error('El pago de una tarjeta es automático y no se puede copiar')
  const [ty, tm] = toMonth.split('-').map(Number)
  const origDate = new Date((row.date as string) + 'T12:00:00')
  const day = Math.min(origDate.getDate(), new Date(ty, tm, 0).getDate())
  const newDate = `${ty}-${String(tm).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  const insert = { ...txToRow({ ...rowToTx(row), ejecutado: false }), date: newDate }
  const { data: inserted, error: insErr } = await supabase.from('movimientos').insert(insert).select('id').single()
  if (insErr) throw insErr
  const newId = inserted.id as string
  useTransactionStore.getState().upsertTransaction(
    rowToTx({ ...insert, id: newId, date: newDate })
  )
  return newId
}

export async function moveTransactionToMonth(txId: string, toMonth: string): Promise<void> {
  const { data: row, error } = await supabase.from('movimientos').select('date, children').eq('id', txId).single()
  if (error) throw error
  if (row.children?.pagoTarjeta) throw new Error('El pago de una tarjeta es automático y no se puede mover')
  const [ty, tm] = toMonth.split('-').map(Number)
  const origDate = new Date((row.date as string) + 'T12:00:00')
  const day = Math.min(origDate.getDate(), new Date(ty, tm, 0).getDate())
  const newDate = `${ty}-${String(tm).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  const { error: updErr } = await supabase.from('movimientos').update({ date: newDate }).eq('id', txId)
  if (updErr) throw updErr
  // Optimista: re-ubicar el movimiento en su nuevo mes (desaparece del actual)
  useTransactionStore.getState().patchTransaction(txId, {
    fecha: { toDate: () => new Date(newDate + 'T12:00:00') },
  })
}
