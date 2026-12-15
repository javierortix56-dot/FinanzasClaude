'use client'

import { motion, useReducedMotion } from 'motion/react'
import { useSettingsStore } from '@finanzas/core/store/useSettingsStore'
import { formatAmount } from '@finanzas/core/lib/constants'

const DIGITOS = '0123456789'

/**
 * Monto con dígitos que ruedan hasta su valor (como un marcador). Cada dígito
 * es una columna 0-9 que se desplaza con resorte; los dígitos se alinean desde
 * la derecha para que unidades, miles, etc. conserven su columna al cambiar.
 * Respeta el modo privacidad y "reducir movimiento".
 */
export default function RollingMoney({ value, currency, className = '' }: { value: number; currency: string; className?: string }) {
  const hideAmounts = useSettingsStore((s) => s.hideAmounts)
  const reduce = useReducedMotion()
  const texto = formatAmount(value, currency)
  const chars = [...texto]

  return (
    <span
      className={`inline-flex tabular-nums transition-[filter] duration-300 ${hideAmounts ? 'blur-[6px] select-none' : ''} ${className}`}
      aria-hidden={hideAmounts || undefined}
      aria-label={hideAmounts ? undefined : texto}
      role="text"
    >
      {chars.map((c, i) => {
        // Clave por posición desde la derecha: el dígito de las unidades es siempre la misma columna
        const key = chars.length - i
        if (!/\d/.test(c)) return <span key={`s${key}`} aria-hidden className="whitespace-pre">{c}</span>
        const d = Number(c)
        return (
          <span key={`d${key}`} aria-hidden className="relative inline-block overflow-hidden h-[1.15em] leading-[1.15em]">
            {/* Ancho del dígito real; la columna queda encima */}
            <span className="invisible">{c}</span>
            <motion.span
              className="absolute left-0 top-0 flex flex-col"
              initial={false}
              animate={{ y: `${-d * 1.15}em` }}
              transition={reduce ? { duration: 0 } : { type: 'spring', stiffness: 170, damping: 20, mass: 0.9, delay: Math.min(i * 0.025, 0.25) }}
            >
              {[...DIGITOS].map((n) => <span key={n} className="h-[1.15em]">{n}</span>)}
            </motion.span>
          </span>
        )
      })}
    </span>
  )
}
