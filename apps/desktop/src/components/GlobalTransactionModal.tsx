'use client'

import dynamic from 'next/dynamic'
import { useUIStore } from '@finanzas/core/store/useUIStore'

const TransactionModal = dynamic(() => import('@/components/modals/TransactionModal').then((m) => m.TransactionModal), { ssr: false })

/** Modal de movimiento disparado desde la barra superior o el atajo N */
export function GlobalTransactionModal() {
  const { isTransactionModalOpen, editingTransaction, closeTransactionModal } = useUIStore()
  return (
    <TransactionModal
      open={isTransactionModalOpen}
      onClose={closeTransactionModal}
      editing={editingTransaction}
    />
  )
}
