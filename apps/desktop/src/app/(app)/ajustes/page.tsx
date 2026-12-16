'use client'

import { useState, useSyncExternalStore } from 'react'
import { motion } from 'motion/react'
import { Save, Copy, Repeat, Monitor, Sun, Moon, ChevronRight, RefreshCw, CreditCard, Pencil, Trash2, Plus } from 'lucide-react'
import { useSettingsStore } from '@finanzas/core/store/useSettingsStore'
import { useUIStore } from '@finanzas/core/store/useUIStore'
import { useTransactionStore } from '@finanzas/core/store/useTransactionStore'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input, Label, Select } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'
import Collapse from '@/components/ui/Collapse'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { updateSettings, DEFAULT_SETTINGS } from '@finanzas/core/lib/settings'
import { cloneMonthTransactions, createRecurringTransactions, countMonthTransactions } from '@finanzas/core/lib/transactions'
import { shiftMonth, monthLabel } from '@finanzas/core/lib/constants'
import { CategoryIcon } from '@finanzas/core/lib/categoryIcons'
import { currentThemePref, setThemePref, subscribeTheme, ThemePref } from '@/lib/theme'
import { CategoryGroup, FuenteCambio, PrecioCambioCOP, Settings, Tarjeta } from '@finanzas/core/types'
import { HORMIGA_DEFAULT } from '@finanzas/core/lib/resumenAnalisis'
import { cambiarFuenteCambio, cambiarPrecioCambio, syncCotizaciones, mensajeSync, haceCuanto, FUENTES_CAMBIO, PRECIOS_ARS, PRECIOS_COP, PRECIOS_DEFAULT } from '@finanzas/core/lib/cotizaciones'
import { PageScroll } from '@/components/shell/PageScroll'
import { agregarTarjeta, eliminarTarjeta, borradorTarjeta, guardarBorradorTarjeta, descripcionTarjeta, BorradorTarjeta } from '@finanzas/core/lib/tarjetas'
import { categoriasCupo, guardarCategoriasCupo } from '@finanzas/core/lib/modoGasto'
import { crearSubcategoria } from '@finanzas/core/lib/consumos'

const parseRate = (v: string) => parseFloat(v.replace(',', '.'))

export default function AjustesPage() {
  const settings = useSettingsStore((s) => s.settings) ?? DEFAULT_SETTINGS
  const { currentMonth } = useTransactionStore()
  const showToast = useUIStore((s) => s.showToast)
  const theme = useSyncExternalStore(subscribeTheme, currentThemePref, () => 'system' as ThemePref)

  const [arsUsd, setArsUsd] = useState(String(settings.tipoCambio.ARS_USD))
  const [copUsd, setCopUsd] = useState(String(settings.tipoCambio.COP_USD))
  const [savingRates, setSavingRates] = useState(false)
  const [confirmClone, setConfirmClone] = useState<number | null>(null)
  const [busy, setBusy] = useState<'clone' | 'rec' | null>(null)

  // Antes un valor vacío o inválido se guardaba como 0 y rompía todas las
  // conversiones (división por cero → montos infinitos).
  const ars = parseRate(arsUsd)
  const cop = parseRate(copUsd)
  const ratesValid = ars > 0 && cop > 0
  const ratesDirty = ars !== settings.tipoCambio.ARS_USD || cop !== settings.tipoCambio.COP_USD

  async function saveRates() {
    if (!ratesValid) return showToast('Los tipos de cambio deben ser mayores a 0', 'error')
    setSavingRates(true)
    try {
      await updateSettings('shared', { tipoCambio: { ARS_USD: ars, COP_USD: cop } })
      showToast('Tipos de cambio guardados')
    } catch {
      showToast('Error al guardar', 'error')
    } finally {
      setSavingRates(false)
    }
  }

  const fuente: FuenteCambio = settings.fuenteCambio ?? 'mep'
  const [syncing, setSyncing] = useState(false)
  const historial = [...(settings.historialTipoCambio ?? [])].reverse().slice(0, 12)

  async function handleFuente(f: FuenteCambio) {
    setSyncing(true)
    try {
      const r = await cambiarFuenteCambio(settings, f)
      const m = mensajeSync(r, `Cotización ${FUENTES_CAMBIO.find((x) => x.value === f)?.label} aplicada`)
      showToast(m?.texto ?? 'Tipo de cambio manual', m?.tipo ?? 'success')
    } catch {
      showToast('No se pudo actualizar la cotización', 'error')
    } finally {
      setSyncing(false)
    }
  }

  const precios = settings.precioCambio ?? PRECIOS_DEFAULT

  async function handlePrecio(moneda: 'ARS' | 'COP', p: PrecioCambioCOP) {
    setSyncing(true)
    try {
      const m = mensajeSync(await cambiarPrecioCambio(settings, moneda, p), 'Precio de cotización aplicado')
      showToast(m?.texto ?? 'Precio guardado', m?.tipo ?? 'success')
    } catch {
      showToast('No se pudo actualizar la cotización', 'error')
    } finally {
      setSyncing(false)
    }
  }

  async function handleSyncAhora() {
    setSyncing(true)
    const m = mensajeSync(await syncCotizaciones(settings, { force: true }))
    setSyncing(false)
    if (m) showToast(m.texto, m.tipo)
  }

  const prev = shiftMonth(currentMonth, -1)

  async function requestClone() {
    const existing = await countMonthTransactions(currentMonth)
    if (existing > 0) setConfirmClone(existing)
    else doClone()
  }

  async function doClone() {
    setConfirmClone(null)
    setBusy('clone')
    try {
      const n = await cloneMonthTransactions(prev, currentMonth)
      showToast(`Clonados ${n} movimientos de ${monthLabel(prev)}`)
    } catch {
      showToast('Error al clonar', 'error')
    } finally {
      setBusy(null)
    }
  }

  async function handleRecurring() {
    setBusy('rec')
    try {
      const n = await createRecurringTransactions(currentMonth)
      showToast(n > 0 ? `Creados ${n} recurrentes` : 'No había recurrentes pendientes')
    } catch {
      showToast('Error', 'error')
    } finally {
      setBusy(null)
    }
  }

  return (
    <PageScroll className="space-y-5 max-w-3xl">
      <Section title="Apariencia" sub="Se guarda en este dispositivo." delay={0}>
        <Segmented
          id="ajustes-theme"
          value={theme}
          onChange={setThemePref}
          options={[
            { value: 'system', label: <><Monitor className="h-3.5 w-3.5" /> Sistema</> },
            { value: 'light', label: <><Sun className="h-3.5 w-3.5" /> Claro</> },
            { value: 'dark', label: <><Moon className="h-3.5 w-3.5" /> Oscuro</> },
          ]}
        />
      </Section>

      <Section
        title="Tipos de cambio"
        sub="Cada mes pasado se convierte con su propio promedio; el mes en curso, con la cotización del día."
        delay={0.04}
      >
        <div className="flex flex-wrap items-center gap-3">
          <Segmented
            id="ajustes-fuente"
            value={fuente}
            onChange={(f) => { if (!syncing) handleFuente(f) }}
            options={FUENTES_CAMBIO.map((f) => ({ value: f.value, label: f.label }))}
          />
          <span className="text-xs text-muted">{FUENTES_CAMBIO.find((f) => f.value === fuente)?.detalle}</span>
        </div>

        {fuente !== 'manual' ? (
          <div className="mt-4 grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto] items-center gap-4">
            <div className="space-y-2">
              <RateValue label="ARS por USD" value={settings.tipoCambio.ARS_USD} />
              <Segmented
                id="ajustes-precio-ars"
                value={precios.ARS}
                onChange={(p) => { if (!syncing) handlePrecio('ARS', p) }}
                options={PRECIOS_ARS}
              />
            </div>
            <div className="space-y-2">
              <RateValue label={`COP por USD${precios.COP === 'trm' ? ' (TRM)' : ''}`} value={settings.tipoCambio.COP_USD} />
              <Segmented
                id="ajustes-precio-cop"
                value={precios.COP}
                onChange={(p) => { if (!syncing) handlePrecio('COP', p) }}
                options={PRECIOS_COP}
              />
            </div>
            <div className="flex flex-col items-start sm:items-end gap-1">
              <Button variant="secondary" size="sm" onClick={handleSyncAhora} disabled={syncing}>
                <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
                {syncing ? 'Actualizando…' : 'Actualizar ahora'}
              </Button>
              <span className="text-[11px] text-muted-2">Actualizado {haceCuanto(settings.cambioActualizado)}</span>
            </div>
          </div>
        ) : (
          <form
            onSubmit={(e) => { e.preventDefault(); saveRates() }}
            className="mt-4 grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto] items-end gap-4"
          >
            <RateInput id="rate-ars" label="ARS por USD" value={arsUsd} onChange={setArsUsd} invalid={!(ars > 0)} />
            <RateInput id="rate-cop" label="COP por USD" value={copUsd} onChange={setCopUsd} invalid={!(cop > 0)} />
            <Button type="submit" disabled={savingRates || !ratesValid || !ratesDirty}>
              <Save className="h-4 w-4" /> {savingRates ? 'Guardando…' : 'Guardar'}
            </Button>
          </form>
        )}

        {historial.length > 0 && (
          <div className="mt-5">
            <div className="eyebrow mb-2">Promedios mensuales</div>
            <div className="grid grid-cols-2 md:grid-cols-3 gap-x-6">
              {historial.map((h) => (
                <div key={h.mes} className="flex justify-between border-b border-hairline py-1.5 text-xs tnum">
                  <span className="capitalize text-muted">{monthLabel(h.mes)}{h.fuente ? '' : ' · manual'}</span>
                  <span className="text-foreground">{h.ARS_USD.toLocaleString('es-AR', { maximumFractionDigits: 0 })} · {h.COP_USD.toLocaleString('es-AR', { maximumFractionDigits: 0 })}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </Section>

      <Section
        title="Tarjetas de crédito"
        sub="Un egreso asignado a una tarjeta se paga en el próximo vencimiento: su pago se genera solo e incluye las cuotas con el mismo nombre de tarjeta."
        delay={0.05}
      >
        <TarjetasAjustes settings={settings} />
      </Section>

      <Section
        title="Gastos con cupo"
        sub="Con cupo, lo planificado es un tope que se llena con cada gasto registrado (Mercado, Uber, Salud…). Sin cupo es un pago único: al marcarlo pagado se pide el monto real. Un grupo marcado vale para todas sus subcategorías."
        delay={0.055}
      >
        <CuposAjustes settings={settings} onGuardado={() => showToast('Gastos con cupo guardados')} onError={() => showToast('Error al guardar', 'error')} />
      </Section>

      <Section title="Gastos hormiga" sub="Cada compra suelta de hasta este monto cuenta como gasto hormiga en el análisis de Resúmenes (sin cuotas ni suscripciones)." delay={0.06}>
        <HormigaAjustes settings={settings} onGuardado={() => showToast('Criterio de gastos hormiga guardado')} onError={() => showToast('Error al guardar', 'error')} />
      </Section>

      <Section title="Operaciones del mes" sub={`Sobre ${monthLabel(currentMonth)}.`} delay={0.08}>
        <div className="space-y-2">
          <ActionRow
            icon={Copy}
            title="Clonar mes anterior"
            sub={`Duplica los movimientos de ${monthLabel(prev)} en este mes (como pendientes).`}
            label={busy === 'clone' ? 'Clonando…' : 'Clonar'}
            disabled={busy !== null}
            onClick={requestClone}
          />
          <ActionRow
            icon={Repeat}
            title="Crear recurrentes"
            sub="Trae los movimientos marcados como recurrentes del mes anterior."
            label={busy === 'rec' ? 'Creando…' : 'Crear'}
            disabled={busy !== null}
            onClick={handleRecurring}
          />
        </div>
      </Section>

      <Section title="Categorías" sub="Se pueden agregar subcategorías. Para editar, reordenar o borrar grupos, usá la app móvil por ahora." delay={0.12}>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <CategoryList title="Egresos" tipo="gasto" settings={settings} groups={settings.categoriasGasto} />
          <CategoryList title="Ingresos" tipo="ingreso" settings={settings} groups={settings.categoriasIngreso} />
        </div>
      </Section>

      <Section title="Acerca de" delay={0.16}>
        <div className="text-sm text-muted space-y-1">
          <p>Finanzas J&amp;M Desktop · v0.2</p>
          <p>Sincronizado con la app móvil mediante el mismo proyecto Supabase.</p>
        </div>
      </Section>

      <ConfirmDialog
        open={confirmClone !== null}
        title="¿Clonar igual?"
        message={<>Ya hay <b className="text-foreground">{confirmClone} movimientos</b> en {monthLabel(currentMonth)}. Clonar {monthLabel(prev)} puede duplicar partidas.</>}
        confirmLabel="Clonar"
        onConfirm={doClone}
        onCancel={() => setConfirmClone(null)}
      />
    </PageScroll>
  )
}

function Section({ title, sub, delay, children }: { title: string; sub?: string; delay?: number; children: React.ReactNode }) {
  return (
    <Card delay={delay}>
      <div className="px-6 pt-5 pb-4">
        <div className="text-[15px] font-semibold">{title}</div>
        {sub && <div className="text-xs text-muted mt-1">{sub}</div>}
      </div>
      <div className="px-6 pb-6">{children}</div>
    </Card>
  )
}

function RateValue({ label, value }: { label: string; value: number }) {
  return (
    <div>
      <div className="eyebrow mb-2">{label}</div>
      <div className="text-[22px] font-semibold tnum">{value.toLocaleString('es-AR', { maximumFractionDigits: 0 })}</div>
    </div>
  )
}

/** Alta, datos y baja de tarjetas de crédito */
function TarjetasAjustes({ settings }: { settings: Settings }) {
  const showToast = useUIStore((s) => s.showToast)
  const tarjetas = settings.tarjetas ?? []
  const [nombre, setNombre] = useState('')
  const [editando, setEditando] = useState<{ id: string; b: BorradorTarjeta } | null>(null)
  const [borrar, setBorrar] = useState<Tarjeta | null>(null)
  const [busy, setBusy] = useState(false)

  async function run(fn: () => Promise<unknown>, ok: string) {
    setBusy(true)
    try {
      await fn()
      showToast(ok)
      return true
    } catch (err) {
      showToast(err instanceof Error && err.message ? err.message : 'Error al guardar', 'error')
      return false
    } finally {
      setBusy(false)
    }
  }

  const set = (k: keyof BorradorTarjeta, v: string) => setEditando((e) => (e ? { ...e, b: { ...e.b, [k]: v } } : e))

  return (
    <div className="space-y-2">
      {tarjetas.length === 0 && (
        <p className="text-sm text-muted">Todavía no agregaste tarjetas.</p>
      )}
      {tarjetas.map((t) => (
        <div key={t.id} className="rounded-xl bg-surface-2 p-3">
          <div className="flex items-center gap-3">
            <span className="h-9 w-9 shrink-0 rounded-xl inline-flex items-center justify-center text-white" style={{ background: t.color }}>
              <CreditCard className="h-4 w-4" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold truncate">{t.nombre}</div>
              <div className="text-xs text-muted">{descripcionTarjeta(t, settings)} · cuotas desde {monthLabel(t.desde)}</div>
            </div>
            <Button size="icon" variant="ghost" title="Editar" onClick={() => setEditando(editando?.id === t.id ? null : { id: t.id, b: borradorTarjeta(t) })}>
              <Pencil className="h-4 w-4" />
            </Button>
            <Button size="icon" variant="ghost" title="Eliminar" onClick={() => setBorrar(t)}>
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>
          {editando?.id === t.id && (
            <form
              className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4"
              onSubmit={async (e) => {
                e.preventDefault()
                if (await run(() => guardarBorradorTarjeta(settings, t, editando.b), 'Tarjeta guardada')) setEditando(null)
              }}
            >
              <CampoTarjeta label="Nombre" className="col-span-2">
                <Input autoFocus value={editando.b.nombre} onChange={(e) => set('nombre', e.target.value)} className="h-9" />
              </CampoTarjeta>
              <CampoTarjeta label="Nombre en el resumen" hint="Solo si el banco la nombra distinto" className="col-span-2">
                <Input value={editando.b.emisorResumen} onChange={(e) => set('emisorResumen', e.target.value)} placeholder="p. ej. BBVA Mastercard" className="h-9" />
              </CampoTarjeta>
              <CampoTarjeta label="Día de cierre" hint="Sin indicar: fin de mes">
                <Input inputMode="numeric" value={editando.b.diaCierre} onChange={(e) => set('diaCierre', e.target.value)} placeholder="p. ej. 26" className="h-9" />
              </CampoTarjeta>
              <CampoTarjeta label="Día de vencimiento" hint="Si no hay resumen">
                <Input inputMode="numeric" value={editando.b.diaVencimiento} onChange={(e) => set('diaVencimiento', e.target.value)} placeholder="10" className="h-9" />
              </CampoTarjeta>
              <CampoTarjeta label="Límite (ARS)">
                <Input inputMode="decimal" value={editando.b.limite} onChange={(e) => set('limite', e.target.value)} placeholder="Opcional" className="h-9" />
              </CampoTarjeta>
              <CampoTarjeta label="Tasa mensual (TEM %)" hint="Si el resumen no la trae">
                <Input inputMode="decimal" value={editando.b.temDefecto} onChange={(e) => set('temDefecto', e.target.value)} placeholder="p. ej. 6,59" className="h-9" />
              </CampoTarjeta>
              <CampoTarjeta label="Categoría del pago" hint="Una línea planificada con esta categoría se une al pago de la tarjeta" className="col-span-2 lg:col-span-4">
                <Select value={editando.b.categoriaPago} onChange={(e) => set('categoriaPago', e.target.value)} className="h-9">
                  <option value="">Automática (la que se llama igual)</option>
                  {settings.categoriasGasto.filter((g) => g.activa !== false).map((g) => (
                    <optgroup key={g.id} label={g.nombre}>
                      <option value={g.id}>{g.nombre}</option>
                      {g.subcategorias.map((c) => <option key={c.id} value={c.id}>{g.nombre} › {c.nombre}</option>)}
                    </optgroup>
                  ))}
                </Select>
              </CampoTarjeta>
              <div className="col-span-2 lg:col-span-4 flex justify-end gap-2">
                <Button type="button" size="sm" variant="ghost" onClick={() => setEditando(null)}>Cancelar</Button>
                <Button type="submit" size="sm" disabled={busy || !editando.b.nombre.trim()}>{busy ? 'Guardando…' : 'Guardar'}</Button>
              </div>
            </form>
          )}
        </div>
      ))}

      <form
        className="flex items-center gap-2 pt-1"
        onSubmit={async (e) => {
          e.preventDefault()
          if (await run(() => agregarTarjeta(settings, nombre), 'Tarjeta agregada')) setNombre('')
        }}
      >
        <Input placeholder="Nombre (p. ej. Visa Galicia)" value={nombre} onChange={(e) => setNombre(e.target.value)} className="h-10" />
        <Button type="submit" disabled={busy || !nombre.trim()}>
          <Plus className="h-4 w-4" /> Agregar
        </Button>
      </form>

      <ConfirmDialog
        open={borrar !== null}
        title={`¿Eliminar ${borrar?.nombre ?? ''}?`}
        message="Sus gastos vuelven a quedar sin asignar y se borran sus pagos pendientes. Los pagos ya marcados como pagados se conservan."
        confirmLabel="Eliminar"
        danger
        onConfirm={() => {
          const t = borrar!
          setBorrar(null)
          run(() => eliminarTarjeta(settings, t.id), `${t.nombre} eliminada`)
        }}
        onCancel={() => setBorrar(null)}
      />
    </div>
  )
}

function CampoTarjeta({ label, hint, className, children }: { label: string; hint?: string; className?: string; children: React.ReactNode }) {
  return (
    <label className={`block ${className ?? ''}`}>
      <span className="block text-xs font-semibold text-muted mb-1">{label}</span>
      {children}
      {hint && <span className="block mt-1 text-[11px] text-muted-2">{hint}</span>}
    </label>
  )
}

/** Tope por compra (USD) y mínimo de compras para considerar un hábito */
function HormigaAjustes({ settings, onGuardado, onError }: { settings: Settings; onGuardado: () => void; onError: () => void }) {
  const actual = { ...HORMIGA_DEFAULT, ...settings.hormiga }
  const [tope, setTope] = useState(String(actual.topeUsd))
  const [guardando, setGuardando] = useState(false)
  const topeN = parseFloat(tope.replace(',', '.'))
  const valido = topeN > 0
  const cambiado = topeN !== actual.topeUsd

  async function guardar() {
    setGuardando(true)
    try {
      const hormiga = { topeUsd: topeN }
      await updateSettings('shared', { hormiga })
      useSettingsStore.getState().setSettings({ ...settings, hormiga })
      onGuardado()
    } catch {
      onError()
    } finally {
      setGuardando(false)
    }
  }

  return (
    <form onSubmit={(e) => { e.preventDefault(); if (valido && cambiado) guardar() }}
      className="grid grid-cols-1 sm:grid-cols-[1fr_auto] items-end gap-4">
      <RateInput id="hormiga-tope" label="Compra chica: hasta (USD)" value={tope} onChange={setTope} invalid={!(topeN > 0)} />
      <Button type="submit" disabled={guardando || !valido || !cambiado}>
        <Save className="h-4 w-4" /> {guardando ? 'Guardando…' : 'Guardar'}
      </Button>
    </form>
  )
}

function CuposAjustes({ settings, onGuardado, onError }: { settings: Settings; onGuardado: () => void; onError: () => void }) {
  const [sel, setSel] = useState<Set<string>>(() => categoriasCupo(settings))
  const [guardando, setGuardando] = useState(false)
  const alternar = (id: string) => setSel((st) => { const n = new Set(st); if (n.has(id)) n.delete(id); else n.add(id); return n })
  async function guardar() {
    setGuardando(true)
    try { await guardarCategoriasCupo([...sel]); onGuardado() } catch { onError() } finally { setGuardando(false) }
  }
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {settings.categoriasGasto.filter((g) => g.activa).map((g) => {
          const grupoOn = sel.has(g.id)
          return (
            <div key={g.id} className="rounded-xl bg-surface-2 p-3 space-y-1.5">
              <label className="flex items-center gap-2 text-sm font-semibold text-foreground cursor-pointer">
                <input type="checkbox" checked={grupoOn} onChange={() => alternar(g.id)} className="accent-[var(--primary)]" />
                {g.nombre}
              </label>
              {(g.subcategorias ?? []).filter((c) => c.activa).map((c) => (
                <label key={c.id} className={`flex items-center gap-2 pl-5 text-sm text-muted cursor-pointer ${grupoOn ? 'opacity-60' : ''}`}>
                  <input type="checkbox" checked={grupoOn || sel.has(c.id)} disabled={grupoOn} onChange={() => alternar(c.id)} className="accent-[var(--primary)]" />
                  {c.nombre}
                </label>
              ))}
            </div>
          )
        })}
      </div>
      <div className="flex justify-end">
        <Button onClick={guardar} disabled={guardando}><Save className="h-4 w-4" /> {guardando ? 'Guardando…' : `Guardar (${sel.size})`}</Button>
      </div>
    </div>
  )
}

function RateInput({ id, label, value, onChange, invalid }: {
  id: string; label: string; value: string; onChange: (v: string) => void; invalid: boolean
}) {
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        inputMode="decimal"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={invalid}
        className={invalid ? 'border-expense/50 ring-4 ring-expense/10 tnum' : 'tnum'}
      />
    </div>
  )
}

function ActionRow({ icon: Icon, title, sub, label, disabled, onClick }: {
  icon: React.ComponentType<{ className?: string }>
  title: string; sub: string; label: string; disabled: boolean; onClick: () => void
}) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl bg-surface-2 p-3">
      <div className="flex items-center gap-3 min-w-0">
        <span className="h-9 w-9 shrink-0 rounded-xl bg-primary/12 text-primary inline-flex items-center justify-center">
          <Icon className="h-4 w-4" />
        </span>
        <div className="min-w-0">
          <div className="text-sm font-semibold">{title}</div>
          <div className="text-xs text-muted">{sub}</div>
        </div>
      </div>
      <Button variant="secondary" size="sm" onClick={onClick} disabled={disabled}>{label}</Button>
    </div>
  )
}

function CategoryList({ title, tipo, settings, groups }: {
  title: string
  tipo: 'gasto' | 'ingreso'
  settings: Settings
  groups: CategoryGroup[]
}) {
  const showToast = useUIStore((st) => st.showToast)
  const [open, setOpen] = useState<string | null>(null)
  const [nueva, setNueva] = useState('')
  const [creando, setCreando] = useState(false)

  async function crear(g: CategoryGroup) {
    const nombre = nueva.trim()
    if (!nombre) return
    setCreando(true)
    try {
      await crearSubcategoria(settings, tipo, nombre, g.id)
      setNueva('')
      showToast(`"${nombre}" agregada a ${g.nombre}`)
    } catch {
      showToast('No se pudo crear la subcategoría', 'error')
    } finally {
      setCreando(false)
    }
  }

  return (
    <div>
      <div className="eyebrow mb-2">{title}</div>
      <div className="space-y-1">
        {groups.map((g) => {
          const isOpen = open === g.id
          const subs = g.subcategorias
          return (
            <div key={g.id} className="rounded-xl transition-colors hover:bg-surface-2">
              <button
                onClick={() => { setOpen(isOpen ? null : g.id); setNueva('') }}
                aria-expanded={isOpen}
                className="flex w-full items-center gap-2.5 px-2 py-1.5 text-left text-sm"
              >
                <span className="h-7 w-7 shrink-0 rounded-lg inline-flex items-center justify-center" style={{ background: `${g.color}22`, color: g.color }}>
                  <CategoryIcon cat={g} size={14} />
                </span>
                <span className="flex-1 font-medium truncate">{g.nombre}</span>
                <span className="text-xs text-muted-2 tnum">{subs.length}</span>
                <motion.span animate={{ rotate: isOpen ? 90 : 0 }}>
                  <ChevronRight className="h-3.5 w-3.5 text-muted-2" />
                </motion.span>
              </button>
              <Collapse open={isOpen}>
                <div className="space-y-2 px-2 pb-2.5 pl-11">
                  <div className="flex flex-wrap gap-1.5">
                    {subs.length === 0 ? (
                      <span className="text-xs text-muted-2">(sin subcategorías)</span>
                    ) : subs.map((c) => (
                      <span key={c.id} className="inline-flex items-center gap-1 rounded-full bg-surface px-2 py-0.5 text-xs text-muted">
                        <CategoryIcon cat={c} size={11} />
                        {c.nombre}
                      </span>
                    ))}
                  </div>
                  <form
                    className="flex items-center gap-2"
                    onSubmit={(e) => { e.preventDefault(); crear(g) }}
                  >
                    <Input
                      value={isOpen ? nueva : ''}
                      onChange={(e) => setNueva(e.target.value)}
                      placeholder={`Nueva subcategoría en ${g.nombre}`}
                      className="h-8 text-xs"
                    />
                    <Button type="submit" size="sm" disabled={creando || !nueva.trim()}>
                      <Plus className="h-3.5 w-3.5" /> Agregar
                    </Button>
                  </form>
                </div>
              </Collapse>
            </div>
          )
        })}
      </div>
    </div>
  )
}
