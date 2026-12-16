'use client'

import { useState } from 'react'
import { CreditCard, Pencil, Trash2, Plus, X } from 'lucide-react'
import { useUIStore } from '@finanzas/core/store/useUIStore'
import { agregarTarjeta, eliminarTarjeta, borradorTarjeta, guardarBorradorTarjeta, descripcionTarjeta, BorradorTarjeta } from '@finanzas/core/lib/tarjetas'
import { monthLabel } from '@finanzas/core/lib/constants'
import { Settings, Tarjeta } from '@finanzas/core/types'

const inputCls = 'w-full min-w-0 bg-gray-500/[0.06] rounded-xl px-3 h-9 text-sm outline-none focus:ring-2 focus:ring-primary/25'

/** Alta, datos y baja de tarjetas de crédito */
export default function TarjetasAjustes({ s }: { s: Settings }) {
  const showToast = useUIStore((st) => st.showToast)
  const tarjetas = s.tarjetas ?? []
  const [nombre, setNombre] = useState('')
  const [editando, setEditando] = useState<{ id: string; b: BorradorTarjeta } | null>(null)
  const [borrando, setBorrando] = useState<string | null>(null)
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

  async function guardar(t: Tarjeta, b: BorradorTarjeta) {
    if (await run(() => guardarBorradorTarjeta(s, t, b), 'Tarjeta guardada')) setEditando(null)
  }

  const set = (k: keyof BorradorTarjeta, v: string) => setEditando((e) => (e ? { ...e, b: { ...e.b, [k]: v } } : e))

  return (
    <div className="space-y-2 pt-1">
      <p className="text-xs text-gray-500">
        Un egreso asignado a una tarjeta se paga en el próximo vencimiento: su pago se genera solo e incluye las cuotas cargadas con el mismo nombre de tarjeta.
      </p>
      {tarjetas.map((t) => (
        <div key={t.id} className="rounded-2xl bg-gray-500/[0.06] p-2.5">
          <div className="flex items-center gap-2.5">
            <span className="h-8 w-8 shrink-0 rounded-xl flex items-center justify-center text-white" style={{ background: t.color }}>
              <CreditCard size={15} />
            </span>
            {borrando === t.id ? (
              <>
                <span className="flex-1 min-w-0 text-xs text-gray-600">
                  ¿Eliminar <b>{t.nombre}</b>? Sus gastos quedan sin asignar y se borran sus pagos pendientes.
                </span>
                <button disabled={busy} onClick={async () => { setBorrando(null); await run(() => eliminarTarjeta(s, t.id), `${t.nombre} eliminada`) }}
                  className="px-2.5 h-8 rounded-lg bg-rose-500 text-white text-xs font-semibold">Eliminar</button>
                <button onClick={() => setBorrando(null)} className="px-2 h-8 text-xs text-gray-500 font-semibold">No</button>
              </>
            ) : (
              <>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold text-gray-900 truncate">{t.nombre}</p>
                  <p className="text-[11px] text-gray-500 leading-snug">{descripcionTarjeta(t, s)}</p>
                  <p className="text-[11px] text-gray-400">Cuotas desde {monthLabel(t.desde)}</p>
                </div>
                {editando?.id === t.id ? (
                  <button onClick={() => setEditando(null)} aria-label="Cerrar edición" className="p-1.5 text-gray-400"><X size={16} /></button>
                ) : (
                  <button onClick={() => setEditando({ id: t.id, b: borradorTarjeta(t) })} aria-label={`Editar ${t.nombre}`} className="p-1.5 text-gray-400"><Pencil size={14} /></button>
                )}
                <button onClick={() => setBorrando(t.id)} aria-label={`Eliminar ${t.nombre}`} className="p-1.5 text-red-400"><Trash2 size={14} /></button>
              </>
            )}
          </div>

          {editando?.id === t.id && (
            <form
              className="mt-3 space-y-2.5"
              onSubmit={(e) => { e.preventDefault(); guardar(t, editando.b) }}
            >
              <Campo label="Nombre">
                <input value={editando.b.nombre} onChange={(e) => set('nombre', e.target.value)} className={inputCls} />
              </Campo>
              <div className="grid grid-cols-2 gap-2">
                <Campo label="Día de cierre" hint="Sin indicar: fin de mes">
                  <input inputMode="numeric" value={editando.b.diaCierre} onChange={(e) => set('diaCierre', e.target.value)} placeholder="p. ej. 26" className={inputCls} />
                </Campo>
                <Campo label="Día de vencimiento" hint="Si no hay resumen">
                  <input inputMode="numeric" value={editando.b.diaVencimiento} onChange={(e) => set('diaVencimiento', e.target.value)} placeholder="10" className={inputCls} />
                </Campo>
                <Campo label="Límite (ARS)">
                  <input inputMode="decimal" value={editando.b.limite} onChange={(e) => set('limite', e.target.value)} placeholder="Opcional" className={inputCls} />
                </Campo>
                <Campo label="Tasa mensual (TEM %)" hint="Si el resumen no la trae">
                  <input inputMode="decimal" value={editando.b.temDefecto} onChange={(e) => set('temDefecto', e.target.value)} placeholder="p. ej. 6,59" className={inputCls} />
                </Campo>
              </div>
              <Campo label="Categoría del pago" hint="Una línea planificada con esta categoría se une al pago de la tarjeta">
                <select value={editando.b.categoriaPago} onChange={(e) => set('categoriaPago', e.target.value)} className={inputCls}>
                  <option value="">Automática (la que se llama igual)</option>
                  {s.categoriasGasto.filter((g) => g.activa !== false).map((g) => (
                    <optgroup key={g.id} label={g.nombre}>
                      <option value={g.id}>{g.nombre}</option>
                      {g.subcategorias.map((c) => <option key={c.id} value={c.id}>{g.nombre} › {c.nombre}</option>)}
                    </optgroup>
                  ))}
                </select>
              </Campo>
              <Campo label="Nombre en el resumen del banco" hint="Solo si el resumen la nombra distinto (p. ej. BBVA Mastercard)">
                <input value={editando.b.emisorResumen} onChange={(e) => set('emisorResumen', e.target.value)} placeholder="Opcional" className={inputCls} />
              </Campo>
              <div className="flex gap-2 pt-1">
                <button type="button" onClick={() => setEditando(null)} className="flex-1 h-9 rounded-xl text-sm font-semibold text-gray-500 bg-gray-500/[0.06]">Cancelar</button>
                <button type="submit" disabled={busy || !editando.b.nombre.trim()} className="flex-1 h-9 rounded-xl bg-primary text-white text-sm font-semibold disabled:opacity-40">
                  {busy ? 'Guardando…' : 'Guardar'}
                </button>
              </div>
            </form>
          )}
        </div>
      ))}
      <form
        className="flex gap-2"
        onSubmit={async (e) => { e.preventDefault(); if (await run(() => agregarTarjeta(s, nombre), 'Tarjeta agregada')) setNombre('') }}
      >
        <input value={nombre} onChange={(e) => setNombre(e.target.value)} placeholder="Nueva tarjeta (p. ej. Visa Galicia)"
          className="flex-1 min-w-0 border border-dashed border-gray-300 rounded-xl px-3 h-10 text-sm bg-transparent outline-none focus:ring-2 focus:ring-primary/25" />
        <button type="submit" disabled={busy || !nombre.trim()} className="px-3 h-10 rounded-xl bg-primary text-white text-sm font-semibold flex items-center gap-1 disabled:opacity-40">
          <Plus size={14} /> Agregar
        </button>
      </form>
    </div>
  )
}

function Campo({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="block text-[11px] font-semibold text-gray-600 mb-1">{label}</span>
      {children}
      {hint && <span className="block mt-0.5 text-[10.5px] text-gray-400 leading-snug">{hint}</span>}
    </label>
  )
}
