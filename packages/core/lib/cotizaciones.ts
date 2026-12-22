// Cotizaciones automáticas (compartido por mobile y desktop).
//   ARS/USD: valor del día con varias fuentes en cascada (dolarapi.com,
//            criptoya.com, bluelytics.com.ar, argentinadatos.com) para no
//            depender de un solo servicio + argentinadatos.com (histórico diario)
//   COP/USD: TRM oficial de la Superfinanciera vía datos.gov.co (histórico), o
//            compra/venta de mercado vía co.dolarapi.com (solo cotización del día)
// Para cada divisa se elige qué precio se usa: compra, venta o promedio.
// Todas son APIs públicas, gratuitas y con CORS abierto.
//
// El resultado se guarda en la configuración compartida: `tipoCambio` (hoy) y
// `historialTipoCambio` (promedio de cada mes pasado). Las conversiones usan
// la cotización del mes de cada movimiento (ver currency.ts).
import { ExchangeRateRecord, FuenteCambio, PrecioCambio, PrecioCambioCOP, PreciosCambio, Settings } from '../types'
import { guardarSettings, updateSettings } from './settings'
import { shiftMonth } from './constants'

const CASA: Record<Exclude<FuenteCambio, 'manual'>, string> = { mep: 'bolsa', oficial: 'oficial', blue: 'blue' }

/** Meses de historial que se mantienen completos hacia atrás */
const MESES_HISTORIAL = 24
/** Intervalo mínimo entre sincronizaciones automáticas */
const INTERVALO_MS = 6 * 3600 * 1000
/** Tiempo máximo por request: la cotización del día es chica, el histórico de ARS pesa ~500 KB */
const TIMEOUT_HOY_MS = 8000
const TIMEOUT_HISTORICO_MS = 20000
/** Espera antes del único reintento por fuente */
const ESPERA_REINTENTO_MS = 1000

function mesActual(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

async function getJSONUnaVez<T>(url: string, timeoutMs: number): Promise<T> {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(url, { cache: 'no-store', signal: ctrl.signal })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return (await res.json()) as T
  } catch (err) {
    if (ctrl.signal.aborted) throw new Error(`timeout de ${timeoutMs / 1000} s`)
    throw err
  } finally {
    clearTimeout(t)
  }
}

/**
 * GET con timeout y un reintento: son servicios públicos que a veces tardan o
 * devuelven un 5xx aislado. Si falla igual, deja registro de qué URL y por qué.
 */
async function getJSON<T>(url: string, timeoutMs: number): Promise<T> {
  try {
    return await getJSONUnaVez<T>(url, timeoutMs)
  } catch {
    await new Promise((r) => setTimeout(r, ESPERA_REINTENTO_MS))
    try {
      return await getJSONUnaVez<T>(url, timeoutMs)
    } catch (err) {
      console.warn(`[cotizaciones] ${url} no respondió:`, err instanceof Error ? err.message : err)
      throw err
    }
  }
}

function promedio(nums: number[]): number | null {
  const v = nums.filter((n) => Number.isFinite(n) && n > 0)
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null
}

const redondear = (n: number) => Math.round(n * 100) / 100

type Casa = Exclude<FuenteCambio, 'manual'>

/** Las dos puntas de una cotización; null si la fuente no trae esa punta */
interface Par { compra: number | null; venta: number | null }

interface FuenteARS {
  nombre: string
  url: (casa: Casa) => string | null
  /** Compra y venta para la casa pedida; null si la respuesta no trae ninguna */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  par: (json: any, casa: Casa) => Par | null
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null)

export const PRECIOS_DEFAULT: PreciosCambio = { ARS: 'venta', COP: 'trm' }

/** Punta pedida de un par; null si falta alguna de las necesarias */
function elegir(par: Par | null, precio: PrecioCambio): number | null {
  if (!par) return null
  if (precio === 'compra') return par.compra
  if (precio === 'venta') return par.venta
  return par.compra !== null && par.venta !== null ? (par.compra + par.venta) / 2 : null
}

/** En orden de preferencia: se usa la primera que responda con un valor válido */
const FUENTES_ARS: FuenteARS[] = [
  {
    nombre: 'dolarapi.com',
    url: (casa) => `https://dolarapi.com/v1/dolares/${CASA[casa]}`,
    par: (j) => ({ compra: num(j?.compra), venta: num(j?.venta) }),
  },
  {
    nombre: 'criptoya.com',
    url: () => 'https://criptoya.com/api/dolar',
    par: (j, casa) => {
      if (casa === 'mep') {
        // Cotiza un único precio de bono: no distingue compra de venta
        const p = num(j?.mep?.al30?.ci?.price) ?? num(j?.mep?.al30?.['24hs']?.price)
        return { compra: p, venta: p }
      }
      const c = j?.[casa]
      return { compra: num(c?.bid) ?? num(c?.price), venta: num(c?.ask) ?? num(c?.price) }
    },
  },
  {
    nombre: 'bluelytics.com.ar',
    // No publica MEP
    url: (casa) => (casa === 'mep' ? null : 'https://api.bluelytics.com.ar/v2/latest'),
    par: (j, casa) => ({ compra: num(j?.[casa]?.value_buy), venta: num(j?.[casa]?.value_sell) }),
  },
  {
    nombre: 'argentinadatos.com',
    // Histórico completo (~500 KB): último recurso, se toma el dato más reciente
    url: (casa) => `https://api.argentinadatos.com/v1/cotizaciones/dolares/${CASA[casa]}`,
    par: (j) => {
      const u = Array.isArray(j) && j.length ? j[j.length - 1] : null
      return u ? { compra: num(u.compra), venta: num(u.venta) } : null
    },
  },
]

async function precioDe(f: FuenteARS, casa: Casa, precio: PrecioCambio): Promise<number> {
  const url = f.url(casa)
  if (!url) throw new Error(`${f.nombre} no publica el dólar ${casa}`)
  const timeout = f.nombre === 'argentinadatos.com' ? TIMEOUT_HISTORICO_MS : TIMEOUT_HOY_MS
  const v = elegir(f.par(await getJSON(url, timeout), casa), precio)
  if (v === null) throw new Error(`${f.nombre}: respuesta sin ${precio} para ${casa}`)
  return v
}

/**
 * Dólar del día sin depender de un solo servicio: consulta en paralelo las
 * fuentes livianas y usa la de mayor preferencia que respondió; solo si
 * fallan todas descarga el histórico de argentinadatos y toma el último dato.
 */
async function fetchARSHoy(casa: Casa, precio: PrecioCambio): Promise<number> {
  const livianas = FUENTES_ARS.slice(0, -1)
  const res = await Promise.allSettled(livianas.map((f) => precioDe(f, casa, precio)))
  const i = res.findIndex((r) => r.status === 'fulfilled')
  if (i >= 0) {
    if (i > 0) console.warn(`[cotizaciones] dólar ${casa} tomado de ${livianas[i].nombre} (fallaron las anteriores)`)
    return (res[i] as PromiseFulfilledResult<number>).value
  }
  const ultimo = FUENTES_ARS[FUENTES_ARS.length - 1]
  const v = await precioDe(ultimo, casa, precio)
  console.warn(`[cotizaciones] dólar ${casa} tomado de ${ultimo.nombre} (fallaron las demás)`)
  return v
}

/** COP por USD del día: TRM oficial o compra/venta de mercado (co.dolarapi.com) */
async function fetchCOPHoy(precio: PrecioCambioCOP): Promise<number> {
  if (precio === 'trm') {
    const r = await getJSON<{ valor: string }[]>('https://www.datos.gov.co/resource/32sa-8pi3.json?$limit=1&$order=vigenciadesde%20DESC', TIMEOUT_HOY_MS)
    const v = parseFloat(r[0]?.valor ?? '')
    if (!(v > 0)) throw new Error('TRM sin valor')
    return redondear(v)
  }
  const j = await getJSON<{ compra?: number; venta?: number }>('https://co.dolarapi.com/v1/cotizaciones/usd', TIMEOUT_HOY_MS)
  const v = elegir({ compra: num(j?.compra), venta: num(j?.venta) }, precio)
  if (v === null) throw new Error(`co.dolarapi.com: respuesta sin ${precio}`)
  return redondear(v)
}

export interface CotizacionesHoy { ARS_USD: number; COP_USD: number }

export type MonedaCotizada = 'ARS' | 'COP'

/**
 * Cotización del día para la fuente elegida. Si una de las dos fuentes falla
 * (son servicios públicos y pueden caerse un rato), se conserva el valor
 * anterior de esa moneda en lugar de descartar también la otra; `fallidas`
 * indica cuáles no respondieron.
 */
export async function fetchCotizacionesHoy(
  fuente: Casa,
  previo?: CotizacionesHoy,
  precios: PreciosCambio = PRECIOS_DEFAULT,
): Promise<CotizacionesHoy & { fallidas: MonedaCotizada[] }> {
  const [ars, cop] = await Promise.allSettled([
    fetchARSHoy(fuente, precios.ARS),
    fetchCOPHoy(precios.COP),
  ])
  const arsNuevo = ars.status === 'fulfilled' ? ars.value : null
  const copNuevo = cop.status === 'fulfilled' ? cop.value : null
  const ARS_USD = arsNuevo ?? previo?.ARS_USD
  const COP_USD = copNuevo ?? previo?.COP_USD
  if (!(ARS_USD && ARS_USD > 0) || !(COP_USD && COP_USD > 0)) throw new Error('cotización no disponible')
  const fallidas: MonedaCotizada[] = []
  if (arsNuevo === null) fallidas.push('ARS')
  if (copNuevo === null) fallidas.push('COP')
  return { ARS_USD, COP_USD, fallidas }
}

/** Promedio mensual de los meses pedidos (los que falten en la fuente no se devuelven) */
export async function fetchPromediosMensuales(
  fuente: Casa,
  meses: string[],
  precioARS: PrecioCambio = 'venta',
): Promise<ExchangeRateRecord[]> {
  if (meses.length === 0) return []
  const desde = [...meses].sort()[0]
  const [arsRes, copRes] = await Promise.allSettled([
    getJSON<{ fecha: string; compra?: number; venta?: number }[]>(
      `https://api.argentinadatos.com/v1/cotizaciones/dolares/${CASA[fuente]}`,
      TIMEOUT_HISTORICO_MS,
    ),
    getJSON<{ valor: string; vigenciadesde: string }[]>(
      `https://www.datos.gov.co/resource/32sa-8pi3.json?$limit=5000&$where=vigenciadesde%20%3E%3D%20'${desde}-01T00:00:00'`,
      TIMEOUT_HISTORICO_MS,
    ),
  ])
  // Sin las dos fuentes no se puede armar ningún promedio: los meses quedan
  // pendientes y se reintentan en la próxima sincronización.
  // El historial de COP es siempre la TRM: no hay serie gratuita de compra/venta.
  if (arsRes.status !== 'fulfilled' || copRes.status !== 'fulfilled') return []
  const ars = arsRes.value
  const cop = copRes.value
  const arsPorMes = new Map<string, number[]>()
  for (const r of ars) {
    const m = r.fecha?.slice(0, 7)
    const v = elegir({ compra: num(r.compra), venta: num(r.venta) }, precioARS)
    if (m && m >= desde && v !== null) arsPorMes.set(m, [...(arsPorMes.get(m) ?? []), v])
  }
  const copPorMes = new Map<string, number[]>()
  for (const r of cop) {
    const m = r.vigenciadesde?.slice(0, 7)
    if (m) copPorMes.set(m, [...(copPorMes.get(m) ?? []), parseFloat(r.valor)])
  }
  const out: ExchangeRateRecord[] = []
  for (const mes of meses) {
    const a = promedio(arsPorMes.get(mes) ?? [])
    const c = promedio(copPorMes.get(mes) ?? [])
    if (a && c) out.push({ mes, ARS_USD: redondear(a), COP_USD: redondear(c), fuente, precioARS })
  }
  return out
}

/**
 * Resultado de una sincronización:
 * - `ok`: las dos monedas se actualizaron.
 * - `parcial`: una sola respondió; la otra conserva su valor anterior.
 * - `error`: no respondió ninguna o no se pudo guardar.
 * - `omitido`: modo manual o sincronizado hace menos de 6 h (sin `force`).
 */
export interface ResultadoSync {
  estado: 'ok' | 'parcial' | 'error' | 'omitido'
  /** Monedas cuya fuente no respondió */
  fallidas: MonedaCotizada[]
}

let enCurso: Promise<ResultadoSync> | null = null

/**
 * Actualiza la cotización de hoy y completa el historial mensual si hace
 * falta. No hace nada en modo manual ni si se sincronizó hace menos de 6 h
 * (salvo `force`).
 */
export function syncCotizaciones(s: Settings, { force = false } = {}): Promise<ResultadoSync> {
  if (enCurso) return enCurso
  enCurso = (async (): Promise<ResultadoSync> => {
    const fuente = s.fuenteCambio ?? 'mep'
    const precios = s.precioCambio ?? PRECIOS_DEFAULT
    if (fuente === 'manual') return { estado: 'omitido', fallidas: [] }

    const actual = mesActual()
    const pasados = Array.from({ length: MESES_HISTORIAL }, (_, i) => shiftMonth(actual, -(MESES_HISTORIAL - i)))
    // Un mes pasado se (re)calcula si no tiene registro o si vino de otra fuente
    // (carga manual o cambio de MEP a oficial/blue) o con otro precio ARS.
    const faltantes = pasados.filter((m) => {
      const h = s.historialTipoCambio?.find((x) => x.mes === m)
      return h?.fuente !== fuente || (h.precioARS ?? 'venta') !== precios.ARS
    })

    const reciente = s.cambioActualizado && Date.now() - new Date(s.cambioActualizado).getTime() < INTERVALO_MS
    if (!force && reciente) return { estado: 'omitido', fallidas: [] }

    const [hoy, nuevos] = await Promise.all([
      fetchCotizacionesHoy(fuente, s.tipoCambio, precios),
      fetchPromediosMensuales(fuente, faltantes, precios.ARS),
    ])
    const completa = hoy.fallidas.length === 0
    // Ninguna respondió (había valores previos, por eso no lanzó): no hay nada nuevo de hoy
    if (hoy.fallidas.length === 2 && nuevos.length === 0) return { estado: 'error', fallidas: hoy.fallidas }

    const porMes = new Map((s.historialTipoCambio ?? []).map((h) => [h.mes, h]))
    for (const r of nuevos) porMes.set(r.mes, r)
    const historialTipoCambio = [...porMes.values()].sort((a, b) => a.mes.localeCompare(b.mes))

    await guardarSettings('shared', {
      tipoCambio: { ARS_USD: hoy.ARS_USD, COP_USD: hoy.COP_USD },
      historialTipoCambio,
      // Si una fuente falló no se marca como actualizada: se reintenta al próximo arranque
      ...(completa ? { cambioActualizado: new Date().toISOString() } : {}),
    })
    if (completa) return { estado: 'ok', fallidas: [] }
    return { estado: hoy.fallidas.length === 2 ? 'error' : 'parcial', fallidas: hoy.fallidas }
  })()
    .catch((err): ResultadoSync => {
      console.warn('[cotizaciones] no se pudo sincronizar:', err)
      return { estado: 'error', fallidas: ['ARS', 'COP'] }
    })
    .finally(() => { enCurso = null })
  return enCurso
}

/** Cambia la fuente y, si es automática, recalcula hoy + historial al instante */
export async function cambiarFuenteCambio(s: Settings, fuente: FuenteCambio): Promise<ResultadoSync> {
  await updateSettings('shared', { fuenteCambio: fuente })
  if (fuente === 'manual') return { estado: 'omitido', fallidas: [] }
  return syncCotizaciones({ ...s, fuenteCambio: fuente }, { force: true })
}

/** Cambia el precio (compra/venta/promedio/TRM) de una divisa y recalcula hoy + historial ARS */
export async function cambiarPrecioCambio(
  s: Settings,
  moneda: MonedaCotizada,
  precio: PrecioCambioCOP,
): Promise<ResultadoSync> {
  const precioCambio = { ...(s.precioCambio ?? PRECIOS_DEFAULT), [moneda]: precio } as PreciosCambio
  await updateSettings('shared', { precioCambio })
  if ((s.fuenteCambio ?? 'mep') === 'manual') return { estado: 'omitido', fallidas: [] }
  return syncCotizaciones({ ...s, precioCambio }, { force: true })
}

const NOMBRE_MONEDA: Record<MonedaCotizada, string> = { ARS: 'el dólar (ARS)', COP: 'la TRM (COP)' }

/** Texto para el usuario según el resultado; null si no hay nada que avisar */
export function mensajeSync(
  r: ResultadoSync,
  exito = 'Cotización actualizada',
): { texto: string; tipo: 'success' | 'warning' | 'error' } | null {
  switch (r.estado) {
    case 'ok':
      return { texto: exito, tipo: 'success' }
    case 'parcial': {
      const fallo = r.fallidas[0]
      const ok: MonedaCotizada = fallo === 'ARS' ? 'COP' : 'ARS'
      return {
        texto: `Se actualizó ${NOMBRE_MONEDA[ok]}; ${NOMBRE_MONEDA[fallo]} no respondió y se mantiene el valor anterior`,
        tipo: 'warning',
      }
    }
    case 'error':
      return { texto: 'No se pudo obtener la cotización: los servicios no respondieron', tipo: 'error' }
    case 'omitido':
      return null
  }
}

export const FUENTES_CAMBIO: { value: FuenteCambio; label: string; detalle: string }[] = [
  { value: 'mep', label: 'MEP', detalle: 'Dólar bolsa (MEP) · TRM para COP' },
  { value: 'oficial', label: 'Oficial', detalle: 'Dólar oficial · TRM para COP' },
  { value: 'blue', label: 'Blue', detalle: 'Dólar blue · TRM para COP' },
  { value: 'manual', label: 'Manual', detalle: 'Se cargan a mano y se usan para todos los meses sin historial' },
]

export const PRECIOS_ARS: { value: PrecioCambio; label: string }[] = [
  { value: 'compra', label: 'Compra' },
  { value: 'venta', label: 'Venta' },
  { value: 'promedio', label: 'Promedio' },
]
export const PRECIOS_COP: { value: PrecioCambioCOP; label: string }[] = [
  { value: 'trm', label: 'TRM' },
  ...PRECIOS_ARS,
]

/** "hace 5 min", "hace 3 h", "hace 2 días" */
export function haceCuanto(iso: string | null | undefined): string {
  if (!iso) return 'nunca'
  const min = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000))
  if (min < 1) return 'recién'
  if (min < 60) return `hace ${min} min`
  const h = Math.round(min / 60)
  if (h < 24) return `hace ${h} h`
  const d = Math.round(h / 24)
  return `hace ${d} día${d !== 1 ? 's' : ''}`
}
