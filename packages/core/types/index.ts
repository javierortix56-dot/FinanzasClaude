export type Currency = 'ARS' | 'COP' | 'USD'

export type TransactionType = 'ingreso' | 'egreso'

/** Compat shim so code calling .toDate() still works with Supabase date strings */
export interface FechaCompat {
  toDate: () => Date
}

export interface User {
  nombre: string
  email: string
  monedaBase: Currency
}

/** Usuario de la sesión de Supabase Auth */
export interface SessionUser {
  id: string
  email: string
  nombre: string
}

/**
 * Asignación parcial de un egreso a un ingreso.
 * Un egreso puede dividirse entre varios ingresos (p. ej. parte al sueldo
 * de Javier y el resto al de Mary). La suma de los montos debe cubrir el
 * total del egreso.
 */
export interface Asignacion {
  ingresoId: string
  /** Monto asignado, en la moneda del egreso */
  monto: number
}

export interface Transaction {
  id?: string
  userId: string
  tipo: TransactionType
  monto: number
  moneda: Currency
  categoria: string
  descripcion: string
  nota: string
  tags: string[]
  fecha: FechaCompat
  ejecutado: boolean
  /** Ingresos a los que está asignado el egreso (vacío = sin asignar) */
  asignaciones: Asignacion[]
  creadoPor: string
  recurrente?: boolean
  ahorroAssetId?: string | null
  /**
   * Egreso pagado con tarjeta de crédito (en lugar de asignarse a un ingreso):
   * no consume ingresos este mes y se suma al pago de la tarjeta del mes siguiente.
   */
  tarjetaId?: string | null
  /** Presente solo en el pago automático de una tarjeta (ver lib/tarjetas.ts) */
  pagoTarjeta?: PagoTarjeta | null
  /** Pago único marcado como pagado con otro monto: lo que se había planificado */
  montoPlanificado?: number | null
  /** Gasto real que no estaba planificado (se registró al pagarlo) */
  noPlanificado?: boolean
  /**
   * Solo en pantalla: fila de UN abono de un pago de tarjeta con varios abonos
   * (ver dividirPorAbonos en lib/tarjetas.ts). No se guarda; id es `${pagoId}~${abonoId}`.
   * abonoIds: todos los abonos que la fila une (partes que quedaron juntas).
   */
  abonoDe?: { pagoId: string; abonoId: string; abonoIds?: string[]; n: number; de: number }
}

/** Tarjeta de crédito (se configura en Ajustes) */
export interface Tarjeta {
  id: string
  nombre: string
  color: string
  /** Primer mes (YYYY-MM) cuyo pago incluye las cuotas de la tarjeta */
  desde: string
  /**
   * Categoría con la que se planifica el pago (p. ej. "BBVA Visa" en Deudas).
   * Sin indicar: la categoría que se llama igual que la tarjeta.
   */
  categoriaPago?: string
  /** Día de cierre del resumen (1–31). Un consumo después del cierre pasa al pago del mes subsiguiente. Sin indicar: cierre a fin de mes */
  diaCierre?: number
  /** Día de vencimiento (1–31) cuando no hay resumen que lo informe. Sin indicar: el 10 */
  diaVencimiento?: number
  /** Límite de compra en ARS */
  limite?: number
  /** Tasa efectiva mensual (%) para estimar intereses cuando no hay resumen con tasa */
  temDefecto?: number
  /** Nombre del emisor tal como figura en el resumen (p. ej. "BBVA Mastercard"). Sin indicar: se compara por nombre */
  emisorResumen?: string
}

/**
 * Desglose del pago mensual de una tarjeta, en una moneda. El monto del
 * movimiento es el abono (lo que se paga); total − abono pasa al mes siguiente.
 */
/** Un abono a una tarjeta: lo que se paga (o se planea pagar) en una fecha, desde un ingreso */
export interface AbonoTarjeta {
  id: string
  /** YYYY-MM-DD */
  fecha: string
  monto: number
  /** Ingreso del que sale; null = sin asignar */
  ingresoId: string | null
  /** true si ya se pagó; false si está planificado */
  pagado: boolean
}

export interface PagoTarjeta {
  tarjetaId: string
  /** Mes del pago (YYYY-MM) */
  mes: string
  moneda: Currency
  /** Gastos del mes anterior asignados a la tarjeta */
  consumos: number
  /** Cuotas que vencen este mes */
  cuotas: number
  /** Lo que quedó sin pagar el mes anterior */
  saldoAnterior: number
  total: number
  /** true si el abono se fijó a mano (menor al total) */
  abonoManual: boolean
  /** Lo que se había planificado a mano para este pago (antes de unirlo al automático) */
  planificado?: number
  /**
   * Resumen del banco que confirmó el total (el total es el saldo del resumen),
   * con su vencimiento (YYYY-MM-DD) y el pago mínimo cuando el banco lo informa
   */
  resumen?: { id: string; periodo: string; total: number; tem?: number | null; vencimiento?: string | null; minimo?: number | null } | null
  /**
   * Abonos del mes, cada uno con su fecha, monto e ingreso. Si existe (aunque esté
   * vacío), el monto del pago es la suma de los abonos y lo que falta para el total
   * pasa al mes siguiente. Sin abonos: un solo abono implícito (el monto del movimiento).
   */
  abonos?: AbonoTarjeta[]
  /** Tasa (%) con la que se estimaron los intereses cuando no hay resumen (la del último resumen o la de la tarjeta) */
  temEstimada?: number
  /** Intereses estimados incluidos en saldoAnterior (por lo que pasó sin pagar el mes anterior) */
  interesesEstimados?: number
  /** Período del resumen cuyo cuadro de "cuotas a vencer" dio las cuotas (sin él: las cargadas a mano) */
  cuotasDelResumen?: string
}

export interface AssetSnapshot {
  /** Mes en formato 'YYYY-MM' */
  month: string
  /** Aporte/retiro neto del mes en la moneda del activo (positivo = aporte, negativo = retiro) */
  aporte: number
  /** Saldo al cierre del mes en la moneda del activo */
  saldo: number
}

export interface Asset {
  id?: string
  userId: string
  nombre: string
  tipo: string   // activo: 'banco'|'efectivo'|'cripto'|'inversiones'|'ahorro'; pasivo: tiposPasivo string
  clase: 'activo' | 'pasivo'
  moneda: Currency
  saldo: number
  fechaAlta: FechaCompat
  metaObjetivo: number | null
  metaMoneda: string | null
  /** Snapshots históricos por mes (incluye opcionalmente el mes de fechaAlta) */
  snapshots: AssetSnapshot[]
}

export interface ExchangeRateRecord {
  mes: string
  ARS_USD: number
  COP_USD: number
  /** Origen del valor: 'mep' | 'oficial' | 'blue' (promedio mensual automático) o ausente si se cargó a mano */
  fuente?: string
  /** Precio ARS con el que se calculó el promedio ('compra' | 'venta' | 'promedio'); ausente = 'venta' (registros anteriores) */
  precioARS?: string
}

/** De dónde sale el tipo de cambio ARS/USD. COP siempre usa la TRM oficial en modo automático. */
export type FuenteCambio = 'mep' | 'oficial' | 'blue' | 'manual'

/** Qué punta de la cotización se usa para convertir */
export type PrecioCambio = 'compra' | 'venta' | 'promedio'
/** COP además admite la TRM oficial (valor único, sin compra/venta) */
export type PrecioCambioCOP = 'trm' | PrecioCambio
/** Precio elegido por divisa. Por defecto: ARS 'venta', COP 'trm' */
export interface PreciosCambio { ARS: PrecioCambio; COP: PrecioCambioCOP }

export interface Category {
  id: string
  nombre: string
  color: string
  activa: boolean
  /** Nombre del ícono (catálogo de la app mobile). Opcional: sin ícono se usa uno por defecto. */
  icono?: string
}

export interface CategoryGroup {
  id: string
  nombre: string
  color: string
  activa: boolean
  icono?: string
  subcategorias: Category[]
}

export interface AhorroLink {
  categoriaId: string
  assetId: string
}

export interface Settings {
  /** Moneda en la que se muestran los totales de la app */
  monedaBase?: Currency
  tipoCambio: {
    ARS_USD: number
    COP_USD: number
  }
  historialTipoCambio: ExchangeRateRecord[]
  /** Fuente de la cotización (por defecto MEP automático) */
  fuenteCambio?: FuenteCambio
  /** Precio (compra/venta/promedio) usado para cada divisa en modo automático */
  precioCambio?: PreciosCambio
  /** ISO de la última sincronización automática de cotizaciones */
  cambioActualizado?: string | null
  categoriasGasto: CategoryGroup[]
  categoriasIngreso: CategoryGroup[]
  tiposActivo: string[]
  tiposPasivo: string[]
  mesesCerrados?: string[]
  ahorroLinks?: AhorroLink[]
  /** Criterio de gastos hormiga en Resúmenes */
  hormiga?: { topeUsd: number }
  /**
   * Categorías de gasto que se controlan con cupo: lo planificado es un tope
   * que se llena con cada compra registrada (Mercado, Uber, Salud). El resto
   * son pagos únicos: se marcan como pagados.
   */
  categoriasCupo?: string[]
  tarjetas?: Tarjeta[]
}

/**
 * Consumo real (lo que se va gastando): llena el cupo de lo planificado en su
 * categoría. No es un movimiento: no suma a caja, asignaciones ni pagos.
 */
export type MedioPago = 'credito' | 'debito' | 'efectivo' | 'transferencia' | 'otro'
export interface Consumo {
  id?: string
  /** YYYY-MM-DD */
  fecha: string
  monto: number
  moneda: Currency
  categoria: string
  comercio: string
  descripcion: string
  medio: MedioPago | null
  tarjetaId: string | null
  fuente: 'manual' | 'ticket' | 'captura' | 'resumen'
  creadoPor: string
}

/** Compra en cuotas con tarjeta de crédito */
export interface CompraCuotas {
  id?: string
  descripcion: string
  /** Nombre libre de la tarjeta (Visa Galicia, Master Bancolombia, …) */
  tarjeta: string
  moneda: Currency
  /** Monto de CADA cuota, en la moneda de la compra */
  montoCuota: number
  totalCuotas: number
  /** Mes en que vence la primera cuota, formato 'YYYY-MM' */
  primerMes: string
  creadoPor: string
}

export interface Budget {
  id?: string
  userId: string
  categoria: string
  mes: string
  limite: number
  moneda: string
}

/** Resumen de tarjeta o cuenta importado (PDF/CSV/Excel) */
export type ResumenTipo = 'tarjeta' | 'cuenta'

export type ResumenItemTipo =
  | 'consumo' | 'debito_automatico' | 'pago' | 'impuesto' | 'percepcion' | 'interes'
  | 'comision' | 'financiacion' | 'devolucion' | 'transferencia' | 'ajuste' | 'otro'

/** Cabecera y condiciones del resumen, tal como las informa el banco (todo opcional) */
export interface ResumenDetalle {
  producto: string | null
  /** YYYY-MM-DD */
  fechaCierre: string | null
  fechaVencimiento: string | null
  proximoCierre: string | null
  proximoVencimiento: string | null
  saldoAnteriorArs: number | null
  saldoAnteriorUsd: number | null
  saldoActualArs: number | null
  saldoActualUsd: number | null
  pagoMinimo: number | null
  limiteCompra: number | null
  limiteFinanciacion: number | null
  limiteAdelanto: number | null
  limiteCuotas: number | null
  /** Tasas en porcentaje (72.97 = 72,97 %) */
  tna: number | null
  tem: number | null
  tea: number | null
  cftea: number | null
  tipoCambio: number | null
  /** Cuadro "Total de cuotas a vencer"; desde = acumulado "a partir de" ese mes */
  cuotasAVencer: { mes: string; monto: number; desde: boolean }[]
  saldoFinanciable: number | null
  planesOfrecidos: { cuotas: number; montoCuota: number; tna: number | null; cftea: number | null }[]
  avisos: {
    tipo: 'comision' | 'tasa' | 'beneficio' | 'condicion' | 'otro'
    texto: string
    vigencia: string | null
    monto: number | null
  }[]
}

export interface ResumenItem {
  id?: string
  resumenId?: string
  /** YYYY-MM-DD */
  fecha: string
  descripcion: string
  /** Nombre normalizado para agrupar entre meses */
  comercio: string
  /** Positivo = gasto/débito; negativo = pago, devolución o crédito */
  monto: number
  moneda: Currency
  cuotaActual: number | null
  cuotaTotal: number | null
  tipo: ResumenItemTipo
  /** id de categoría sugerida (gasto) */
  categoria: string | null
  /** Titular o adicional, si el resumen separa los consumos por persona */
  titular: string | null
  /** Nombre que propuso la IA (solo durante la revisión; no se guarda) */
  comercioOriginal?: string
}

export interface Resumen {
  id?: string
  emisor: string
  tipo: ResumenTipo
  /** YYYY-MM del cierre */
  periodo: string
  moneda: Currency
  total: number | null
  archivo: string
  creadoPor: string
  createdAt?: string
  /** null en resúmenes cargados antes de que se extrajera la cabecera */
  detalle: ResumenDetalle | null
  items: ResumenItem[]
}
