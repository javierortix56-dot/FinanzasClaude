// Pagos del mes: una sola regla para contar pagados, pendientes y vencidos,
// compartida por Plan ("Pagos del mes"), Resumen (la lista de movimientos) y
// Análisis ("Lo más importante"). Antes cada pantalla contaba a su manera y los
// números no coincidían.
//
// Entra en "pagos del mes":
//   - Pagos únicos: egresos planificados que se tildan al pagarlos. Quedan
//     afuera los cupos (Mercado…: se llenan con compras), las compras con
//     tarjeta (se pagan en el pago de la tarjeta) y los gastos no planificados
//     (se cargan ya pagados).
//   - Pagos de tarjeta, con su estado según los abonos pagados.
import { Settings, Transaction } from '../types'
import { esCupo } from './modoGasto'

export type EstadoPago = 'pendiente' | 'parcial' | 'pagado'

/** Cuánto se pagó de un pago de tarjeta (abonos marcados como pagados) y su estado */
export function estadoPagoTarjeta(t: Transaction): { pagado: number; total: number; estado: EstadoPago } {
  const p = t.pagoTarjeta!
  const pagado = p.abonos ? p.abonos.filter((a) => a.pagado).reduce((acc, a) => acc + a.monto, 0) : (t.ejecutado ? t.monto : 0)
  const total = p.total
  const estado: EstadoPago = pagado <= 0 ? 'pendiente' : pagado >= total - 1 ? 'pagado' : 'parcial'
  return { pagado, total, estado }
}

/** Egreso planificado que se paga tildándolo (no cupo, no compra con tarjeta, no gasto no planificado) */
export function esPagoUnico(t: Transaction, s: Settings): boolean {
  return t.tipo === 'egreso' && !t.pagoTarjeta && !t.tarjetaId && !t.noPlanificado && !esCupo(t.categoria, s)
}

/** El movimiento cuenta como pago del mes (pago único o pago de tarjeta) */
export function esPagoDelMes(t: Transaction, s: Settings): boolean {
  return (t.tipo === 'egreso' && !!t.pagoTarjeta) || esPagoUnico(t, s)
}

/** Pago del mes que todavía falta pagar (del todo o en parte) */
export function pagoPendiente(t: Transaction, s: Settings): boolean {
  if (!esPagoDelMes(t, s)) return false
  // Fila de un abono: pendiente si ese abono no se pagó
  if (t.abonoDe) return !t.ejecutado && t.monto > 0
  if (t.pagoTarjeta) return estadoPagoTarjeta(t).estado !== 'pagado'
  return !t.ejecutado && t.monto > 0
}

/** Lo que falta pagar de un pago del mes, en su moneda */
export function montoPendiente(t: Transaction): number {
  if (t.abonoDe) return t.ejecutado ? 0 : t.monto
  if (t.pagoTarjeta) {
    const { pagado, total } = estadoPagoTarjeta(t)
    return Math.max(total - pagado, 0)
  }
  return t.ejecutado ? 0 : t.monto
}

/** Pago pendiente cuya fecha ya pasó (antes de hoy) */
export function pagoVencido(t: Transaction, s: Settings, hoy: Date = new Date()): boolean {
  if (!pagoPendiente(t, s)) return false
  const inicioHoy = new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate())
  return t.fecha.toDate() < inicioHoy
}

/** Pagos del mes que faltan pagar, en orden de fecha */
export function pagosPendientes(txs: Transaction[], s: Settings): Transaction[] {
  return txs
    .filter((t) => pagoPendiente(t, s))
    .sort((a, b) => a.fecha.toDate().getTime() - b.fecha.toDate().getTime())
}
