import {
  getBusinessAccounts, getBusinessProducts, getBusinessSellers,
  type BusinessAccount, type BusinessSeller, type RankedProduct, type SellerDateFilter,
} from '@/api/data_analysis'
import { useAuthStore } from '@/store/authStore'

type AccountSummary = BusinessSeller['summary']
type RequestEntry<T> = { promise: Promise<T>; refresh: boolean }

class OverviewCache<T> {
  private values = new Map<string, { value: T; expiresAt: number }>()
  private requests = new Map<string, RequestEntry<T>>()

  constructor(private ttlMs: number, private limit: number) {}

  read(key: string): T | undefined {
    const cached = this.values.get(key)
    if (cached && cached.expiresAt > performance.now()) return cached.value
    this.values.delete(key)
    return undefined
  }

  needsLoad(key: string, refresh: boolean): boolean {
    const request = this.requests.get(key)
    return refresh ? !request?.refresh : !request && this.read(key) === undefined
  }

  load(key: string, fetch: () => Promise<T>, refresh: boolean, cacheValue = (_: T) => true): Promise<T> {
    const existing = this.requests.get(key)
    if (existing && (!refresh || existing.refresh)) return existing.promise
    const cached = this.read(key)
    if (!refresh && cached !== undefined) return Promise.resolve(cached)

    const promise = Promise.resolve().then(fetch).then((value) => {
      if (this.requests.get(key)?.promise === promise) {
        this.values.delete(key)
        if (!cacheValue(value)) return value
        if (this.values.size >= this.limit) {
          const oldest = this.values.keys().next().value
          if (oldest !== undefined) this.values.delete(oldest)
        }
        this.values.set(key, { value, expiresAt: performance.now() + this.ttlMs })
      }
      return value
    }).finally(() => {
      if (this.requests.get(key)?.promise === promise) this.requests.delete(key)
    })
    this.requests.set(key, { promise, refresh })
    return promise
  }
}

const chinaDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short' })

export function sellerDateKey(filter: SellerDateFilter) {
  return `${chinaDay.format(new Date())}:${filter.date_type}:${filter.date_range ?? ''}`
}

function createBusinessOverviewCache(controller: AbortController) {
  const accounts = new OverviewCache<BusinessAccount[]>(10_000, 1)
  const rankings = new OverviewCache<RankedProduct[]>(30_000, 32)
  const sellers = new OverviewCache<AccountSummary>(90_000, 256)

  return {
    readAccounts: () => accounts.read('accounts'),
    loadAccounts: (refresh: boolean) => accounts.load(
      'accounts', () => getBusinessAccounts(controller.signal, refresh), refresh,
    ),
    readProducts: (key: string) => rankings.read(key),
    loadProducts: (key: string, ids: number[] | null, start: string, end: string, refresh: boolean) =>
      rankings.load(key, () => getBusinessProducts(ids, start, end, controller.signal, refresh), refresh),
    readSeller: (dateKey: string, id: number) => sellers.read(`${dateKey}:${id}`),
    async loadSellers(ids: number[], filter: SellerDateFilter, dateKey: string, refresh: boolean) {
      const keys = ids.map((id) => ({ id, key: `${dateKey}:${id}` }))
      const missing = keys.filter(({ key }) => sellers.needsLoad(key, refresh)).map(({ id }) => id)
      let batch: Promise<Map<number, AccountSummary> | null> | undefined
      return Promise.all(keys.map(async ({ id, key }) => {
        const summary = await sellers.load(key, async () => {
          batch ??= getBusinessSellers(missing, filter, controller.signal, refresh)
            .then((rows) => new Map(rows.map((row) => [row.account_pk, row.summary])))
            .catch(() => null)
          return (await batch)?.get(id) ?? null
        }, refresh, (value) => value !== null)
        return { account_pk: id, summary }
      }))
    },
  }
}

export function businessOverviewScope({ isAuthenticated, user }: ReturnType<typeof useAuthStore.getState>) {
  return isAuthenticated && user ? `${user.user_id}:${Boolean(user.is_admin)}` : ''
}

let sessionController = new AbortController()
let cache = createBusinessOverviewCache(sessionController)

useAuthStore.subscribe((state, previous) => {
  if (businessOverviewScope(state) === businessOverviewScope(previous)) return
  sessionController.abort()
  sessionController = new AbortController()
  cache = createBusinessOverviewCache(sessionController)
})

export function getBusinessOverviewCache() {
  return cache
}
