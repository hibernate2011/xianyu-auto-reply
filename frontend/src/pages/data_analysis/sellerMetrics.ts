import { DollarSign, Eye, MousePointerClick, Package, ShoppingCart, Users } from 'lucide-react'

export const SELLER_DATE_TYPES = [
  { value: 'recent1d', label: '近1天' },
  { value: 'recent7d', label: '近7天' },
  { value: 'recent30d', label: '近30天' },
  { value: 'customDate', label: '自定义' },
] as const

export const SELLER_METRICS = [
  { name: 'vstPv', icon: MousePointerClick, label: '商品访问次数' },
  { name: 'vstUv', icon: Users, label: '商品访问人数', visitors: true },
  { name: 'showPv', icon: Eye, label: '商品曝光次数' },
  { name: 'showUv', icon: Eye, label: '商品曝光人数', visitors: true },
  { name: 'ipv', icon: MousePointerClick, label: '商品浏览次数' },
  { name: 'ipvUv', icon: Users, label: '商品浏览人数', visitors: true },
  { name: 'payOrdCnt', icon: ShoppingCart, label: '支付笔数' },
  { name: 'payAmt', icon: DollarSign, label: '支付金额（元）', money: true },
  { name: 'rfdOrdCnt', icon: Package, label: '发起退款笔数' },
  { name: 'rfdAmt', icon: DollarSign, label: '发起退款金额（元）', money: true },
] satisfies { name: string; icon: typeof Eye; label: string; money?: boolean; visitors?: boolean }[]

export const SELLER_METRIC_GROUPS = [
  { key: 'events', label: '次数', unit: '次', metrics: ['vstPv', 'showPv', 'ipv'] },
  { key: 'visitors', label: '人数', unit: '人', metrics: ['vstUv', 'showUv', 'ipvUv'] },
  { key: 'orders', label: '笔数', unit: '笔', metrics: ['payOrdCnt', 'rfdOrdCnt'] },
  { key: 'amounts', label: '金额', unit: '元', metrics: ['payAmt', 'rfdAmt'] },
]

export function trendKey(accountId: number, metric: string) {
  return `account-${accountId}-${metric}`
}

export function metricValue(value: unknown): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  if (typeof value === 'string' && !value.trim()) return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}
