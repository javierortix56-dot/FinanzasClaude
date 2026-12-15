// Tema de la app: 'system' sigue al sistema operativo; 'light'/'dark' lo
// fuerzan con data-theme en <html> (ver globals.css). 'lima' y 'atardecer' son
// paletas oscuras alternativas. Se guarda por dispositivo.

export type ThemePref = 'system' | 'light' | 'dark' | 'lima' | 'atardecer'

const FORZADOS = ['light', 'dark', 'lima', 'atardecer'] as const
const esForzado = (v: string | null): v is Exclude<ThemePref, 'system'> =>
  !!v && (FORZADOS as readonly string[]).includes(v)

const KEY = 'finanzas-theme'

const THEME_COLOR: Record<'light' | 'dark' | 'lima' | 'atardecer', string> = {
  light: '#f3f1ec',
  dark: '#121517',
  lima: '#0a0a14',
  atardecer: '#032032',
}

export function getThemePref(): ThemePref {
  if (typeof window === 'undefined') return 'system'
  try {
    const v = window.localStorage.getItem(KEY)
    return esForzado(v) ? v : 'system'
  } catch {
    return 'system'
  }
}

export function setThemePref(pref: ThemePref) {
  try {
    if (pref === 'system') window.localStorage.removeItem(KEY)
    else window.localStorage.setItem(KEY, pref)
  } catch { /* modo privado: solo en memoria */ }
  applyTheme(pref)
}

export function applyTheme(pref: ThemePref) {
  const root = document.documentElement
  if (pref === 'system') root.removeAttribute('data-theme')
  else root.setAttribute('data-theme', pref)

  // La barra de estado acompaña al tema efectivo
  const efectivo = pref === 'system'
    ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
    : pref
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => {
    m.setAttribute('content', THEME_COLOR[efectivo])
  })
}

/** Script inline para <head>: aplica el tema guardado antes del primer pintado (sin parpadeo) */
export const THEME_BOOT_SCRIPT = `try{var t=localStorage.getItem('${KEY}');if(${JSON.stringify(FORZADOS)}.indexOf(t)>=0){document.documentElement.setAttribute('data-theme',t);var c=${JSON.stringify(THEME_COLOR)}[t];document.addEventListener('DOMContentLoaded',function(){document.querySelectorAll('meta[name="theme-color"]').forEach(function(m){m.setAttribute('content',c)})})}}catch(e){}`
