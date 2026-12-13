'use client'

import { motion } from 'motion/react'

// El template se remonta en cada navegación: la pantalla entra con un fade
// + desplazamiento corto en vez de aparecer de golpe. Corto (0,12 s) para que
// cambiar de pestaña se sienta inmediato.
export default function Template({ children }: { children: React.ReactNode }) {
  return (
    <motion.div
      className="h-full"
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.12, ease: [0.22, 1, 0.36, 1] }}
    >
      {children}
    </motion.div>
  )
}
