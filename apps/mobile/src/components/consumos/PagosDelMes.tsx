'use client'

import { useMemo } from 'react'
import { motion } from 'motion/react'
import { Check } from 'lucide-react'
import { useSettingsStore } from '@finanzas/core/store/useSettingsStore'
import { useUIStore } from '@finanzas/core/store/useUIStore'
import { DEFAULT_SETTINGS } from '@finanzas/core/lib/settings'
import { EstadoPago, esPagoUnico, estadoPagoTarjeta, pagoPendiente, pagoVencido } from '@finanzas/core/lib/pagosMes'
import { getCatFromSettings, fechaCorta } from '@finanzas/core/lib/constants'
import { txToBase } from '@finanzas/core/lib/currency'
import { Currency, Transaction } from '@finanzas/core/types'
import { Money } from '@/components/ui/AnimatedNumber'
import { alternarEjecutado } from '@/components/consumos/MarcarPagado'
import { haptic } from '@/lib/haptics'

const ESTILO_ESTADO: Record<EstadoPago, string> = {
  pendiente: 'bg-amber-500/12 text-amber-700',
  parcial: 'bg-primary/12 text-primary',
  pagado: 'bg-emerald-500/12 text-emerald-700',
}
const ESTILO_VENCIDO = 'bg-rose-500/12 text-rose-600'

/**
 * Pagos únicos del mes (lo que no tiene cupo): los pendientes con "Pagar"
 * (pide el monto real) y el desvío de los ya pagados. Los pagos de tarjeta van
 * aparte, con su estado (pendiente, parcial o pagado) y se abren en su hoja.
 * Las compras con tarjeta no se pagan acá: entran en el pago de la tarjeta.
 */
export default function PagosDelMes({ transactions, base }: { transactions: Transaction[]; base: Currency }) {
  const s = useSettingsStore((st) => st.settings) ?? DEFAULT_SETTINGS
  const openEditModal = useUIStore((st) => st.openEditModal)
  const tarjetas = useMemo(() => transactions
    .filter((t) => t.tipo === 'egreso' && t.pagoTarjeta)
    .map((t) => ({ t, ...estadoPagoTarjeta(t), vencido: pagoVencido(t, s), nombre: (s.tarjetas ?? []).find((x) => x.id === t.pagoTarjeta!.tarjetaId)?.nombre ?? 'Tarjeta' }))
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
      {tarjetas.length > 0 && (
        <div className="mt-1">
          {tarjetas.map(({ t, pagado, total, estado, vencido, nombre }) => (
            <button key={t.id} type="button" onClick={() => { haptic('light'); openEditModal(t) }}
              className="w-full flex items-center justify-between gap-2 py-1.5 border-b border-hairline text-left">
              <div className="min-w-0">
                <p className="truncate text-[12.5px] font-medium text-gray-800">Pago de {nombre}{t.moneda !== 'ARS' ? ` (${t.moneda})` : ''}</p>
                <p className="text-[10px] text-gray-400">
                  {fechaCorta(t.fecha.toDate())}
                  {' · '}
                  {estado === 'parcial'
                    ? <><Money value={pagado} currency={t.moneda} animated={false} /> de <Money value={total} currency={t.moneda} animated={false} /></>
                    : <Money value={estado === 'pagado' ? pagado : total} currency={t.moneda} animated={false} />}
                </p>
              </div>
              <span className={`shrink-0 h-6 px-2.5 rounded-full text-[10.5px] font-bold inline-flex items-center ${vencido ? ESTILO_VENCIDO : ESTILO_ESTADO[estado]}`}>
                {vencido ? 'Vencido' : estado === 'pendiente' ? 'Pendiente' : estado === 'parcial' ? 'Parcial' : 'Pagado'}
              </span>
            </button>
          ))}
        </div>
      )}
      {pendientes.length === 0 ? (tarjetasPagadas < tarjetas.length ? null :
        <p className="mt-1.5 text-[11px] text-emerald-600 font-medium inline-flex items-center gap-1"><Check size={12} /> Todo pagado</p>
      ) : (
        <div className="mt-1">
          {pendientes.map((t) => (
            <div key={t.id} className="flex items-center justify-between gap-2 py-1.5 border-b border-hairline last:border-0">
              <div className="min-w-0">
                <p className="truncate text-[12.5px] font-medium text-gray-800">{t.descripcion || getCatFromSettings(t.categoria, s)?.nombre || '-'}</p>
                <p className="text-[10px] text-gray-400">
                  {pagoVencido(t, s)
                    ? <span className="font-semibold text-rose-500">Vencido {fechaCorta(t.fecha.toDate())}</span>
                    : fechaCorta(t.fecha.toDate())}
                  {' · '}<Money value={t.monto} currency={t.moneda} animated={false} />
                </p>
              </div>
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
