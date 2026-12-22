// Borrados con "Deshacer" (compartido por mobile y desktop): la acción se
// ejecuta al instante y el toast ofrece revertirla unos segundos. Revertir
// restaura el mismo registro (mismo id), así que no se rompen asignaciones.
import { ToastType, useUIStore } from '../store/useUIStore'
import { deleteTransaction, restoreTransactions, updateTransaction } from './transactions'
import { adjustAssetSaldo } from './assets'
import { Asignacion, Transaction } from '../types'

let feedback: (() => void) | null = null

/** Hook opcional de feedback (p. ej. vibración en mobile) al mostrar el toast */
export function setUndoFeedback(fn: (() => void) | null) {
  feedback = fn
}

function toast(message: string, onUndo: () => Promise<void>, type: ToastType = 'success') {
  feedback?.()
  useUIStore.getState().showToast(message, type, {
    label: 'Deshacer',
    onClick: () => {
      onUndo().catch((err) => {
        console.error('[undo] error:', err)
        useUIStore.getState().showToast('No se pudo deshacer', 'error')
      })
    },
  })
}

function txMonth(tx: Transaction) {
  return tx.fecha.toDate().toISOString().slice(0, 7)
}

/** Borra movimientos (revirtiendo su impacto en cuentas de ahorro) con opción de deshacer */
export async function deleteTransactionsWithUndo(txs: Transaction[], message?: string) {
  const pagos = txs.filter((t) => t.pagoTarjeta)
  if (pagos.length) {
    txs = txs.filter((t) => !t.pagoTarjeta)
    useUIStore.getState().showToast(
      pagos.length === 1
        ? 'El pago de tarjeta es automático: no se puede borrar'
        : `${pagos.length} pagos de tarjeta no se borraron (son automáticos)`,
      'warning',
    )
    if (txs.length === 0) return
  }
  const hechos: Transaction[] = []
  let fallo: unknown
  for (const tx of txs) {
    try {
      await deleteTransaction(tx.id!)
      hechos.push(tx)
    } catch (err) {
      fallo = err
      continue
    }
    if (tx.ahorroAssetId) {
      try { await adjustAssetSaldo(tx.ahorroAssetId, -tx.monto, txMonth(tx)) } catch { /* no bloqueante */ }
    }
  }
  if (hechos.length === 0) throw fallo
  const fallidos = txs.length - hechos.length
  toast(
    fallidos
      ? `${fallidos} de ${txs.length} movimientos no se eliminaron`
      : message ?? (txs.length === 1 ? 'Movimiento eliminado' : `${txs.length} movimientos eliminados`),
    async () => {
      await restoreTransactions(hechos)
      for (const tx of hechos) {
        if (tx.ahorroAssetId) {
          try { await adjustAssetSaldo(tx.ahorroAssetId, tx.monto, txMonth(tx)) } catch { /* no bloqueante */ }
        }
      }
    },
    fallidos ? 'warning' : 'success',
  )
}

/** Ejecuta todos los cambios aunque alguno falle; lanza al final si hubo fallas */
async function todos(cambios: Promise<unknown>[]) {
  const fallo = (await Promise.allSettled(cambios)).find((r) => r.status === 'rejected')
  if (fallo) throw fallo.reason
}

/**
 * Aplica cambios de asignaciones (a ingresos o, con `tarjetaId`, a una
 * tarjeta) guardando el estado previo para deshacer. Avisa cuántos no se
 * guardaron; deshacer revierte solo los que sí. `deshacerPrevio` revierte
 * además un cambio que el llamador ya hizo como parte de la misma acción.
 */
export async function updateAsignacionesWithUndo(
  changes: { tx: Transaction; asignaciones: Asignacion[]; tarjetaId?: string | null }[],
  message: string,
  deshacerPrevio?: () => Promise<void>,
) {
  const res = await Promise.allSettled(changes.map(({ tx, asignaciones, tarjetaId }) =>
    updateTransaction(tx.id!, { asignaciones, ...(tarjetaId !== undefined ? { tarjetaId } : {}) })))
  const hechos = changes.filter((_, i) => res[i].status === 'fulfilled').map(({ tx }) => tx)
  const fallidos = changes.length - hechos.length
  if (hechos.length === 0 && fallidos > 0 && !deshacerPrevio) {
    useUIStore.getState().showToast('No se guardaron las asignaciones. Revisa la conexión e intenta de nuevo.', 'error')
    return
  }
  toast(
    fallidos ? `${fallidos} de ${changes.length} egresos no se guardaron` : message,
    async () => {
      await deshacerPrevio?.()
      await todos(hechos.map((tx) => updateTransaction(tx.id!, { asignaciones: tx.asignaciones, tarjetaId: tx.tarjetaId ?? null })))
    },
    fallidos ? 'warning' : 'success',
  )
}

/** Toast de deshacer genérico para borrados que el llamador sabe revertir */
export function offerUndo(message: string, onUndo: () => Promise<void>) {
  toast(message, onUndo)
}
