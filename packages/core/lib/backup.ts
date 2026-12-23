import { supabase, SHARED_UUID } from './supabase'
import { Asignacion, Transaction } from '../types'
import { toLocalDateString } from './constants'
import { txToRow } from './transactions'
import { sinSyncPagos } from './tarjetas'

type Fila = Record<string, unknown>

/**
 * Tablas del respaldo, en el orden en que se restauran: la configuración antes
 * que los movimientos (los pagos dependen de las tarjetas) y cada resumen antes
 * que sus renglones. `clave` identifica la fila al restaurar.
 * Quedan afuera las que no son datos de la persona (avisos push, secretos, alertas).
 */
const TABLAS = [
  { tabla: 'configuracion',   pk: 'id',    clave: 'user_id',       nombre: 'ajustes' },
  { tabla: 'comercio_reglas', pk: 'clave', clave: 'clave',         nombre: 'reglas de comercios' },
  { tabla: 'cuentas',         pk: 'id',    clave: 'id',            nombre: 'cuentas' },
  { tabla: 'presupuestos',    pk: 'id',    clave: 'categoria,mes', nombre: 'presupuestos' },
  { tabla: 'compras_cuotas',  pk: 'id',    clave: 'id',            nombre: 'compras en cuotas' },
  { tabla: 'consumos',        pk: 'id',    clave: 'id',            nombre: 'consumos' },
  { tabla: 'resumenes',       pk: 'id',    clave: 'id',            nombre: 'resúmenes' },
  { tabla: 'resumen_items',   pk: 'id',    clave: 'id',            nombre: 'renglones de resúmenes' },
  { tabla: 'movimientos',     pk: 'id',    clave: 'id',            nombre: 'movimientos' },
] as const

type Tabla = (typeof TABLAS)[number]['tabla']

/** Respaldo completo: las filas tal como están en la base */
export interface BackupData {
  version: 3
  exportedAt: string
  tablas: Record<Tabla, Fila[]>
}

/** Formato anterior: solo movimientos, cuentas y presupuestos restaurables */
interface BackupViejo {
  version: 1 | 2
  exportedAt?: string
  transactions: Fila[]
  assets?: Fila[]
  budgets?: Fila[]
}

export type Backup = BackupData | BackupViejo

export interface ResultadoImport {
  filas: Partial<Record<Tabla, number>>
  /** Resúmenes del archivo que no se restauraron porque ya hay otro del mismo emisor y mes */
  resumenesOmitidos: number
}

const LECTURA = 1000
const ESCRITURA = 200

const motivo = (e: unknown) =>
  e instanceof Error ? e.message : (e as { message?: string } | null)?.message ?? String(e)

/** Lee una tabla entera, por páginas: la API devuelve como máximo 1000 filas por consulta */
async function leerTabla(tabla: Tabla, pk: string): Promise<Fila[]> {
  const filas: Fila[] = []
  for (;;) {
    let q = supabase.from(tabla).select('*', { count: 'exact' })
    if (tabla === 'movimientos') q = q.is('deleted_at', null)
    const { data, count, error } = await q.order(pk).range(filas.length, filas.length + LECTURA - 1)
    if (error) throw error
    if (count === null) throw new Error('no se pudo verificar la cantidad de filas')
    filas.push(...(data as Fila[]))
    if (filas.length >= count) return filas
    if (data.length === 0) throw new Error(`se leyeron ${filas.length} de ${count} filas`)
  }
}

/** Respaldo completo. Si falla la lectura de una tabla, falla todo: nunca devuelve uno incompleto. */
export async function exportBackup(): Promise<BackupData> {
  const pares = await Promise.all(TABLAS.map(async ({ tabla, pk, nombre }) => {
    try {
      return [tabla, await leerTabla(tabla, pk)] as const
    } catch (e) {
      throw new Error(`no se pudieron leer: ${nombre} (${motivo(e)})`)
    }
  }))
  const tablas = Object.fromEntries(pares) as BackupData['tablas']
  // Sin sesión válida la base responde vacío y sin error
  if (tablas.configuracion.length === 0) throw new Error('la base respondió vacía; inicia sesión de nuevo')
  return { version: 3, exportedAt: new Date().toISOString(), tablas }
}

export function downloadBackup(data: BackupData) {
  const json = JSON.stringify(data, null, 2)
  const blob = new Blob([json], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `finanzas-backup-${data.exportedAt.slice(0, 10)}.json`
  a.click()
  URL.revokeObjectURL(url)
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

/** Convierte el formato anterior a filas, conservando los identificadores */
function filasDeViejo(b: BackupViejo): Partial<Record<Tabla, Fila[]>> {
  const dia = (iso: unknown) => (typeof iso === 'string' && iso ? iso.slice(0, 10) : toLocalDateString())
  const id = (r: Fila) => {
    if (typeof r.id !== 'string' || !UUID.test(r.id)) {
      throw new Error('el archivo no trae los identificadores de los datos y se duplicarían')
    }
    return r.id
  }
  return {
    movimientos: b.transactions.map((r) => {
      const monto = Number(r.monto)
      const asignaciones: Asignacion[] = Array.isArray(r.asignaciones)
        ? r.asignaciones
        : r.asignadoA ? [{ ingresoId: r.asignadoA as string, monto }] : []
      const fecha = dia(r.fecha)
      const tx = { ...r, monto, asignaciones, fecha: { toDate: () => new Date(fecha + 'T12:00:00Z') } }
      return { id: id(r), ...txToRow(tx as unknown as Transaction), deleted_at: null }
    }),
    cuentas: (b.assets ?? []).map((r) => ({
      id: id(r),
      user_id: SHARED_UUID,
      name: r.nombre,
      kind: r.tipo,
      type: r.clase,
      currency: r.moneda,
      init_bal: Number(r.saldo) || 0,
      date_created: dia(r.fechaAlta),
      meta_objetivo: r.metaObjetivo ?? null,
      meta_moneda: r.metaMoneda ?? null,
      snapshots: Array.isArray(r.snapshots) ? r.snapshots : [],
    })),
    presupuestos: (b.budgets ?? []).map((r) => ({
      user_id: SHARED_UUID,
      categoria: r.categoria,
      mes: r.mes,
      limite: Number(r.limite) || 0,
      moneda: r.moneda || 'ARS',
    })),
  }
}

/**
 * Restaura un respaldo. Cada fila vuelve con su identificador: si ya existe se
 * reemplaza y si se borró reaparece, así que repetir la importación no duplica.
 * Lo creado después del respaldo no se toca.
 */
export async function importBackup(backup: Backup): Promise<ResultadoImport> {
  const tablas = backup.version === 3 ? { ...backup.tablas } : filasDeViejo(backup)
  const res: ResultadoImport = { filas: {}, resumenesOmitidos: 0 }

  // Un resumen vuelto a cargar tiene otro id: se queda el actual (y sus renglones)
  if (tablas.resumenes?.length) {
    const { data, error } = await supabase.from('resumenes').select('id, emisor, periodo')
    if (error) throw new Error(`no se importó nada: ${motivo(error)}`)
    const actuales = new Map((data ?? []).map((r) => [`${r.emisor}|${r.periodo}`, r.id as string]))
    const omitidos = new Set(tablas.resumenes
      .filter((r) => (actuales.get(`${r.emisor}|${r.periodo}`) ?? r.id) !== r.id)
      .map((r) => r.id))
    tablas.resumenes = tablas.resumenes.filter((r) => !omitidos.has(r.id))
    tablas.resumen_items = tablas.resumen_items?.filter((i) => !omitidos.has(i.resumen_id))
    res.resumenesOmitidos = omitidos.size
  }

  await sinSyncPagos(async () => {
    for (const { tabla, clave, nombre } of TABLAS) {
      let filas = tablas[tabla] ?? []
      // La fila se identifica por otra columna: su id puede haber cambiado
      if (tabla === 'configuracion' || tabla === 'presupuestos') {
        filas = filas.map((f) => { const r = { ...f }; delete r.id; return r })
      }
      for (let i = 0; i < filas.length; i += ESCRITURA) {
        const { error } = await supabase.from(tabla).upsert(filas.slice(i, i + ESCRITURA), { onConflict: clave })
        if (error) {
          throw new Error(`la importación quedó incompleta en ${nombre} (${motivo(error)}). Se puede repetir sin duplicar datos`)
        }
      }
      if (filas.length) res.filas[tabla] = filas.length
    }
  })
  return res
}

/** "233 movimientos, 69 consumos, …" */
export function resumenFilas(filas: Partial<Record<Tabla, number>>): string {
  return [...TABLAS].reverse()
    .filter(({ tabla }) => tabla !== 'configuracion' && tabla !== 'resumen_items' && filas[tabla])
    .map(({ tabla, nombre }) => `${filas[tabla]} ${nombre}`)
    .concat(filas.configuracion ? ['ajustes'] : [])
    .join(', ')
}

/** Qué trae un archivo, para confirmar antes de importarlo */
export function contenidoBackup(b: Backup): string {
  const tablas: Partial<Record<Tabla, Fila[]>> = b.version === 3
    ? b.tablas
    : { movimientos: b.transactions, cuentas: b.assets, presupuestos: b.budgets }
  return resumenFilas(Object.fromEntries(Object.entries(tablas).map(([t, f]) => [t, f?.length ?? 0])))
}

const sonFilas = (v: unknown): v is Fila[] =>
  Array.isArray(v) && v.every((f) => typeof f === 'object' && f !== null && !Array.isArray(f))

/** Valida el contenido de un archivo de respaldo (lanza si no sirve) */
export function leerBackup(texto: string): Backup {
  let d: Record<string, unknown> | null
  try {
    d = JSON.parse(texto)
  } catch {
    throw new Error('no se pudo leer el archivo')
  }
  if (d?.version === 3) {
    const tablas = d.tablas as Record<string, unknown> | undefined
    const falta = TABLAS.find(({ tabla }) => !sonFilas(tablas?.[tabla]))
    if (falta) throw new Error(`el respaldo está incompleto: faltan ${falta.nombre}`)
    return d as unknown as BackupData
  }
  const viejo = (d?.version === 1 || d?.version === 2) && sonFilas(d.transactions)
    && [d.assets, d.budgets].every((v) => v === undefined || sonFilas(v))
  if (!viejo) throw new Error('el archivo no es un respaldo válido')
  return d as unknown as BackupViejo
}
