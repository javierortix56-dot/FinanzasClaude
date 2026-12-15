'use client'

import { useEffect, useRef } from 'react'
import { useAnimate, useReducedMotion } from 'motion/react'

/**
 * Al cambiar de mes, el contenido entra desde el lado hacia el que se movió:
 * mes siguiente → desde la derecha, mes anterior → desde la izquierda.
 * No vuelve a montar a los hijos, así que no pierden su estado (selección,
 * grupos abiertos); solo se anima el contenedor.
 */
export default function MonthTransition({ month, children, className = 'flex-1 min-h-0 flex flex-col' }: {
  /** Mes en formato YYYY-MM */
  month: string
  children: React.ReactNode
  className?: string
}) {
  const [scope, animate] = useAnimate<HTMLDivElement>()
  const reduce = useReducedMotion()
  const prev = useRef(month)

  useEffect(() => {
    if (prev.current === month) return
    const dir = month > prev.current ? 1 : -1
    prev.current = month
    if (reduce || !scope.current) return
    animate(
      scope.current,
      { x: [dir * 48, 0], opacity: [0, 1] },
      { x: { type: 'spring', stiffness: 380, damping: 34 }, opacity: { duration: 0.22 } },
    )
  }, [month, reduce, animate, scope])

  return <div ref={scope} className={className}>{children}</div>
}
