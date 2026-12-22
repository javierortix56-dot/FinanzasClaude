'use client'

import { memo, useCallback, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion, useMotionValue, useTransform, type PanInfo } from 'motion/react'
import { Check, TrendingUp, TrendingDown, Trash2, AlertCircle, Plus } from 'lucide-react'
import { useTransactionStore } from '@finanzas/core/store/useTransactionStore'
import { useSettingsStore } from '@finanzas/core/store/useSettingsStore'
import { useUIStore } from '@finanzas/core/store/useUIStore'
import { useAuthStore } from '@finanzas/core/store/useAuthStore'
import { Transaction, Currency, Settings } from '@finanzas/core/types'
import { getCatFromSettings, formatAmount, formatEntero, fechaCorta } from '@finanzas/core/lib/constants'
import { pagoVencido } from '@finanzas/core/lib/pagosMes'
import { txToBase } from '@finanzas/core/lib/currency'
import { DEFAULT_SETTINGS } from '@finanzas/core/lib/settings'
import { esCupo } from '@finanzas/core/lib/modoGasto'
import { alternarEjecutado } from '@/components/consumos/MarcarPagado'
import { Money } from '@/components/ui/AnimatedNumber'
import DrawnCheck from '@/components/ui/DrawnCheck'
import { springPop, stagger, pulse } from '@/components/ui/motion'
import { cuentaEnCaja, dividirPorAbonos, esConsumoTarjeta, etiquetaAbono, faltaAsignar, movimientoDeFila, tarjetaDe } from '@finanzas/core/lib/tarjetas'
import { deleteTransactionsWithUndo } from '@/lib/undo'
import { haptic } from '@/lib/haptics'
import { CategoryIcon } from '@/lib/categoryIcons'

/** Distancia de arrastre (px) que dispara la acción del swipe */
const SWIPE_THRESHOLD = 64

interface TxRowProps {
  tx: Transaction
  hideAmounts: boolean
  settings: Settings | null
  monedaBase: Currency
  /** Etiqueta del ingreso al que está asignado el egreso (resuelta en el padre) */
  linkedLabel: string | null
  onEdit: (tx: Transaction) => void
}

// memo + linkedLabel resuelto en el padre: cada fila ya no se suscribe al
// store completo ni re-renderiza cuando cambia cualquier otro movimiento.
const TxRow = memo(function TxRow({ tx, hideAmounts, settings, monedaBase, linkedLabel, onEdit, index }: TxRowProps & { index: number }) {
  const cat = getCatFromSettings(tx.categoria, settings)
  const isIngreso = tx.tipo === 'ingreso'
  const dateStr = fechaCorta(tx.fecha.toDate())
  const vencido = pagoVencido(tx, settings ?? DEFAULT_SETTINGS)
  const dotColor = cat?.color ?? (isIngreso ? '#4e7d5b' : '#b4533f')
  const montoBase = txToBase(tx, monedaBase, settings ?? DEFAULT_SETTINGS)
  const blur = hideAmounts ? 'blur-[5px] select-none' : ''
  // Gasto con cupo: no se tilda, se llena con lo que se registra
  const cupo = tx.tipo === 'egreso' && !tx.pagoTarjeta && !tx.ejecutado && esCupo(tx.categoria, settings ?? DEFAULT_SETTINGS)

  // Swipe: derecha = marcar pagado/pendiente (o registrar, si tiene cupo) · izquierda = eliminar (con Deshacer)
  const x = useMotionValue(0)
  const rightOpacity = useTransform(x, [12, SWIPE_THRESHOLD], [0, 1])
  const leftOpacity  = useTransform(x, [-12, -SWIPE_THRESHOLD], [0, 1])
  const iconScale    = useTransform(x, [-SWIPE_THRESHOLD * 1.4, -SWIPE_THRESHOLD, 0, SWIPE_THRESHOLD, SWIPE_THRESHOLD * 1.4], [1.15, 1, 0.6, 1, 1.15])
  const dragged = useRef(false)
  const armed = useRef(false)
  // Al cruzar el umbral el ícono "salta": indica que al soltar se ejecuta la acción
  const [listo, setListo] = useState(false)

  function handleDrag(_: unknown, info: PanInfo) {
    dragged.current = true
    const past = Math.abs(info.offset.x) > SWIPE_THRESHOLD
    if (past !== armed.current) {
      armed.current = past
      setListo(past)
      if (past) haptic('light')
    }
  }

  function handleDragEnd(_: unknown, info: PanInfo) {
    armed.current = false
    setListo(false)
    // El click que sigue al soltar no debe abrir el editor
    setTimeout(() => { dragged.current = false }, 0)
    if (info.offset.x > SWIPE_THRESHOLD) {
      haptic('success')
      alternarEjecutado(tx, settings ?? DEFAULT_SETTINGS)
    } else if (info.offset.x < -SWIPE_THRESHOLD) {
      deleteTransactionsWithUndo([tx]).catch((err) => {
        console.error('[swipe] delete error:', err)
        useUIStore.getState().showToast('No se pudo eliminar', 'error')
      })
    }
  }

  return (
    <motion.div
      layout="position"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: tx.ejecutado ? 0.5 : 1, y: 0 }}
      exit={{ opacity: 0, height: 0, marginBottom: 0, transition: { duration: 0.2 } }}
      transition={{ duration: 0.28, delay: stagger(index), ease: [0.22, 1, 0.36, 1] }}
      className="relative w-full min-w-0 border-b border-hairline last:border-b-0"
    >
      {/* Acciones que aparecen detrás de la fila al deslizar */}
      <motion.div
        aria-hidden
        style={{ opacity: rightOpacity }}
        className="absolute inset-0 bg-emerald-500 flex items-center gap-1.5 pl-3 text-white"
      >
        <motion.span style={{ scale: iconScale }} className="inline-flex">
          <motion.span animate={{ scale: listo ? 1.3 : 1, rotate: listo ? -8 : 0 }} transition={springPop} className="inline-flex"><Check size={18} strokeWidth={3} /></motion.span>
        </motion.span>
        <motion.span animate={{ opacity: listo ? 1 : 0.7, x: listo ? 2 : 0 }} transition={springPop} className="text-[11px] font-bold">
          {cupo ? 'Registrar' : tx.ejecutado ? 'Pendiente' : 'Pagado'}
        </motion.span>
      </motion.div>
      <motion.div
        aria-hidden
        style={{ opacity: leftOpacity }}
        className="absolute inset-0 bg-rose-500 flex items-center justify-end gap-1.5 pr-3 text-white"
      >
        <motion.span animate={{ opacity: listo ? 1 : 0.7, x: listo ? -2 : 0 }} transition={springPop} className="text-[11px] font-bold">Borrar</motion.span>
        <motion.span style={{ scale: iconScale }} className="inline-flex">
          <motion.span animate={{ scale: listo ? 1.3 : 1, rotate: listo ? 8 : 0 }} transition={springPop} className="inline-flex"><Trash2 size={17} /></motion.span>
        </motion.span>
      </motion.div>

    <motion.div
      role="button"
      tabIndex={0}
      aria-label={`${tx.descripcion || cat?.nombre || 'Movimiento'}. Deslice a la derecha para marcar pagado, a la izquierda para eliminar.`}
      onClick={() => { if (!dragged.current) onEdit(tx) }}
      onKeyDown={(e) => { if (e.key === 'Enter') onEdit(tx) }}
      drag="x"
      dragDirectionLock
      dragConstraints={{ left: 0, right: 0 }}
      dragElastic={0.55}
      dragSnapToOrigin
      onDrag={handleDrag}
      onDragEnd={handleDragEnd}
      style={{ x }}
      whileTap={{ scale: 0.98 }}
      className="relative w-full min-w-0 text-left pl-6 pr-1 py-1.5 bg-background transition-colors overflow-hidden cursor-pointer"
    >

      <div className="flex items-center justify-between gap-1 min-w-0">
        <p className="text-[12.5px] font-semibold text-gray-900 line-clamp-2 break-words leading-tight flex-1 min-w-0">
          <span className="tachable" data-on={!!tx.ejecutado}>{tx.descripcion || cat?.nombre || '-'}{etiquetaAbono(tx)}</span>
        </p>
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); haptic('light'); alternarEjecutado(tx, settings ?? DEFAULT_SETTINGS) }}
          className="hit-44 p-1 flex-shrink-0 inline-flex absolute left-0 top-1.5"
          title={cupo ? 'Registrar gasto (cupo)' : tx.ejecutado ? 'Marcar pendiente' : 'Marcar pagado'}
          aria-label={cupo ? 'Registrar gasto (cupo)' : tx.ejecutado ? 'Marcar pendiente' : 'Marcar pagado'}
        >
          {cupo ? (
            // Cupo: círculo punteado en el mismo lugar que el tilde; la etiqueta va en el renglón de la fecha
            <span className="w-4 h-4 rounded-full border-[1.5px] border-dashed border-primary/70 flex items-center justify-center text-primary"><Plus size={9} strokeWidth={3.5} /></span>
          ) : (
          <motion.span
            className={`w-4 h-4 rounded-full flex items-center justify-center border-[1.5px] transition-colors duration-200 ${
              tx.ejecutado ? 'bg-primary border-primary' : 'border-gray-400'
            }`}
            animate={{ scale: tx.ejecutado ? [1, 1.25, 1] : 1 }}
            transition={pulse}
          >
            <DrawnCheck on={!!tx.ejecutado} size={9} strokeWidth={3.5} />
          </motion.span>
          )}
        </button>
        {/* Monto en la moneda base, sin el código: ya lo indica el total de la columna */}
        <p className={`text-[12.5px] font-semibold tabular-nums leading-tight flex-shrink-0 ${
          isIngreso ? 'text-emerald-600' : esConsumoTarjeta(tx) ? 'text-gray-400' : 'text-gray-900'
        } ${blur}`}>
          <span className="tachable" data-on={!!tx.ejecutado}>{formatEntero(montoBase)}</span>
        </p>
      </div>


      <div className="flex items-center justify-between flex-wrap mt-0.5 gap-x-1.5 min-w-0">
        <span className="text-[10.5px] text-gray-400 flex-shrink-0 inline-flex items-center gap-1">
          {/* Vencido: ícono de alerta y fecha en rojo, para que entre junto a la asignación */}
          {vencido
            ? <span className="font-semibold text-rose-500 inline-flex items-center gap-1" title={`Vencido ${dateStr}`} aria-label={`Vencido ${dateStr}`}><AlertCircle size={10} strokeWidth={2.5} className="flex-shrink-0" />{dateStr}</span>
            : <><span style={{ color: dotColor }} className="inline-flex flex-shrink-0"><CategoryIcon cat={cat} size={10} /></span>{dateStr}</>}
          {cupo && <span className="h-3.5 px-1 rounded-full bg-primary/12 text-primary text-[8.5px] font-bold uppercase tracking-wide inline-flex items-center flex-shrink-0">cupo</span>}
        </span>
        {/* Movimiento en otra moneda: monto original y tipo de cambio aplicado; si no entra, baja de renglón */}
        {tx.moneda !== monedaBase && (
          <span className={`text-[10.5px] text-gray-400 tabular-nums whitespace-nowrap ${blur}`}>
            {formatAmount(tx.monto, tx.moneda)}
            {tx.monto ? <span className="opacity-80"> × {formatTasa(Math.abs(montoBase / tx.monto))}</span> : null}
          </span>
        )}
        {tx.tipo === 'egreso' && (
          linkedLabel
            ? <span className={`text-[10.5px] font-semibold truncate flex-1 basis-0 min-w-[2.5rem] text-right ${linkedLabel.endsWith(' · parcial') ? 'text-amber-500' : 'text-primary'}`}>→ {linkedLabel}</span>
            : <span className="text-[10.5px] font-semibold text-amber-500 flex-shrink-0">Sin asignar</span>
        )}
      </div>
    </motion.div>
    </motion.div>
  )
})

/** Tipo de cambio: entero si es grande (1.450), con decimales si es chico (0,32) */
function formatTasa(n: number): string {
  return new Intl.NumberFormat('es-AR', { maximumFractionDigits: n >= 100 ? 0 : n >= 1 ? 2 : 4 }).format(n)
}

function SkeletonRows() {
  return (
    <div className="space-y-1.5">
      {Array.from({ length: 5 }).map((_, i) => (
        <div key={i} className="border-b border-hairline px-1 py-2.5 space-y-2">
          <div className="skeleton h-2.5 rounded-full w-3/4" />
          <div className="skeleton h-3 rounded-full w-1/2" />
          <div className="skeleton h-2 rounded-full w-1/4" />
        </div>
      ))}
    </div>
  )
}

function EmptyState({ tipo }: { tipo: 'ingreso' | 'egreso' }) {
  const isIngreso = tipo === 'ingreso'
  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.95 }}
      animate={{ opacity: 1, scale: 1 }}
      className="flex flex-col items-center justify-center py-10 px-3 text-center"
    >
      <div className={`w-12 h-12 rounded-2xl flex items-center justify-center mb-2.5 ${
        isIngreso ? 'bg-emerald-500/10' : 'bg-rose-500/10'
      }`}>
        {isIngreso
          ? <TrendingUp size={22} className="text-emerald-500" />
          : <TrendingDown size={22} className="text-rose-500" />
        }
      </div>
      <p className="text-xs font-semibold text-gray-500">
        Sin {isIngreso ? 'ingresos' : 'egresos'}
      </p>
      <p className="text-[11px] text-gray-400 mt-0.5">Tocá + para agregar</p>
    </motion.div>
  )
}

interface Props {
  search?: string
  /** Posición de scroll de la columna que se está desplazando (para compactar el hero) */
  onScrollY?: (y: number) => void
}

export default function TAccountView({ search = '', onScrollY }: Props) {
  const { transactions, isLoading } = useTransactionStore()
  const { settings, hideAmounts } = useSettingsStore()
  const { openEditModal } = useUIStore()
  const { monedaBase } = useAuthStore()
  const s = settings ?? DEFAULT_SETTINGS
  const base = monedaBase as Currency

  const filtered = useMemo(() => {
    if (!search.trim()) return transactions
    const q = search.toLowerCase()
    return transactions.filter((t) => {
      const cat = getCatFromSettings(t.categoria, settings)
      return (
        t.descripcion.toLowerCase().includes(q) ||
        (cat?.nombre ?? '').toLowerCase().includes(q) ||
        t.moneda.toLowerCase().includes(q)
      )
    })
  }, [transactions, search, settings])

  const ingresos = useMemo(
    () => filtered.filter((t) => t.tipo === 'ingreso').sort((a, b) => a.fecha.toDate().getTime() - b.fecha.toDate().getTime()),
    [filtered],
  )
  // Un pago de tarjeta con varios abonos se lista como una fila por abono
  const egresos = useMemo(
    () => dividirPorAbonos(filtered.filter((t) => t.tipo === 'egreso')).sort((a, b) => a.fecha.toDate().getTime() - b.fecha.toDate().getTime()),
    [filtered],
  )

  const totalIngresos = useMemo(
    () => ingresos.reduce((sum, t) => sum + txToBase(t, base, s), 0),
    [ingresos, base, s],
  )
  // Los consumos con tarjeta se listan pero no suman: se pagan el mes siguiente
  const totalEgresos = useMemo(
    () => egresos.filter(cuentaEnCaja).reduce((sum, t) => sum + txToBase(t, base, s), 0),
    [egresos, base, s],
  )

  // Etiqueta del/los ingreso(s) asignados por id, resuelta una sola vez por render.
  // Egresos divididos muestran el primer ingreso + "+N".
  const linkedLabels = useMemo(() => {
    const byId = new Map(transactions.map((t) => [t.id, t]))
    const ingresoIds = new Set(transactions.filter((t) => t.tipo === 'ingreso').map((t) => t.id))
    const labels = new Map<string, string>()
    for (const t of [...transactions, ...egresos.filter((e) => e.abonoDe)]) {
      const tarjeta = esConsumoTarjeta(t) ? tarjetaDe(t.tarjetaId, settings) : undefined
      if (tarjeta) { labels.set(t.id!, tarjeta.nombre); continue }
      if (t.tipo !== 'egreso' || t.asignaciones.length === 0) continue
      const linked = t.asignaciones
        .map((a) => byId.get(a.ingresoId))
        .filter((ing): ing is Transaction => !!ing)
      if (linked.length === 0) continue
      const first = linked[0]
      let label = first.descripcion?.trim() || getCatFromSettings(first.categoria, settings)?.nombre || first.categoria
      if (linked.length > 1) label += ` +${linked.length - 1}`
      // Asignado en parte: el resto sigue sin ingreso y se marca
      if (faltaAsignar(t, ingresoIds) > 0) label += ' · parcial'
      labels.set(t.id!, label)
    }
    return labels
  }, [transactions, egresos, settings])

  // La fila de un abono abre su pago
  const editar = useCallback((t: Transaction) => openEditModal(movimientoDeFila(t, transactions)), [openEditModal, transactions])

  return (
    <div className="flex flex-1 min-h-0 overflow-hidden mx-3">
      <Column
        tipo="ingreso"
        count={ingresos.length}
        total={totalIngresos}
        base={base}
        onScrollY={onScrollY}
      >
        {isLoading
          ? <SkeletonRows />
          : ingresos.length === 0
            ? <EmptyState tipo="ingreso" />
            : (
              <AnimatePresence initial={true}>
                {ingresos.map((tx, i) => (
                  <TxRow key={tx.id} index={i} tx={tx} hideAmounts={hideAmounts} settings={settings} monedaBase={base} linkedLabel={null} onEdit={openEditModal} />
                ))}
              </AnimatePresence>
            )
        }
      </Column>

      <div className="w-px bg-gray-900/15 flex-shrink-0" />

      <Column
        tipo="egreso"
        count={egresos.length}
        total={totalEgresos}
        base={base}
        onScrollY={onScrollY}
      >
        {isLoading
          ? <SkeletonRows />
          : egresos.length === 0
            ? <EmptyState tipo="egreso" />
            : (
              <AnimatePresence initial={true}>
                {egresos.map((tx, i) => (
                  <TxRow key={tx.id} index={i} tx={tx} hideAmounts={hideAmounts} settings={settings} monedaBase={base} linkedLabel={linkedLabels.get(tx.id!) ?? null} onEdit={editar} />
                ))}
              </AnimatePresence>
            )
        }
      </Column>
    </div>
  )
}

function Column({ tipo, count, total, base, onScrollY, children }: {
  tipo: 'ingreso' | 'egreso'
  count: number
  total: number
  base: Currency
  onScrollY?: (y: number) => void
  children: React.ReactNode
}) {
  const isIngreso = tipo === 'ingreso'
  return (
    <div className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
      {/* Encabezado con total, separado de las filas por una línea fina */}
      <div className="px-2 pt-0.5 pb-1.5 flex-shrink-0 border-b border-gray-900/15">
        <div className="flex items-center gap-1.5">
          <p className={`text-[13px] font-bold ${isIngreso ? 'text-emerald-600' : 'text-gray-900'}`}>
            {isIngreso ? 'Ingresos' : 'Egresos'} <span className="font-medium text-gray-400">· {count}</span>
          </p>
        </div>
        <p className="text-[12px] font-semibold text-gray-500 tabular-nums mt-0.5 truncate">
          <Money value={total} currency={base} />
        </p>
      </div>
      <div
        // Las filas que se desplazan se desvanecen al llegar al encabezado en vez de cortarse
        className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-2 pb-28 no-scrollbar [mask-image:linear-gradient(to_bottom,transparent_0,#000_10px)] [-webkit-mask-image:linear-gradient(to_bottom,transparent_0,#000_10px)]"
        onScroll={(e) => onScrollY?.(e.currentTarget.scrollTop)}
      >
        {children}
      </div>
    </div>
  )
}
