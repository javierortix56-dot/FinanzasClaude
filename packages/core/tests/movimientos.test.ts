import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { db, escrituras, falla, Fila, lecturas, reiniciar } from './base'
import { supabase, SHARED_UUID } from '../lib/supabase'
import { subscribeToSettings } from '../lib/settings'
import { ajustesActualizados, movimientosActualizados } from '../lib/tarjetas'
import {
  cloneMonthTransactions, cloneTransactionToMonth, createRecurringTransactions, moveTransactionToMonth, rowToTx, updateTransaction,
} from '../lib/transactions'
import { deleteTransactionsWithUndo, updateAsignacionesWithUndo } from '../lib/undo'
import { addCompraCuotas, subscribeToCuotas } from '../lib/cuotas'
import { useSettingsStore } from '../store/useSettingsStore'
import { useTransactionStore } from '../store/useTransactionStore'
import { useUIStore } from '../store/useUIStore'
import { getCurrentMonth, shiftMonth } from '../lib/constants'
import type { Settings } from '../types'

const canal = { on: () => canal, subscribe: () => canal }
supabase.channel = (() => canal) as unknown as typeof supabase.channel
supabase.removeChannel = (async () => 'ok') as unknown as typeof supabase.removeChannel

const MES = getCurrentMonth()
const OTRO = shiftMonth(MES, 1)
const asig = [{ ingresoId: 'i1', monto: 100 }]

const mov = (id: string, extra: Fila = {}, children: Fila = {}): Fila => ({
  id, user_id: SHARED_UUID, type: 'egreso', amount: 100, orig_amt: 100, currency: 'ARS', category: 'luz',
  description: id, date: `${MES}-10`, executed: true, deleted_at: null, created_at: '2026-01-01',
  ...extra, children: { asignaciones: asig, asignadoA: 'i1', ...children },
})
const config = (): Fila => ({
  id: 'c1', user_id: SHARED_UUID,
  app_settings: { tarjetas: [{ id: 'tc1', nombre: 'Visa', color: '#000', desde: MES }], fuenteCambio: 'manual' },
  monthly_rates: [], transaction_cats: [], categories: [], account_cats: {}, closed_months: [],
})

const espera = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** Más que la espera con que se agrupan las sincronizaciones (1200 ms) */
const SYNC = 1500
const syncs = () => lecturas.filter((t) => t === 'resumenes').length
const abrir = (...ids: string[]) => {
  const txs = db.movimientos.filter((m) => ids.includes(m.id as string)).map(rowToTx)
  useTransactionStore.getState().setMonthTransactions(MES, txs)
  return txs
}
const aviso = () => useUIStore.getState().toast!
const buscar = (id: string) => db.movimientos.find((m) => m.id === id)!

let ajustes: Settings
before(async () => {
  reiniciar({ configuracion: [config()] })
  ajustes = await new Promise<Settings>((ok) => subscribeToSettings('shared', (s) => useSettingsStore.getState().setSettings(s), ok))
})
beforeEach(() => { reiniciar({ configuracion: [config()], movimientos: [] }); useUIStore.setState({ toast: null }) })
after(() => setTimeout(() => process.exit(), 50).unref())

// ── Copiar y mover ───────────────────────────────────────────────────────────

test('copiar un movimiento a otro mes no lleva las asignaciones ni el estado', async () => {
  db.movimientos = [mov('a', { date: '2026-01-31' }, { montoPlanificado: 80, noPlanificado: true, tarjetaId: 'tc1' })]
  const c = buscar(await cloneTransactionToMonth('a', '2026-02'))
  const extra = c.children as Fila
  assert.deepEqual([c.date, c.amount, c.executed], ['2026-02-28', 100, false])
  assert.deepEqual([extra.asignaciones, extra.asignadoA, extra.montoPlanificado, extra.noPlanificado, extra.tarjetaId], [[], null, null, false, 'tc1'])
  assert.deepEqual((buscar('a').children as Fila).asignaciones, asig)
})

test('mover a otro mes quita las asignaciones y conserva lo demás', async () => {
  db.movimientos = [mov('a', {}, { nota: 'x', claveFutura: 1 })]
  await moveTransactionToMonth('a', OTRO)
  assert.equal(buscar('a').date, `${OTRO}-10`)
  assert.deepEqual(buscar('a').children, { asignaciones: [], asignadoA: null, nota: 'x', claveFutura: 1 })
})

test('clonar el mes copia lo planificado, sin pagos de tarjeta ni gastos no planificados', async () => {
  const filas = [
    mov('a', {}, { montoPlanificado: 80 }), mov('b', {}, { recurrente: true }),
    mov('np', {}, { noPlanificado: true }), mov('pago', {}, { pagoTarjeta: { tarjetaId: 'tc1' } }),
  ]
  db.movimientos = structuredClone(filas)
  assert.equal(await cloneMonthTransactions(MES, OTRO), 2)
  assert.deepEqual(db.movimientos.slice(4).map((m) => [m.description, m.amount, m.executed, (m.children as Fila).asignaciones]),
    [['a', 80, false, []], ['b', 100, false, []]])
  db.movimientos = structuredClone(filas)
  assert.equal(await createRecurringTransactions(OTRO), 1)
  assert.equal(db.movimientos[4].description, 'b')
})

// ── Avisos ───────────────────────────────────────────────────────────────────

const desasignar = (ids: string[]) =>
  updateAsignacionesWithUndo(abrir(...ids).map((tx) => ({ tx, asignaciones: [] })), 'Listo')

test('si una asignación falla lo avisa y deshacer revierte solo las guardadas', async () => {
  db.movimientos = [mov('a'), mov('b')]
  falla.ids.add('b')
  await desasignar(['a', 'b'])
  assert.deepEqual([aviso().type, aviso().message], ['warning', '1 de 2 egresos no se guardaron'])
  assert.deepEqual((buscar('a').children as Fila).asignaciones, [])
  escrituras.length = 0
  aviso().action!.onClick()
  await espera(50)
  assert.equal(escrituras.length, 1)
  assert.deepEqual((buscar('a').children as Fila).asignaciones, asig)
})

test('si fallan todas las asignaciones no dice que salió bien', async () => {
  db.movimientos = [mov('a')]
  falla.ids.add('a')
  await desasignar(['a'])
  assert.equal(aviso().type, 'error')
  assert.equal(aviso().action, undefined)
})

test('si todo se guarda, el aviso es el de siempre', async () => {
  db.movimientos = [mov('a')]
  await desasignar(['a'])
  assert.deepEqual([aviso().type, aviso().message], ['success', 'Listo'])
})

test('al borrar varios, si uno falla se borran los demás y se avisa', async () => {
  db.movimientos = [mov('a'), mov('b'), mov('c')]
  falla.ids.add('a')
  await deleteTransactionsWithUndo(abrir('a', 'b', 'c'))
  assert.deepEqual(db.movimientos.map((m) => !!m.deleted_at), [false, true, true])
  assert.equal(aviso().message, '1 de 3 movimientos no se eliminaron')
  aviso().action!.onClick()
  await espera(50)
  assert.deepEqual(db.movimientos.map((m) => !!m.deleted_at), [false, false, false])
})

test('si no se pudo borrar nada, falla', async () => {
  db.movimientos = [mov('a')]
  falla.ids.add('a')
  await assert.rejects(deleteTransactionsWithUndo(abrir('a')))
})

// ── Cuándo se sincronizan los pagos ──────────────────────────────────────────

test('solo se sincroniza si cambia algo de tarjetas', async () => {
  const comun = mov('a')
  const consumo = mov('t', {}, { tarjetaId: 'tc1' })
  const ver = (mes: string, ...filas: Fila[]) => movimientosActualizados(mes, filas.map(rowToTx))

  ajustesActualizados(ajustes)
  ver(MES, comun, consumo)
  await espera(SYNC)
  assert.equal(syncs(), 1, 'arranque')

  ver(MES, { ...comun, amount: 999 }, consumo)
  ajustesActualizados({ ...ajustes, tipoCambio: { ARS_USD: 1, COP_USD: 1 } })
  ver(shiftMonth(MES, -1), comun)
  await espera(SYNC)
  assert.equal(syncs(), 1, 'movimiento común, cotización o mes anterior')

  ver(MES, comun, { ...consumo, amount: 999 })
  await espera(SYNC)
  assert.equal(syncs(), 2, 'consumo con tarjeta')

  ajustesActualizados({ ...ajustes, mesesCerrados: ['2026-01'] })
  await espera(SYNC)
  assert.equal(syncs(), 3, 'mes cerrado')

  falla.leer.add('consumos')
  ver(MES, comun, consumo)
  await espera(SYNC)
  falla.leer.clear()
  const n = syncs()
  ver(MES, comun, consumo)
  await espera(SYNC)
  assert.equal(syncs(), n + 1, 'después de una falla se reintenta')
})

test('editar un consumo de un mes que no está abierto también sincroniza', async () => {
  await espera(SYNC)
  db.movimientos = [mov('viejo', {}, { tarjetaId: 'tc1' }), mov('comun')]
  lecturas.length = 0
  await updateTransaction('comun', { monto: 5 })
  await espera(SYNC)
  assert.equal(syncs(), 0)
  await updateTransaction('viejo', { monto: 5 })
  await espera(SYNC)
  assert.equal(syncs(), 1)
})

test('una compra en cuotas nueva aparece en la lista abierta', async () => {
  let n = -1
  const cerrar = subscribeToCuotas((c) => { n = c.length })
  await espera(50)
  assert.equal(n, 0)
  await addCompraCuotas({ descripcion: 'TV', tarjeta: 'Visa', moneda: 'ARS', montoCuota: 1, totalCuotas: 3, primerMes: MES, creadoPor: 'shared' })
  await espera(400)
  cerrar()
  assert.equal(n, 1)
})
