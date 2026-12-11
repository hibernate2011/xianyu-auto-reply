import { useEffect, useMemo, useRef, useState } from 'react'
import { Download, RefreshCw, Store } from 'lucide-react'
import type { BusinessAccount } from '@/api/data_analysis'
import { useAuthStore } from '@/store/authStore'
import { useUIStore } from '@/store/uiStore'
import { BusinessSellerPanel } from './BusinessSellerPanel'
import { BusinessOrdersPanel, BusinessProductsPanel } from './BusinessLocalPanels'
import type { OverviewAccount } from './BusinessFilters'
import { businessOverviewScope, getBusinessOverviewCache } from './businessOverviewCache'
import { exportBusinessOverview } from './exportBusinessOverview'

const colors = ['#2563eb', '#0d9488', '#ea580c', '#7c3aed', '#db2777', '#65a30d', '#0891b2', '#b45309']

function accountColor(index: number) {
  return colors[index] ?? `hsl(${Math.round(index * 137.508) % 360} 65% 42%)`
}

export function BusinessOverview() {
  const scope = useAuthStore(businessOverviewScope)
  return scope ? <BusinessOverviewContent key={scope} /> : null
}

function BusinessOverviewContent() {
  const cache = getBusinessOverviewCache()
  const addToast = useUIStore((state) => state.addToast)
  const contentRef = useRef<HTMLDivElement>(null)
  const [exporting, setExporting] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [data, setData] = useState<BusinessAccount[] | undefined>(() => cache.readAccounts())
  const [loading, setLoading] = useState(() => !cache.readAccounts())
  const [failed, setFailed] = useState(false)
  const accounts = useMemo<OverviewAccount[] | undefined>(() =>
    data?.map((account, index) => ({ ...account, color: accountColor(index) })), [data])
  useEffect(() => {
    let active = true
    setFailed(false)
    if (refresh > 0 || !cache.readAccounts()) setLoading(true)
    cache.loadAccounts(refresh > 0)
      .then((result) => {
        if (active) setData(result)
      })
      .catch(() => {
        if (active) setFailed(true)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => { active = false }
  }, [cache, refresh])

  const handleExport = async () => {
    if (!contentRef.current || exporting) return
    setExporting(true)
    try {
      await exportBusinessOverview(contentRef.current)
    } catch {
      addToast({ type: 'error', message: '经营总览图片导出失败，请重试' })
    } finally {
      setExporting(false)
    }
  }

  return (
    <div ref={contentRef} className="space-y-4 text-slate-900 [--business-chart-axis:#64748b] [--business-chart-cursor:#94a3b8] [--business-chart-dot:#fff] dark:text-slate-100 dark:[--business-chart-axis:#a8b7cc] dark:[--business-chart-cursor:#64748b] dark:[--business-chart-dot:#0f172a]">
      <header className="flex flex-wrap items-center gap-3 rounded-2xl border border-blue-100 bg-gradient-to-r from-blue-50 via-white to-teal-50/65 px-4 py-3.5 shadow-sm dark:!border-slate-700 dark:from-blue-950/65 dark:via-slate-900 dark:to-teal-950/40 sm:px-5">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-blue-600 text-white shadow-sm dark:bg-blue-600"><Store size={20} aria-hidden="true" /></span>
        <h1 className="text-xl font-bold tracking-tight sm:text-2xl">经营总览</h1>
        {data && (
          <div data-overview-export-ignore className="ml-auto flex flex-wrap justify-end gap-2">
            <button type="button" onClick={() => setRefresh((n) => n + 1)} disabled={loading}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 bg-white/90 px-2.5 py-2 text-xs font-semibold text-slate-600 transition-colors hover:border-blue-200 hover:text-blue-700 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:border-blue-700">
              <RefreshCw size={14} aria-hidden="true" className={loading ? 'motion-safe:animate-spin' : ''} /> 刷新商品和订单
            </button>
            {accounts?.length ? (
              <button type="button" onClick={handleExport} disabled={exporting}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-blue-600 px-2.5 py-2 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-blue-700 disabled:opacity-60">
                <Download size={14} aria-hidden="true" /> {exporting ? '正在导出…' : '导出整页图片'}
              </button>
            ) : null}
          </div>
        )}
      </header>
      {data && failed && <p role="status" className="text-xs text-amber-700 dark:text-amber-300">本地统计刷新失败，正在显示上次获取的数据</p>}
      {accounts?.length ? (
        <>
          <BusinessSellerPanel accounts={accounts} />
          <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <BusinessProductsPanel accounts={accounts} refresh={refresh} />
            <BusinessOrdersPanel accounts={accounts} />
          </div>
        </>
      ) : (
        <div role="status" className="rounded-2xl border border-slate-200 bg-white px-4 py-16 text-center text-sm text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
          {loading ? '正在加载账号与本地统计…' : failed ? (
            <>经营总览加载失败 <button type="button" onClick={() => setRefresh((n) => n + 1)} className="ml-2 font-medium text-blue-700 hover:underline dark:text-blue-300">重试</button></>
          ) : '暂无可查看的闲鱼账号'}
        </div>
      )}
    </div>
  )
}
