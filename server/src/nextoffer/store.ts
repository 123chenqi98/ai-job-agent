import { promises as fs } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isBigTechCompany } from '../jobs/mapper.js'
import {
  mapNextOfferItem,
  type NextOfferDeliveryRecord,
  type NextOfferRawItem,
  type SourcedJobItem,
} from './mapper.js'

// NextOffer 数据由本机已登录浏览器采集为分页快照，落在 server/data/nextoffer/raw/page_*.json
// （该目录已 gitignore）。服务端不直接接触 NextOffer 鉴权，只读取本地快照做内存筛选与分页，
// 与飞书 token「本机采集 → 推送服务器」的部署模式一致。

// 本文件位于 server/src/nextoffer/，需上溯两级到 server/
const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../')
const RAW_DIR = path.join(serverDir, 'data', 'nextoffer', 'raw')
const PAGE_FILE_RE = /^page_\d+\.json$/
const DELIVERY_FILE = 'delivery.json'

// 与飞书内存分页保持同一页大小，前端无限滚动逻辑无需区分来源
export const NEXTOFFER_PAGE_SIZE = 20

// NextOffer companyType → 前端 nature 分组 key（key 与飞书 NATURE_GROUPS 对齐）
export const NEXTOFFER_NATURE_GROUPS: Record<string, readonly string[]> = {
  central: ['央企', '国企'],
  private: ['民企'],
  foreign: ['外企', '合资'],
  institution: ['事业单位', '社会组织', '政府机关'],
}

export interface NextOfferQuery {
  keyword?: string
  target?: string
  city?: string
  nature?: string
  recruitType?: string
  bigTech?: boolean
}

export interface NatureOption {
  key: string
  label: string
}

export interface NextOfferMeta {
  source: string
  snapshotAt: string | null
  total: number
  target27: number
  deliveryResolved: number
  filters: {
    target: string[]
    recruitType: string[]
    nature: NatureOption[]
  }
}

interface Snapshot {
  items: SourcedJobItem[]
  snapshotAt: string | null
  total: number
  deliveryResolved: number
}

// 以 raw 目录内最新文件 mtime 为缓存键：重新采集覆盖文件后自动失效，无文件 IO 之外的后台任务
let cache: { mtimeMs: number; snapshot: Snapshot } | null = null

// 读取本机预解析的投递地址映射（publicId → 记录）；文件缺失或损坏时安全降级为空映射
async function loadDeliveryMap(): Promise<{
  map: Map<string, NextOfferDeliveryRecord>
  mtimeMs: number
}> {
  const file = path.join(RAW_DIR, DELIVERY_FILE)
  try {
    const stat = await fs.stat(file)
    const parsed = JSON.parse(await fs.readFile(file, 'utf8')) as Record<
      string,
      NextOfferDeliveryRecord
    >
    const map = new Map<string, NextOfferDeliveryRecord>()
    for (const [publicId, rec] of Object.entries(parsed)) {
      if (rec && typeof rec.kind === 'string' && rec.publicId === publicId) map.set(publicId, rec)
    }
    return { map, mtimeMs: stat.mtimeMs }
  } catch {
    return { map: new Map(), mtimeMs: 0 }
  }
}

export async function loadNextOfferSnapshot(): Promise<Snapshot> {
  let files: string[] = []
  try {
    files = (await fs.readdir(RAW_DIR)).filter((name) => PAGE_FILE_RE.test(name)).sort()
  } catch {
    files = []
  }
  if (files.length === 0)
    return { items: [], snapshotAt: null, total: 0, deliveryResolved: 0 }

  const stats = await Promise.all(files.map((name) => fs.stat(path.join(RAW_DIR, name))))
  const { map: deliveryMap, mtimeMs: deliveryMtime } = await loadDeliveryMap()
  // delivery.json 的 mtime 一并计入缓存键，投递地址增量补齐后内存快照自动重载
  const mtimeMs = Math.max(...stats.map((stat) => stat.mtimeMs), deliveryMtime)
  if (cache && cache.mtimeMs === mtimeMs) return cache.snapshot

  const items: SourcedJobItem[] = []
  let snapshotAt: string | null = null
  for (const name of files) {
    const page = JSON.parse(await fs.readFile(path.join(RAW_DIR, name), 'utf8')) as {
      snapshotAt?: string
      items: NextOfferRawItem[]
    }
    if (!snapshotAt && page.snapshotAt) snapshotAt = page.snapshotAt
    for (const raw of page.items) items.push(mapNextOfferItem(raw, deliveryMap.get(raw.publicId)))
  }
  // 快照分页本身按收录时间倒序，这里做一次稳定排序兜底（同日保持原顺序）
  items.sort((a, b) => {
    if (a.updated_at === b.updated_at) return 0
    return (a.updated_at ?? '') < (b.updated_at ?? '') ? 1 : -1
  })

  const snapshot: Snapshot = {
    items,
    snapshotAt,
    total: items.length,
    deliveryResolved: items.filter((item) => item.apply_url).length,
  }
  cache = { mtimeMs, snapshot }
  return snapshot
}

function matches(item: SourcedJobItem, query: NextOfferQuery): boolean {
  const keyword = query.keyword?.trim().toLowerCase()
  if (keyword) {
    const inCompany = item.company.toLowerCase().includes(keyword)
    const inJob = item.job_title.toLowerCase().includes(keyword)
    if (!inCompany && !inJob) return false
  }
  if (query.target?.trim() && item.target !== query.target.trim()) return false
  if (query.city?.trim() && !(item.city ?? '').includes(query.city.trim())) return false
  if (query.recruitType?.trim() && item.recruit_type !== query.recruitType.trim()) return false
  if (query.nature) {
    const group = NEXTOFFER_NATURE_GROUPS[query.nature]
    if (!group || !item.company_nature || !group.includes(item.company_nature)) return false
  }
  if (query.bigTech && !isBigTechCompany(item.company)) return false
  return true
}

export interface NextOfferPage {
  source: string
  snapshotAt: string | null
  total: number
  has_more: boolean
  page_token?: string
  items: SourcedJobItem[]
}

export async function queryNextOfferJobs(
  query: NextOfferQuery,
  offset: number,
): Promise<NextOfferPage> {
  const snapshot = await loadNextOfferSnapshot()
  const filtered = snapshot.items.filter((item) => matches(item, query))
  const start = Number.isFinite(offset) && offset > 0 ? Math.min(offset, filtered.length) : 0
  const pageItems = filtered.slice(start, start + NEXTOFFER_PAGE_SIZE)
  const nextOffset = start + pageItems.length
  return {
    source: 'NextOffer 校招实习库',
    snapshotAt: snapshot.snapshotAt,
    total: filtered.length,
    has_more: nextOffset < filtered.length,
    page_token: nextOffset < filtered.length ? String(nextOffset) : undefined,
    items: pageItems,
  }
}

export async function getNextOfferMeta(): Promise<NextOfferMeta> {
  const snapshot = await loadNextOfferSnapshot()
  const targetSet = new Set<string>()
  const recruitTypeSet = new Set<string>()
  for (const item of snapshot.items) {
    if (item.target) targetSet.add(item.target)
    if (item.recruit_type) recruitTypeSet.add(item.recruit_type)
  }
  return {
    source: 'NextOffer 校招实习库',
    snapshotAt: snapshot.snapshotAt,
    total: snapshot.total,
    target27: snapshot.items.filter((item) => item.target === '27届').length,
    deliveryResolved: snapshot.deliveryResolved,
    filters: {
      target: [...targetSet].sort().reverse(),
      recruitType: [...recruitTypeSet],
      nature: [
        { key: 'central', label: '央国企' },
        { key: 'private', label: '民企' },
        { key: 'foreign', label: '外企/合资' },
        { key: 'institution', label: '事业单位/机构' },
      ],
    },
  }
}
