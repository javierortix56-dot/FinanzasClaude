'use client'

import { useEffect, useState } from 'react'

// Pestaña elegida de una pantalla (Análisis, Resumen…). Queda guardada:
//  - en memoria, para volver a la misma pestaña al cambiar de pantalla y regresar
//  - en la dirección (?tab=), para que recargar o compartir el enlace la conserve
const recordadas = new Map<string, string>()

export function usePestana<T extends string>(pantalla: string, opciones: readonly T[], inicial: T): [T, (t: T) => void] {
  const [tab, setTab] = useState<T>(() => {
    const r = recordadas.get(pantalla)
    return r && (opciones as readonly string[]).includes(r) ? (r as T) : inicial
  })

  // Al cargar la página: la dirección manda (recarga o enlace)
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get('tab')
    if (t && (opciones as readonly string[]).includes(t) && t !== tab) {
      recordadas.set(pantalla, t)
      setTab(t as T)
    }
    // solo al montar
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Reflejar la pestaña en la dirección sin agregar entradas al historial
  useEffect(() => {
    const url = new URL(window.location.href)
    if (tab === inicial) url.searchParams.delete('tab')
    else url.searchParams.set('tab', tab)
    const nueva = url.pathname + url.search + url.hash
    if (nueva !== window.location.pathname + window.location.search + window.location.hash) {
      window.history.replaceState(window.history.state, '', nueva)
    }
  }, [tab, inicial])

  function cambiar(t: T) {
    recordadas.set(pantalla, t)
    setTab(t)
  }

  return [tab, cambiar]
}
