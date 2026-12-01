import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { getFeishuBoard, getFeishuJobs, getFeishuJobsMeta } from '@/data/feishuRepository'
import { getNextOfferJobs, getNextOfferJobsMeta } from '@/data/nextofferRepository'
import type {
  FeishuBoardResponse,
  FeishuJobItem,
  FeishuJobQuery,
  FeishuJobsMeta,
  FeishuJobsResponse,
  JobSource,
  NextOfferJobQuery,
  NextOfferJobsMeta,
} from '@/types/feishu'

// 工作台级数据缓存：Provider 挂在常驻 Layout 上，切换侧栏导航时页面卸载但缓存不丢，
// 因此筛选条件、已加载列表、看板数据都能保留；数据只在首次进入与手动「刷新同步」时请求。

export interface JobFilter {
  keyword: string
  target: string
  degree: string
  city: string
  nature: string
  recruitType: string
  bigTech: boolean
  deadlineWithin: number
  updatedWithin: number
}

// 岗位池首次进入的默认口径：优先展示 27 届目标岗位，而不是全量 6731 条
export const DEFAULT_JOB_FILTER: JobFilter = {
  keyword: '',
  target: '27届',
  degree: '',
  city: '',
  nature: '',
  recruitType: '',
  bigTech: false,
  deadlineWithin: 0,
  updatedWithin: 0,
}

type AsyncStatus = 'idle' | 'loading' | 'ready' | 'error'

interface JobsStore {
  bootstrapStatus: AsyncStatus
  bootstrapError: string | null
  meta: FeishuJobsMeta | null
  nextofferMeta: NextOfferJobsMeta | null
  dataSource: JobSource
  items: FeishuJobItem[]
  total: number
  hasMore: boolean
  filter: JobFilter
  keywordInput: string
  cityInput: string
  searching: boolean
  loadingMore: boolean
  listError: string | null
  syncedAt: Date | null
  ensureBootstrap: () => void
  bootstrap: () => Promise<void>
  searchJobs: (next: JobFilter) => Promise<void>
  loadMoreJobs: () => Promise<void>
  resetFilters: () => void
  switchDataSource: (source: JobSource) => Promise<void>
  setKeywordInput: (value: string) => void
  setCityInput: (value: string) => void
}

interface BoardStore {
  status: AsyncStatus
  error: string | null
  data: FeishuBoardResponse | null
  refreshing: boolean
  refreshError: string | null
  ensureLoaded: () => void
  refresh: () => Promise<void>
}

function toQuery(filter: JobFilter, pageToken?: string): FeishuJobQuery {
  return {
    keyword: filter.keyword || undefined,
    target: filter.target || undefined,
    degree: filter.degree || undefined,
    city: filter.city || undefined,
    nature: filter.nature || undefined,
    recruitType: filter.recruitType || undefined,
    bigTech: filter.bigTech || undefined,
    deadlineWithin: filter.deadlineWithin || undefined,
    updatedWithin: filter.updatedWithin || undefined,
    pageToken,
  }
}

// NextOffer 无学历 / 网申截止 / 网申新增维度，只透传它支持的筛选项，其余静默丢弃
function toNextOfferQuery(filter: JobFilter, pageToken?: string): NextOfferJobQuery {
  return {
    keyword: filter.keyword || undefined,
    target: filter.target || undefined,
    city: filter.city || undefined,
    nature: filter.nature || undefined,
    recruitType: filter.recruitType || undefined,
    bigTech: filter.bigTech || undefined,
    pageToken,
  }
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError'
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : '读取飞书数据失败，请稍后重试。'
}

const JobsContext = createContext<JobsStore | null>(null)
const BoardContext = createContext<BoardStore | null>(null)

export function WorkbenchDataProvider({ children }: { children: ReactNode }) {
  // ---- 岗位池切片 ----
  const [bootstrapStatus, setBootstrapStatus] = useState<AsyncStatus>('idle')
  const [bootstrapError, setBootstrapError] = useState<string | null>(null)
  const [meta, setMeta] = useState<FeishuJobsMeta | null>(null)
  const [items, setItems] = useState<FeishuJobItem[]>([])
  const [total, setTotal] = useState(0)
  const [hasMore, setHasMore] = useState(false)
  const [filter, setFilter] = useState<JobFilter>(DEFAULT_JOB_FILTER)
  const [keywordInput, setKeywordInput] = useState('')
  const [cityInput, setCityInput] = useState('')
  const [searching, setSearching] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [listError, setListError] = useState<string | null>(null)
  const [syncedAt, setSyncedAt] = useState<Date | null>(null)
  const [dataSource, setDataSource] = useState<JobSource>('feishu')
  const [nextofferMeta, setNextofferMeta] = useState<NextOfferJobsMeta | null>(null)

  const listAbortRef = useRef<AbortController | null>(null)
  const bootingRef = useRef(false)
  const bootedRef = useRef(false)
  const searchingRef = useRef(false)
  const loadingMoreRef = useRef(false)
  const filterRef = useRef<JobFilter>(DEFAULT_JOB_FILTER)
  const pageTokenRef = useRef('')
  const hasMoreRef = useRef(false)
  const dataSourceRef = useRef<JobSource>('feishu')

  const applyPage = useCallback((page: FeishuJobsResponse, append: boolean) => {
    setItems((prev) => {
      if (!append) return page.items
      const seen = new Set(prev.map((i) => i.record_id))
      return [...prev, ...page.items.filter((i) => !seen.has(i.record_id))]
    })
    setTotal(page.total)
    setHasMore(page.has_more)
    setSyncedAt(new Date())
    pageTokenRef.current = page.page_token ?? ''
    hasMoreRef.current = page.has_more
  }, [])

  // 两源响应信封一致，按当前来源路由到对应仓储，分页 / 去重 / abort 逻辑保持共用
  const fetchJobsPage = useCallback(
    (filter: JobFilter, pageToken: string | undefined, signal: AbortSignal) => {
      if (dataSourceRef.current === 'nextoffer') {
        return getNextOfferJobs(toNextOfferQuery(filter, pageToken), signal)
      }
      return getFeishuJobs(toQuery(filter, pageToken), signal)
    },
    [],
  )

  const bootstrap = useCallback(async () => {
    if (bootingRef.current) return
    bootingRef.current = true
    listAbortRef.current?.abort()
    const controller = new AbortController()
    listAbortRef.current = controller
    setBootstrapStatus('loading')
    setBootstrapError(null)
    setListError(null)
    try {
      const [metaRes, page] = await Promise.all([
        getFeishuJobsMeta(controller.signal),
        getFeishuJobs(toQuery(DEFAULT_JOB_FILTER), controller.signal),
      ])
      setMeta(metaRes)
      applyPage(page, false)
      filterRef.current = DEFAULT_JOB_FILTER
      setFilter(DEFAULT_JOB_FILTER)
      setKeywordInput('')
      setCityInput('')
      bootedRef.current = true
      setBootstrapStatus('ready')
    } catch (err) {
      if (isAbortError(err)) return
      setBootstrapError(errorMessage(err))
      setBootstrapStatus('error')
    } finally {
      bootingRef.current = false
    }
  }, [applyPage])

  const ensureBootstrap = useCallback(() => {
    if (bootedRef.current || bootingRef.current) return
    void bootstrap()
  }, [bootstrap])

  const searchJobs = useCallback(
    async (next: JobFilter) => {
      listAbortRef.current?.abort()
      const controller = new AbortController()
      listAbortRef.current = controller
      searchingRef.current = true
      setSearching(true)
      setListError(null)
      try {
        const page = await fetchJobsPage(next, undefined, controller.signal)
        applyPage(page, false)
        filterRef.current = next
        setFilter(next)
        // 元信息（筛选白名单 / 总量）按当前来源刷新，失败静默，不阻塞列表
        if (dataSourceRef.current === 'nextoffer') {
          getNextOfferJobsMeta()
            .then(setNextofferMeta)
            .catch(() => undefined)
        } else {
          getFeishuJobsMeta()
            .then(setMeta)
            .catch(() => undefined)
        }
      } catch (err) {
        if (isAbortError(err)) return
        setListError(errorMessage(err))
      } finally {
        if (listAbortRef.current === controller) {
          searchingRef.current = false
          setSearching(false)
        }
      }
    },
    [applyPage, fetchJobsPage],
  )

  const loadMoreJobs = useCallback(async () => {
    if (!hasMoreRef.current || !pageTokenRef.current) return
    if (searchingRef.current || loadingMoreRef.current) return
    const controller = new AbortController()
    listAbortRef.current = controller
    loadingMoreRef.current = true
    setLoadingMore(true)
    setListError(null)
    try {
      const page = await fetchJobsPage(filterRef.current, pageTokenRef.current, controller.signal)
      applyPage(page, true)
    } catch (err) {
      if (isAbortError(err)) return
      setListError(errorMessage(err))
    } finally {
      if (listAbortRef.current === controller) {
        loadingMoreRef.current = false
        setLoadingMore(false)
      } else {
        // 本次翻页已被更新的筛选查询取代（abort）：仍必须复位自己的加载标记，
        // 否则 loadingMore 永久卡在 true，无限滚动与刷新按钮一起死锁
        loadingMoreRef.current = false
        setLoadingMore(false)
      }
    }
  }, [applyPage, fetchJobsPage])

  const resetFilters = useCallback(() => {
    setKeywordInput('')
    setCityInput('')
    void searchJobs(DEFAULT_JOB_FILTER)
  }, [searchJobs])

  // 切换数据来源：中断在途请求、复位筛选与分页、按新来源拉取首页与对应 meta。
  // 两源共用同一份 items / 分页状态，因此表格与无限滚动无需感知来源差异。
  const switchDataSource = useCallback(
    async (source: JobSource) => {
      if (dataSourceRef.current === source) return
      listAbortRef.current?.abort()
      dataSourceRef.current = source
      setDataSource(source)
      const controller = new AbortController()
      listAbortRef.current = controller
      searchingRef.current = true
      setSearching(true)
      setListError(null)
      filterRef.current = DEFAULT_JOB_FILTER
      setFilter(DEFAULT_JOB_FILTER)
      setKeywordInput('')
      setCityInput('')
      try {
        if (source === 'nextoffer') {
          const [metaRes, page] = await Promise.all([
            getNextOfferJobsMeta(controller.signal),
            getNextOfferJobs(toNextOfferQuery(DEFAULT_JOB_FILTER), controller.signal),
          ])
          setNextofferMeta(metaRes)
          applyPage(page, false)
        } else {
          const page = await getFeishuJobs(toQuery(DEFAULT_JOB_FILTER), controller.signal)
          applyPage(page, false)
          getFeishuJobsMeta(controller.signal)
            .then(setMeta)
            .catch(() => undefined)
        }
      } catch (err) {
        if (isAbortError(err)) return
        setListError(errorMessage(err))
      } finally {
        if (listAbortRef.current === controller) {
          searchingRef.current = false
          setSearching(false)
        }
      }
    },
    [applyPage],
  )

  const jobsStore = useMemo<JobsStore>(
    () => ({
      bootstrapStatus,
      bootstrapError,
      meta,
      nextofferMeta,
      dataSource,
      items,
      total,
      hasMore,
      filter,
      keywordInput,
      cityInput,
      searching,
      loadingMore,
      listError,
      syncedAt,
      ensureBootstrap,
      bootstrap,
      searchJobs,
      loadMoreJobs,
      resetFilters,
      switchDataSource,
      setKeywordInput,
      setCityInput,
    }),
    [
      bootstrapStatus,
      bootstrapError,
      meta,
      nextofferMeta,
      dataSource,
      items,
      total,
      hasMore,
      filter,
      keywordInput,
      cityInput,
      searching,
      loadingMore,
      listError,
      syncedAt,
      ensureBootstrap,
      bootstrap,
      searchJobs,
      loadMoreJobs,
      resetFilters,
      switchDataSource,
    ],
  )

  // ---- 投递看板切片 ----
  const [boardStatus, setBoardStatus] = useState<AsyncStatus>('idle')
  const [boardError, setBoardError] = useState<string | null>(null)
  const [boardData, setBoardData] = useState<FeishuBoardResponse | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [refreshError, setRefreshError] = useState<string | null>(null)

  const boardAbortRef = useRef<AbortController | null>(null)
  const boardLoadingRef = useRef(false)
  const boardLoadedRef = useRef(false)

  const ensureLoaded = useCallback(() => {
    if (boardLoadedRef.current || boardLoadingRef.current) return
    boardLoadingRef.current = true
    boardAbortRef.current?.abort()
    const controller = new AbortController()
    boardAbortRef.current = controller
    setBoardStatus('loading')
    setBoardError(null)
    getFeishuBoard(controller.signal)
      .then((response) => {
        if (controller.signal.aborted) return
        setBoardData(response)
        setBoardStatus('ready')
        boardLoadedRef.current = true
      })
      .catch((err: unknown) => {
        if (isAbortError(err)) return
        setBoardError(errorMessage(err))
        setBoardStatus('error')
      })
      .finally(() => {
        boardLoadingRef.current = false
      })
  }, [])

  const refresh = useCallback(async () => {
    const controller = new AbortController()
    boardAbortRef.current = controller
    setRefreshing(true)
    setRefreshError(null)
    try {
      const response = await getFeishuBoard(controller.signal)
      setBoardData(response)
      boardLoadedRef.current = true
      setBoardStatus('ready')
      setBoardError(null)
    } catch (err) {
      if (isAbortError(err)) return
      setRefreshError(errorMessage(err))
    } finally {
      setRefreshing(false)
    }
  }, [])

  const boardStore = useMemo<BoardStore>(
    () => ({
      status: boardStatus,
      error: boardError,
      data: boardData,
      refreshing,
      refreshError,
      ensureLoaded,
      refresh,
    }),
    [boardStatus, boardError, boardData, refreshing, refreshError, ensureLoaded, refresh],
  )

  return (
    <JobsContext.Provider value={jobsStore}>
      <BoardContext.Provider value={boardStore}>{children}</BoardContext.Provider>
    </JobsContext.Provider>
  )
}

export function useJobsStore(): JobsStore {
  const ctx = useContext(JobsContext)
  if (!ctx) throw new Error('useJobsStore 必须在 WorkbenchDataProvider 内使用')
  return ctx
}

export function useBoardStore(): BoardStore {
  const ctx = useContext(BoardContext)
  if (!ctx) throw new Error('useBoardStore 必须在 WorkbenchDataProvider 内使用')
  return ctx
}
