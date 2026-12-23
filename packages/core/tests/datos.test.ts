import assert from 'node:assert/strict'
import { after, afterEach, beforeEach, test } from 'node:test'
import { db, escrituras, falla, Fila, reiniciar } from './base'
import { supabase, SHARED_UUID } from '../lib/supabase'
import { ajustesCargados, DEFAULT_SETTINGS, subscribeToSettings, updateSettings } from '../lib/settings'
import { programarSyncPagos, syncPagosTarjeta } from '../lib/tarjetas'
import { BackupData, exportBackup, importBackup, leerBackup } from '../lib/backup'
import { useSettingsStore } from '../store/useSettingsStore'
import { getCurrentMonth, shiftMonth } from '../lib/constants'
import type { Settings } from '../types'

// Sin tiempo real: solo interesan las lecturas y escrituras
const canal = { on: () => canal, subscribe: () => canal }
supabase.channel = (() => canal) as unknown as typeof supabase.channel
supabase.removeChannel = (async () => 'ok') as unknown as typeof supabase.removeChannel

const MES = getCurrentMonth()
const PAGO = '11111111-1111-4111-8111-111111111111'
const INGRESO = '22222222-2222-4222-8222-222222222222'
const VISA = { id: 'tc1', nombre: 'Visa', color: '#000', desde: MES }
const GRUPO = { id: 'propio', nombre: 'Propio', color: '#111', activa: true, subcategorias: [] }

const config = (tarjetas: unknown[] = [VISA]): Fila => ({
  id: 'c1', user_id: SHARED_UUID,
  app_settings: { tarjetas, fuenteCambio: 'manual', tipoCambio: { ARS_USD: 1500, COP_USD: 4000 } },
  monthly_rates: [{ mes: '2026-01', ARS_USD: 1400, COP_USD: 4000 }],
  transaction_cats: [GRUPO], categories: [GRUPO], account_cats: {}, closed_months: ['2026-01'],
})
const mov = (id: string, extra: Fila = {}): Fila => ({
  id, user_id: SHARED_UUID, type: 'ingreso', amount: 500, orig_amt: 500, currency: 'ARS', category: 'sueldo',
  description: 'Sueldo', date: `${MES}-05`, executed: false, children: {}, deleted_at: null, created_at: '2026-01-01', ...extra,
})
const pago = () => mov(PAGO, {
  type: 'egreso', category: 'pago_tarjeta', description: 'Pago Visa', date: `${MES}-10`,
  children: {
    asignaciones: [{ ingresoId: INGRESO, monto: 500 }],
    pagoTarjeta: { tarjetaId: 'tc1', mes: MES, moneda: 'ARS', consumos: 500, cuotas: 0, saldoAnterior: 0, total: 500, abonoManual: false, resumen: null },
  },
})
const base = (): Record<string, Fila[]> => ({
  configuracion: [config()],
  movimientos: [mov(INGRESO), pago()],
  cuentas: [{ id: 'a1', name: 'Caja', snapshots: [{ mes: MES, saldo: 1 }] }],
  presupuestos: [{ id: 'p1', categoria: 'x', mes: MES, limite: 1 }],
  compras_cuotas: [{ id: 'q1', descripcion: 'TV' }],
  // La compra del mes pasado que respalda el pago de este mes
  consumos: [{ id: 'g1', fecha: `${shiftMonth(MES, -1)}-05`, monto: 500, moneda: 'ARS', categoria: 'x', tarjeta_id: 'tc1' }],
  resumenes: [{ id: 'r1', emisor: 'Visa', tipo: 'tarjeta', periodo: '2026-01', detalle: null }],
  resumen_items: [{ id: 'i1', resumen_id: 'r1' }],
  comercio_reglas: [{ clave: 'super', nombre: 'Súper' }],
})

const espera = (ms: number) => new Promise((r) => setTimeout(r, ms))
let cerrar: (() => void) | null = null
const cargar = () => new Promise<Settings>((ok) => {
  cerrar = subscribeToSettings('shared', (s) => useSettingsStore.getState().setSettings(s), ok)
})

const errorOriginal = console.error
beforeEach(() => { console.error = () => {}; reiniciar(base()) })
afterEach(() => { cerrar?.(); cerrar = null; console.error = errorOriginal })
after(() => setTimeout(() => process.exit(), 50).unref())

// ── Ajustes ──────────────────────────────────────────────────────────────────

test('sin poder leer los ajustes no se guarda nada encima', async () => {
  await cargar()
  falla.leer.add('configuracion')
  await assert.rejects(updateSettings('shared', { monedaBase: 'USD' }))
  assert.deepEqual(escrituras, [])
})

test('antes de cargar los ajustes reales no se puede guardar', async () => {
  await assert.rejects(updateSettings('shared', { categoriasGasto: [] }))
  assert.deepEqual(escrituras, [])
})

test('guardar un ajuste conserva los demás', async () => {
  await cargar()
  await updateSettings('shared', { monedaBase: 'USD' })
  const c = db.configuracion[0]
  assert.equal((c.app_settings as Fila).monedaBase, 'USD')
  assert.deepEqual((c.app_settings as Fila).tarjetas, [VISA])
  assert.deepEqual(c.transaction_cats, [GRUPO])
  assert.deepEqual(c.monthly_rates, config().monthly_rates)
})

test('si falla la primera lectura no entrega los de fábrica y reintenta', async () => {
  falla.leer.add('configuracion')
  let recibidos = 0
  let cargas = 0
  cerrar = subscribeToSettings('shared', () => { recibidos++ }, () => { cargas++ })
  await espera(100)
  assert.deepEqual([recibidos, cargas, ajustesCargados()], [0, 0, false])
  falla.leer.clear()
  await espera(2200)
  assert.deepEqual([recibidos, cargas, ajustesCargados()], [1, 1, true])
  assert.deepEqual(escrituras, [])
})

test('una lectura vacía sin permiso para crear no entrega los de fábrica', async () => {
  reiniciar()
  falla.escribir.add('configuracion')
  let recibidos = 0
  cerrar = subscribeToSettings('shared', () => { recibidos++ })
  await espera(100)
  assert.equal(recibidos, 0)
  assert.equal(ajustesCargados(), false)
})

// ── Pagos de tarjeta ─────────────────────────────────────────────────────────

const borrados = () => db.movimientos.filter((m) => m.deleted_at).map((m) => m.id)

test('con ajustes sin cargar no se sincroniza', async () => {
  programarSyncPagos(0)
  await espera(100)
  assert.deepEqual(escrituras, [])
})

test('no se borra un pago si no se puede confirmar que la tarjeta se eliminó', async () => {
  falla.leer.add('configuracion')
  await assert.rejects(syncPagosTarjeta(DEFAULT_SETTINGS))
  assert.deepEqual(escrituras, [])
})

test('con ajustes atrasados no se borran los pagos de una tarjeta que sigue existiendo', async () => {
  await syncPagosTarjeta(DEFAULT_SETTINGS)
  assert.deepEqual(borrados(), [])
})

test('al eliminar la tarjeta se borra su pago pendiente', async () => {
  db.configuracion = [config([])]
  await syncPagosTarjeta(DEFAULT_SETTINGS)
  assert.deepEqual(borrados(), [PAGO])
})

for (const tabla of ['consumos', 'resumenes', 'compras_cuotas']) {
  test(`si falla la lectura de ${tabla} no se reescriben los pagos`, async () => {
    const s = await cargar()
    falla.leer.add(tabla)
    await assert.rejects(syncPagosTarjeta(s))
    assert.deepEqual(escrituras, [])
  })
}

// ── Respaldo ─────────────────────────────────────────────────────────────────

const foto = () => JSON.parse(JSON.stringify(db)) as typeof db

test('respaldo e importación devuelven la base igual, y repetir no duplica', async () => {
  const antes = foto()
  const archivo = leerBackup(JSON.stringify(await exportBackup()))
  reiniciar()
  await importBackup(archivo)
  await importBackup(archivo)
  for (const [tabla, filas] of Object.entries(antes)) {
    // Estas dos se identifican por otra columna y pueden recibir otro id
    const sinId = tabla === 'configuracion' || tabla === 'presupuestos'
    const limpiar = (f: Fila) => (sinId ? { ...f, id: null } : f)
    assert.deepEqual(db[tabla].map(limpiar), filas.map(limpiar), tabla)
  }
})

test('el respaldo trae más de 1000 filas y omite los movimientos borrados', async () => {
  db.movimientos = Array.from({ length: 2300 }, (_, i) => mov(`m${i}`))
  db.movimientos.push(mov('borrado', { deleted_at: '2026-01-01' }))
  const b = await exportBackup()
  assert.equal(new Set(b.tablas.movimientos.map((m) => m.id)).size, 2300)
})

for (const tabla of ['configuracion', 'movimientos', 'consumos', 'resumen_items', 'comercio_reglas']) {
  test(`si falla la lectura de ${tabla} no hay respaldo`, async () => {
    falla.leer.add(tabla)
    await assert.rejects(exportBackup())
  })
}

test('sin sesión (todo vacío) no hay respaldo', async () => {
  reiniciar()
  await assert.rejects(exportBackup())
})

test('importar recupera lo borrado y no toca lo creado después', async () => {
  const b = await exportBackup()
  db.movimientos[0].deleted_at = '2026-02-01'
  db.movimientos.push(mov('nuevo'))
  await importBackup(b)
  assert.deepEqual(db.movimientos.map((m) => [m.id, m.deleted_at]), [[INGRESO, null], [PAGO, null], ['nuevo', null]])
})

test('se conserva un resumen vuelto a cargar, sin sumar los renglones viejos', async () => {
  const b = await exportBackup()
  db.resumenes = [{ ...db.resumenes[0], id: 'r2' }]
  db.resumen_items = [{ id: 'i2', resumen_id: 'r2' }]
  const r = await importBackup(b)
  assert.equal(r.resumenesOmitidos, 1)
  assert.deepEqual(db.resumenes.map((x) => x.id), ['r2'])
  assert.deepEqual(db.resumen_items.map((x) => x.id), ['i2'])
})

test('un error al importar indica en qué tabla quedó', async () => {
  const b = await exportBackup()
  falla.escribir.add('consumos')
  await assert.rejects(importBackup(b), /incompleta en consumos/)
})

const viejo = (id?: string) => ({
  version: 2, exportedAt: '2026-01-01T00:00:00.000Z', userId: 'shared', assets: [], budgets: [], settings: {},
  transactions: [{
    ...(id ? { id } : {}), tipo: 'egreso', monto: 500, moneda: 'ARS', categoria: 'x', descripcion: 'Luz', nota: '', tags: [],
    ejecutado: true, fecha: `${MES}-10T15:00:00.000Z`, asignadoA: INGRESO, montoPlanificado: 450, noPlanificado: true,
  }],
})

test('el formato anterior conserva ids, asignaciones y lo planificado', async () => {
  reiniciar()
  const b = leerBackup(JSON.stringify(viejo(PAGO)))
  await importBackup(b)
  await importBackup(b)
  assert.equal(db.movimientos.length, 1)
  const m = db.movimientos[0]
  const c = m.children as Fila
  assert.deepEqual([m.id, m.date, c.montoPlanificado, c.noPlanificado], [PAGO, `${MES}-10`, 450, true])
  assert.deepEqual(c.asignaciones, [{ ingresoId: INGRESO, monto: 500 }])
})

test('archivos incompletos o ajenos se rechazan', async () => {
  const b = await exportBackup()
  const { consumos: _omitida, ...resto } = b.tablas
  assert.throws(() => leerBackup(JSON.stringify({ ...b, tablas: resto } as unknown as BackupData)), /consumos/)
  assert.throws(() => leerBackup('{"version":9}'))
  assert.throws(() => leerBackup('null'))
  assert.throws(() => leerBackup('no es json'))
  await assert.rejects(importBackup(leerBackup(JSON.stringify(viejo()))), /identificadores/)
})
