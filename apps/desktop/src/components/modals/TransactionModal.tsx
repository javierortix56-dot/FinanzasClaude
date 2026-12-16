'use client'

import { useEffect, useMemo, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Trash2, Calculator, Check, CreditCard, ChevronDown, Plus } from 'lucide-react'
import { Modal } from '@/components/ui/modal'
import { Input, Select, Textarea, Label } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/ui/segmented'
import Collapse from '@/components/ui/Collapse'
import { MoneyText } from '@/components/MoneyText'
import { useUIStore } from '@finanzas/core/store/useUIStore'
import { useSettingsStore } from '@finanzas/core/store/useSettingsStore'
import { useTransactionStore } from '@finanzas/core/store/useTransactionStore'
import { useAssetStore } from '@finanzas/core/store/useAssetStore'
import { useAuthStore } from '@finanzas/core/store/useAuthStore'
import { addTransaction, updateTransaction } from '@finanzas/core/lib/transactions'
import { adjustAssetSaldo } from '@finanzas/core/lib/assets'
import { deleteTransactionsWithUndo } from '@finanzas/core/lib/undo'
import { crearSubcategoria } from '@finanzas/core/lib/consumos'
import { evalExpr, evalMonto, isExpression, montoTexto } from '@finanzas/core/lib/calc'
import { toBase, txToBase, txMonth } from '@finanzas/core/lib/currency'
import { DEFAULT_SETTINGS } from '@finanzas/core/lib/settings'
import { CategoryIcon } from '@finanzas/core/lib/categoryIcons'
import { AbonoTarjeta, Asignacion, Currency, Transaction, TransactionType } from '@finanzas/core/types'
import { SHARED_USERS, getParentGroup, toLocalDateString, monthLabel, shiftMonth, getCatFromSettings, fechaCorta } from '@finanzas/core/lib/constants'
import { abonosDe, agruparPorComercio, detallePago, guardarAbonos, mesPagoDeConsumo, nuevoIdAbono, presentarPago, tarjetaDe, tarjetaDeCategoriaPago, vencimientoDe, type DetallePago } from '@finanzas/core/lib/tarjetas'
import { cn } from '@finanzas/core/lib/utils'

interface Props {
  open: boolean
  onClose: () => void
  initialType?: TransactionType
  editing?: Transaction | null
}

const CURRENCIES: Currency[] = ['ARS', 'COP', 'USD']

export function TransactionModal({ open, onClose, initialType = 'egreso', editing }: Props) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editing?.pagoTarjeta ? 'Pago de tarjeta' : editing ? 'Editar movimiento' : 'Nuevo movimiento'}
      size="lg"
    >
      {editing?.pagoTarjeta ? (
        <PagoTarjetaForm key={editing.id} pago={editing} onClose={onClose} />
      ) : (
        <Form
          key={editing?.id ?? `new-${initialType}`}
          editing={editing ?? null}
          initialType={initialType}
          onClose={onClose}
        />
      )}
    </Modal>
  )
}

function Form({
  editing, initialType, onClose,
}: {
  editing: Transaction | null
  initialType: TransactionType
  onClose: () => void
}) {
  const s = useSettingsStore((st) => st.settings) ?? DEFAULT_SETTINGS
  const showToast = useUIStore((st) => st.showToast)
  const transactions = useTransactionStore((st) => st.transactions)
  const assets = useAssetStore((st) => st.assets)
  const base = useAuthStore((st) => st.monedaBase) as Currency

  const initialGroup = editing
    ? (getParentGroup(editing.categoria, editing.tipo === 'ingreso' ? s.categoriasIngreso : s.categoriasGasto)?.id ?? editing.categoria)
    : ''

  const [tipo, setTipo]             = useState<TransactionType>(editing?.tipo ?? initialType)
  const [monto, setMonto]           = useState(editing ? montoTexto(editing.monto) : '')
  const [moneda, setMoneda]         = useState<Currency>(editing?.moneda ?? 'ARS')
  const [group, setGroup]           = useState(initialGroup)
  const [categoria, setCategoria]   = useState(editing?.categoria ?? '')
  const [descripcion, setDescripcion] = useState(editing?.descripcion ?? '')
  const [nota, setNota]             = useState(editing?.nota ?? '')
  const [fecha, setFecha]           = useState(
    editing ? toLocalDateString(editing.fecha.toDate()) : toLocalDateString(),
  )
  const [creadoPor, setCreadoPor]   = useState(editing?.creadoPor || SHARED_USERS[0].id)
  const [ejecutado, setEjecutado]   = useState(editing?.ejecutado ?? false)
  const [recurrente, setRecurrente] = useState(editing?.recurrente ?? false)
  // '' = sin asignar · '__keep' = conservar una asignación dividida existente
  // · 'tc:<id>' = pagado con esa tarjeta de crédito
  const [ingresoId, setIngresoId]   = useState(() => {
    if (editing?.tarjetaId && tarjetaDe(editing.tarjetaId, s)) return `tc:${editing.tarjetaId}`
    const a = editing?.asignaciones ?? []
    if (a.length > 1) return '__keep'
    // Un vínculo a un ingreso que ya no existe (huérfano) se muestra como sin asignar
    const id = a[0]?.ingresoId ?? ''
    return transactions.some((t) => t.id === id && t.tipo === 'ingreso') ? id : ''
  })
  const [ahorroAssetId, setAhorroAssetId] = useState(editing?.ahorroAssetId ?? '')
  const [saving, setSaving]         = useState(false)
  // Alta rápida de una subcategoría dentro del grupo elegido
  const [nuevaSub, setNuevaSub]     = useState<string | null>(null)
  const [creandoSub, setCreandoSub] = useState(false)

  // El monto admite operaciones ("1500+320"), evaluadas sin eval()
  const parsed = evalMonto(monto)
  const montoNum = parsed ?? 0
  const esCuenta = isExpression(monto)
  const montoInvalid = monto.trim() !== '' && !(montoNum > 0)

  const groups = (tipo === 'ingreso' ? s.categoriasIngreso : s.categoriasGasto).filter((g) => g.activa)
  const currentGroup = groups.find((g) => g.id === group)
  const subs = currentGroup?.subcategorias.filter((c) => c.activa) ?? []

  function changeTipo(t: TransactionType) {
    setTipo(t)
    setGroup('')
    setCategoria('')
  }

  function pickGroup(id: string) {
    const g = groups.find((x) => x.id === id)
    setGroup(id)
    // Un grupo sin subcategorías activas se usa como categoría directamente
    const activeSubs = g?.subcategorias.filter((c) => c.activa) ?? []
    const cat = activeSubs.length === 0 ? id : ''
    setCategoria(cat)
    autoAhorro(cat || id)
  }

  function pickSub(id: string) {
    setCategoria(id)
    autoAhorro(id)
  }

  async function crearSub() {
    const nombre = (nuevaSub ?? '').trim()
    if (!nombre || !group) return
    setCreandoSub(true)
    try {
      const id = await crearSubcategoria(s, tipo === 'ingreso' ? 'ingreso' : 'gasto', nombre, group)
      pickSub(id)
      setNuevaSub(null)
      showToast(`"${nombre}" agregada a ${currentGroup?.nombre ?? 'la categoría'}`)
    } catch {
      showToast('No se pudo crear la subcategoría', 'error')
    } finally {
      setCreandoSub(false)
    }
  }

  // Destino de ahorro sugerido por la configuración (solo altas)
  function autoAhorro(catId: string) {
    if (editing || tipo !== 'egreso') return
    const link = (s.ahorroLinks ?? []).find((l) => l.categoriaId === catId || l.categoriaId === group)
    if (link) setAhorroAssetId(link.assetId)
  }

  // Conceptos usados antes en la categoría (autocompletado rápido)
  const sugerencias = useMemo(() => {
    if (!categoria) return []
    return [...new Set(
      transactions
        .filter((t) => t.categoria === categoria && t.descripcion && t.descripcion !== descripcion)
        .sort((a, b) => b.fecha.toDate().getTime() - a.fecha.toDate().getTime())
        .map((t) => t.descripcion),
    )].slice(0, 5)
  }, [transactions, categoria, descripcion])

  // Ingresos del mes con su disponible (sin contar lo que asigna este movimiento)
  const ingresoOptions = useMemo(() => transactions
    .filter((t) => t.tipo === 'ingreso')
    .sort((a, b) => a.fecha.toDate().getTime() - b.fecha.toDate().getTime())
    .map((ing) => {
      const used = transactions
        .filter((t) => t.tipo === 'egreso' && t.id !== editing?.id)
        .reduce((sum, t) => sum + t.asignaciones
          .filter((a) => a.ingresoId === ing.id)
          .reduce((x, a) => x + toBase(a.monto, t.moneda, base, s, txMonth(t)), 0), 0)
      return { ing, libre: txToBase(ing, base, s) - used }
    }), [transactions, editing, base, s])

  const ahorroOptions = assets.filter((a) => a.clase === 'activo')

  const canSave = montoNum > 0 && !!categoria && !saving

  // La categoría es el pago de una tarjeta: no es una compra. Esa tarjeta no se
  // ofrece como medio (sería pagarla consigo misma) y se puede abrir su pago.
  const tarjetaPagada = tipo === 'egreso' ? tarjetaDeCategoriaPago(categoria, s) : undefined
  const pagoAuto = tarjetaPagada
    ? transactions.find((t) => t.pagoTarjeta?.tarjetaId === tarjetaPagada.id && t.pagoTarjeta.mes === fecha.slice(0, 7) && t.pagoTarjeta.moneda === moneda)
    : undefined
  const tarjetasMedio = (s.tarjetas ?? []).filter((t) => t.id !== tarjetaPagada?.id)
  useEffect(() => {
    if (tarjetaPagada && ingresoId === `tc:${tarjetaPagada.id}`) setIngresoId('')
  }, [tarjetaPagada, ingresoId])

  async function handleSave() {
    if (!(montoNum > 0)) return showToast('Ingresá un monto válido', 'error')
    if (!categoria) return showToast('Elegí una categoría', 'error')

    let asignaciones: Asignacion[] = []
    const tarjetaId = tipo === 'egreso' && ingresoId.startsWith('tc:') ? ingresoId.slice(3) : null
    if (tipo === 'egreso' && !tarjetaId) {
      if (ingresoId === '__keep') {
        // Dividido: se conserva la proporción de cada parte sobre el nuevo monto
        const prevTotal = editing!.asignaciones.reduce((x, a) => x + a.monto, 0) || 1
        asignaciones = editing!.asignaciones.map((a) => ({ ...a, monto: Math.round((a.monto / prevTotal) * montoNum * 100) / 100 }))
      } else if (ingresoId) {
        asignaciones = [{ ingresoId, monto: montoNum }]
      }
    }

    const payload: Omit<Transaction, 'id'> = {
      userId: 'shared',
      tipo,
      monto: montoNum,
      moneda,
      categoria,
      descripcion: descripcion.trim(),
      nota,
      tags: editing?.tags ?? [],
      fecha: { toDate: () => new Date(fecha + 'T12:00:00') },
      ejecutado,
      asignaciones,
      creadoPor,
      recurrente,
      ahorroAssetId: tipo === 'egreso' ? (ahorroAssetId || null) : null,
      tarjetaId,
    }

    // Se cierra al instante: las listas ya muestran el cambio (guardado
    // optimista en core). Si el servidor falla, el cambio se deshace solo y
    // el aviso permite reabrir el formulario con lo cargado.
    const guardar = editing?.id ? updateTransaction(editing.id, payload) : addTransaction(payload)
    showToast(editing?.id ? 'Movimiento actualizado' : 'Movimiento agregado')
    onClose()
    try {
      await guardar
    } catch (err) {
      console.error(err)
      const borrador = (editing?.id ? { ...editing, ...payload } : { ...payload }) as Transaction
      showToast('No se pudo guardar el movimiento', 'error', {
        label: 'Revisar',
        onClick: () => useUIStore.getState().openEditModal(borrador),
      })
      return
    }

    // Sincroniza el saldo de la cuenta de ahorro (misma lógica que mobile),
    // solo con el movimiento ya confirmado.
    try {
      const txMonth = fecha.slice(0, 7)
      const oldId = editing?.ahorroAssetId ?? ''
      const newId = payload.ahorroAssetId ?? ''
      if (editing?.id) {
        if (oldId && oldId !== newId) {
          await adjustAssetSaldo(oldId, -editing.monto, editing.fecha.toDate().toISOString().slice(0, 7))
        }
        if (newId) {
          const delta = oldId === newId ? montoNum - editing.monto : montoNum
          if (delta !== 0) await adjustAssetSaldo(newId, delta, txMonth)
        }
      } else if (newId) {
        await adjustAssetSaldo(newId, montoNum, txMonth)
      }
    } catch (syncErr) {
      console.error('[TransactionModal] ahorro sync:', syncErr)
    }
  }

  // Sin confirm(): borra al instante y ofrece "Deshacer" (también revierte el ahorro)
  async function handleDelete() {
    if (!editing?.id) return
    setSaving(true)
    try {
      await deleteTransactionsWithUndo([editing])
      onClose()
    } catch {
      showToast('Error al eliminar', 'error')
    } finally {
      setSaving(false)
    }
  }

  const accent = tipo === 'ingreso' ? 'var(--income)' : 'var(--expense)'

  return (
    <form
      className="space-y-5"
      onSubmit={(e) => { e.preventDefault(); handleSave() }}
      onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); handleSave() } }}
    >
      <Segmented
        id="tx-tipo"
        value={tipo}
        onChange={changeTipo}
        className="w-full"
        options={[
          { value: 'egreso', label: 'Egreso', activeColor: 'var(--expense)' },
          { value: 'ingreso', label: 'Ingreso', activeColor: 'var(--income)' },
        ]}
      />

      {/* Monto con calculadora */}
      <div>
        <Label htmlFor="tx-monto">Monto</Label>
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <input
              id="tx-monto"
              autoFocus={!editing}
              inputMode="decimal"
              value={monto}
              onChange={(e) => setMonto(e.target.value)}
              onBlur={() => { if (esCuenta && parsed !== null) setMonto(montoTexto(parsed)) }}
              placeholder="0"
              aria-invalid={montoInvalid}
              className={cn(
                'h-14 w-full rounded-2xl border bg-surface-2 px-4 text-[26px] font-semibold tnum tracking-tight outline-none transition-all placeholder:text-muted-2 focus:bg-surface focus:ring-4',
                montoInvalid ? 'border-expense/50 focus:ring-expense/10' : 'border-transparent focus:border-primary/40 focus:ring-primary/10',
              )}
              style={{ color: montoNum > 0 ? accent : undefined }}
            />
            <AnimatePresence>
              {esCuenta && (
                <motion.span
                  initial={{ opacity: 0, x: 6 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: 6 }}
                  className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 inline-flex items-center gap-1.5 rounded-lg bg-surface px-2 py-1 text-sm font-semibold tnum shadow-card"
                >
                  <Calculator className="h-3.5 w-3.5 text-muted" />
                  {parsed === null ? '…' : <>= <MoneyText amount={parsed} currency={moneda} /></>}
                </motion.span>
              )}
            </AnimatePresence>
          </div>
          <Segmented
            id="tx-moneda"
            value={moneda}
            onChange={setMoneda}
            options={CURRENCIES.map((c) => ({ value: c, label: c }))}
          />
        </div>
        <p className="mt-1.5 text-[11px] text-muted-2">Admite cuentas: 1500+320, 3×450, 10000÷4.</p>
      </div>

      {/* Categoría: grupos con ícono y subcategorías */}
      <div>
        <Label>Categoría</Label>
        <div className="flex flex-wrap gap-1.5">
          {groups.map((g) => {
            const active = g.id === group
            return (
              <motion.button
                type="button"
                key={g.id}
                whileTap={{ scale: 0.95 }}
                onClick={() => pickGroup(g.id)}
                aria-pressed={active}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[12.5px] font-medium transition-colors',
                  active ? 'border-transparent text-white shadow-card' : 'border-hairline bg-surface-2 text-foreground hover:bg-surface',
                )}
                style={active ? { background: g.color } : undefined}
              >
                <span style={active ? undefined : { color: g.color }} className="inline-flex"><CategoryIcon cat={g} size={13} /></span>
                {g.nombre}
              </motion.button>
            )
          })}
        </div>
        <Collapse open={!!currentGroup}>
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5 rounded-2xl bg-surface-2 p-2">
            {subs.map((c) => {
              const active = c.id === categoria
              return (
                <motion.button
                  type="button"
                  key={c.id}
                  whileTap={{ scale: 0.95 }}
                  onClick={() => pickSub(c.id)}
                  aria-pressed={active}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium transition-colors',
                    active ? 'bg-surface text-foreground shadow-card' : 'text-muted hover:text-foreground',
                  )}
                >
                  <span style={{ color: c.color || currentGroup?.color }} className="inline-flex"><CategoryIcon cat={c} size={12} /></span>
                  {c.nombre}
                  {active && <Check className="h-3 w-3 text-primary" strokeWidth={3} />}
                </motion.button>
              )
            })}
            {nuevaSub === null ? (
              <button
                type="button"
                onClick={() => setNuevaSub(descripcion.trim())}
                className="inline-flex items-center gap-1 rounded-full border border-dashed border-border-strong px-2.5 py-1 text-xs font-medium text-muted transition-colors hover:border-primary hover:text-primary"
              >
                <Plus className="h-3 w-3" /> Nueva
              </button>
            ) : (
              <span className="inline-flex items-center gap-1">
                <input
                  autoFocus
                  value={nuevaSub}
                  onChange={(e) => setNuevaSub(e.target.value)}
                  onKeyDown={(e) => {
                    // Enter crea la subcategoría (no envía el formulario); Esc cancela
                    if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) { e.preventDefault(); crearSub() }
                    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setNuevaSub(null) }
                  }}
                  placeholder={`Nueva en ${currentGroup?.nombre ?? ''}`}
                  className="h-7 w-44 rounded-full border border-primary/40 bg-surface px-2.5 text-xs outline-none focus:ring-2 focus:ring-primary/20"
                />
                <button
                  type="button"
                  onClick={crearSub}
                  disabled={creandoSub || !nuevaSub.trim()}
                  className="inline-flex h-7 items-center rounded-full bg-primary px-2.5 text-xs font-semibold text-primary-foreground disabled:opacity-50"
                >
                  {creandoSub ? '…' : 'Crear'}
                </button>
                <button type="button" onClick={() => setNuevaSub(null)} className="px-1 text-xs text-muted hover:text-foreground">
                  Cancelar
                </button>
              </span>
            )}
          </div>
        </Collapse>
      </div>

      <div className="grid grid-cols-[1fr_180px] gap-3">
        <div>
          <Label htmlFor="tx-desc">Concepto</Label>
          <Input
            id="tx-desc"
            value={descripcion}
            onChange={(e) => setDescripcion(e.target.value)}
            placeholder="Ej: Sueldo, Supermercado, Alquiler"
          />
          {sugerencias.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {sugerencias.map((sg) => (
                <button
                  type="button"
                  key={sg}
                  onClick={() => setDescripcion(sg)}
                  className="rounded-full bg-surface-2 px-2.5 py-0.5 text-[11.5px] text-muted transition-colors hover:bg-primary/10 hover:text-primary"
                >
                  {sg}
                </button>
              ))}
            </div>
          )}
        </div>
        <div>
          <Label htmlFor="tx-fecha">Fecha</Label>
          <Input id="tx-fecha" type="date" value={fecha} onChange={(e) => setFecha(e.target.value)} />
        </div>
      </div>

      {tarjetaPagada && (
        <div className="rounded-xl bg-amber-500/10 px-3.5 py-3 text-[12.5px] leading-snug">
          <p>
            <b>{getCatFromSettings(categoria, s)?.nombre ?? 'Esta categoría'}</b> es el pago de la tarjeta <b>{tarjetaPagada.nombre}</b>, no una compra.
            {pagoAuto
              ? ` El pago de ${monthLabel(fecha.slice(0, 7))} ya existe: ahí se cargan los abonos, en una o varias veces.`
              : ' Si se guarda acá, se une al pago automático de la tarjeta como lo planificado.'}
          </p>
          {pagoAuto && (
            <Button type="button" size="sm" className="mt-2" onClick={() => { onClose(); useUIStore.getState().openEditModal(pagoAuto) }}>
              Abrir el pago de {monthLabel(fecha.slice(0, 7))}
            </Button>
          )}
        </div>
      )}

      {/* Asignación y ahorro (solo egresos) */}
      <Collapse open={tipo === 'egreso'}>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label htmlFor="tx-asig">Se paga con</Label>
            <Select id="tx-asig" value={ingresoId} onChange={(e) => setIngresoId(e.target.value)}>
              <option value="">Sin asignar</option>
              {editing && editing.asignaciones.length > 1 && (
                <option value="__keep">Dividido entre {editing.asignaciones.length} ingresos (conservar)</option>
              )}
              {ingresoOptions.length > 0 && (
                <optgroup label="Ingresos">
                  {ingresoOptions.map(({ ing, libre }) => (
                    <option key={ing.id} value={ing.id}>
                      {ing.descripcion || '(sin descripción)'} · libre {Math.round(libre).toLocaleString('es-AR')} {base}
                    </option>
                  ))}
                </optgroup>
              )}
              {tarjetasMedio.length > 0 && (
                <optgroup label="Tarjetas (se paga en el próximo vencimiento)">
                  {tarjetasMedio.map((t) => (
                    <option key={t.id} value={`tc:${t.id}`}>{t.nombre}</option>
                  ))}
                </optgroup>
              )}
            </Select>
            {ingresoId.startsWith('tc:') && (
              <p className="mt-1.5 text-[11px] text-muted">
                Se suma al pago de {monthLabel(mesPagoDeConsumo(fecha, tarjetaDe(ingresoId.slice(3), s)))}.
              </p>
            )}
          </div>
          <div>
            <Label htmlFor="tx-ahorro">Destino de ahorro</Label>
            <Select id="tx-ahorro" value={ahorroAssetId} onChange={(e) => setAhorroAssetId(e.target.value)}>
              <option value="">Ninguno</option>
              {ahorroOptions.map((a) => <option key={a.id} value={a.id}>{a.nombre} · {a.moneda}</option>)}
            </Select>
          </div>
        </div>
      </Collapse>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label>Cargado por</Label>
          <Segmented
            id="tx-user"
            value={creadoPor}
            onChange={setCreadoPor}
            className="w-full"
            options={SHARED_USERS.map((u) => ({ value: u.id, label: u.nombre }))}
          />
        </div>
        <div className="flex flex-col justify-end gap-1.5">
          <Toggle checked={ejecutado} onChange={setEjecutado} label={tipo === 'ingreso' ? 'Recibido' : 'Pagado'} />
          <Toggle checked={recurrente} onChange={setRecurrente} label="Recurrente mensual" />
        </div>
      </div>

      <div>
        <Label htmlFor="tx-nota">Nota (opcional)</Label>
        <Textarea id="tx-nota" value={nota} onChange={(e) => setNota(e.target.value)} className="min-h-[60px]" />
      </div>

      <div className="flex items-center justify-between gap-2 pt-4 border-t border-hairline">
        {editing ? (
          <Button type="button" variant="ghost" onClick={handleDelete} disabled={saving} className="text-expense">
            <Trash2 className="h-4 w-4" /> Eliminar
          </Button>
        ) : <span className="text-[11px] text-muted-2"><kbd className="font-sans">⌘</kbd>/<kbd className="font-sans">Ctrl</kbd>+Enter para guardar</span>}
        <div className="flex gap-2">
          <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button type="submit" disabled={!canSave}>
            {saving ? 'Guardando…' : <>{editing ? 'Guardar' : 'Crear'}{montoNum > 0 && <> · <MoneyText amount={montoNum} currency={moneda} /></>}</>}
          </Button>
        </div>
      </div>
    </form>
  )
}

/** Abono en edición: el monto como texto (admite cuentas, p. ej. 1500+320) */
interface AbonoForm extends Omit<AbonoTarjeta, 'monto'> { monto: string }
const isoLocal = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const r2 = (n: number) => Math.round(n * 100) / 100

/**
 * Pago automático de una tarjeta: el total no se edita (sale de los consumos,
 * las cuotas y el saldo anterior). Se paga con uno o varios abonos, cada uno
 * con su fecha, su monto, el ingreso del que sale y si ya se pagó. Lo que no
 * se abona pasa al pago del mes siguiente.
 */
function PagoTarjetaForm({ pago, onClose }: { pago: Transaction; onClose: () => void }) {
  const s = useSettingsStore((st) => st.settings) ?? DEFAULT_SETTINGS
  const showToast = useUIStore((st) => st.showToast)
  const transactions = useTransactionStore((st) => st.transactions)
  const base = useAuthStore((st) => st.monedaBase) as Currency
  const p = pago.pagoTarjeta!
  const tarjeta = tarjetaDe(p.tarjetaId, s)
  const siguiente = shiftMonth(p.mes, 1)
  const vencimiento = vencimientoDe(p)
  const minimo = p.resumen?.minimo ?? null

  const [abonos, setAbonos] = useState<AbonoForm[]>(() => abonosDe(pago).map((a) => ({ ...a, monto: String(a.monto) })))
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

  const ingresoOptions = useMemo(() => transactions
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
    const i = ingresoOptions.find((x) => x.ing.id === ingresoId)
    if (!i) return 0
    const enForm = abonos.reduce((x, a, k) => x + (a.id !== salvo && a.ingresoId === ingresoId && montos[k] > 0
      ? toBase(montos[k], p.moneda, base, s, p.mes) : 0), 0)
    return i.libre - enForm
  }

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
    const fecha = hoy.slice(0, 7) === p.mes ? hoy : vencimiento ?? isoLocal(pago.fecha.toDate())
    const ultimo = abonos[abonos.length - 1]?.ingresoId ?? null
    const necesita = monto ? toBase(monto, p.moneda, base, s, p.mes) : 0
    const conMas = [...ingresoOptions].sort((a, b) => libreDe(b.ing.id!) - libreDe(a.ing.id!))[0]
    const ingresoId = ultimo && libreDe(ultimo) >= necesita
      ? ultimo
      : conMas && libreDe(conMas.ing.id!) > 0 ? conMas.ing.id! : null
    setAbonos((xs) => [...xs, { id: nuevoIdAbono(), fecha, monto: monto ? String(r2(monto)) : '', ingresoId, pagado: fecha <= hoy }])
  }

  async function handleSave() {
    if (!validos) return showToast('Cada abono necesita un monto mayor a cero', 'error')
    if (!tocado) return onClose()
    setSaving(true)
    try {
      await guardarAbonos(pago, abonos.map((a, i) => ({
        ...a,
        id: a.id.startsWith('ab_implicito') ? nuevoIdAbono() : a.id,
        monto: r2(montos[i]),
      })))
      showToast(falta > 0.005 ? `Abonos guardados · pasan ${formatNum(falta)} ${p.moneda} a ${monthLabel(siguiente)}` : 'Pago actualizado')
      onClose()
    } catch (err) {
      console.error(err)
      showToast('Error al guardar', 'error')
    } finally {
      setSaving(false)
    }
  }

  const { lineas, estado, confirmado, saldoPasa, planificado } = presentarPago(p, abonado)

  return (
    <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); handleSave() }}>
      <div className="flex items-center gap-3">
        <span className="h-10 w-10 shrink-0 rounded-xl inline-flex items-center justify-center text-white" style={{ background: tarjeta?.color ?? 'var(--muted)' }}>
          <CreditCard className="h-5 w-5" />
        </span>
        <div>
          <div className="text-[15px] font-semibold">{tarjeta?.nombre ?? 'Tarjeta eliminada'}{p.moneda !== 'ARS' ? ` · ${p.moneda}` : ''}</div>
          <div className="text-xs text-muted">
            <span className="capitalize">Pago de {monthLabel(p.mes)}</span>
            {vencimiento ? ` · vence el ${fechaCorta(vencimiento)}` : ''} · se genera solo y no se puede borrar
          </div>
        </div>
      </div>

      <div className="rounded-xl bg-surface-2 p-4 space-y-2 text-sm">
        {lineas.map((l) => {
          const abierto = abiertos.has(l.clave)
          return (
            <div key={l.clave}>
              <button type="button" onClick={() => l.monto !== 0 && alternar(l.clave)} aria-expanded={abierto}
                className={cn('w-full flex items-center justify-between gap-3 text-left', l.monto === 0 && 'text-muted-2')}>
                <span className="inline-flex items-center gap-1 min-w-0">
                  <span>{l.label}</span>
                  {l.monto !== 0 && <ChevronDown className={cn('h-3.5 w-3.5 shrink-0 text-muted-2 transition-transform', abierto && 'rotate-180')} />}
                </span>
                <MoneyText amount={l.monto} currency={p.moneda} />
              </button>
              <Collapse open={abierto}>
                <div className="mt-1.5 mb-1 space-y-1 border-l-2 border-hairline pl-3 text-xs">
                  {!detalle ? <p className="text-muted">Cargando…</p> : (
                    <>
                      {l.clave === 'cuotas' && (detalle.cuotas.length === 0
                        ? <p className="text-muted-2">Sin detalle de las cuotas.</p>
                        : detalle.cuotas.map((c, i) => (
                          <div key={i} className="flex justify-between gap-3">
                            <span className="min-w-0 truncate text-muted">{c.descripcion}{c.numero ? ` · cuota ${c.numero}/${c.totalCuotas}` : ''}</span>
                            <MoneyText amount={c.monto} currency={p.moneda} />
                          </div>
                        )))}
                      {l.clave === 'consumos' && (detalle.consumos.length === 0
                        ? <p className="text-muted-2">Sin consumos registrados ni planificados con la tarjeta.</p>
                        : detalle.consumos.map((g) => {
                          const k = `cat:${g.categoria}`
                          const abre = abiertos.has(k)
                          return (
                            <div key={g.categoria}>
                              <button type="button" onClick={() => alternar(k)} aria-expanded={abre}
                                className="w-full flex items-center justify-between gap-3 text-left">
                                <span className="inline-flex items-center gap-1 min-w-0">
                                  <span className="truncate">{getCatFromSettings(g.categoria, s)?.nombre ?? g.categoria}</span>
                                  <ChevronDown className={cn('h-3 w-3 shrink-0 text-muted-2 transition-transform', abre && 'rotate-180')} />
                                </span>
                                <MoneyText amount={g.monto} currency={p.moneda} />
                              </button>
                              <Collapse open={abre}>
                                <div className="mt-1 mb-1.5 space-y-0.5 pl-3">
                                  {agruparPorComercio(g.items).map((c) => (
                                    <div key={c.nombre} className="flex justify-between gap-3">
                                      <span className="min-w-0 truncate text-muted">
                                        {c.nombre}
                                        {c.cantidad > 1 && <span className="text-muted-2"> · {c.cantidad} {c.planificado ? 'líneas' : 'compras'}</span>}
                                      </span>
                                      <MoneyText amount={c.monto} currency={p.moneda} />
                                    </div>
                                  ))}
                                </div>
                              </Collapse>
                            </div>
                          )
                        }))}
                      {l.clave === 'pendiente' && (
                        <p className="text-muted">
                          {p.resumen
                            ? `Lo que el resumen de ${monthLabel(p.resumen.periodo)} cobra además de cuotas y consumos: saldo sin pagar, intereses, comisiones e impuestos.`
                            : `Lo que no cubren los abonos del pago de ${monthLabel(shiftMonth(p.mes, -1))}: pasa a este pago.`}
                        </p>
                      )}
                      {l.clave === 'intereses' && (
                        <p className="text-muted">
                          Interés de un mes sobre el pendiente{p.temEstimada ? ` (${p.temEstimada.toLocaleString('es-AR', { maximumFractionDigits: 2 })} % mensual + IVA)` : ''}. Se confirma con el resumen.
                        </p>
                      )}
                      {l.clave === 'ajuste' && <p className="text-muted">Diferencia entre el saldo del resumen y lo registrado en la app.</p>}
                    </>
                  )}
                </div>
              </Collapse>
            </div>
          )
        })}
        <div className="flex justify-between border-t border-hairline pt-2 font-semibold">
          <span>Total a pagar</span>
          <MoneyText amount={p.total} currency={p.moneda} />
        </div>
        {minimo !== null && minimo > 0 && (
          <div className="flex justify-between text-muted">
            <span>Pago mínimo</span>
            <MoneyText amount={minimo} currency={p.moneda} />
          </div>
        )}
        <div className={cn('text-[11px] font-semibold', confirmado ? 'text-income' : 'text-muted-2')}>{estado}</div>
        {planificado !== null && <div className="text-[11px] text-muted">Planificó pagar <MoneyText amount={planificado} currency={p.moneda} /></div>}
      </div>

      <div className="space-y-2">
        <div className="flex items-baseline justify-between">
          <Label>Abonos ({p.moneda})</Label>
          <span className="text-[11px] text-muted">
            Pagado <MoneyText amount={pagado} currency={p.moneda} /> de <MoneyText amount={abonado} currency={p.moneda} />
          </span>
        </div>

        {abonos.length === 0 && (
          <p className="text-xs text-muted italic">Sin abonos: este mes no se paga nada y el total pasa a {monthLabel(siguiente)}.</p>
        )}

        {abonos.map((a, i) => {
          const valido = montos[i] > 0
          const tarde = !!vencimiento && !a.pagado && a.fecha > vencimiento
          return (
            <div key={a.id} className="rounded-xl bg-surface-2 p-3 space-y-2">
              <div className="grid grid-cols-[1fr_150px_auto_auto] items-center gap-2">
                <Input
                  inputMode="decimal"
                  placeholder="Monto"
                  value={a.monto}
                  onChange={(e) => cambiar(a.id, { monto: e.target.value })}
                  aria-label={`Monto del abono ${i + 1}`}
                  aria-invalid={!valido}
                  className={cn('tnum', !valido && 'border-expense/50 ring-4 ring-expense/10')}
                />
                <Input type="date" value={a.fecha} aria-label={`Fecha del abono ${i + 1}`}
                  onChange={(e) => e.target.value && cambiar(a.id, { fecha: e.target.value })} />
                <Toggle checked={a.pagado} onChange={(v) => cambiar(a.id, { pagado: v })} label={a.pagado ? 'Pagado' : 'Pendiente'} />
                <Button type="button" variant="secondary" aria-label={`Quitar abono ${i + 1}`} onClick={() => quitar(a.id)}>
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
              <Select value={a.ingresoId ?? ''} aria-label={`Ingreso del abono ${i + 1}`}
                onChange={(e) => cambiar(a.id, { ingresoId: e.target.value || null })}>
                <option value="">Sin asignar a un ingreso</option>
                {ingresoOptions.map(({ ing }) => (
                  <option key={ing.id} value={ing.id}>
                    {ing.descripcion || '(sin descripción)'} · {fechaCorta(isoLocal(ing.fecha.toDate()))} · libre {formatNum(libreDe(ing.id!, a.id))} {base}
                  </option>
                ))}
              </Select>
              {a.ingresoId && valido && libreDe(a.ingresoId) < 0 && (
                <p className="text-[11px] font-semibold text-expense">Este ingreso no alcanza: queda en negativo.</p>
              )}
              {tarde && <p className="text-[11px] font-semibold text-unassigned">Queda después del vencimiento ({fechaCorta(vencimiento!)}).</p>}
            </div>
          )
        })}

        <div className="flex flex-wrap gap-2">
          {falta > 0.005 && (
            <Button type="button" variant="secondary" onClick={() => agregar(falta)}>
              <Plus className="h-3.5 w-3.5" /> {abonos.length ? 'Lo que falta' : 'El total'} · {formatNum(falta)} {p.moneda}
            </Button>
          )}
          {minimo !== null && minimo - abonado > 0.005 && (
            <Button type="button" variant="secondary" onClick={() => agregar(r2(minimo - abonado))}>
              <Plus className="h-3.5 w-3.5" /> {abonos.length ? 'Hasta el mínimo' : 'El mínimo'} · {formatNum(minimo - abonado)} {p.moneda}
            </Button>
          )}
          <Button type="button" variant="secondary" onClick={() => agregar(null)}>
            <Plus className="h-3.5 w-3.5" /> Otro abono
          </Button>
        </div>

        <div className="text-[11px]">
          {falta > 0.005 ? (
            <span className="text-unassigned font-medium">
              Pasan <MoneyText amount={falta} currency={p.moneda} /> a {monthLabel(siguiente)}
              {saldoPasa?.intereses != null && saldoPasa.tem != null && (
                <> y generan ≈ <MoneyText amount={saldoPasa.intereses} currency={p.moneda} /> de intereses con IVA ({saldoPasa.tem.toLocaleString('es-AR', { maximumFractionDigits: 2 })} % mensual)</>
              )}.
            </span>
          ) : demas > 0.005 ? (
            <span className="text-muted">Abona <MoneyText amount={demas} currency={p.moneda} /> más que el total.</span>
          ) : abonos.length > 0 ? (
            <span className="text-income font-semibold">Cubre el total</span>
          ) : null}
        </div>
      </div>

      <div className="flex justify-end gap-2 pt-4 border-t border-hairline">
        <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
        <Button type="submit" disabled={saving || !validos}>{saving ? 'Guardando…' : 'Guardar'}</Button>
      </div>
    </form>
  )
}

const formatNum = (n: number) => n.toLocaleString('es-AR', { maximumFractionDigits: 0 })

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="inline-flex items-center gap-2.5 rounded-lg py-0.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className={cn('relative h-5 w-9 rounded-full transition-colors', checked ? 'bg-primary' : 'bg-border-strong')}>
        <motion.span
          layout
          transition={{ type: 'spring', stiffness: 600, damping: 34 }}
          className={cn('absolute top-0.5 h-4 w-4 rounded-full bg-white shadow', checked ? 'right-0.5' : 'left-0.5')}
        />
      </span>
      {label}
    </button>
  )
}
