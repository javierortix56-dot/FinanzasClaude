import { Asignacion, Currency, Settings, Transaction } from '../types'
import { toBase, txToBase, txMonth } from './currency'
import { faltaAsignar, necesitaRespaldo } from './tarjetas'

/** Día (YYYY-MM-DD) de un movimiento, para comparar fechas sin la hora */
const dia = (t: Transaction) => {
  const d = t.fecha.toDate()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/**
 * Plan de auto-asignación de egresos sin ingreso de respaldo (compartido por
 * mobile y desktop). Incluye los egresos "huérfanos" (asignados a ingresos que
 * ya no existen). Manda la fecha:
 *
 * 1. Los egresos se procesan en orden cronológico: lo que se paga primero
 *    consume primero la plata disponible.
 * 2. Un egreso se respalda con el último ingreso cobrado en su fecha o antes.
 *    Si no alcanza, se divide y sigue con los anteriores (del más reciente al
 *    más viejo).
 * 3. Solo si lo cobrado hasta esa fecha no alcanza (p. ej. gastos del 1 al 3,
 *    antes del primer sueldo), completa con los ingresos posteriores, del más
 *    próximo en adelante.
 * 4. Si no alcanza ni con todos, lo que falta queda sobre el ingreso que le
 *    corresponde por fecha (su disponible queda en negativo, a la vista).
 * 5. Un egreso asignado en parte conserva lo que ya tiene: solo se asigna lo que falta.
 */
export function planAutoAssign(
  ingresos: Transaction[],
  egresos: Transaction[],
  base: Currency,
  s: Settings,
): { exp: Transaction; asignaciones: Asignacion[] }[] {
  const ingresoIds = new Set(ingresos.map((i) => i.id!))
  const unassigned = egresos.filter((e) => necesitaRespaldo(e, ingresoIds))
  if (ingresos.length === 0 || unassigned.length === 0) return []

  const capacity = new Map<string, number>()
  ingresos.forEach((inc) => {
    const incBase = txToBase(inc, base, s)
    const yaAsignado = egresos.reduce((sum, e) => sum + e.asignaciones
      .filter((a) => a.ingresoId === inc.id)
      .reduce((x, a) => x + toBase(a.monto, e.moneda, base, s, txMonth(e)), 0), 0)
    capacity.set(inc.id!, incBase - yaAsignado)
  })
  const cap = (t: Transaction) => Math.max(capacity.get(t.id!) ?? 0, 0)

  // Cronológico; el mismo día, primero el más grande
  const ordered = [...unassigned].sort((a, b) =>
    dia(a).localeCompare(dia(b)) || txToBase(b, base, s) - txToBase(a, base, s),
  )

  return ordered.map((exp) => {
    // Lo ya asignado a ingresos existentes se conserva; se planifica solo lo que falta
    const previas = exp.asignaciones.filter((a) => ingresoIds.has(a.ingresoId) && a.monto > 0)
    const faltaMoneda = faltaAsignar(exp, ingresoIds)
    const expBase = exp.monto > 0 ? txToBase(exp, base, s) * (faltaMoneda / exp.monto) : 0
    const d = dia(exp)

    // Orden de preferencia: cobrados hasta esa fecha (el más reciente primero)
    // y después los posteriores (el más próximo primero). El mismo día, el de
    // más disponible primero para dividir menos.
    const mismoDia = (a: Transaction, b: Transaction) => cap(b) - cap(a)
    const antes = ingresos.filter((i) => dia(i) <= d)
      .sort((a, b) => dia(b).localeCompare(dia(a)) || mismoDia(a, b))
    const despues = ingresos.filter((i) => dia(i) > d)
      .sort((a, b) => dia(a).localeCompare(dia(b)) || mismoDia(a, b))
    const preferencia = [...antes, ...despues]

    const partes: { inc: Transaction; base: number }[] = []
    let falta = expBase
    for (const inc of preferencia) {
      if (falta <= 0.005) break
      const parte = Math.min(cap(inc), falta)
      if (parte <= 0.005) continue
      partes.push({ inc, base: parte })
      falta -= parte
    }
    // No alcanza ni con todos: el resto va al que le corresponde por fecha
    if (falta > 0.005) {
      const destino = preferencia[0]
      const existente = partes.find((p) => p.inc.id === destino.id)
      if (existente) existente.base += falta
      else partes.unshift({ inc: destino, base: falta })
    }
    for (const p of partes) capacity.set(p.inc.id!, (capacity.get(p.inc.id!) ?? 0) - p.base)

    // A la moneda del egreso; la última parte se ajusta para que la suma sea exacta
    const factor = expBase > 0 ? faltaMoneda / expBase : 0
    const asignaciones: Asignacion[] = previas.map((a) => ({ ...a }))
    let acumulado = 0
    partes.forEach((p, i) => {
      const monto = i === partes.length - 1
        ? Math.round((faltaMoneda - acumulado) * 100) / 100
        : Math.round(p.base * factor * 100) / 100
      acumulado += monto
      if (monto <= 0) return
      const misma = asignaciones.find((a) => a.ingresoId === p.inc.id)
      if (misma) misma.monto = Math.round((misma.monto + monto) * 100) / 100
      else asignaciones.push({ ingresoId: p.inc.id!, monto })
    })
    return { exp, asignaciones }
  })
}
