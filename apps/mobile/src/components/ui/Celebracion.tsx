'use client'

import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { Check } from 'lucide-react'

const EVENTO = 'finanzas:celebrar'
const COLORES = ['var(--income)', 'var(--unassigned)', 'var(--primary)', 'var(--expense)']
const PARTICULAS = 16

/** Dispara la celebración (anillo verde + unas pocas partículas, una vez) */
export function celebrar(texto: string) {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(EVENTO, { detail: texto }))
}

/**
 * Celebración discreta para logros del mes: todo asignado o mes cerrado.
 * Dura ~1,6 s, no bloquea toques y no se repite hasta el próximo logro.
 * Con "reducir movimiento" solo aparece el anillo, sin partículas.
 */
export default function Celebracion() {
  const [texto, setTexto] = useState<string | null>(null)
  const [n, setN] = useState(0)
  const reduce = useReducedMotion()

  useEffect(() => {
    let t: ReturnType<typeof setTimeout>
    const on = (e: Event) => {
      setTexto((e as CustomEvent<string>).detail)
      setN((x) => x + 1)
      clearTimeout(t)
      t = setTimeout(() => setTexto(null), 1600)
    }
    window.addEventListener(EVENTO, on)
    return () => { window.removeEventListener(EVENTO, on); clearTimeout(t) }
  }, [])

  if (typeof document === 'undefined') return null
  return createPortal(
    <AnimatePresence>
      {texto && (
        <motion.div
          key={n}
          className="fixed inset-0 z-[70] flex items-center justify-center pointer-events-none"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.3 } }}
          role="status"
          aria-live="polite"
        >
          <div className="relative flex flex-col items-center">
            <motion.div
              className="w-20 h-20 rounded-full flex items-center justify-center text-white shadow-lift"
              style={{ background: 'var(--income)' }}
              initial={{ scale: 0.4, opacity: 0 }}
              animate={{ scale: 1, opacity: 1, boxShadow: ['0 0 0 0 rgba(110,158,123,0.5)', '0 0 0 28px rgba(110,158,123,0)'] }}
              transition={{ scale: { type: 'spring', stiffness: 420, damping: 16 }, opacity: { duration: 0.15 }, boxShadow: { duration: 0.9, delay: 0.25 } }}
            >
              <Check size={38} strokeWidth={3} />
            </motion.div>
            <motion.p
              className="mt-3 px-3 py-1 rounded-full glass-strong text-[14px] font-bold text-gray-900"
              initial={{ y: 8, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              transition={{ delay: 0.15 }}
            >
              {texto}
            </motion.p>
            {!reduce && Array.from({ length: PARTICULAS }).map((_, i) => {
              const ang = (i / PARTICULAS) * Math.PI * 2
              const dist = 70 + (i % 3) * 18
              return (
                <motion.span
                  key={i}
                  className="absolute left-1/2 top-10 w-2 h-2 -ml-1 -mt-1 rounded-full"
                  style={{ background: COLORES[i % COLORES.length] }}
                  initial={{ x: 0, y: 0, scale: 1, opacity: 1 }}
                  animate={{ x: Math.cos(ang) * dist, y: Math.sin(ang) * dist, scale: 0.3, opacity: 0 }}
                  transition={{ duration: 0.9 + (i % 4) * 0.08, delay: 0.2, ease: [0.1, 0.8, 0.3, 1] }}
                />
              )
            })}
          </div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  )
}
