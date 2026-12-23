// Base simulada: responde como la API REST de Supabase sobre tablas en memoria.
export type Fila = Record<string, unknown>

export const db: Record<string, Fila[]> = {}
export const escrituras: { metodo: string; tabla: string; cuerpo: unknown }[] = []
/** Tablas cuya lectura falla o que rechazan escrituras, y filas que no se dejan editar */
export const falla = { leer: new Set<string>(), escribir: new Set<string>(), ids: new Set<string>() }
/** Tablas consultadas, en orden */
export const lecturas: string[] = []

export function reiniciar(tablas: Record<string, Fila[]> = {}) {
  for (const k of Object.keys(db)) delete db[k]
  Object.assign(db, structuredClone(tablas))
  escrituras.length = 0
  falla.leer.clear()
  falla.escribir.clear()
  falla.ids.clear()
  lecturas.length = 0
}

const valor = (f: Fila, col: string) => {
  const [a, b] = col.split('->>')
  return b ? ((f[a] as Fila | undefined)?.[b] ?? null) : (f[a] ?? null)
}

function cumple(f: Fila, col: string, cond: string): boolean {
  const v = valor(f, col)
  if (cond === 'is.null') return v === null
  if (cond === 'not.is.null') return v !== null
  if (cond.startsWith('gte.')) return String(v) >= cond.slice(4)
  if (cond.startsWith('lte.')) return String(v) <= cond.slice(4)
  if (cond.startsWith('eq.')) return String(v) === cond.slice(3)
  if (cond.startsWith('in.(')) return cond.slice(4, -1).split(',').map((x) => x.replace(/"/g, '')).includes(String(v))
  throw new Error(`filtro no simulado: ${col}=${cond}`)
}

const NO_FILTRO = new Set(['select', 'order', 'limit', 'offset', 'columns', 'on_conflict'])
const MAX_FILAS = 1000

globalThis.fetch = (async (entrada: string | URL | Request, init: RequestInit = {}) => {
  const url = new URL(entrada instanceof Request ? entrada.url : entrada)
  const tabla = url.pathname.split('/').pop()!
  const metodo = init.method ?? 'GET'
  const json = (b: unknown, status = 200, h: Record<string, string> = {}) =>
    new Response(b === null ? null : JSON.stringify(b), { status, headers: { 'content-type': 'application/json', ...h } })
  const filtros = [...url.searchParams].filter(([k]) => !NO_FILTRO.has(k))
  const filas = (db[tabla] ??= [])
  const elegidas = () => filas.filter((f) => filtros.every(([k, v]) => cumple(f, k, v)))

  const unica = String(new Headers(init.headers).get('accept')).includes('vnd.pgrst.object')
  const devolver = (fs: Fila[], status: number) => json(unica ? fs[0] : fs, status)

  if (metodo === 'GET') {
    lecturas.push(tabla)
    if (falla.leer.has(tabla)) return json({ message: 'sin conexión' }, 400)
    const todas = elegidas().map((f) => (url.searchParams.get('select')?.includes('resumen_items(')
      ? { ...f, resumen_items: (db.resumen_items ?? []).filter((i) => i.resumen_id === f.id) } : f))
    const desde = Number(url.searchParams.get('offset') ?? 0)
    const n = Math.min(Number(url.searchParams.get('limit') ?? MAX_FILAS), MAX_FILAS)
    const pagina = todas.slice(desde, desde + n)
    if (unica) return devolver(pagina, 200)
    return json(pagina, 200, { 'content-range': `${desde}-${desde + pagina.length - 1}/${todas.length}` })
  }

  const cuerpo = JSON.parse(String(init.body ?? 'null'))
  if (falla.escribir.has(tabla)) return json({ message: 'rechazado' }, 400)
  escrituras.push({ metodo, tabla, cuerpo })
  if (metodo === 'PATCH') {
    const fs = elegidas()
    if (fs.some((f) => falla.ids.has(String(f.id)))) return json({ message: 'rechazado' }, 400)
    for (const f of fs) Object.assign(f, cuerpo)
    return devolver(fs, 200)
  }
  if (metodo === 'DELETE') {
    const fs = elegidas()
    if (fs.some((f) => falla.ids.has(String(f.id)))) return json({ message: 'rechazado' }, 400)
    db[tabla] = filas.filter((f) => !fs.includes(f))
    return json(null, 204)
  }
  const escritas: Fila[] = []
  const conflicto = url.searchParams.get('on_conflict')?.split(',')
  for (const nueva of (Array.isArray(cuerpo) ? cuerpo : [cuerpo]) as Fila[]) {
    const igual = conflicto && filas.find((f) => conflicto.every((c) => f[c] === nueva[c]))
    const fila = igual ? Object.assign(igual, nueva)
      : { ...(tabla === 'comercio_reglas' ? {} : { id: crypto.randomUUID() }), ...nueva }
    if (!igual) filas.push(fila)
    escritas.push(fila)
  }
  return devolver(escritas, 201)
}) as typeof fetch
