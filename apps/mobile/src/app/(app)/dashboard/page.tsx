'use client'

import { useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowDownRight, ArrowUpRight, Search, X } from 'lucide-react'
import { useAuthStore } from '@finanzas/core/store/useAuthStore'
import { useSettingsStore } from '@finanzas/core/store/useSettingsStore'
import { useTransactionStore } from '@finanzas/core/store/useTransactionStore'
import TAccountView from '@/components/transactions/TAccountView'
import AssignmentTab from '@/components/assignment/AssignmentTab'
import { toBase, txToBase } from '@finanzas/core/lib/currency'
import { DEFAULT_SETTINGS } from '@finanzas/core/lib/settings'
import { Currency } from '@finanzas/core/types'
import { Money } from '@/components/ui/AnimatedNumber'
import RollingMoney from '@/components/ui/RollingMoney'
import MonthTransition from '@/components/ui/MonthTransition'
import Segmented from '@/components/ui/Segmented'
import { MonthSwitcher, PrivacyToggle } from '@/components/ui/PageHeader'
import { easeOut } from '@/components/ui/motion'
import Collapse from '@/components/ui/Collapse'
import { cuentaEnCaja } from '@finanzas/core/lib/tarjetas'
import AvisoCierre from '@/components/consumos/AvisoCierre'
import { usePestana } from '@/lib/pestana'

type MainTab = 'movimientos' | 'asignacion'
const MAIN_TABS: MainTab[] = ['movimientos', 'asignacion']

export default function DashboardPage() {
  const { monedaBase } = useAuthStore()
  const { settings } = useSettingsStore()
  const { transactions, currentMonth, prevMonth, nextMonth } = useTransactionStore()

  const [mainTab, setMainTab] = usePestana<MainTab>('resumen', MAIN_TABS, 'movimientos')
  const [search, setSearch]   = useState('')
  const [buscando, setBuscando] = useState(false)
  // Hero compacto cuando se desplaza la lista (con histéresis para no "temblar")
  const [compact, setCompact] = useState(false)
  function handleListScroll(y: number) {
    setCompact((c) => (c ? y > 8 : y > 40))
  }

  const s    = settings ?? DEFAULT_SETTINGS
  const base = monedaBase as Currency

  const totalIngresos = transactions
    .filter((t) => t.tipo === 'ingreso')
    .reduce((sum, t) => sum + txToBase(t, base, s), 0)

  // Caja: los consumos con tarjeta salen el mes siguiente (en el pago)
  const totalEgresos = transactions
    .filter((t) => t.tipo === 'egreso' && cuentaEnCaja(t))
    .reduce((sum, t) => sum + txToBase(t, base, s), 0)

  const balance    = totalIngresos - totalEgresos
  const balanceUSD = toBase(balance, base, 'USD', s, currentMonth)
  const pctGastado = totalIngresos > 0 ? Math.min((totalEgresos / totalIngresos) * 100, 100) : 0
  const pctColor   = pctGastado >= 90 ? 'var(--expense)' : pctGastado >= 70 ? 'var(--unassigned)' : 'var(--income)'

  return (
    <div className="flex flex-col h-full">

      {/* ── Top bar: marca · mes · privacidad ── */}
      <header className="flex items-center gap-2 px-4 pt-[max(2.75rem,env(safe-area-inset-top))] pb-3 flex-shrink-0">
        <div className="w-9 h-9 rounded-[12px] bg-brand shadow-soft flex items-center justify-center flex-shrink-0">
          <span className="text-white font-black text-[11px] tracking-tight">J&amp;M</span>
        </div>
        <div className="flex-1 flex justify-center">
          <MonthSwitcher month={currentMonth} onPrev={prevMonth} onNext={nextMonth} />
        </div>
        <PrivacyToggle />
      </header>

      {/* ── Balance del mes: número grande sobre el fondo, sin tarjeta ── */}
      <motion.section
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={easeOut}
        layout
        className="relative px-5 pb-2 flex-shrink-0"
        onClick={() => { if (compact) setCompact(false) }}
      >
        <p className="text-[13px] text-gray-500">Balance del mes</p>

        <div className="flex items-baseline gap-2 min-w-0 flex-wrap">
          <motion.p
            layout="position"
            animate={{ fontSize: compact ? '24px' : '36px' }}
            transition={{ type: 'spring', stiffness: 300, damping: 30 }}
            className="leading-tight font-bold tracking-[-0.03em] text-gray-900 tabular-nums truncate"
          >
            <RollingMoney value={balance} currency={base} />
          </motion.p>
          <p className="text-[14px] font-medium text-gray-500 whitespace-nowrap tabular-nums">
            ≈ <Money value={balanceUSD} currency="USD" />
          </p>
        </div>

        <Collapse open={!compact}>
        {/* Ingresos y egresos en una línea */}
        <p className="text-[13px] text-gray-500 mt-1 flex items-center gap-x-1.5 flex-wrap tabular-nums min-w-0">
          <span className="inline-flex items-center gap-0.5 whitespace-nowrap">
            <ArrowUpRight size={13} className="text-emerald-600" /> Ingresos <span className="font-semibold text-gray-700"><Money value={totalIngresos} currency={base} /></span>
          </span>
          <span aria-hidden>·</span>
          <span className="inline-flex items-center gap-0.5 whitespace-nowrap">
            <ArrowDownRight size={13} className="text-rose-500" /> Egresos <span className="font-semibold text-gray-700"><Money value={totalEgresos} currency={base} /></span>
          </span>
        </p>

        {/* % del ingreso gastado */}
        <div className="mt-2 flex items-center gap-2.5">
          <div className="flex-1 h-1 rounded-full bg-gray-500/15 overflow-hidden">
            <motion.div
              className="h-full rounded-full transition-colors duration-500"
              style={{ backgroundColor: pctColor }}
              initial={{ width: 0 }}
              animate={{ width: `${pctGastado}%` }}
              // Resorte con un poco de rebote; el color cambia suave al cruzar 70 % y 90 %
              transition={{ type: 'spring', stiffness: 140, damping: 13 }}
            />
          </div>
          <span className="text-[12px] font-semibold tabular-nums whitespace-nowrap" style={{ color: pctColor }}>
            {totalIngresos > 0 ? `${Math.round(pctGastado)}% gastado` : 'Sin ingresos'}
          </span>
        </div>
        </Collapse>

        {/* Tipos de cambio */}
        <p className="text-[12px] text-gray-500 tabular-nums mt-1.5">
          US$1 = ARS {s.tipoCambio.ARS_USD.toLocaleString('es-AR', { maximumFractionDigits: 0 })} · COP {s.tipoCambio.COP_USD.toLocaleString('es-AR', { maximumFractionDigits: 0 })}
        </p>
      </motion.section>

      {/* Aviso de cierre del mes anterior (solo los primeros días) */}
      <Collapse open={!compact} className="flex-shrink-0">
        <AvisoCierre />
      </Collapse>

      {/* ── Pestañas + contenido, sobre el fondo plano ── */}
      <section className="flex-1 min-h-0 overflow-hidden flex flex-col">
        <div className="px-4 pt-2 pb-1.5 flex-shrink-0 space-y-1.5">
          <div className="flex items-center gap-2">
            <Segmented
              id="dashboard-tab"
              size="md"
              className="flex-1"
              value={mainTab}
              onChange={(t) => { setMainTab(t); setCompact(false) }}
              options={[
                { value: 'movimientos', label: 'Movimientos' },
                { value: 'asignacion',  label: 'Asignación'  },
              ]}
            />
            {/* Búsqueda discreta: un ícono que despliega el campo */}
            {mainTab === 'movimientos' && (
              <button
                type="button"
                onClick={() => { if (buscando) setSearch(''); setBuscando(!buscando) }}
                className={`w-9 h-9 rounded-full flex items-center justify-center flex-shrink-0 transition-colors ${
                  buscando || search ? 'bg-primary/10 text-primary' : 'text-gray-500 hover:bg-gray-500/10'
                }`}
                aria-label={buscando ? 'Cerrar búsqueda' : 'Buscar movimientos'}
                aria-expanded={buscando}
              >
                {buscando ? <X size={18} /> : <Search size={18} />}
              </button>
            )}
          </div>

          <AnimatePresence>
            {mainTab === 'movimientos' && (buscando || search) && (
              <motion.div
                key="search"
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.22 }}
                className="overflow-hidden"
              >
                <label className="flex items-center gap-2 h-8 border-b border-hairline px-1 focus-within:border-primary/40 transition-colors">
                  <Search size={14} className="text-gray-400 flex-shrink-0" />
                  <input
                    autoFocus
                    placeholder="Buscar movimientos"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    className="flex-1 min-w-0 bg-transparent text-sm outline-none text-gray-900 placeholder:text-gray-400"
                  />
                  <AnimatePresence>
                    {search && (
                      <motion.button
                        initial={{ scale: 0 }} animate={{ scale: 1 }} exit={{ scale: 0 }}
                        type="button"
                        onClick={() => setSearch('')}
                        className="w-5 h-5 rounded-full bg-gray-400/30 flex items-center justify-center"
                        aria-label="Limpiar búsqueda"
                      >
                        <X size={11} className="text-gray-600" />
                      </motion.button>
                    )}
                  </AnimatePresence>
                </label>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={mainTab}
            initial={{ opacity: 0, x: mainTab === 'movimientos' ? -16 : 16 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: mainTab === 'movimientos' ? 16 : -16 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            className="flex-1 min-h-0 overflow-hidden flex flex-col"
          >
            <MonthTransition month={currentMonth}>
              {mainTab === 'movimientos'
                ? <TAccountView search={search} onScrollY={handleListScroll} />
                : <AssignmentTab onScrollY={handleListScroll} />
              }
            </MonthTransition>
          </motion.div>
        </AnimatePresence>
      </section>
    </div>
  )
}
