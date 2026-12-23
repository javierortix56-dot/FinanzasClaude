'use client'

import { useEffect, useRef } from 'react'
import { AnimatePresence, motion, useAnimate } from 'motion/react'
import { ChevronDown, Unlink, Check, Split, CreditCard } from 'lucide-react'
import { Transaction, Settings, Currency, Tarjeta } from '@finanzas/core/types'
import { getCatFromSettings, formatAmount, fechaCorta } from '@finanzas/core/lib/constants'
import { etiquetaAbono } from '@finanzas/core/lib/tarjetas'
import { toBase, txToBase, txMonth } from '@finanzas/core/lib/currency'
import { useSettingsStore } from '@finanzas/core/store/useSettingsStore'
import { alternarEjecutado } from '@/components/consumos/MarcarPagado'
import { haptic } from '@/lib/haptics'
import Collapse from '@/components/ui/Collapse'
import ProgressBar from '@/components/ui/ProgressBar'
import DrawnCheck from '@/components/ui/DrawnCheck'
import { spring, springPop, pulse } from '@/components/ui/motion'

/** Un egreso dentro de un grupo: si está dividido, montoAsignado < exp.monto */
export interface GroupItem {
  exp: Transaction
  /** Parte asignada a ESTE ingreso, en la moneda del egreso */
  montoAsignado: number
  esParcial: boolean
}

interface Props {
  income: Transaction | null
  /** Grupo de consumos con tarjeta (en lugar de un ingreso) */
  tarjeta?: Tarjeta
  /** Mes en que se pagan los consumos de la tarjeta (etiqueta) */
  mesPago?: string
  items: GroupItem[]
  selectedIds: Set<string>
  onToggleSelect: (id: string) => void
  onEdit: (tx: Transaction) => void
  onDesassign: () => void
  isExpanded: boolean
  onToggleExpand: () => void
  userNames: Record<string, string>
  settings: Settings
  monedaBase: Currency
  /** Egresos que aparecen en un solo grupo: pueden "viajar" de un grupo a otro al asignarse */
  movibles?: Set<string>
}

export default function AssignmentGroup({
  income,
  tarjeta,
  mesPago,
  items,
  selectedIds,
  onToggleSelect,
  onEdit,
  onDesassign,
  isExpanded,
  onToggleExpand,
  settings,
  monedaBase,
  movibles,
}: Props) {
  const { hideAmounts } = useSettingsStore()
  const isUnassigned = income === null && !tarjeta

  // Cuando el grupo recibe egresos (p. ej. con Auto-asignar), el encabezado destella
  const [headerRef, animateHeader] = useAnimate<HTMLDivElement>()
  const prevCount = useRef(items.length)
  useEffect(() => {
    const recibio = items.length > prevCount.current
    prevCount.current = items.length
    if (!recibio || isUnassigned || !headerRef.current) return
    animateHeader(headerRef.current, { backgroundColor: ['rgba(110, 158, 123, 0.18)', 'rgba(110, 158, 123, 0)'] }, { duration: 1.1, ease: 'easeOut' })
  }, [items.length, isUnassigned, animateHeader, headerRef])

  const totalGastado = items.reduce(
    (sum, { exp, montoAsignado }) => sum + toBase(montoAsignado, exp.moneda, monedaBase, settings, txMonth(exp)),
    0
  )
  const incomeBase = income ? txToBase(income, monedaBase, settings) : 0
  const disponible  = incomeBase - totalGastado
  const usedPercent = incomeBase > 0 ? Math.min((totalGastado / incomeBase) * 100, 100) : 0
  const isOver      = disponible < 0

  const barColor = isOver ? '#b4533f' : usedPercent >= 85 ? '#b8873b' : '#4e7d5b'

  const incomeDate = income ? fechaCorta(income.fecha.toDate()) : undefined

  const blur = hideAmounts ? 'blur-sm select-none' : ''

  return (
    <div className={`mx-4 overflow-hidden ${
      isUnassigned
        ? 'mb-3 rounded-2xl bg-amber-500/[0.07]'
        : 'border-b border-hairline'
    }`}>

      {/* ── Card header ── */}
      <div
        ref={headerRef}
        role="button"
        tabIndex={0}
        aria-expanded={isExpanded}
        className={`${isUnassigned ? 'px-3.5' : 'px-0.5'} pt-3 pb-3 cursor-pointer select-none rounded-xl`}
        onClick={onToggleExpand}
        onKeyDown={(e) => { if (e.key === 'Enter') onToggleExpand() }}
      >
        <div className="flex items-center gap-2">
          {/* Chevron */}
          <motion.span
            animate={{ rotate: isExpanded ? 0 : -90 }}
            transition={spring}
            className={`flex-shrink-0 inline-flex ${isUnassigned ? 'text-amber-500' : 'text-gray-400'}`}
          >
            <ChevronDown size={16} />
          </motion.span>

          {/* Title + meta */}
          <div className="flex-1 min-w-0">
            {tarjeta ? (
              <>
                <p className="text-[13px] font-semibold text-gray-900 truncate leading-tight flex items-center gap-1.5">
                  <CreditCard size={13} style={{ color: tarjeta.color }} /> {tarjeta.nombre}
                </p>
                <p className="text-[11px] text-gray-400 mt-0.5">
                  {items.length} egreso{items.length !== 1 ? 's' : ''} · se pagan en {mesPago}
                </p>
              </>
            ) : isUnassigned ? (
              <p className="text-[15px] font-bold text-amber-700">Sin asignar</p>
            ) : (
              <>
                <p className="text-[14px] font-semibold text-gray-900 truncate leading-tight">
                  {income!.descripcion || getCatFromSettings(income!.categoria, settings)?.nombre || income!.categoria}
                </p>
                <p className="text-[11px] text-gray-400 mt-0.5">
                  {incomeDate} · <motion.span key={items.length} initial={{ opacity: 0.4, y: -3 }} animate={{ opacity: 1, y: 0 }} className="inline-block">{items.length}</motion.span> egreso{items.length !== 1 ? 's' : ''}
                </p>
              </>
            )}
          </div>

          {/* Right side */}
          <div className="flex-shrink-0 text-right">
            {tarjeta ? (
              <p className={`text-sm font-bold text-gray-700 tabular-nums ${blur}`}>
                {formatAmount(totalGastado, monedaBase)}
              </p>
            ) : isUnassigned ? (
              <>
                <p className={`text-sm font-bold text-amber-600 tabular-nums ${blur}`}>
                  -{formatAmount(totalGastado, monedaBase)}
                </p>
                <p className="text-[11px] text-amber-600/70">
                  {items.length} egreso{items.length !== 1 ? 's' : ''}
                </p>
              </>
            ) : (
              <span className="text-[11px] font-bold tabular-nums px-2 py-0.5 rounded-full" style={{ color: barColor, backgroundColor: barColor + '18' }}>
                {Math.round(usedPercent)}%
              </span>
            )}
          </div>

          {/* Desasignar grupo */}
          {!isUnassigned && items.length > 0 && (
            <motion.button
              whileTap={{ scale: 0.85 }}
              onClick={(e) => { e.stopPropagation(); onDesassign() }}
              className="flex-shrink-0 w-8 h-8 -mr-1 flex items-center justify-center rounded-full text-gray-300 hover:bg-rose-500/10 hover:text-rose-500 transition-colors"
              title="Desasignar todos"
              aria-label="Desasignar todos"
            >
              <Unlink size={14} />
            </motion.button>
          )}
        </div>

        {/* ── Barra de progreso ── */}
        {!isUnassigned && incomeBase > 0 && (
          <div className="mt-2 pl-6">
            <ProgressBar value={usedPercent} color={barColor} height={5} />
            <div className="flex justify-between items-baseline mt-1">
              <span className="text-[11px] text-gray-400">
                Ingreso{' '}
                <span className={`font-semibold text-emerald-600 tabular-nums ${blur}`}>
                  +{formatAmount(incomeBase, monedaBase)}
                </span>
              </span>
              <span className={`text-[11px] font-semibold ${isOver ? 'text-rose-500' : 'text-gray-500'}`}>
                {isOver ? 'Excedido' : 'Disponible'}{' '}
                <span className={`tabular-nums ${blur}`}>{formatAmount(Math.abs(disponible), monedaBase)}</span>
              </span>
            </div>
          </div>
        )}
      </div>

      {/* ── Expense list ── */}
      <Collapse open={isExpanded}>
        <div className="border-t border-hairline px-0 py-1 space-y-0.5">
          {items.length === 0 ? (
            <p className="text-xs text-gray-400 px-3 py-2 italic">
              Ningún egreso asignado aún
            </p>
          ) : (
            <AnimatePresence initial={false}>
            {items.map(({ exp, montoAsignado, esParcial }) => {
              const cat = getCatFromSettings(exp.categoria, settings)
              const isSelected = selectedIds.has(exp.id!)
              const dateStr = fechaCorta(exp.fecha.toDate())

              return (
                <motion.div
                  key={exp.id}
                  // Si el egreso está en un solo grupo, al asignarse viaja de "Sin asignar" a su ingreso
                  layoutId={movibles?.has(exp.id!) ? `asg-${exp.id}` : undefined}
                  layout="position"
                  initial={{ opacity: 0, x: -10 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: 28, height: 0, paddingTop: 0, paddingBottom: 0, transition: { duration: 0.28, ease: [0.4, 0, 0.2, 1] } }}
                  transition={{ layout: { type: 'spring', stiffness: 320, damping: 32 }, duration: 0.25 }}
                  className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-2xl transition-colors ${
                    isSelected ? 'bg-primary/[0.08]' : 'hover:bg-gray-500/[0.05]'
                  }`}
                >
                  {/* Checkbox — solo selección */}
                  <button
                    type="button"
                    onClick={() => onToggleSelect(exp.id!)}
                    aria-label={isSelected ? 'Quitar de la selección' : 'Seleccionar'}
                    className={`hit-44 w-5 h-5 rounded-full border-2 flex-shrink-0 flex items-center justify-center transition-colors ${
                      isSelected ? 'bg-primary border-primary' : 'border-gray-300'
                    }`}
                  >
                    <AnimatePresence>
                      {isSelected && (
                        <motion.span initial={{ scale: 0 }} animate={{ scale: 1 }} exit={{ scale: 0 }} transition={springPop} className="inline-flex">
                          <Check size={11} strokeWidth={3.5} className="text-white" />
                        </motion.span>
                      )}
                    </AnimatePresence>
                  </button>

                  {/* Color de categoría */}
                  <span className="w-1 self-stretch rounded-full flex-shrink-0" style={{ backgroundColor: cat?.color ?? '#94a3b8' }} />

                  {/* Description + meta — abre edición */}
                  <button
                    type="button"
                    onClick={() => onEdit(exp)}
                    className="flex-1 min-w-0 text-left"
                  >
                    <p className={`text-xs font-semibold truncate ${exp.ejecutado ? 'text-gray-600' : 'text-gray-900'}`}>
                      <span className="tachable" data-on={!!exp.ejecutado}>{exp.descripcion || cat?.nombre || exp.categoria}{etiquetaAbono(exp)}</span>
                    </p>
                    <p className="text-[11px] text-gray-400 mt-px flex items-center gap-1 min-w-0">
                      <span className="truncate">{dateStr}{cat ? ` · ${cat.nombre}` : ''}</span>
                      {esParcial && (
                        <span className="inline-flex items-center gap-0.5 px-1.5 py-px rounded-full bg-primary/10 text-primary font-semibold flex-shrink-0">
                          <Split size={9} /> dividido
                        </span>
                      )}
                    </p>
                  </button>

                  {/* Amount + status */}
                  <div className="flex-shrink-0 flex items-center gap-2">
                    <div className="text-right">
                      <p className={`text-xs font-bold text-rose-500 tabular-nums ${blur}`}>
                        <span className="tachable" data-on={!!exp.ejecutado}>-{formatAmount(toBase(montoAsignado, exp.moneda, monedaBase, settings, txMonth(exp)), monedaBase)}</span>
                      </p>
                      {esParcial && (
                        <p className={`text-[10px] text-gray-400 tabular-nums leading-tight ${blur}`}>
                          de {formatAmount(txToBase(exp, monedaBase, settings), monedaBase)}
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); haptic('light'); alternarEjecutado(exp, settings) }}
                      className="hit-44 p-1 -m-1 flex-shrink-0 inline-flex"
                      title={exp.ejecutado ? 'Marcar pendiente' : 'Marcar ejecutado'}
                      aria-label={exp.ejecutado ? 'Marcar pendiente' : 'Marcar ejecutado'}
                    >
                      <motion.span
                        className={`w-4 h-4 rounded-full flex items-center justify-center border transition-colors duration-200 ${exp.ejecutado ? 'bg-emerald-500 border-emerald-500' : 'border-gray-300'}`}
                        animate={{ scale: exp.ejecutado ? [1, 1.25, 1] : 1 }}
                        transition={pulse}
                      >
                        <DrawnCheck on={!!exp.ejecutado} size={10} strokeWidth={3.5} />
                      </motion.span>
                    </button>
                  </div>
                </motion.div>
              )
            })}
            </AnimatePresence>
          )}
        </div>
      </Collapse>
    </div>
  )
}
