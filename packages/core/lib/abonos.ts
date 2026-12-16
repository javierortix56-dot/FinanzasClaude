// Abonos de un pago de tarjeta: funciones puras, sin dependencias, para que las
// puedan usar tanto tarjetas.ts como transactions.ts sin importarse entre sí.
import { AbonoTarjeta, Asignacion } from '../types'

const r2 = (n: number) => Math.round(n * 100) / 100

/**
 * Reparte los abonos de un pago entre las asignaciones nuevas, cuando se asigna
 * el pago desde la pantalla de asignaciones (a mano, con auto-asignar o al
 * deshacer). Conserva fecha y estado de cada abono; si un abono cae entre dos
 * ingresos, se divide. Lo que las asignaciones no cubren queda sin ingreso.
 * Sin esto, la sincronización de pagos volvía a poner los ingresos de los abonos
 * y la asignación hecha desde afuera se perdía.
 */
export function reasignarAbonos(abonos: AbonoTarjeta[], asignaciones: Asignacion[]): AbonoTarjeta[] {
  const cola = asignaciones.filter((a) => a.monto > 0).map((a) => ({ ingresoId: a.ingresoId, resta: a.monto }))
  const out: AbonoTarjeta[] = []
  const ordenados = [...abonos].sort((a, b) => a.fecha.localeCompare(b.fecha))
  for (const ab of ordenados) {
    let falta = r2(ab.monto)
    let primero = true
    const parte = (monto: number, ingresoId: string | null) => {
      out.push({ ...ab, id: primero ? ab.id : `${ab.id}_${out.length}`, monto: r2(monto), ingresoId })
      primero = false
    }
    while (falta > 0.005 && cola.length > 0) {
      const a = cola[0]
      const toma = Math.min(a.resta, falta)
      parte(toma, a.ingresoId)
      falta = r2(falta - toma)
      a.resta = r2(a.resta - toma)
      if (a.resta <= 0.005) cola.shift()
    }
    if (falta > 0.005) parte(falta, null)
  }
  return fusionarAbonos(out)
}

/**
 * Une los abonos que ya no se distinguen: misma fecha, mismo estado (pagado o
 * pendiente) y mismo ingreso (o ambos sin asignar). Pasa cuando un abono se
 * dividió entre dos ingresos y después sus partes vuelven a quedar juntas (al
 * reasignar o desasignar). Conserva el id de la primera parte y, en `ids`, los
 * de todas las que se unieron.
 */
export function agruparAbonos(abonos: AbonoTarjeta[]): (AbonoTarjeta & { ids: string[] })[] {
  const out: (AbonoTarjeta & { ids: string[] })[] = []
  const porClave = new Map<string, AbonoTarjeta & { ids: string[] }>()
  for (const a of abonos) {
    const clave = `${a.fecha}|${a.pagado}|${a.ingresoId ?? ''}`
    const previo = porClave.get(clave)
    if (previo) {
      previo.monto = r2(previo.monto + a.monto)
      previo.ids.push(a.id)
      continue
    }
    const nuevo = { ...a, monto: r2(a.monto), ids: [a.id] }
    porClave.set(clave, nuevo)
    out.push(nuevo)
  }
  return out
}

/** agruparAbonos, para guardar (sin la lista de ids) */
export const fusionarAbonos = (abonos: AbonoTarjeta[]): AbonoTarjeta[] =>
  agruparAbonos(abonos).map(({ id, fecha, monto, ingresoId, pagado }) => ({ id, fecha, monto, ingresoId, pagado }))
