/**
 * 数据分析API
 *
 * 提供卖家数据概览接口调用
 */
import { get, post } from '@/utils/request'

const DATA_ANALYSIS_PREFIX = '/api/v1/data-analysis'
const BUSINESS_OVERVIEW = `${DATA_ANALYSIS_PREFIX}/business-overview`

export interface BusinessAccount {
  id: number
  account_id: string
  name: string
  item_count: number
  order_statuses: Record<string, number>
}

export interface BusinessSeller {
  account_pk: number
  summary: {
    bannerDataList?: Array<{ name: string; data: unknown }>
    graphDataList?: Array<Record<string, unknown>>
  } | null
}

export interface RankedProduct {
  account_pk: number
  item_id: string
  title: string | null
  order_count: number
}

interface BusinessResponse<T> {
  success: boolean
  message: string | null
  data: T | null
}

async function unwrapBusinessResponse<T>(request: Promise<BusinessResponse<T>>): Promise<T> {
  const result = await request
  if (!result.success || result.data === null) throw new Error(result.message || '获取经营总览失败')
  return result.data
}

export const getBusinessAccounts = (signal: AbortSignal, refresh = false) =>
  unwrapBusinessResponse(get<BusinessResponse<BusinessAccount[]>>(BUSINESS_OVERVIEW, {
    signal, params: refresh ? { refresh } : undefined,
  }))

export const getBusinessSellers = (
  accountIds: number[], dates: SellerDateFilter, signal: AbortSignal, refresh = false,
) =>
  unwrapBusinessResponse(post<BusinessResponse<BusinessSeller[]>>(
    `${BUSINESS_OVERVIEW}/seller`, { account_ids: accountIds, ...dates, refresh }, { signal },
  ))

export const getBusinessProducts = (
  accountIds: number[] | null, startDate: string, endDate: string, signal: AbortSignal, refresh = false,
) => unwrapBusinessResponse(post<BusinessResponse<RankedProduct[]>>(
  `${BUSINESS_OVERVIEW}/products`, { account_ids: accountIds, start_date: startDate, end_date: endDate, refresh },
  { signal },
))

/** 卖家数据概览请求参数 */
export interface SellerDateFilter {
  date_type: 'recent1d' | 'recent7d' | 'recent30d' | 'customDate'
  date_range?: string
}

export interface SellerSummaryRequest extends SellerDateFilter {
  account_id: number
}

/** Banner数据项 */
export interface BannerDataItem {
  name: string
  cycle: string
  data: number
  dataFormat: string
  dataStr: string
  decimal: boolean
  lastData?: number
  lastDataFormat?: string
  lastDataStr?: string
  ratio?: number
  ratioFormat?: string
  extendInfo?: Record<string, string>
}

/** 图表数据项（每日数据） */
export interface GraphDataItem {
  ds: string
  payAmt: number
  payOrdCnt: number
  payByrCnt: number
  showPv: number
  showUv: number
  ipv: number
  ipvUv: number
  vstPv: number
  vstUv: number
  chatUv: number
  aov: number
  rfdAmt: number
  rfdOrdCnt: number
  showItmCnt: number
  ipvItmCnt: number
  stItmCnt: number
  uctr: number
  onlCnt: number
  rptOrdCnt: number
  rptByrCnt: number
  rpr: number
  fstByrPayAmt: number
  rptByrPayAmt: number
  showPvCmpPctl: number
  payOrdCntCmpPctl: number
  rep3minUvRate: number
  [key: string]: number | string
}

/** 卖家数据概览响应数据 */
export interface SellerSummaryData {
  code: string
  data: {
    graphBannerBenchData: {
      bannerDataList: BannerDataItem[]
      graphDataList: GraphDataItem[]
    }
  }
  extendInfo?: {
    realDateRange?: string[]
  }
  msg: string
}

/** API响应格式 */
export interface SellerSummaryResponse {
  success: boolean
  message: string | null
  data: SellerSummaryData | null
}

/**
 * 获取卖家数据概览
 */
export const getSellerSummary = async (
  payload: SellerSummaryRequest,
): Promise<SellerSummaryResponse> => {
  return post<SellerSummaryResponse>(`${DATA_ANALYSIS_PREFIX}/seller-summary`, payload)
}


/** 流量分布请求参数 */
export interface BrowseSummaryRequest {
  account_id: number
  date_type: 'recent1d' | 'recent7d' | 'recent30d' | 'customDate'
  date_range?: string
}

/** 分布数据项 */
export interface ProfileItem {
  profileCode: string
  profileVal: string
  usrRatio: number
  usrRatioFormat: string
}

/** 流量分布响应数据 */
export interface BrowseSummaryData {
  sceneSourceList: ProfileItem[]
  itemCateList: ProfileItem[]
  buyerActiveList: ProfileItem[]
  buyerProvinceList: ProfileItem[]
}

/** 流量分布API响应 */
export interface BrowseSummaryResponse {
  success: boolean
  message: string | null
  data: { code: string; data: BrowseSummaryData; msg: string } | null
}

/**
 * 获取流量分布数据
 */
export const getBrowseSummary = async (
  payload: BrowseSummaryRequest,
): Promise<BrowseSummaryResponse> => {
  return post<BrowseSummaryResponse>(`${DATA_ANALYSIS_PREFIX}/browse-summary`, payload)
}
