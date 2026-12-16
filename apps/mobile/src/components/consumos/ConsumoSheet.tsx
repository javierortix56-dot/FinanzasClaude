'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { Camera, Images } from 'lucide-react'
import { useSettingsStore } from '@finanzas/core/store/useSettingsStore'
import { useUIStore } from '@finanzas/core/store/useUIStore'
import { useAuthStore } from '@finanzas/core/store/useAuthStore'
import { DEFAULT_SETTINGS } from '@finanzas/core/lib/settings'
import { usuarioId } from '@finanzas/core/lib/resumenes'
import { describirDestino, destinoGasto, fetchMovimientosDe, registrarGastosReales } from '@finanzas/core/lib/modoGasto'
import { fetchReglas, reglaParaNombre } from '@finanzas/core/lib/comercioReglas'
import { formatAmount, getCatFromSettings, monthLabel, shiftMonth, toLocalDateString } from '@finanzas/core/lib/constants'
import { mesPagoDeConsumo, tarjetaDeCategoriaPago } from '@finanzas/core/lib/tarjetas'
import { addCompraCuotas, deleteCompraCuotas } from '@finanzas/core/lib/cuotas'
import { offerUndo } from '@/lib/undo'
import { evalMonto } from '@finanzas/core/lib/calc'
import { Consumo, Currency, MedioPago, Settings, Transaction } from '@finanzas/core/types'
import Sheet, { FieldLabel, fieldClass } from '@/components/ui/Sheet'
import CategoriaSelect from '@/components/consumos/CategoriaSelect'
import CapturaSheet from '@/components/consumos/CapturaSheet'
import { haptic } from '@/lib/haptics'

/**
 * Registrar un gasto real: a mano, con foto del ticket o con captura de los
 * movimientos del día. Según la categoría: llena su cupo (Mercado, Uber…),
 * marca como pagado el pago único planificado (con el monto real) o queda
 * como gasto no planificado.
 */
export default function ConsumoSheet({ open, onClose, existentes, categoriaInicial }: {
  open: boolean
  onClose: () => void
  existentes: Consumo[]
  categoriaInicial?: string | null
}) {
  const s = (useSettingsStore((st) => st.settings) ?? DEFAULT_SETTINGS) as Settings
  const showToast = useUIStore((st) => st.showToast)
  const { user } = useAuthStore()
  const tarjetas = s.tarjetas ?? []

  const [monto, setMonto] = useState('')
  const [moneda, setMoneda] = useState<Currency>('ARS')
  const [comercio, setComercio] = useState('')
  const [categoria, setCategoria] = useState<string | null>(null)
  const [fecha, setFecha] = useState(toLocalDateString())
  const [medio, setMedio] = useState('')
  const [guardando, setGuardando] = useState(false)
  // Cuotas (solo con tarjeta de crédito): '1', '3', '6', '12' u 'otra'
  const [cuotas, setCuotas] = useState('1')
  const [cuotasOtra, setCuotasOtra] = useState('')
  const [archivo, setArchivo] = useState<{ file: File; modo: 'ticket' | 'movimientos' } | null>(null)
  const fotoRef = useRef<HTMLInputElement>(null)
  const capturaRef = useRef<HTMLInputElement>(null)
  const reglasRef = useRef<Awaited<ReturnType<typeof fetchReglas>> | null>(null)
  // Movimientos del mes del gasto: para encontrar el pago planificado que corresponde
  const [movs, setMovs] = useState<Transaction[]>([])
  const mes = fecha.slice(0, 7)
  useEffect(() => {
    if (!open) return
    let cancel = false
    fetchMovimientosDe([mes]).then((t) => { if (!cancel) setMovs(t) }).catch(() => { if (!cancel) setMovs([]) })
    return () => { cancel = true }
  }, [open, mes])
  const destino = useMemo(() => (categoria ? destinoGasto({ categoria, fecha }, movs, s) : null), [categoria, fecha, movs, s])
  // El pago de una tarjeta no es un gasto: se registra como abono en el pago automático del mes
  const tarjetaPagada = categoria ? tarjetaDeCategoriaPago(categoria, s) : undefined
  const pagoAuto = tarjetaPagada
    ? movs.find((t) => t.pagoTarjeta?.tarjetaId === tarjetaPagada.id && t.pagoTarjeta.mes === mes && t.pagoTarjeta.moneda === moneda)
    : undefined
  const tarjetasMedio = tarjetas.filter((t) => t.id !== tarjetaPagada?.id)
  useEffect(() => {
    if (tarjetaPagada && medio === `t:${tarjetaPagada.id}`) setMedio('')
  }, [tarjetaPagada, medio])
  function abrirPago() {
    if (!pagoAuto) return
    haptic('light')
    onClose()
    useUIStore.getState().openEditModal(pagoAuto)
  }
  // Pago planificado: se propone su monto (se corrige si vino otro)
  useEffect(() => {
    if (destino?.tipo === 'pago' && !monto && !tarjetaDeCategoriaPago(destino.linea.categoria, s)) setMonto(String(Math.round(destino.linea.montoPlanificado ?? destino.linea.monto)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [destino])

  useEffect(() => {
    if (!open) return
    setMonto(''); setComercio(''); setFecha(toLocalDateString()); setCategoria(categoriaInicial ?? null)
    setCuotas('1'); setCuotasOtra('')
    // Un solo medio: si hay una tarjeta, es la opción más común
    setMedio(tarjetas.length === 1 ? `t:${tarjetas[0].id}` : '')
    fetchReglas().then((r) => { reglasRef.current = r }).catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // Al escribir el comercio, sugiere la categoría que ya aprendió de los resúmenes
  function cambiarComercio(v: string) {
    setComercio(v)
    const r = reglasRef.current ? reglaParaNombre(v, reglasRef.current) : undefined
    if (r?.categoria && !categoria) setCategoria(r.categoria)
  }

  // "20.000" = veinte mil (punto de miles); la coma es el decimal; se admiten cuentas ("12.500+7.500")
  const valor = evalMonto(monto) ?? 0
  // Con tarjeta: a qué pago va y, si es en cuotas, cuánto es cada una
  const tarjetaSel = medio.startsWith('t:') ? tarjetas.find((t) => t.id === medio.slice(2)) : undefined
  const mesPago = tarjetaSel ? mesPagoDeConsumo(fecha, tarjetaSel) : null
  const nCuotas = !tarjetaSel ? 1 : cuotas === 'otra' ? parseInt(cuotasOtra, 10) || 0 : Number(cuotas)
  const enCuotas = !!tarjetaSel && nCuotas > 1
  const cuotasOk = !tarjetaSel || (nCuotas >= 1 && nCuotas <= 60)
  const montoCuota = enCuotas ? Math.round((valor / nCuotas) * 100) / 100 : valor
  const valido = valor > 0 && !!categoria && !pagoAuto && cuotasOk

  async function guardar() {
    if (!valido) return
    setGuardando(true)
    try {
      // En cuotas: es una compra en cuotas de la tarjeta; cada cuota entra en el pago de su mes
      if (enCuotas && tarjetaSel && mesPago) {
        const nombre = comercio.trim() || (getCatFromSettings(categoria!, s)?.nombre ?? 'Compra en cuotas')
        const id = await addCompraCuotas({
          descripcion: nombre, tarjeta: tarjetaSel.nombre, moneda, montoCuota, totalCuotas: nCuotas,
          primerMes: mesPago, creadoPor: usuarioId(user),
        })
        offerUndo(`${nombre} en ${nCuotas} cuotas`, () => deleteCompraCuotas(id))
        haptic('success')
        onClose()
        return
      }
      const esTarjeta = medio.startsWith('t:')
      await registrarGastosReales([{
        fecha, monto: Math.round(valor * 100) / 100, moneda, categoria: categoria!,
        comercio: comercio.trim(), descripcion: comercio.trim(),
        medio: esTarjeta ? 'credito' : ((medio || null) as MedioPago | null),
        tarjetaId: esTarjeta ? medio.slice(2) : null,
      }], s, usuarioId(user), 'manual', movs)
      haptic('success')
      onClose()
    } catch (err) {
      showToast(`No se pudo guardar: ${err instanceof Error ? err.message : String(err)}`, 'error')
    } finally {
      setGuardando(false)
    }
  }

  function elegirArchivo(e: React.ChangeEvent<HTMLInputElement>, modo: 'ticket' | 'movimientos') {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (f) { haptic(); setArchivo({ file: f, modo }) }
  }

  return (
    <>
      <Sheet
        open={open}
        onClose={onClose}
        title="Registrar gasto"
        subtitle="Llena un cupo, paga lo planificado o queda como no planificado"
        footer={
          <div className="grid grid-cols-2 gap-2 px-5 pb-5 pt-2">
            <button onClick={onClose} className="h-11 rounded-2xl glass text-sm font-semibold text-gray-700">Cancelar</button>
            <button onClick={guardar} disabled={!valido || guardando}
              className="h-11 rounded-2xl bg-brand text-white text-sm font-bold shadow-soft disabled:opacity-60">
              {guardando ? 'Guardando…' : pagoAuto ? 'Use el pago de la tarjeta' : !categoria && valor > 0 ? 'Elija la categoría' : 'Guardar'}
            </button>
          </div>
        }
      >
        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={() => fotoRef.current?.click()}
            className="h-11 rounded-2xl glass text-[13px] font-semibold text-gray-700 inline-flex items-center justify-center gap-1.5">
            <Camera size={15} className="text-primary" /> Foto del ticket
          </button>
          <button type="button" onClick={() => capturaRef.current?.click()}
            className="h-11 rounded-2xl glass text-[13px] font-semibold text-gray-700 inline-flex items-center justify-center gap-1.5">
            <Images size={15} className="text-primary" /> Captura del día
          </button>
          <input ref={fotoRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => elegirArchivo(e, 'ticket')} />
          <input ref={capturaRef} type="file" accept="image/*" className="hidden" onChange={(e) => elegirArchivo(e, 'movimientos')} />
        </div>

        <p className="text-center text-[11px] text-gray-400">o a mano</p>

        <div>
          <FieldLabel>Monto</FieldLabel>
          <div className="flex gap-2">
            <input inputMode="decimal" value={monto} onChange={(e) => setMonto(e.target.value)} placeholder="20.000"
              className={`${fieldClass} text-lg font-bold tabular-nums`} />
            <select value={moneda} onChange={(e) => setMoneda(e.target.value as Currency)} className={`${fieldClass} !w-24`} aria-label="Moneda">
              {(['ARS', 'USD', 'COP'] as Currency[]).map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </div>
          {valor > 0 && monto.trim() !== String(valor) && (
            <p className="mt-1 text-[11px] font-semibold text-gray-400 tabular-nums">= {formatAmount(valor, moneda)}</p>
          )}
        </div>
        <div>
          <FieldLabel>Categoría</FieldLabel>
          <CategoriaSelect value={categoria} onChange={setCategoria} s={s} className={fieldClass} />
          {tarjetaPagada ? (
            <div className="mt-1.5 rounded-xl bg-amber-500/[0.08] ring-1 ring-amber-500/25 px-3 py-2 space-y-1.5">
              <p className="text-[11.5px] text-gray-700 leading-snug">
                Es el pago de la tarjeta <b>{tarjetaPagada.nombre}</b>, no una compra.
                {pagoAuto
                  ? ` Se carga como abono en el pago de ${monthLabel(mes)}, en una o varias veces.`
                  : ` No hay pago de ${monthLabel(mes)} en ${moneda} para esta tarjeta; si lo guarda, queda como un gasto suelto.`}
              </p>
              {pagoAuto && (
                <button type="button" onClick={abrirPago} className="h-8 px-3 rounded-lg bg-primary text-white text-[12px] font-semibold">
                  Abrir el pago de {monthLabel(mes)}
                </button>
              )}
            </div>
          ) : destino && categoria && (
            <p className={`mt-1 text-[11px] font-medium ${destino.tipo === 'puntual' ? 'text-amber-600' : 'text-primary'}`}>
              {describirDestino(destino, getCatFromSettings(categoria, s)?.nombre ?? 'la categoría')}
            </p>
          )}
        </div>
        <div>
          <FieldLabel>Comercio</FieldLabel>
          <input value={comercio} onChange={(e) => cambiarComercio(e.target.value)} placeholder="Mini market, Carnico…" className={fieldClass} />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <FieldLabel>Fecha</FieldLabel>
            <input type="date" value={fecha} onChange={(e) => setFecha(e.target.value)} className={fieldClass} />
          </div>
          <div>
            <FieldLabel>Medio de pago</FieldLabel>
            <select value={medio} onChange={(e) => setMedio(e.target.value)} className={fieldClass}>
              <option value="">Sin indicar</option>
              {tarjetasMedio.map((t) => <option key={t.id} value={`t:${t.id}`}>{t.nombre}</option>)}
              <option value="debito">Débito</option>
              <option value="efectivo">Efectivo</option>
              <option value="transferencia">Transferencia</option>
            </select>
          </div>
        </div>
        {tarjetaSel && mesPago && !pagoAuto && (
          <div>
            <FieldLabel>Cuotas</FieldLabel>
            <div className="flex gap-1.5">
              {['1', '3', '6', '12', 'otra'].map((o) => (
                <button key={o} type="button" onClick={() => { haptic('light'); setCuotas(o) }}
                  className={`h-9 flex-1 rounded-xl text-[12.5px] font-semibold ${cuotas === o ? 'bg-primary text-white' : 'glass text-gray-700'}`}>
                  {o === 'otra' ? 'Otra' : o === '1' ? '1 pago' : o}
                </button>
              ))}
            </div>
            {cuotas === 'otra' && (
              <input inputMode="numeric" value={cuotasOtra} onChange={(e) => setCuotasOtra(e.target.value.replace(/\D/g, ''))}
                placeholder="Cantidad de cuotas (2 a 60)" className={`${fieldClass} mt-1.5`} />
            )}
            <p className="mt-1 text-[11px] font-medium text-primary">
              {enCuotas
                ? `${nCuotas} cuotas de ${formatAmount(montoCuota, moneda)}, de ${monthLabel(mesPago)} a ${monthLabel(shiftMonth(mesPago, nCuotas - 1))}. Cada una se suma al pago de su mes.`
                : `Se suma al pago de ${tarjetaSel.nombre} de ${monthLabel(mesPago)}.`}
            </p>
          </div>
        )}
        <p className="text-[11px] text-gray-400 leading-relaxed">
          {enCuotas
            ? 'Queda en Compras en cuotas y se contrasta con el resumen. En el análisis, las cuotas cuentan en la categoría de la tarjeta.'
            : 'Con tarjeta de crédito, se contrasta con el resumen cuando lo suba.'}
        </p>
      </Sheet>

      <CapturaSheet archivo={archivo?.file ?? null} modo={archivo?.modo ?? 'movimientos'} existentes={existentes}
        onClose={(n) => { setArchivo(null); if (n > 0) onClose() }} />
    </>
  )
}
