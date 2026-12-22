'use client'

import { motion, type HTMLMotionProps } from 'motion/react'
import { cn } from '@finanzas/core/lib/utils'

type CardProps = Omit<HTMLMotionProps<'div'>, 'children'> & {
  children?: React.ReactNode
  /** Retraso de entrada (s) para escalonar tarjetas */
  delay?: number
}

/** Tarjeta glass con entrada animada (fade + desplazamiento corto) */
export function Card({ className, delay = 0, ...props }: CardProps) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.35, delay, ease: [0.22, 1, 0.36, 1] }}
      className={cn('rounded-[20px] glass', className)}
      {...props}
    />
  )
}
