import type { FeishuJobItem } from '../jobs/mapper.js'

// NextOffer（nextoffer.net）校招实习库 → 岗位池统一行模型。
// 该数据源无「学历 / 网申截止」字段，相关列统一置空；一行常含逗号分隔的多个招聘方向。

export type JobSource = 'feishu' | 'nextoffer'

export type SourcedJobItem = FeishuJobItem & { source: JobSource }

// 与飞书 record_id 物理隔离，避免两源主键冲突
export const NEXTOFFER_ID_PREFIX = 'nx::'

export interface NextOfferRawItem {
  publicId: string
  recordedAt: string | null
  companyName: string | null
  companyType: string | null
  industries: string[] | null
  recruitmentDirection: string | null
  recruitmentBatch: string | null
  cities: string[] | null
  deliveryType: string | null
  hasDelivery: boolean
  hasAnnouncement: boolean
  isFavorite: boolean
  isArchived: boolean
}

// ISO（UTC）→ 北京日历日 YYYY-MM-DD，与飞书侧 toDateText 口径一致，前端 updated_at 渲染可直接复用
function beijingDateText(iso: string | null | undefined): string | null {
  if (!iso) return null
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return null
  const d = new Date(ms + 8 * 3_600_000)
  const y = d.getUTCFullYear()
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

// 「秋招专场（2027届）」→ 27届；无届别信息返回 null
function parseTarget(batch: string | null | undefined): string | null {
  if (!batch) return null
  const matched = batch.match(/(\d{4})\s*届/)
  return matched ? `${matched[1].slice(2)}届` : null
}

// 归一到飞书表既有的招聘类型白名单措辞，保证前端「招聘类型」筛选项两源通用
function parseRecruitType(batch: string | null | undefined): string | null {
  if (!batch) return null
  if (batch.includes('日常实习')) return '日常实习'
  if (batch.includes('暑期实习')) return '暑期实习'
  if (batch.includes('秋招提前批')) return '秋招提前批'
  if (batch.includes('春招')) return '春招补招'
  if (batch.includes('秋招')) return '秋招'
  return null
}

export function mapNextOfferItem(raw: NextOfferRawItem): SourcedJobItem {
  return {
    source: 'nextoffer',
    record_id: `${NEXTOFFER_ID_PREFIX}${raw.publicId}`,
    company: raw.companyName ?? '',
    // 招聘方向本身即逗号分隔多岗位，与飞书「加入投递」的 splitJobTitles 天然兼容
    job_title: raw.recruitmentDirection ?? '',
    city: raw.cities?.length ? raw.cities.join('、') : null,
    industry: raw.industries?.length ? raw.industries.join('、') : null,
    recruit_type: parseRecruitType(raw.recruitmentBatch),
    company_nature: raw.companyType || null,
    target: parseTarget(raw.recruitmentBatch),
    // NextOffer 列表不提供学历与网申截止，显式置空，前端对应列渲染「—」
    degree: null,
    updated_at: beijingDateText(raw.recordedAt),
    deadline: null,
    // 真实投递链接需逐条带登录态 POST 解析，快照采集阶段不预取，置空后按钮置灰、走「加入投递」跟踪
    apply_url: null,
    announcement_url: null,
    note: raw.recruitmentBatch || null,
  }
}
