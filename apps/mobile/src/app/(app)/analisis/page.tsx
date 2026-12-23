'use client'

import { useEffect, useState } from 'react'
import dynamic from 'next/dynamic'
import { AnimatePresence, motion } from 'motion/react'
import { useTransactionStore } from '@finanzas/core/store/useTransactionStore'
import HistoricoTab from '@/components/analisis/HistoricoTab'
import MonthTransition from '@/components/ui/MonthTransition'
import PageHeader, { MonthSwitcher } from '@/components/ui/PageHeader'
import Segmented from '@/components/ui/Segmented'
import { usePestana } from '@/lib/pestana'

const cargarResumenes = () => import('@/components/resumenes/ResumenesTab')
const ResumenesTab = dynamic(cargarResumenes, { ssr: false })

type Tab = 'historico' | 'resumenes'

const TABS: Tab[] = ['historico', 'resumenes']

const TAB_LABELS: Record<Tab, string> = {
  historico: 'Histórico',
  resumenes: 'Resúmenes',
}

export default function AnalisisPage() {
  const { currentMonth, prevMonth, nextMonth } = useTransactionStore()
  const [tab, setTab] = usePestana<Tab>('analisis', TABS, 'historico')
  // Se adelanta la descarga de la otra pestaña: abre al instante y también sin conexión
  useEffect(() => { cargarResumenes().catch(() => { /* se reintenta al abrirla */ }) }, [])
  // Dirección del cambio de tab para deslizar el contenido hacia el lado correcto
  const [dir, setDir] = useState(1)

  function changeTab(t: Tab) {
    setDir(TABS.indexOf(t) > TABS.indexOf(tab) ? 1 : -1)
    setTab(t)
  }

  return (
    <div className="flex flex-col h-full">
      <PageHeader
        title="Análisis"
        actions={<MonthSwitcher month={currentMonth} onPrev={prevMonth} onNext={nextMonth} compact />}
      >
        <Segmented
          id="analisis-tab"
          value={tab}
          onChange={changeTab}
          options={TABS.map((t) => ({ value: t, label: TAB_LABELS[t] }))}
          className="mt-4"
        />
      </PageHeader>

      <div className="flex-1 min-h-0 overflow-hidden">
        <AnimatePresence mode="wait" initial={false} custom={dir}>
          <motion.div
            key={tab}
            custom={dir}
            variants={{
              enter: (d: number) => ({ opacity: 0, x: d * 24 }),
              center: { opacity: 1, x: 0 },
              exit: (d: number) => ({ opacity: 0, x: d * -24 }),
            }}
            initial="enter"
            animate="center"
            exit="exit"
            transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
            className="h-full"
          >
            <MonthTransition month={currentMonth} className="h-full">
              {tab === 'historico' ? <HistoricoTab /> : <ResumenesTab />}
            </MonthTransition>
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  )
}
