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
 * 4. Nunca excede el disponible de un ingreso. Si lo que falta asignar supera
 *    todo lo disponible, el faltante se descuenta de los egresos más grandes
 *    (primero el mayor): quedan asignados en parte y el resto, sin asignar.
 * 5. Un egreso asignado en parte conserva lo que ya tiene: solo se asigna lo que falta.
 * 6. Los egresos a los que no se les puede asignar nada no aparecen en el plan.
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

  // Lo que falta asignar de cada egreso, en la moneda base
  const faltaBase = new Map<Transaction, number>()
  for (const exp of ordered) {
    const faltaMoneda = faltaAsignar(exp, ingresoIds)
    faltaBase.set(exp, exp.monto > 0 ? txToBase(exp, base, s) * (faltaMoneda / exp.monto) : 0)
  }

  // Si no alcanza todo lo disponible, el faltante se recorta de los egresos
  // más grandes: así ningún ingreso queda excedido y el corte cae en un solo
  // egreso (o en los menos posibles), que queda asignado en parte.
  const disponible = ingresos.reduce((x, i) => x + cap(i), 0)
  const planBase = new Map(faltaBase)
  let deficit = [...faltaBase.values()].reduce((x, v) => x + v, 0) - disponible
  if (deficit > 0.005) {
    const porTamano = [...ordered].sort((a, b) => faltaBase.get(b)! - faltaBase.get(a)!)
    for (const exp of porTamano) {
      if (deficit <= 0.005) break
      const recorte = Math.min(planBase.get(exp)!, deficit)
      planBase.set(exp, planBase.get(exp)! - recorte)
      deficit -= recorte
    }
  }

  const plan: { exp: Transaction; asignaciones: Asignacion[] }[] = []
  for (const exp of ordered) {
    // Lo ya asignado a ingresos existentes se conserva; se planifica solo lo que falta
    const previas = exp.asignaciones.filter((a) => ingresoIds.has(a.ingresoId) && a.monto > 0)
    const faltaMoneda = faltaAsignar(exp, ingresoIds)
    const expBase = faltaBase.get(exp)!
    const objetivo = planBase.get(exp)!
    if (objetivo <= 0.005) continue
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
    let falta = objetivo
    for (const inc of preferencia) {
      if (falta <= 0.005) break
      const parte = Math.min(cap(inc), falta)
      if (parte <= 0.005) continue
      partes.push({ inc, base: parte })
      falta -= parte
    }
    if (partes.length === 0) continue
    for (const p of partes) capacity.set(p.inc.id!, (capacity.get(p.inc.id!) ?? 0) - p.base)

    // A la moneda del egreso. Si se asigna completo, la última parte se ajusta
    // para que la suma sea exacta; si queda en parte, se redondea hacia abajo
    // para no pasarse del disponible.
    const factor = expBase > 0 ? faltaMoneda / expBase : 0
    const completo = falta <= 0.005 && objetivo >= expBase - 0.005
    const asignaciones: Asignacion[] = previas.map((a) => ({ ...a }))
    let acumulado = 0
    let agregado = false
    partes.forEach((p, i) => {
      const monto = completo && i === partes.length - 1
        ? Math.round((faltaMoneda - acumulado) * 100) / 100
        : Math.floor(p.base * factor * 100) / 100
      acumulado += monto
      if (monto <= 0) return
      agregado = true
      const misma = asignaciones.find((a) => a.ingresoId === p.inc.id)
      if (misma) misma.monto = Math.round((misma.monto + monto) * 100) / 100
      else asignaciones.push({ ingresoId: p.inc.id!, monto })
    })
    if (agregado) plan.push({ exp, asignaciones })
  }
  return plan
}
