'use client'

import { useMemo } from 'react'
import { motion } from 'motion/react'
import { Check } from 'lucide-react'
import { useSettingsStore } from '@finanzas/core/store/useSettingsStore'
import { useUIStore } from '@finanzas/core/store/useUIStore'
import { DEFAULT_SETTINGS } from '@finanzas/core/lib/settings'
import { esPagoUnico, estadoPagoTarjeta, pagoPendiente, pagoVencido } from '@finanzas/core/lib/pagosMes'
import { getCatFromSettings, fechaCorta } from '@finanzas/core/lib/constants'
import { txToBase } from '@finanzas/core/lib/currency'
import { Currency, Transaction } from '@finanzas/core/types'
import { Money } from '@/components/ui/AnimatedNumber'
import { alternarEjecutado } from '@/components/consumos/MarcarPagado'
import { haptic } from '@/lib/haptics'

/**
 * Pagos del mes: un solo patrón para pagos únicos y pagos de tarjeta. Cada
 * pendiente se abre en su editor al tocarlo y tiene "Pagar": el pago único pide
 * el monto real; el de tarjeta abre su hoja para registrar los abonos. Los ya
 * pagados salen de la lista y quedan en la cuenta "N de M pagados" y el desvío.
 * Las compras con tarjeta no se pagan acá: entran en el pago de la tarjeta.
 */
export default function PagosDelMes({ transactions, base }: { transactions: Transaction[]; base: Currency }) {
  const s = useSettingsStore((st) => st.settings) ?? DEFAULT_SETTINGS
  const openEditModal = useUIStore((st) => st.openEditModal)
  const tarjetas = useMemo(() => transactions
    .filter((t) => t.tipo === 'egreso' && t.pagoTarjeta)
    .map((t) => ({ t, ...estadoPagoTarjeta(t), nombre: (s.tarjetas ?? []).find((x) => x.id === t.pagoTarjeta!.tarjetaId)?.nombre ?? 'Tarjeta' }))
    .sort((a, b) => a.t.fecha.toDate().getTime() - b.t.fecha.toDate().getTime()), [transactions, s])
  const { pendientes, pagados, desvio } = useMemo(() => {
    const unicos = transactions.filter((t) => esPagoUnico(t, s))
    const pend = unicos.filter((t) => pagoPendiente(t, s)).sort((a, b) => a.fecha.toDate().getTime() - b.fecha.toDate().getTime())
    const pag = unicos.filter((t) => t.ejecutado)
    const d = pag.reduce((acc, t) => {
      if (t.montoPlanificado == null) return acc
      const plan = txToBase({ ...t, monto: t.montoPlanificado }, base, s)
      return acc + txToBase(t, base, s) - plan
    }, 0)
    return { pendientes: pend, pagados: pag, desvio: d }
  }, [transactions, base, s])

  if (pendientes.length === 0 && pagados.length === 0 && tarjetas.length === 0) return null
  const tarjetasPagadas = tarjetas.filter((x) => x.estado === 'pagado').length
  const nPagados = pagados.length + tarjetasPagadas
  const nTotal = pagados.length + pendientes.length + tarjetas.length

  // Una sola lista de pendientes, por fecha
  const filas = [
    ...tarjetas.filter((x) => x.estado !== 'pagado').map((x) => ({
      t: x.t, nombre: `Pago de ${x.nombre}${x.t.moneda !== 'ARS' ? ` (${x.t.moneda})` : ''}`, parcial: x.estado === 'parcial' ? { pagado: x.pagado, total: x.total } : null,
    })),
    ...pendientes.map((t) => ({ t, nombre: t.descripcion || getCatFromSettings(t.categoria, s)?.nombre || '-', parcial: null })),
  ].sort((a, b) => a.t.fecha.toDate().getTime() - b.t.fecha.toDate().getTime())

  return (
    <motion.section initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="mt-2 glass rounded-[22px] px-3.5 py-3">
      <div className="flex items-baseline justify-between gap-2">
        <p className="eyebrow">Pagos del mes</p>
        <p className="text-[11px] text-gray-500">
          {nPagados} de {nTotal} pagados
          {Math.abs(desvio) >= 1 && (
            <span className={`font-semibold ${desvio > 0 ? 'text-rose-500' : 'text-emerald-600'}`}>
              {' · '}{desvio > 0 ? '+' : '−'}<Money value={Math.abs(desvio)} currency={base} animated={false} />
            </span>
          )}
        </p>
      </div>
      {filas.length === 0 ? (
        <p className="mt-1.5 text-[11px] text-emerald-600 font-medium inline-flex items-center gap-1"><Check size={12} /> Todo pagado</p>
      ) : (
        <div className="mt-1">
          {filas.map(({ t, nombre, parcial }) => (
            <div key={t.id} className="flex items-center justify-between gap-2 py-1.5 border-b border-hairline last:border-0">
              <button type="button" onClick={() => { haptic('light'); openEditModal(t) }} className="min-w-0 flex-1 text-left">
                <p className="truncate text-[12.5px] font-medium text-gray-800">{nombre}</p>
                <p className="text-[10px] text-gray-400">
                  {pagoVencido(t, s)
                    ? <span className="font-semibold text-rose-500">Vencido {fechaCorta(t.fecha.toDate())}</span>
                    : fechaCorta(t.fecha.toDate())}
                  {' · '}
                  {parcial
                    ? <><Money value={parcial.pagado} currency={t.moneda} animated={false} /> de <Money value={parcial.total} currency={t.moneda} animated={false} /></>
                    : <Money value={t.monto} currency={t.moneda} animated={false} />}
                </p>
              </button>
              <button onClick={() => { haptic(); alternarEjecutado(t, s) }}
                className="shrink-0 h-7 px-3 rounded-full bg-primary/12 text-primary text-[11px] font-bold">
                Pagar
              </button>
            </div>
          ))}
        </div>
      )}
    </motion.section>
  )
}
