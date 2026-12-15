'use client'

import { AnimatePresence, motion } from 'motion/react'

/**
 * Check que se dibuja (el trazo avanza con pathLength) al marcarse, y se
 * borra al desmarcarse. Va dentro del círculo de color que pone el llamador.
 */
export default function DrawnCheck({ on, size = 10, strokeWidth = 3.5, className = 'text-white' }: {
  on: boolean
  size?: number
  strokeWidth?: number
  className?: string
}) {
  return (
    <AnimatePresence initial={false}>
      {on && (
        <motion.svg
          key="check"
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeLinejoin="round"
          className={className}
          aria-hidden
          exit={{ opacity: 0, transition: { duration: 0.12 } }}
        >
          <motion.path
            d="M4 12.5l5 5L20 6.5"
            initial={{ pathLength: 0 }}
            animate={{ pathLength: 1 }}
            transition={{ duration: 0.28, delay: 0.08, ease: [0.65, 0, 0.35, 1] }}
          />
        </motion.svg>
      )}
    </AnimatePresence>
  )
}
