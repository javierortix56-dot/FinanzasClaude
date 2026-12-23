'use client'

import { useEffect, useRef } from 'react'

// Gesto o botón "atrás" del teléfono: si hay una hoja (o detalle) abierta, la
// cierra en lugar de cambiar de pantalla o salir de la app.
//
// Al abrirse, cada hoja agrega una entrada al historial con la misma dirección.
// "Atrás" quita esa entrada y la hoja de arriba se cierra. Si la hoja se cierra
// por otro lado (X, arrastre, guardar), se quita su entrada sin mover la página.

interface Entrada { id: number; cerrar: () => void; quitada: boolean }

const pila: Entrada[] = []
let ultimoId = 0
let ignorar = 0
let escuchando = false

function escuchar() {
  if (escuchando || typeof window === 'undefined') return
  escuchando = true
  window.addEventListener('popstate', () => {
    if (ignorar > 0) { ignorar--; return }
    const arriba = pila.pop()
    if (arriba) {
      arriba.quitada = true
      arriba.cerrar()
      return
    }
    // Se llegó a la entrada de una hoja que ya no existe: quedó abierta al
    // cambiar de pantalla con la barra. Se salta, para que "atrás" no pida un
    // toque de más sin cambio visible.
    if (window.history.state?.__hoja) window.history.back()
  })
}

export function useBackClose(open: boolean, onClose: () => void) {
  const cerrarRef = useRef(onClose)
  useEffect(() => { cerrarRef.current = onClose })

  useEffect(() => {
    if (!open || typeof window === 'undefined') return
    escuchar()
    const entrada: Entrada = { id: ++ultimoId, cerrar: () => cerrarRef.current(), quitada: false }
    pila.push(entrada)
    window.history.pushState({ ...(window.history.state ?? {}), __hoja: entrada.id }, '')
    return () => {
      const i = pila.indexOf(entrada)
      if (i >= 0) pila.splice(i, 1)
      // Cerrada sin "atrás": quitar su entrada solo si sigue arriba del historial
      if (!entrada.quitada && window.history.state?.__hoja === entrada.id) {
        ignorar++
        window.history.back()
      }
    }
  }, [open])
}
