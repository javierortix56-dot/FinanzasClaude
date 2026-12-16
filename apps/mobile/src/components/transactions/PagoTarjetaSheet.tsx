'use client'

import { useEffect, useMemo, useState } from 'react'
import { motion } from 'motion/react'
import { CreditCard, ChevronDown, Check, Plus, Trash2 } from 'lucide-react'
import { useUIStore } from '@finanzas/core/store/useUIStore'
import { useSettingsStore } from '@finanzas/core/store/useSettingsStore'
import { useTransactionStore } from '@finanzas/core/store/useTransactionStore'
import { useAuthStore } from '@finanzas/core/store/useAuthStore'
import {
  abonosDe, agruparPorComercio, detallePago, guardarAbonos, nuevoIdAbono, presentarPago, tarjetaDe, vencimientoDe,
  type DetallePago,
} from '@finanzas/core/lib/tarjetas'
import { formatAmount, getCatFromSettings, monthLabel, shiftMonth, fechaCorta } from '@finanzas/core/lib/constants'
import { DEFAULT_SETTINGS } from '@finanzas/core/lib/settings'
import { toBase, txToBase, txMonth } from '@finanzas/core/lib/currency'
import { evalExpr } from '@finanzas/core/lib/calc'
import { haptic } from '@/lib/haptics'
import Sheet, { FieldLabel, fieldClass } from '@/components/ui/Sheet'
import Collapse from '@/components/ui/Collapse'
import { AbonoTarjeta, Currency, Transaction } from '@finanzas/core/types'

/** Abono en edición: el monto como texto (admite cuentas, p. ej. 1500+320) */
interface AbonoForm extends Omit<AbonoTarjeta, 'monto'> { monto: string }

const isoLocal = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const r2 = (n: number) => Math.round(n * 100) / 100
const tasa = (tem: number) => tem.toLocaleString('es-AR', { maximumFractionDigits: 2 })
const desdePago = (tx: Transaction): AbonoForm[] => abonosDe(tx).map((a) => ({ ...a, monto: String(a.monto) }))

/**
 * Pago automático de una tarjeta: el total no se edita (sale de los consumos,
 * las cuotas y el saldo anterior). Se paga con uno o varios abonos, cada uno
 * con su fecha, su monto, el ingreso del que sale y si ya se pagó. Lo que no
 * se abona pasa al pago del mes siguiente.
 */
export default function PagoTarjetaSheet({ open, pago, onClose }: { open: boolean; pago: Transaction; onClose: () => void }) {
  const showToast = useUIStore((st) => st.showToast)
  const { settings, hideAmounts } = useSettingsStore()
  const { transactions } = useTransactionStore()
  const { monedaBase } = useAuthStore()
  const s = settings ?? DEFAULT_SETTINGS
  const base = monedaBase as Currency
  const p = pago.pagoTarjeta!
  const tarjeta = tarjetaDe(p.tarjetaId, s)
  const siguiente = shiftMonth(p.mes, 1)
  const vencimiento = vencimientoDe(p)
  const minimo = p.resumen?.minimo ?? null
  const blur = hideAmounts ? 'blur-sm' : ''

  const [abonos, setAbonos] = useState<AbonoForm[]>(() => desdePago(pago))
  const [tocado, setTocado] = useState(false)
  const [saving, setSaving] = useState(false)
  /** Renglones abiertos: 'consumos', 'cuotas'… y 'cat:<id>' para cada categoría */
  const [abiertos, setAbiertos] = useState<Set<string>>(() => new Set())
  const verDetalle = abiertos.size > 0
  const alternar = (k: string) => setAbiertos((xs) => {
    const n = new Set(xs)
    if (n.has(k)) n.delete(k); else n.add(k)
    return n
  })
  const [detalle, setDetalle] = useState<DetallePago | null>(null)

  // Al abrir otro pago se reinicia el formulario
  useEffect(() => {
    setAbonos(desdePago(pago))
    setTocado(false)
    setAbiertos(new Set())
    setDetalle(null)
  }, [pago])

  useEffect(() => {
    if (!verDetalle || detalle) return
    let vivo = true
    detallePago(p, s).then((d) => { if (vivo) setDetalle(d) }).catch(() => { if (vivo) setDetalle({ consumos: [], cuotas: [] }) })
    return () => { vivo = false }
  }, [verDetalle, detalle, p, s])

  const montos = abonos.map((a) => evalExpr(a.monto) ?? NaN)
  const validos = montos.every((m) => m > 0)
  const abonado = r2(montos.reduce((x, m) => x + (m > 0 ? m : 0), 0))
  const pagado = r2(abonos.reduce((x, a, i) => x + (a.pagado && montos[i] > 0 ? montos[i] : 0), 0))
  const falta = r2(Math.max(p.total - abonado, 0))
  const demas = r2(Math.max(abonado - p.total, 0))

  // Disponible de cada ingreso sin contar este pago
  const ingresos = useMemo(() => transactions
    .filter((t) => t.tipo === 'ingreso')
    .sort((a, b) => a.fecha.toDate().getTime() - b.fecha.toDate().getTime())
    .map((ing) => {
      const used = transactions
        .filter((t) => t.tipo === 'egreso' && t.id !== pago.id)
        .reduce((sum, t) => sum + t.asignaciones
          .filter((a) => a.ingresoId === ing.id)
          .reduce((x, a) => x + toBase(a.monto, t.moneda, base, s, txMonth(t)), 0), 0)
      return { ing, libre: txToBase(ing, base, s) - used }
    }), [transactions, pago.id, base, s])

  /** Disponible de un ingreso descontando los abonos del formulario (salvo uno) */
  const libreDe = (ingresoId: string, salvo?: string) => {
    const i = ingresos.find((x) => x.ing.id === ingresoId)
    if (!i) return 0
    const enForm = abonos.reduce((x, a, k) => x + (a.id !== salvo && a.ingresoId === ingresoId && montos[k] > 0
      ? toBase(montos[k], p.moneda, base, s, p.mes) : 0), 0)
    return i.libre - enForm
  }
  const nombreIngreso = (ing: Transaction) =>
    ing.descripcion?.trim() || getCatFromSettings(ing.categoria, s)?.nombre || ing.categoria

  function cambiar(id: string, cambio: Partial<AbonoForm>) {
    setTocado(true)
    setAbonos((xs) => xs.map((a) => (a.id === id ? { ...a, ...cambio } : a)))
  }
  function quitar(id: string) {
    setTocado(true)
    setAbonos((xs) => xs.filter((a) => a.id !== id))
  }
  function agregar(monto: number | null) {
    setTocado(true)
    const hoy = isoLocal(new Date())
    // Fecha sugerida: hoy si el pago es de este mes; si no, el vencimiento o la fecha del pago
    const fecha = hoy.slice(0, 7) === p.mes ? hoy : vencimiento ?? isoLocal(pago.fecha.toDate())
    // Ingreso sugerido: el del último abono si todavía alcanza; si no, el que más disponible tiene
    const ultimo = abonos[abonos.length - 1]?.ingresoId ?? null
    const necesita = monto ? toBase(monto, p.moneda, base, s, p.mes) : 0
    const conMas = [...ingresos].sort((a, b) => libreDe(b.ing.id!) - libreDe(a.ing.id!))[0]
    const ingresoId = ultimo && libreDe(ultimo) >= necesita
      ? ultimo
      : conMas && libreDe(conMas.ing.id!) > 0 ? conMas.ing.id! : null
    setAbonos((xs) => [...xs, { id: nuevoIdAbono(), fecha, monto: monto ? String(r2(monto)) : '', ingresoId, pagado: fecha <= hoy }])
  }

  async function handleSave() {
    if (!validos) return
    if (!tocado) { onClose(); return }
    setSaving(true)
    try {
      await guardarAbonos(pago, abonos.map((a, i) => ({
        ...a,
        id: a.id.startsWith('ab_implicito') ? nuevoIdAbono() : a.id,
        monto: r2(montos[i]),
      })))
      haptic('success')
      showToast(falta > 0.005 ? `Abonos guardados · pasan ${formatAmount(falta, p.moneda)} a ${monthLabel(siguiente)}` : 'Pago actualizado')
      onClose()
    } catch (err) {
      console.error(err)
      showToast('Error al guardar', 'error')
    } finally {
      setSaving(false)
    }
  }

  const { lineas, estado, confirmado, saldoPasa, planificado } = presentarPago(p, abonado)

  const footer = (
    <div className="flex gap-2">
      <motion.button whileTap={{ scale: 0.96 }} onClick={onClose} disabled={saving}
        className="h-12 px-4 rounded-2xl bg-gray-500/10 text-sm font-semibold text-gray-600">
        Cancelar
      </motion.button>
      <motion.button whileTap={{ scale: 0.97 }} onClick={handleSave} disabled={saving || !validos}
        className="flex-1 h-12 rounded-2xl text-sm font-bold text-white bg-brand disabled:opacity-40">
        {saving ? 'Guardando…' : 'Guardar'}
      </motion.button>
    </div>
  )

  return (
    <Sheet open={open} onClose={onClose} title="Pago de tarjeta" footer={footer} bodyClassName="px-5 pb-5 space-y-5">
      <div className="flex items-center gap-3">
        <span className="h-10 w-10 shrink-0 rounded-xl flex items-center justify-center text-white" style={{ background: tarjeta?.color ?? '#64748b' }}>
          <CreditCard size={18} />
        </span>
        <div className="min-w-0">
          <p className="text-[15px] font-semibold text-gray-900 truncate">{tarjeta?.nombre ?? 'Tarjeta eliminada'}{p.moneda !== 'ARS' ? ` · ${p.moneda}` : ''}</p>
          <p className="text-xs text-gray-500">
            Pago de {monthLabel(p.mes)}{vencimiento ? ` · vence el ${fechaCorta(vencimiento)}` : ''}
          </p>
        </div>
      </div>

      <div className="rounded-2xl bg-gray-500/[0.06] p-4 space-y-2 text-sm">
        {lineas.map((l) => {
          const abierto = abiertos.has(l.clave)
          return (
            <div key={l.clave}>
              <button type="button" onClick={() => l.monto !== 0 && alternar(l.clave)} aria-expanded={abierto}
                className={`w-full flex items-center justify-between gap-3 text-left ${l.monto === 0 ? 'text-gray-400' : 'text-gray-700'}`}>
                <span className="flex items-center gap-1 min-w-0">
                  <span>{l.label}</span>
                  {l.monto !== 0 && <ChevronDown size={14} className={`shrink-0 text-gray-400 transition-transform ${abierto ? 'rotate-180' : ''}`} />}
                </span>
                <span className={`tabular-nums ${blur}`}>{formatAmount(l.monto, p.moneda)}</span>
              </button>
              <Collapse open={abierto}>
                <div className="mt-1.5 mb-1 space-y-1 border-l-2 border-hairline pl-3 text-xs">
                  {!detalle ? <p className="text-gray-400">Cargando…</p> : (
                    <>
                      {l.clave === 'cuotas' && (detalle.cuotas.length === 0
                        ? <p className="text-gray-400">Sin detalle de las cuotas.</p>
                        : detalle.cuotas.map((c, i) => (
                          <Renglon key={i} texto={`${c.descripcion}${c.numero ? ` · cuota ${c.numero}/${c.totalCuotas}` : ''}`} monto={formatAmount(c.monto, p.moneda)} blur={blur} />
                        )))}
                      {l.clave === 'consumos' && (detalle.consumos.length === 0
                        ? <p className="text-gray-400">Sin consumos registrados ni planificados con la tarjeta.</p>
                        : detalle.consumos.map((g) => {
                          const k = `cat:${g.categoria}`
                          const comercios = agruparPorComercio(g.items)
                          const abre = abiertos.has(k)
                          return (
                            <div key={g.categoria}>
                              <button type="button" onClick={() => alternar(k)} aria-expanded={abre}
                                className="w-full flex items-center justify-between gap-3 text-left text-gray-600">
                                <span className="flex items-center gap-1 min-w-0">
                                  <span className="truncate">{getCatFromSettings(g.categoria, s)?.nombre ?? g.categoria}</span>
                                  <ChevronDown size={12} className={`shrink-0 text-gray-400 transition-transform ${abre ? 'rotate-180' : ''}`} />
                                </span>
                                <span className={`shrink-0 tabular-nums ${blur}`}>{formatAmount(g.monto, p.moneda)}</span>
                              </button>
                              <Collapse open={abre}>
                                <div className="mt-1 mb-1.5 space-y-0.5 pl-3">
                                  {comercios.map((c) => (
                                    <Renglon key={c.nombre} texto={c.nombre}
                                      nota={c.planificado ? (c.cantidad > 1 ? `${c.cantidad} líneas` : undefined) : c.cantidad > 1 ? `${c.cantidad} compras` : undefined}
                                      monto={formatAmount(c.monto, p.moneda)} blur={blur} />
                                  ))}
                                </div>
                              </Collapse>
                            </div>
                          )
                        }))}
                      {l.clave === 'pendiente' && (
                        <p className="text-gray-500">
                          {p.resumen
                            ? `Lo que el resumen de ${monthLabel(p.resumen.periodo)} cobra además de cuotas y consumos: saldo sin pagar, intereses, comisiones e impuestos.`
                            : `Lo que no cubren los abonos del pago de ${monthLabel(shiftMonth(p.mes, -1))}: pasa a este pago.`}
                        </p>
                      )}
                      {l.clave === 'intereses' && (
                        <p className="text-gray-500">
                          Interés de un mes sobre el pendiente{p.temEstimada ? ` (${tasa(p.temEstimada)} % mensual + IVA)` : ''}. Se confirma con el resumen.
                        </p>
                      )}
                      {l.clave === 'ajuste' && <p className="text-gray-500">Diferencia entre el saldo del resumen y lo registrado en la app.</p>}
                    </>
                  )}
                </div>
              </Collapse>
            </div>
          )
        })}
        <div className="flex justify-between border-t border-hairline pt-2 font-semibold text-gray-900">
          <span>Total a pagar</span>
          <span className={`tabular-nums ${blur}`}>{formatAmount(p.total, p.moneda)}</span>
        </div>
        {minimo !== null && minimo > 0 && (
          <div className="flex justify-between gap-3 text-gray-500">
            <span>Pago mínimo</span>
            <span className={`tabular-nums ${blur}`}>{formatAmount(minimo, p.moneda)}</span>
          </div>
        )}
        <p className={`text-[11px] font-semibold ${confirmado ? 'text-emerald-600' : 'text-gray-400'}`}>{estado}</p>
        {planificado !== null && <p className="text-[11px] text-gray-500">Planificó pagar <span className={blur}>{formatAmount(planificado, p.moneda)}</span></p>}
      </div>

      <div className="space-y-2.5">
        <FieldLabel hint={<span className={blur}>— pagado {formatAmount(pagado, p.moneda)} de {formatAmount(abonado, p.moneda)}</span>}>
          Abonos ({p.moneda})
        </FieldLabel>

        {abonos.length === 0 && (
          <p className="text-xs text-gray-400 italic px-1">Sin abonos: este mes no se paga nada y el total pasa a {monthLabel(siguiente)}.</p>
        )}

        {abonos.map((a, i) => {
          const valido = montos[i] > 0
          const tarde = !!vencimiento && !a.pagado && a.fecha > vencimiento
          return (
            <div key={a.id} className="rounded-2xl bg-gray-500/[0.06] p-3 space-y-2">
              <div className="flex items-center gap-2">
                <input
                  inputMode="decimal"
                  placeholder="Monto"
                  value={a.monto}
                  onChange={(e) => cambiar(a.id, { monto: e.target.value })}
                  aria-label={`Monto del abono ${i + 1}`}
                  aria-invalid={!valido}
                  className={`${fieldClass} flex-1 tabular-nums bg-surface ${!valido ? 'ring-2 ring-rose-500/40' : ''}`}
                />
                <button type="button" onClick={() => quitar(a.id)} aria-label={`Quitar abono ${i + 1}`}
                  className="h-11 w-11 shrink-0 rounded-2xl flex items-center justify-center text-gray-400 bg-surface">
                  <Trash2 size={16} />
                </button>
              </div>
              {valido && (
                <p className={`px-1 text-[11px] text-gray-500 tabular-nums ${blur}`}>{formatAmount(montos[i], p.moneda)}</p>
              )}
              <div className="flex items-center gap-2">
                <input type="date" value={a.fecha} onChange={(e) => e.target.value && cambiar(a.id, { fecha: e.target.value })}
                  aria-label={`Fecha del abono ${i + 1}`} className={`${fieldClass} flex-1 bg-surface`} />
                <button type="button" role="switch" aria-checked={a.pagado} onClick={() => cambiar(a.id, { pagado: !a.pagado })}
                  className="flex shrink-0 items-center gap-2 text-xs font-semibold text-gray-700">
                  <span className={`relative h-6 w-10 rounded-full transition-colors ${a.pagado ? 'bg-primary' : 'bg-gray-300'}`}>
                    <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${a.pagado ? 'left-[18px]' : 'left-0.5'}`} />
                  </span>
                  {a.pagado ? 'Pagado' : 'Pendiente'}
                </button>
              </div>
              <select
                value={a.ingresoId ?? ''}
                onChange={(e) => cambiar(a.id, { ingresoId: e.target.value || null })}
                aria-label={`Ingreso del abono ${i + 1}`}
                className={`${fieldClass} bg-surface`}
              >
                <option value="">Sin asignar a un ingreso</option>
                {ingresos.map(({ ing }) => (
                  <option key={ing.id} value={ing.id}>
                    {nombreIngreso(ing)} · {fechaCorta(isoLocal(ing.fecha.toDate()))} · disp. {hideAmounts ? '•••' : formatAmount(libreDe(ing.id!, a.id), base)}
                  </option>
                ))}
              </select>
              {a.ingresoId && valido && libreDe(a.ingresoId) < 0 && (
                <p className="px-1 text-[11px] font-semibold text-rose-500">Este ingreso no alcanza: queda en negativo.</p>
              )}
              {tarde && <p className="px-1 text-[11px] font-semibold text-amber-600">Queda después del vencimiento ({fechaCorta(vencimiento!)}).</p>}
            </div>
          )
        })}

        <div className="flex flex-wrap gap-1.5">
          {falta > 0.005 && (
            <button type="button" onClick={() => agregar(falta)}
              className="inline-flex items-center gap-1 h-9 px-3 rounded-full bg-primary/[0.08] text-xs font-semibold text-primary">
              <Plus size={13} /> {abonos.length ? 'Lo que falta' : 'El total'} <span className={blur}>{formatAmount(falta, p.moneda)}</span>
            </button>
          )}
          {minimo !== null && minimo - abonado > 0.005 && (
            <button type="button" onClick={() => agregar(r2(minimo - abonado))}
              className="inline-flex items-center gap-1 h-9 px-3 rounded-full bg-primary/[0.08] text-xs font-semibold text-primary">
              <Plus size={13} /> {abonos.length ? 'Hasta el mínimo' : 'El mínimo'} <span className={blur}>{formatAmount(minimo - abonado, p.moneda)}</span>
            </button>
          )}
          <button type="button" onClick={() => agregar(null)}
            className="inline-flex items-center gap-1 h-9 px-3 rounded-full bg-gray-500/10 text-xs font-semibold text-gray-700">
            <Plus size={13} /> Otro abono
          </button>
        </div>

        <div className="px-1 text-[11px] leading-snug">
          {falta > 0.005 ? (
            <p className="text-amber-600">
              Pasan <b className={blur}>{formatAmount(falta, p.moneda)}</b> a {monthLabel(siguiente)}
              {saldoPasa?.intereses != null && saldoPasa.tem != null && (
                <> y generan ≈ <b className={blur}>{formatAmount(saldoPasa.intereses, p.moneda)}</b> de intereses con IVA ({tasa(saldoPasa.tem)} % mensual)</>
              )}.
            </p>
          ) : demas > 0.005 ? (
            <p className={`text-gray-500 ${blur}`}>Abona {formatAmount(demas, p.moneda)} más que el total.</p>
          ) : abonos.length > 0 ? (
            <p className="flex items-center gap-1 text-emerald-600 font-semibold"><Check size={12} strokeWidth={3} /> Cubre el total</p>
          ) : null}
        </div>
      </div>
    </Sheet>
  )
}

function Renglon({ texto, nota, monto, blur }: { texto: string; nota?: string; monto: string; blur: string }) {
  return (
    <div className="flex justify-between gap-3">
      <span className="min-w-0 truncate text-gray-500">
        {texto}{nota && <span className="text-gray-400"> · {nota}</span>}
      </span>
      <span className={`shrink-0 tabular-nums text-gray-700 ${blur}`}>{monto}</span>
    </div>
  )
}
