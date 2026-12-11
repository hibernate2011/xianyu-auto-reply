import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, Package, ShoppingCart, Truck } from 'lucide-react'
import { Link } from 'react-router-dom'
import type { RankedProduct } from '@/api/data_analysis'
import { AccountLabels, DEFAULT_DATES, OverviewDatePicker, useAccountSelection, type DateChoice, type OverviewAccount } from './BusinessFilters'
import { getBusinessOverviewCache } from './businessOverviewCache'
import { OverviewSectionTitle, overviewPanelStyle } from './BusinessChartUI'

const number = new Intl.NumberFormat('zh-CN')
const podiumStyles = [
  'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300',
  'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200',
  'bg-orange-100 text-orange-800 dark:bg-orange-950 dark:text-orange-300',
]
const dateFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short' })

function productDates(dates: DateChoice): [string, string] {
  if (dates.type === 'customDate') return [dates.start, dates.end]
  const today = new Date()
  const days = { recent1d: 1, recent7d: 7, recent30d: 30 }[dates.type]
  return [dateFormat.format(today.getTime() - (days - 1) * 86_400_000), dateFormat.format(today)]
}

export function BusinessProductsPanel({ accounts, refresh }: { accounts: OverviewAccount[]; refresh: number }) {
  const cache = getBusinessOverviewCache()
  const selection = useAccountSelection(accounts)
  const { selected } = selection
  const [dates, setDates] = useState(DEFAULT_DATES)
  const [retry, setRetry] = useState(0)
  const accountKey = selected.map(({ id }) => id).join(',')
  const handled = useRef({ refresh, retry, accountKey })
  const [ranking, setRanking] = useState<{
    key: string; products?: RankedProduct[]; pending?: boolean; failed?: boolean
  }>()
  const [start, end] = productDates(dates)
  const rankingKey = `${accountKey}:${start}:${end}`
  const current = ranking?.key === rankingKey ? ranking : { key: rankingKey, products: cache.readProducts(rankingKey) }

  useEffect(() => {
    if (!accountKey) return
    const ids = accountKey.split(',').map(Number)
    const force = handled.current.refresh !== refresh || handled.current.retry !== retry
    const accountChanged = handled.current.accountKey !== accountKey
    const cached = cache.readProducts(rankingKey)
    if (cached && !force) {
      handled.current.accountKey = accountKey
      setRanking({ key: rankingKey, products: cached })
      return
    }
    let active = true
    const timer = window.setTimeout(() => {
      handled.current = { refresh, retry, accountKey }
      setRanking((previous) => ({
        key: rankingKey, products: previous?.key === rankingKey ? previous.products : cached, pending: true,
      }))
      cache.loadProducts(rankingKey, ids, start, end, force)
        .then((products) => {
          if (active) setRanking({ key: rankingKey, products })
        })
        .catch(() => {
          if (active) setRanking((previous) => ({ ...previous, key: rankingKey, pending: false, failed: true }))
        })
    }, !force && accountChanged ? 120 : 0)
    return () => { active = false; window.clearTimeout(timer) }
  }, [accountKey, cache, end, rankingKey, refresh, retry, start])

  const maxCount = Math.max(1, ...selected.map((account) => account.item_count))
  const itemTotal = selected.reduce((total, account) => total + account.item_count, 0)

  return (
    <section aria-labelledby="product-overview-heading" className={overviewPanelStyle}>
      <header className="mb-4">
        <OverviewSectionTitle id="product-overview-heading" title="商品统计" icon={Package} tone="teal" />
      </header>
      <AccountLabels accounts={accounts} selection={selection} />
      {!selected.length ? <p className="py-10 text-center text-sm text-slate-500">请选择要查看的账号</p> : (
        <div className="grid gap-3">
          <div className="min-w-0 rounded-xl border border-slate-200 bg-gradient-to-br from-teal-50/70 to-white px-3.5 py-3 dark:border-slate-700 dark:from-teal-950/25 dark:to-slate-900">
            <div className="flex flex-wrap items-baseline justify-between gap-1">
              <h3 className="text-sm font-semibold">当前已收录商品</h3>
              <p className="text-xl font-semibold tabular-nums text-teal-800 dark:text-teal-200">
                {number.format(itemTotal)} <span className="text-xs font-medium text-slate-500 dark:text-slate-400">件</span>
              </p>
            </div>
            <ul aria-label="各账号已收录商品数量" className="mt-3 grid grid-cols-[repeat(auto-fit,minmax(min(100%,4.5rem),1fr))] gap-y-4">
              {selected.map((account) => (
                <li key={account.id} className="min-w-0 text-center" title={`${account.name} · ${number.format(account.item_count)} 件`}>
                  <div className="border-b border-slate-300 pt-5 dark:border-slate-600">
                    <div className="flex h-24 flex-col items-center justify-end">
                      <span className="mb-1 text-xs font-semibold leading-4 tabular-nums">{number.format(account.item_count)}</span>
                      <span aria-hidden="true" className="w-7 shrink-0 rounded-t-md"
                        style={{ height: `${100 * account.item_count / maxCount}%`, backgroundColor: account.color }} />
                    </div>
                  </div>
                  <span className="mt-1.5 block break-words px-1 text-xs text-slate-600 dark:text-slate-300">{account.name}</span>
                </li>
              ))}
            </ul>
          </div>
          <div className="min-w-0 rounded-xl border border-slate-200 px-3.5 py-3 dark:border-slate-700">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <h3 className="py-1 text-sm font-semibold">成交商品排行</h3>
              <OverviewDatePicker label="成交排行日期" value={dates} onChange={setDates} />
            </div>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">按下单日期统计已付款且未退款关闭的订单</p>
            {current.failed && (
                <p role="status" className="py-2 text-center text-xs text-slate-500">排行加载失败
                  <button type="button" onClick={() => setRetry((n) => n + 1)} className="ml-2 text-blue-600 hover:underline dark:text-blue-400">重试</button>
                </p>
            )}
            {current.pending && current.products && <p role="status" className="py-1 text-xs text-slate-500">正在刷新排行…</p>}
            {!current.products ? (!current.failed && <p role="status" className="py-5 text-center text-xs text-slate-500">正在加载排行…</p>)
              : !current.products.length ? <p className="py-5 text-center text-xs text-slate-500">这段时间暂无成交商品</p> : (
                <ol aria-label="成交商品排行" className="mt-3 divide-y divide-slate-100 border-t border-slate-200 dark:divide-slate-800 dark:border-slate-700">
                  {current.products.map((product, index) => {
                    const account = selected.find(({ id }) => id === product.account_pk)
                    const title = product.title || `商品 ${product.item_id}`
                    return (
                      <li key={`${product.account_pk}:${product.item_id}`} className="flex items-center gap-3 py-2.5">
                        <span aria-hidden="true" className={`grid size-7 shrink-0 place-items-center rounded-lg text-xs font-bold tabular-nums ${podiumStyles[index] ?? 'bg-slate-50 text-slate-500 dark:bg-slate-800 dark:text-slate-400'}`}>
                          {index + 1}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="break-words text-sm font-medium">
                            {account && product.title ? (
                              <Link className="text-blue-700 hover:underline dark:text-blue-300"
                                to={`/items?${new URLSearchParams({ account: account.account_id, item: product.item_id })}`}>{title}</Link>
                            ) : title}
                          </div>
                          <div className="mt-1 flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                            {account && <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: account.color }} />}
                            <span className="break-words min-w-0">{account?.name ?? '—'}</span>
                          </div>
                        </div>
                        <span className="shrink-0 text-sm font-semibold tabular-nums">
                          {number.format(product.order_count)} <span className="text-xs font-normal text-slate-500 dark:text-slate-400">单</span>
                        </span>
                      </li>
                    )
                  })}
                </ol>
              )}
          </div>
        </div>
      )}
    </section>
  )
}

const orderStatuses = [
  { key: 'pending_ship', label: '待发货', color: '#2563eb' },
  { key: 'pending_payment', label: '待付款', color: '#d97706' },
  { key: 'processing', label: '处理中', color: '#7c3aed' },
  { key: 'processed', label: '已处理', color: '#6d86cc' },
  { key: 'shipped', label: '已发货', color: '#0891b2' },
  { key: 'completed', label: '已完成', color: '#059669' },
  { key: 'refunding', label: '退款中', color: '#db2777' },
  { key: 'refunded', label: '已退款', color: '#dc5966' },
  { key: 'cancelled', label: '已关闭', color: '#94a3b8' },
]
const knownStatuses = new Set(orderStatuses.map(({ key }) => key))
const statusGroups = [...orderStatuses, { key: 'other', label: '其他', color: '#64748b' }]

export function BusinessOrdersPanel({ accounts }: { accounts: OverviewAccount[] }) {
  const selection = useAccountSelection(accounts)
  const { selected } = selection
  const rows = selected.map((account) => {
    const counts = { ...account.order_statuses }
    counts.other = Object.entries(account.order_statuses).reduce(
      (total, [key, count]) => knownStatuses.has(key) ? total : total + count, 0,
    )
    return { account, counts, total: statusGroups.reduce((total, status) => total + (counts[status.key] ?? 0), 0) }
  })
  const columns = statusGroups.filter(({ key }) => rows.some(({ counts }) => counts[key] > 0))
  const pending = rows.reduce((total, { counts }) => total + (counts.pending_ship ?? 0), 0)
  const maxTotal = Math.max(1, ...rows.map(({ total }) => total))

  return (
    <section aria-labelledby="order-overview-heading" className={overviewPanelStyle}>
      <header className="mb-4">
        <OverviewSectionTitle id="order-overview-heading" title="订单统计" icon={ShoppingCart} tone="indigo" />
      </header>
      <AccountLabels accounts={accounts} selection={selection} />
      {!selected.length ? <p className="py-10 text-center text-sm text-slate-500">请选择要查看的账号</p> : (
        <>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-100 bg-gradient-to-r from-blue-50 to-indigo-50/55 px-3.5 py-3 dark:!border-blue-900/70 dark:from-blue-950/60 dark:to-indigo-950/30">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-blue-800 dark:!text-blue-200">
              <Truck size={17} aria-hidden="true" /> 当前待发货
            </h3>
            <p className="text-xl font-semibold tabular-nums text-blue-800 dark:!text-blue-100">
              {number.format(pending)} <span className="text-xs font-medium text-blue-700 dark:!text-blue-300">笔</span>
            </p>
          </div>
          <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <h3 className="text-sm font-semibold">各账号订单状态</h3>
          </div>
          {columns.length > 0 && (
            <ul aria-label="订单状态颜色" className="mb-3 flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
              {columns.map(({ key, label, color }) => (
                <li key={key} className="inline-flex items-center gap-1"><span className="size-2 rounded-sm" style={{ backgroundColor: color }} />{label}</li>
              ))}
            </ul>
          )}
          <ul className="space-y-2">
            {rows.map(({ account, counts, total }) => (
              <li key={account.id} className="rounded-lg border border-slate-200/80 px-2.5 py-2 text-xs dark:border-slate-700">
                <div className="mb-1.5 flex min-w-0 items-center gap-2">
                  <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: account.color }} />
                  <span className="truncate font-semibold" title={account.name}>{account.name}</span>
                  <p className="ml-auto shrink-0 font-medium tabular-nums text-slate-600 dark:text-slate-300">{number.format(total)} 笔</p>
                </div>
                <div className="flex h-2.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                    {columns.map(({ key, label, color }) => counts[key] > 0 && (
                      <span key={key} title={`${account.name} · ${label} ${number.format(counts[key])} 笔`}
                        style={{ width: `${100 * counts[key] / maxTotal}%`, backgroundColor: color }} />
                    ))}
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400">
                  {columns.filter(({ key }) => key !== 'pending_ship' && counts[key] > 0).map(({ key, label }) => (
                    <span key={key} className="whitespace-nowrap">{label} {number.format(counts[key])}</span>
                  ))}
                  {!total && <span>暂无订单</span>}
                  {counts.pending_ship > 0 && (
                    <Link to={`/orders?${new URLSearchParams({ account: account.account_id, status: 'pending_ship' })}`}
                      className="ml-auto inline-flex items-center gap-0.5 whitespace-nowrap rounded-md bg-blue-50 px-1.5 py-0.5 font-semibold text-blue-700 hover:bg-blue-100 dark:!bg-blue-950/70 dark:!text-blue-300 dark:hover:!bg-blue-900/70"
                      aria-label={`查看${account.name}的 ${counts.pending_ship} 笔待发货订单`}>
                      待发货 {number.format(counts.pending_ship)} <ArrowUpRight size={12} />
                    </Link>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}
