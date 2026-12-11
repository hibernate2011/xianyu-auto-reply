import { memo, useState } from 'react'
import { ArrowUpRight, TrendingUp } from 'lucide-react'
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import type { OverviewAccount } from './BusinessFilters'
import { AccountBar } from './BusinessChartUI'
import { metricValue, SELLER_METRIC_GROUPS, SELLER_METRICS, trendKey } from './sellerMetrics'

const numberFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 })
const moneyFormat = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' })
const axisFormat = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 })
const percentFormat = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 })

type SellerMetric = typeof SELLER_METRICS[number]
export type TrendDay = { date: string; [key: string]: string | number | null }
export type MetricLayout = 'bars' | 'stacked'

function formatValue(value: number | null, money?: boolean) {
  return value === null ? '—' : (money ? moneyFormat : numberFormat).format(value)
}

function shortDate(date: string) {
  return `${date.slice(5, 7)}/${date.slice(8, 10)}`
}

export const SellerMetricCard = memo(function SellerMetricCard({ metric, stats, accounts, layout, active, onSelect }: {
  metric: SellerMetric
  stats: { values: Array<number | null>; count: number; total: number | null; maximum: number }
  accounts: OverviewAccount[]
  layout: MetricLayout
  active: boolean
  onSelect: (name: string) => void
}) {
  const { values, count, total, maximum } = stats
  const positiveTotal = values.reduce<number>((sum, value) => sum + Math.max(0, value ?? 0), 0)
  const Icon = metric.icon
  return (
    <div className={`h-full min-w-0 overflow-hidden rounded-xl border transition-colors ${active
      ? 'border-blue-300 bg-blue-50/40 ring-1 ring-inset ring-blue-500/10 dark:!border-blue-700 dark:bg-blue-950/40'
      : 'border-slate-200 bg-white hover:border-blue-200 dark:border-slate-700 dark:bg-slate-900 dark:hover:border-slate-600'}`}>
      <button type="button" aria-pressed={active} aria-controls="business-seller-trend"
        onClick={() => onSelect(metric.name)}
        className="group block w-full rounded-t-xl px-3 pb-1.5 pt-2 text-left focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-500">
        <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
          <Icon size={13} aria-hidden="true" className={active ? 'shrink-0 text-blue-600 dark:!text-blue-400' : 'shrink-0 text-slate-400'} />
          {metric.label}
          <ArrowUpRight aria-hidden="true" size={13} className={`ml-auto shrink-0 ${active
            ? 'text-blue-600 dark:!text-blue-400' : 'text-slate-400 group-hover:text-blue-600 dark:group-hover:text-blue-400'}`} />
        </span>
        <span className="mt-1 flex flex-wrap items-baseline gap-x-1.5">
          <span className={`break-all text-[19px] font-semibold leading-6 tracking-tight tabular-nums ${active ? 'text-blue-800 dark:!text-blue-200' : ''}`}>
            {formatValue(total, metric.money)}
          </span>
          <span title={metric.visitors ? '同一访客在不同账号可能重复计入' : undefined} className="text-[10px] leading-4 text-slate-500 dark:text-slate-400">
            {metric.visitors ? '各账号人数之和' : '账号合计'}{count !== accounts.length && ` · ${count}/${accounts.length}`}
          </span>
        </span>
      </button>
      {layout === 'stacked' ? (
        <div className="mx-3 mb-3 mt-1 flex h-2.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800"
          role="img" aria-label={accounts.map(({ name }, index) => `${name} ${formatValue(values[index], metric.money)}`).join('，')}>
          {positiveTotal > 0 && accounts.map(({ id, name, color }, index) => {
            const value = values[index] ?? 0
            return value > 0 && (
              <span key={id} title={`${name} · ${formatValue(value, metric.money)}（${percentFormat.format(value / positiveTotal)}）`}
                className="h-full hover:opacity-75"
                style={{ width: `${100 * value / positiveTotal}%`, backgroundColor: color }} />
            )
          })}
        </div>
      ) : (
        <div aria-label={`${metric.label}账号分布`} role="group" tabIndex={accounts.length > 3 ? 0 : undefined} data-overview-export-expand
          className="mx-3 mb-1.5 grid max-h-[3.75rem] gap-0.5 overflow-y-auto border-t border-slate-200/80 py-[3px] [scrollbar-width:thin] focus-visible:outline focus-visible:outline-blue-500 dark:border-slate-700">
          {accounts.map((account, index) => (
            <AccountBar key={account.id} account={account} value={values[index]}
              maximum={maximum} label={formatValue(values[index], metric.money)} compact />
          ))}
        </div>
      )}
    </div>
  )
})

const linePatterns = [undefined, '7 4', '2 4']
const legendPatterns = [
  'currentColor',
  'repeating-linear-gradient(to right, currentColor 0 6px, transparent 6px 9px)',
  'repeating-linear-gradient(to right, currentColor 0 2px, transparent 2px 5px)',
]

export function SellerTrendChart({ group, metrics, metric, series, data, pending, onMetricChange }: {
  group: typeof SELLER_METRIC_GROUPS[number]
  metrics: SellerMetric[]
  metric: string
  series: OverviewAccount[]
  data: TrendDay[]
  pending: boolean
  onMetricChange: (name: string) => void
}) {
  const [hovered, setHovered] = useState<number | null>(null)
  const [pinned, setPinned] = useState<number | null>(null)
  const highlighted = hovered ?? pinned
  const active = series.some(({ id }) => id === highlighted) ? highlighted : null
  const first = data[0]?.date
  const last = data[data.length - 1]?.date
  let dateLabel = first
  if (first && last && first !== last) {
    const sameYear = first.slice(0, 4) === last.slice(0, 4)
    dateLabel = sameYear ? `${shortDate(first)} 至 ${shortDate(last)}` : `${first} 至 ${last}`
  }

  return (
    <section id="business-seller-trend" aria-labelledby="business-seller-trend-heading" data-overview-export-trend
      className="flex min-h-[23rem] min-w-0 scroll-mt-4 flex-col rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900 lg:min-h-0">
      <header className="border-b border-slate-100 px-3.5 py-3 dark:border-slate-800">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <h3 id="business-seller-trend-heading" className="flex items-center gap-2 text-sm font-semibold">
            <TrendingUp size={17} aria-hidden="true" className="shrink-0 text-blue-600 dark:!text-blue-400" />
            {group.label}趋势
          </h3>
          <div className="flex items-center gap-2 text-xs tabular-nums text-slate-500 dark:text-slate-400">
            {dateLabel && <span>{dateLabel}</span>}
            <span className="rounded-md bg-slate-100 px-1.5 py-0.5 dark:bg-slate-800">单位 {group.unit}</span>
          </div>
        </div>
        <div role="group" aria-label="趋势指标类别" className="mt-2.5 flex flex-wrap gap-1">
          {SELLER_METRIC_GROUPS.map((item) => (
            <button key={item.key} type="button" aria-pressed={item.key === group.key}
              onClick={() => { if (item.key !== group.key) onMetricChange(item.metrics[0]) }}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${item.key === group.key
                ? 'bg-blue-50 text-blue-700 dark:!bg-blue-950 dark:!text-blue-300'
                : 'text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800'}`}>
              {item.label}
            </button>
          ))}
        </div>
      </header>
      <div role="group" aria-label="趋势图指标线型" className="flex flex-wrap gap-1.5 border-b border-slate-100 px-3 py-2 dark:border-slate-800">
        {metrics.map(({ name, label }, index) => (
          <button key={name} type="button" onClick={() => onMetricChange(name)} aria-pressed={metric === name}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] ${metric === name
              ? 'border-slate-300 bg-slate-100 font-semibold dark:border-slate-600 dark:bg-slate-800'
              : 'border-transparent text-slate-500 hover:border-slate-200 dark:text-slate-400 dark:hover:border-slate-700'}`}>
            <span aria-hidden="true" className="h-0.5 w-4 rounded-full" style={{ background: legendPatterns[index] }} />
            {label}
          </button>
        ))}
      </div>
      {series.length ? (
        <>
          <div data-overview-export-plot className="relative min-h-[15rem] flex-1 overflow-x-clip bg-gradient-to-b from-slate-50/70 to-white dark:from-slate-800/35 dark:to-slate-900">
            <div className="absolute inset-x-1 inset-y-2 sm:inset-x-3">
              <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 440, height: 240 }}>
                <LineChart data={data} margin={{ top: 16, right: 14, left: 0, bottom: 2 }}>
                  <CartesianGrid vertical={false} stroke="currentColor" className="text-slate-200/90 dark:text-slate-700" />
                  <XAxis dataKey="date" tickFormatter={shortDate} tickLine={false} axisLine={false}
                    minTickGap={20} tickMargin={12} tick={{ fontSize: 11, fill: 'var(--business-chart-axis)' }} />
                  <YAxis width={43} tickLine={false} axisLine={false} allowDecimals={group.unit === '元'}
                    tickFormatter={(value) => axisFormat.format(value)} tick={{ fontSize: 11, fill: 'var(--business-chart-axis)' }} />
                  <Tooltip cursor={{ stroke: 'var(--business-chart-cursor)', strokeDasharray: '4 4' }}
                    wrapperStyle={{ zIndex: 10, pointerEvents: 'auto' }}
                    content={({ active: visible, label, payload }) => {
                      const row = payload[0]?.payload as TrendDay | undefined
                      if (!visible || !row) return null
                      return (
                        <div className="max-h-64 max-w-[min(24rem,calc(100vw-4rem))] overflow-auto rounded-xl border border-slate-200 bg-white p-2.5 text-[11px] shadow-lg dark:border-slate-600 dark:bg-slate-800">
                          <p className="mb-1.5 font-semibold tabular-nums">{label}</p>
                          <table className="w-full whitespace-nowrap text-right">
                            <thead className="text-slate-500 dark:text-slate-400">
                              <tr>
                                <th scope="col" className="pr-2 text-left font-medium">账号</th>
                                {metrics.map((item) => <th key={item.name} scope="col" title={item.label} className="pl-2 font-medium">{item.label.replace(/^商品/, '')}</th>)}
                              </tr>
                            </thead>
                            <tbody>
                              {series.map((account) => (
                                <tr key={account.id} className="border-t border-slate-100 dark:border-slate-700">
                                  <th scope="row" className="py-1 pr-2 text-left font-medium">
                                    <span className="flex items-center gap-1.5" title={account.name}>
                                      <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: account.color }} />
                                      <span className="max-w-20 truncate">{account.name}</span>
                                    </span>
                                  </th>
                                  {metrics.map((item) => (
                                    <td key={item.name} className="pl-2 font-medium tabular-nums">{formatValue(metricValue(row[trendKey(account.id, item.name)]), item.money)}</td>
                                  ))}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )
                    }} />
                  {series.flatMap((account) => metrics.map((item, index) => {
                    const key = trendKey(account.id, item.name)
                    const preferred = metric === item.name
                    const dimmed = active !== null && active !== account.id
                    return (
                      <Line key={key} dataKey={key} name={`${account.name} · ${item.label}`} type="monotone"
                        stroke={account.color} strokeWidth={preferred ? 2.5 : 1.7} strokeDasharray={linePatterns[index]}
                        opacity={dimmed ? 0.24 : preferred ? 1 : 0.62}
                        dot={preferred && series.length < 5 && data.length < 12 ? { r: 2.5, fill: 'var(--business-chart-dot)', strokeWidth: 1.5 } : false}
                        activeDot={{ r: 3.5, stroke: 'var(--business-chart-dot)', strokeWidth: 1.5 }} isAnimationActive={false} />
                    )
                  }))}
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
          <div aria-label="趋势图图例" data-overview-export-expand className="flex max-h-24 flex-wrap gap-1.5 overflow-y-auto border-t border-slate-100 px-3 py-2.5 dark:border-slate-800">
            {series.map((account) => (
              <button key={account.id} type="button" aria-pressed={pinned === account.id} title={`高亮${account.name}的曲线`}
                onFocus={() => setHovered(account.id)} onBlur={() => setHovered(null)}
                onMouseEnter={() => setHovered(account.id)} onMouseLeave={() => setHovered(null)}
                onClick={() => setPinned((current) => current === account.id ? null : account.id)}
                className={`inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${active === account.id
                  ? 'border-slate-300 bg-slate-100 text-slate-900 dark:border-slate-600 dark:bg-slate-700 dark:text-white'
                  : 'border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300'}`}>
                <span aria-hidden="true" className="h-[3px] w-3 shrink-0 rounded-full" style={{ backgroundColor: account.color }} />
                <span className="truncate">{account.name}</span>
              </button>
            ))}
          </div>
        </>
      ) : <p className="m-auto px-4 py-12 text-center text-sm text-slate-500 dark:text-slate-400">{pending ? '正在加载趋势…' : '所选账号暂无此类指标的趋势数据'}</p>}
    </section>
  )
}
