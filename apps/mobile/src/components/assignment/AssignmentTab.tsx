'use client'

import { useEffect, useRef, useState, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion } from 'motion/react'
import { Zap, X, Unlink2, Sparkles, AlertCircle, CheckCircle2, Trash2 } from 'lucide-react'
import { useTransactionStore } from '@finanzas/core/store/useTransactionStore'
import { useSettingsStore } from '@finanzas/core/store/useSettingsStore'
import { useAuthStore } from '@finanzas/core/store/useAuthStore'
import { useUIStore } from '@finanzas/core/store/useUIStore'
import { updateTransaction } from '@finanzas/core/lib/transactions'
import { deleteTransactionsWithUndo, updateAsignacionesWithUndo, offerUndo } from '@/lib/undo'
import { haptic } from '@/lib/haptics'
import { DEFAULT_SETTINGS } from '@finanzas/core/lib/settings'
import { SHARED_USERS, monthLabel, shiftMonth } from '@finanzas/core/lib/constants'
import { asignarFilasDeAbono, dividirPorAbonos, esConsumoTarjeta, faltaAsignar, movimientoDeFila, tarjetaDe } from '@finanzas/core/lib/tarjetas'
import { planAutoAssign } from '@finanzas/core/lib/autoAssign'
import { Transaction, Currency } from '@finanzas/core/types'
import AssignmentGroup, { GroupItem } from './AssignmentGroup'
import ReassignModal from './ReassignModal'
import { springSoft, stagger } from '@/components/ui/motion'
import { celebrar } from '@/components/ui/Celebracion'

export default function AssignmentTab({ onScrollY }: { onScrollY?: (y: number) => void }) {
  const { transactions, currentMonth } = useTransactionStore()
  const { settings } = useSettingsStore()
  const { monedaBase } = useAuthStore()
  const { openEditModal } = useUIStore()
  const s = settings ?? DEFAULT_SETTINGS
  const base = monedaBase as Currency

  const [selectedIds, setSelectedIds]       = useState<Set<string>>(new Set())
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set(['unassigned']))
  const [reassignOpen, setReassignOpen]     = useState(false)
  const [autoLoading, setAutoLoading]       = useState(false)
  const [unassignLoading, setUnassignLoading] = useState(false)
  const [deleteLoading, setDeleteLoading]   = useState(false)
  const userNames = Object.fromEntries(SHARED_USERS.map((u) => [u.id, u.nombre]))

  const ingresos = useMemo(
    () => transactions.filter((t) => t.tipo === 'ingreso').sort(
      (a, b) => a.fecha.toDate().getTime() - b.fecha.toDate().getTime()
    ),
    [transactions]
  )
  // Movimientos reales (para auto-asignar y desasignar todo)
  const egresosReales = useMemo(
    () => transactions.filter((t) => t.tipo === 'egreso').sort(
      (a, b) => a.fecha.toDate().getTime() - b.fecha.toDate().getTime()
    ),
    [transactions]
  )
  // Lo que se muestra: un pago de tarjeta con varios abonos va como una fila por abono,
  // así el abono pendiente sin ingreso aparece en "Sin asignar"
  const egresos = useMemo(
    () => dividirPorAbonos(egresosReales).sort((a, b) => a.fecha.toDate().getTime() - b.fecha.toDate().getTime()),
    [egresosReales]
  )

  /**
   * Cambia asignaciones con deshacer: las filas de abono cambian el ingreso de
   * su abono; el resto, las asignaciones del movimiento.
   */
  async function cambiarAsignaciones(
    changes: { tx: Transaction; asignaciones: { ingresoId: string; monto: number }[]; tarjetaId?: string | null }[],
    message: string,
  ) {
    const deAbono = changes.filter((c) => c.tx.abonoDe)
    const normales = changes.filter((c) => !c.tx.abonoDe)
    if (deAbono.length === 0) { await updateAsignacionesWithUndo(normales, message); return }
    const deshacerAbonos = await asignarFilasDeAbono(
      deAbono.map((c) => ({ fila: c.tx, ingresoId: c.asignaciones[0]?.ingresoId ?? null })),
      transactions,
    )
    const prev = normales.map(({ tx }) => ({ id: tx.id!, asignaciones: tx.asignaciones, tarjetaId: tx.tarjetaId ?? null }))
    await Promise.allSettled(normales.map(({ tx, asignaciones, tarjetaId }) =>
      updateTransaction(tx.id!, { asignaciones, ...(tarjetaId !== undefined ? { tarjetaId } : {}) })))
    haptic('success')
    offerUndo(message, async () => {
      await deshacerAbonos()
      await Promise.allSettled(prev.map(({ id, asignaciones, tarjetaId }) => updateTransaction(id, { asignaciones, tarjetaId })))
    })
  }

  // Un egreso dividido aparece bajo CADA ingreso al que está asignado, con su
  // monto parcial. Asignaciones huérfanas (ingreso borrado) caen en "Sin asignar".
  // Los consumos con tarjeta van al grupo de su tarjeta (clave `tc:<id>`).
  const groups = useMemo(() => {
    const ingresoIds = new Set(ingresos.map((i) => i.id!))
    const map = new Map<string, { income: Transaction | null; items: GroupItem[] }>()
    ingresos.forEach((inc) => map.set(inc.id!, { income: inc, items: [] }))
    ;(s.tarjetas ?? []).forEach((t) => map.set(`tc:${t.id}`, { income: null, items: [] }))
    map.set('unassigned', { income: null, items: [] })
    egresos.forEach((exp) => {
      const validas = exp.asignaciones.filter((a) => ingresoIds.has(a.ingresoId) && a.monto > 0)
      if (esConsumoTarjeta(exp) && map.has(`tc:${exp.tarjetaId}`)) {
        map.get(`tc:${exp.tarjetaId}`)!.items.push({ exp, montoAsignado: exp.monto, esParcial: false })
        return
      }
      // Lo que falta asignar (todo, o el resto de un egreso dividido) queda en
      // "Sin asignar": la parte pendiente no desaparece. Un pago con abono 0 no necesita ingreso.
      const falta = faltaAsignar(exp, ingresoIds)
      const partes = validas.length + (falta > 0 ? 1 : 0)
      validas.forEach((a) => {
        map.get(a.ingresoId)!.items.push({ exp, montoAsignado: a.monto, esParcial: partes > 1 })
      })
      if (falta > 0) map.get('unassigned')!.items.push({ exp, montoAsignado: falta, esParcial: partes > 1 })
    })
    return map
  }, [ingresos, egresos, s.tarjetas])
  const mesPago = monthLabel(shiftMonth(currentMonth, 1)).split(' de ')[0]

  const totalEgresos       = egresos.length
  const realUnassigned     = groups.get('unassigned')?.items.length ?? 0
  const assignedCount      = totalEgresos - realUnassigned
  const progressPercent    = totalEgresos > 0 ? (assignedCount / totalEgresos) * 100 : 0
  const allAssigned        = realUnassigned === 0 && totalEgresos > 0

  // Celebra solo cuando se pasa de "falta asignar" a "todo asignado" en el mismo
  // mes (no al abrir la pestaña ni al cambiar a un mes que ya estaba completo,
  // ni cuando cargan los datos del mes: la cantidad de egresos tiene que ser la misma)
  const previo = useRef({ mes: currentMonth, completo: allAssigned, total: totalEgresos })
  useEffect(() => {
    const p = previo.current
    if (p.mes === currentMonth && p.total === totalEgresos && !p.completo && allAssigned) celebrar('Todo asignado')
    previo.current = { mes: currentMonth, completo: allAssigned, total: totalEgresos }
  }, [allAssigned, currentMonth, totalEgresos])

  // Auto-asignar: el plan (por fecha: último ingreso cobrado hasta el día del
  // egreso; divide si no alcanza) vive en core y lo comparten mobile y desktop.
  async function autoAssign() {
    const plan = planAutoAssign(ingresos, egresosReales, base, s)
    if (plan.length === 0) return
    setAutoLoading(true)
    const previas = plan.map(({ exp }) => ({ id: exp.id!, asignaciones: exp.asignaciones }))
    try {
      for (const { exp, asignaciones } of plan) {
        await updateTransaction(exp.id!, { asignaciones })
      }
      haptic('success')
      offerUndo(`${plan.length} egreso${plan.length !== 1 ? 's' : ''} asignado${plan.length !== 1 ? 's' : ''}`, async () => {
        await Promise.allSettled(previas.map(({ id, asignaciones }) => updateTransaction(id, { asignaciones })))
      })
    } finally {
      setAutoLoading(false)
    }
  }

  // Desasignar todos
  async function desassignAll() {
    setUnassignLoading(true)
    try {
      const assigned = egresosReales.filter((e) => e.asignaciones.length > 0)
      await updateAsignacionesWithUndo(
        assigned.map((tx) => ({ tx, asignaciones: [] })),
        `${assigned.length} egreso${assigned.length !== 1 ? 's' : ''} desasignado${assigned.length !== 1 ? 's' : ''}`,
      )
    } finally {
      setUnassignLoading(false)
    }
  }

  async function desassignGroup(incomeId: string) {
    const group = groups.get(incomeId)
    if (!group) return
    if (incomeId.startsWith('tc:')) {
      await updateAsignacionesWithUndo(
        group.items.map(({ exp }) => ({ tx: exp, asignaciones: [], tarjetaId: null })),
        'Gastos de la tarjeta desasignados',
      )
      return
    }
    // Quita solo el vínculo con ESTE ingreso; si el egreso estaba dividido,
    // conserva la parte asignada al otro ingreso.
    await cambiarAsignaciones(
      group.items.map(({ exp }) => ({ tx: exp, asignaciones: exp.asignaciones.filter((a) => a.ingresoId !== incomeId) })),
      'Grupo desasignado',
    )
  }

  /**
   * Asignaciones de un egreso al reasignarlo a un ingreso. Si estaba dividido y
   * le faltaba una parte, solo esa parte va al destino (lo ya asignado se conserva);
   * si no, todo el egreso pasa al destino.
   */
  function asignarAIngreso(tx: Transaction, destino: string) {
    const ingresoIds = new Set(ingresos.map((i) => i.id!))
    const validas = tx.asignaciones.filter((a) => ingresoIds.has(a.ingresoId) && a.monto > 0)
    const falta = faltaAsignar(tx, ingresoIds)
    if (validas.length === 0 || falta <= 0) return [{ ingresoId: destino, monto: tx.monto }]
    const misma = validas.find((a) => a.ingresoId === destino)
    return misma
      ? validas.map((a) => (a === misma ? { ...a, monto: Math.round((a.monto + falta) * 100) / 100 } : a))
      : [...validas, { ingresoId: destino, monto: falta }]
  }

  /** Destino: id de ingreso o `tc:<id>` para una tarjeta */
  async function reassignSelected(destino: string) {
    const tarjetaId = destino.startsWith('tc:') ? destino.slice(3) : null
    // Un pago de tarjeta no puede pagarse con otra tarjeta
    const elegidos = egresos.filter((e) => selectedIds.has(e.id!) && !(tarjetaId && e.pagoTarjeta))
    if (elegidos.length) {
      await cambiarAsignaciones(
        elegidos.map((tx) => ({ tx, asignaciones: tarjetaId ? [] : asignarAIngreso(tx, destino), tarjetaId: tx.abonoDe ? undefined : tarjetaId })),
        `${elegidos.length} egreso${elegidos.length !== 1 ? 's' : ''} reasignado${elegidos.length !== 1 ? 's' : ''}`,
      )
    }
    setSelectedIds(new Set())
    setReassignOpen(false)
  }

  async function deleteSelected() {
    setDeleteLoading(true)
    try {
      await deleteTransactionsWithUndo(egresos.filter((e) => selectedIds.has(e.id!)).map((e) => movimientoDeFila(e, transactions)))
      setSelectedIds(new Set())
    } finally {
      setDeleteLoading(false)
    }
  }

  function toggleSelect(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function toggleGroup(key: string) {
    setExpandedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  // Egresos que figuran en un solo grupo (los divididos aparecen en varios y no viajan)
  const movibles = useMemo(() => {
    const vistos = new Map<string, number>()
    groups.forEach((g) => g.items.forEach(({ exp }) => vistos.set(exp.id!, (vistos.get(exp.id!) ?? 0) + 1)))
    return new Set([...vistos].filter(([, n]) => n === 1).map(([id]) => id))
  }, [groups])

  const unassignedExpenses = groups.get('unassigned')?.items ?? []
  const groupEntries = [
    ...ingresos.map((inc) => ({ key: inc.id!, group: groups.get(inc.id!)! })),
    ...(s.tarjetas ?? [])
      .map((t) => ({ key: `tc:${t.id}`, group: groups.get(`tc:${t.id}`)! }))
      .filter((g) => g.group.items.length > 0),
    { key: 'unassigned', group: { income: null, items: unassignedExpenses } },
  ]

  const barGradient = allAssigned
    ? 'linear-gradient(90deg, #a8c6a0, #6e9e7b)'
    : progressPercent >= 50
      ? 'linear-gradient(90deg, #bfd3dc, #e6eef1)'
      : 'linear-gradient(90deg, #d9b97a, #e3a493)'

  return (
    <div className="flex-1 flex flex-col overflow-hidden">

      {/* ── Header — hero card ── */}
      <div className="px-4 pt-1 pb-2 flex-shrink-0">
        <div className="relative pb-3 border-b border-hairline">

          {/* Fila 1: número · badge · spacer · botón auto-asignar */}
          <div className="relative flex items-center gap-2 mb-2.5">
            <p className="text-xl font-bold tabular-nums leading-none flex-shrink-0 text-gray-900">
              {assignedCount}
              <span className="text-gray-400 text-sm font-semibold">/{totalEgresos}</span>
            </p>

            <AnimatePresence mode="wait" initial={false}>
              {allAssigned ? (
                <motion.div key="ok" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/10">
                  <CheckCircle2 size={11} className="text-emerald-600 flex-shrink-0" />
                  <span className="text-[11px] text-emerald-700 font-semibold whitespace-nowrap">Todo asignado</span>
                </motion.div>
              ) : unassignedExpenses.length > 0 ? (
                <motion.div key="pending" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/10">
                  <AlertCircle size={11} className="text-amber-600 flex-shrink-0" />
                  <span className="text-[11px] text-amber-700 font-semibold whitespace-nowrap">{unassignedExpenses.length} sin asignar</span>
                </motion.div>
              ) : null}
            </AnimatePresence>

            <div className="flex-1" />

            <motion.button
              whileTap={{ scale: 0.94 }}
              onClick={autoAssign}
              disabled={autoLoading || unassignedExpenses.length === 0 || ingresos.length === 0}
              className="flex items-center gap-1 px-3.5 h-9 rounded-full bg-primary text-white text-[12px] font-bold disabled:opacity-40 whitespace-nowrap flex-shrink-0"
            >
              {autoLoading
                ? <><Sparkles size={12} className="animate-pulse" /> Asignando…</>
                : <><Zap size={12} /> Auto-asignar</>
              }
            </motion.button>
          </div>

          {/* Fila 2: barra de progreso · % · desasignar */}
          <div className="relative flex items-center gap-2">
            <div className="flex-1 min-w-0 h-1.5 bg-gray-500/15 rounded-full overflow-hidden">
              <motion.div
                className="h-full rounded-full"
                style={{ background: barGradient }}
                initial={{ width: 0 }}
                animate={{ width: `${progressPercent}%` }}
                transition={{ type: 'spring', stiffness: 120, damping: 22 }}
              />
            </div>
            <span className="text-[11px] text-gray-500 font-semibold tabular-nums flex-shrink-0">
              {Math.round(progressPercent)}%
            </span>
            {assignedCount > 0 && (
              <motion.button
                whileTap={{ scale: 0.94 }}
                onClick={desassignAll}
                disabled={unassignLoading}
                className="hit-44 flex items-center gap-1 px-2.5 h-6 rounded-full text-[11px] font-semibold transition-colors flex-shrink-0 whitespace-nowrap bg-gray-500/10 text-gray-600"
              >
                <Unlink2 size={10} />
                Desasignar todo
              </motion.button>
            )}
          </div>
        </div>
      </div>

      {/* ── Groups ── */}
      <div
        // Con selección activa aparece la barra de acciones sobre el dock: se reserva su altura
        className={`flex-1 overflow-y-auto overscroll-contain pt-1 no-scrollbar transition-[padding] duration-200 ${selectedIds.size > 0 ? 'pb-44' : 'pb-28'}`}
        onScroll={(e) => onScrollY?.(e.currentTarget.scrollTop)}
      >
        {egresos.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-center px-6">
            <div className="w-12 h-12 rounded-2xl bg-primary/10 flex items-center justify-center mb-2.5">
              <Zap size={20} className="text-primary" />
            </div>
            <p className="text-gray-500 text-sm font-semibold">No hay egresos este mes</p>
            <p className="text-gray-400 text-xs mt-1">Agregá egresos con el botón +</p>
          </div>
        ) : (
          groupEntries.map(({ key, group }, i) => {
            return (
              <motion.div
                key={key}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.3, delay: stagger(i, 0.04), ease: [0.22, 1, 0.36, 1] }}
              >
                <AssignmentGroup
                  income={group.income}
                  tarjeta={key.startsWith('tc:') ? tarjetaDe(key.slice(3), s) : undefined}
                  mesPago={mesPago}
                  items={group.items}
                  selectedIds={selectedIds}
                  onToggleSelect={toggleSelect}
                  onEdit={(t) => openEditModal(movimientoDeFila(t, transactions))}
                  onDesassign={() => desassignGroup(key)}
                  isExpanded={expandedGroups.has(key)}
                  onToggleExpand={() => toggleGroup(key)}
                  userNames={userNames}
                  settings={s}
                  monedaBase={base}
                  movibles={movibles}
                />
              </motion.div>
            )
          })
        )}
      </div>

      {/* ── Multi-select action bar (portal: queda fuera de los contenedores animados) ── */}
      {typeof document !== 'undefined' && createPortal(
        <AnimatePresence>
          {selectedIds.size > 0 && (
            <motion.div
              initial={{ y: 40, opacity: 0, scale: 0.96 }}
              animate={{ y: 0, opacity: 1, scale: 1 }}
              exit={{ y: 40, opacity: 0, scale: 0.96 }}
              transition={springSoft}
              className="fixed bottom-[calc(max(12px,env(safe-area-inset-bottom))+76px)] inset-x-0 mx-auto w-[calc(100%-24px)] max-w-[366px] glass-strong rounded-[22px] z-30 pl-2 pr-2 py-2 flex items-center gap-2"
            >
              <button onClick={() => setSelectedIds(new Set())} className="w-9 h-9 flex items-center justify-center rounded-full hover:bg-gray-500/10" aria-label="Cancelar selección">
                <X size={18} className="text-gray-500" />
              </button>
              <span className="flex-1 min-w-0 flex items-center gap-1.5 text-[13px] font-semibold text-gray-700 whitespace-nowrap">
                <motion.span
                  key={selectedIds.size}
                  initial={{ scale: 0.6 }}
                  animate={{ scale: 1 }}
                  className="min-w-6 h-6 px-1.5 rounded-full bg-primary text-white text-xs font-bold flex items-center justify-center tabular-nums"
                >
                  {selectedIds.size}
                </motion.span>
                <span className="truncate">selecc.</span>
              </span>
              <motion.button
                whileTap={{ scale: 0.95 }}
                onClick={deleteSelected}
                disabled={deleteLoading}
                className="flex items-center gap-1.5 px-3 h-10 rounded-2xl text-[13px] font-semibold transition-colors whitespace-nowrap bg-rose-500/10 text-rose-500"
              >
                <Trash2 size={14} />
                Eliminar
              </motion.button>
              <motion.button
                whileTap={{ scale: 0.95 }}
                onClick={() => setReassignOpen(true)}
                className="px-3.5 h-10 rounded-2xl bg-brand text-white text-[13px] font-semibold shadow-soft whitespace-nowrap"
              >
                Reasignar
              </motion.button>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body,
      )}

      <ReassignModal
        open={reassignOpen}
        onClose={() => setReassignOpen(false)}
        ingresos={ingresos}
        egresos={egresos}
        userNames={userNames}
        selectedCount={selectedIds.size}
        onReassign={reassignSelected}
        settings={s}
        monedaBase={base}
      />
    </div>
  )
}
