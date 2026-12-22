import assert from 'node:assert/strict'
import { after, beforeEach, test } from 'node:test'
import { db, falla, reiniciar } from './base'
import { guardarResumen } from '../lib/resumenes'
import type { Resumen, ResumenItem } from '../types'

const item = (descripcion: string): ResumenItem => ({
  fecha: '2026-01-05', descripcion, comercio: descripcion, monto: 10, moneda: 'ARS',
  cuotaActual: null, cuotaTotal: null, tipo: 'consumo', categoria: null, titular: null,
})
const resumen = (total: number, ...items: string[]): Resumen => ({
  emisor: 'Visa', tipo: 'tarjeta', periodo: '2026-01', moneda: 'ARS', total, archivo: 'x.pdf',
  creadoPor: 'shared', detalle: null, items: items.map(item),
})
const guardado = () => ({ total: db.resumenes.map((x) => x.total), items: db.resumen_items.map((x) => x.descripcion) })

beforeEach(() => reiniciar({
  resumenes: [{ id: 'r1', emisor: 'Visa', tipo: 'tarjeta', periodo: '2026-01', total: 1 }, { id: 'r0', emisor: 'Visa', periodo: '2025-12', total: 5 }],
  resumen_items: [{ id: 'i1', resumen_id: 'r1', descripcion: 'viejo' }, { id: 'i0', resumen_id: 'r0', descripcion: 'otro mes' }],
}))
after(() => setTimeout(() => process.exit(), 50).unref())

test('reemplazar un resumen cambia sus renglones y no toca los demás', async () => {
  assert.equal(await guardarResumen(resumen(2, 'a', 'b')), 'r1')
  assert.deepEqual(guardado(), { total: [2, 5], items: ['otro mes', 'a', 'b'] })
})

test('si los renglones nuevos no se guardan, queda el resumen anterior', async () => {
  falla.escribir.add('resumen_items')
  await assert.rejects(guardarResumen(resumen(2, 'a')))
  assert.deepEqual(guardado(), { total: [1, 5], items: ['viejo', 'otro mes'] })
})

test('si los anteriores no se pueden borrar, no quedan duplicados', async () => {
  falla.ids.add('i1')
  await assert.rejects(guardarResumen(resumen(2, 'a')))
  assert.deepEqual(guardado(), { total: [1, 5], items: ['viejo', 'otro mes'] })
})

test('un resumen nuevo que no se guarda completo no deja restos', async () => {
  reiniciar({ resumenes: [], resumen_items: [] })
  falla.escribir.add('resumen_items')
  await assert.rejects(guardarResumen(resumen(2, 'a')))
  assert.deepEqual(db.resumenes, [])
  falla.escribir.clear()
  await guardarResumen(resumen(2, 'a'))
  assert.deepEqual(guardado(), { total: [2], items: ['a'] })
})
