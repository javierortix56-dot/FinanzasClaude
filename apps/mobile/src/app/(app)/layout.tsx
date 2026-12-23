'use client'

import { useEffect, useState } from 'react'
import { usePathname } from 'next/navigation'
import Link from 'next/link'
import dynamic from 'next/dynamic'
import { motion } from 'motion/react'
import { useUIStore } from '@finanzas/core/store/useUIStore'
import { useTransactionStore } from '@finanzas/core/store/useTransactionStore'
import { useAssetStore } from '@finanzas/core/store/useAssetStore'
import { subscribeToTransactions } from '@finanzas/core/lib/transactions'
import { movimientosActualizados } from '@finanzas/core/lib/tarjetas'
import { subscribeToAssets } from '@finanzas/core/lib/assets'
import Toast from '@/components/ui/Toast'
import Onboarding from '@/components/Onboarding'
import Celebracion from '@/components/ui/Celebracion'
import { spring, springPop } from '@/components/ui/motion'
import { LayoutDashboard, Target, BarChart2, Settings, Plus, type LucideIcon } from 'lucide-react'

// Formularios: se descargan apenas la pantalla está lista, sin demorarla
const TransactionModal = dynamic(() => import('@/components/transactions/TransactionModal'), { ssr: false })
const AgregarSheet = dynamic(() => import('@/components/consumos/AgregarSheet'), { ssr: false })
const MarcarPagadoHost = dynamic(() => import('@/components/consumos/MarcarPagado'), { ssr: false })

const NAV_ITEMS = [
  { href: '/dashboard',  icon: LayoutDashboard, label: 'Resumen'   },
  { href: '/plan',       icon: Target,           label: 'Plan'     },
  { href: '/analisis',   icon: BarChart2,        label: 'Análisis' },
  { href: '/ajustes',    icon: Settings,         label: 'Ajustes'  },
]

function NavItem({ href, icon: Icon, label, active }: { href: string; icon: LucideIcon; label: string; active: boolean }) {
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      className="relative flex-1 flex flex-col items-center justify-center gap-0.5 h-full"
    >
      <motion.span
        className="relative"
        animate={{ scale: active ? 1.04 : 1 }}
        transition={spring}
      >
        <Icon size={23} strokeWidth={active ? 2.4 : 1.7} className={active ? 'text-foreground' : 'text-gray-400'} />
      </motion.span>
      <span className={`relative text-[10px] transition-colors ${active ? 'font-bold text-foreground' : 'font-medium text-gray-400'}`}>
        {label}
      </span>
    </Link>
  )
}

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const { isTransactionModalOpen } = useUIStore()
  const [agregar, setAgregar] = useState(false)
  const pathname = usePathname()
  const { currentMonth, setMonthTransactions } = useTransactionStore()
  const { setAssets } = useAssetStore()

  // Global subscriptions — available on all pages
  useEffect(() => {
    const unsub = subscribeToTransactions(currentMonth, (txs) => {
      setMonthTransactions(currentMonth, txs)
      movimientosActualizados(currentMonth, txs)
    })
    return () => unsub()
  }, [currentMonth, setMonthTransactions])

  useEffect(() => {
    const unsub = subscribeToAssets(setAssets)
    return () => unsub()
  }, [setAssets])

  const leftNav  = NAV_ITEMS.slice(0, 2)
  const rightNav = NAV_ITEMS.slice(2)

  return (
    <div className="flex flex-col h-[100dvh] overflow-x-hidden">
      <main className="flex-1 min-h-0 overflow-x-hidden">{children}</main>

      {/* Dock flotante */}
      <nav className="fixed bottom-[max(12px,env(safe-area-inset-bottom))] inset-x-0 mx-auto w-[calc(100%-24px)] max-w-[366px] z-40">
        <div className="bg-surface border border-hairline shadow-lift rounded-[24px] h-[58px] flex items-stretch px-1">
          {leftNav.map((item) => (
            <NavItem key={item.href} {...item} active={pathname.startsWith(item.href) || (item.href === '/ajustes' && pathname.startsWith('/patrimonio'))} />
          ))}

          {/* FAB */}
          <div className="w-[72px] flex items-center justify-center flex-shrink-0">
            <motion.button
              onClick={() => setAgregar(true)}
              whileTap={{ scale: 0.9 }}
              whileHover={{ scale: 1.04 }}
              transition={springPop}
              className="relative w-[46px] h-[46px] rounded-[15px] bg-primary flex items-center justify-center"
              aria-label="Agregar"
            >
              <motion.span
                animate={{ rotate: isTransactionModalOpen || agregar ? 45 : 0 }}
                transition={springPop}
                className="inline-flex"
              >
                <Plus size={24} color="white" strokeWidth={2.4} />
              </motion.span>
            </motion.button>
          </div>

          {rightNav.map((item) => (
            <NavItem key={item.href} {...item} active={pathname.startsWith(item.href) || (item.href === '/ajustes' && pathname.startsWith('/patrimonio'))} />
          ))}
        </div>
      </nav>

      {/* Global modal — mounted once, always available */}
      <TransactionModal />
      <AgregarSheet open={agregar} onClose={() => setAgregar(false)} />
      <MarcarPagadoHost />
      <Toast />
      <Onboarding />
      <Celebracion />
    </div>
  )
}
