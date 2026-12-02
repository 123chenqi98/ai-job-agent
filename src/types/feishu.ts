// 飞书只读接口返回的领域模型，字段与 server/src/boards/mapper.ts 保持一致

export type FeishuBoardColumn =
  | 'todo'
  | 'ready'
  | 'applied'
  | 'written_test'
  | 'interview'
  | 'closed'

export interface FeishuApplicationItem {
  record_id: string
  company: string
  job_title: string
  raw_status: string
  column: FeishuBoardColumn
  result: 'offer' | 'rejected' | null
  applied_at: string | null
  interview_at: string | null
  offer_at: string | null
  channel: string | null
  city: string | null
  industry: string | null
  recruit_type: string | null
  jd: string | null
  interview_question: string | null
  review: string | null
  note: string | null
}

export interface FeishuBoardResponse {
  source: string
  table: string | null
  generated_at: string
  total: number
  items: FeishuApplicationItem[]
}

// 岗位池（27届网申总表）
// 数据来源：feishu=飞书网申总表（默认），nextoffer=NextOffer 校招实习库本地快照
export type JobSource = 'feishu' | 'nextoffer'

export interface FeishuJobItem {
  record_id: string
  source?: JobSource
  company: string
  job_title: string
  city: string | null
  industry: string | null
  recruit_type: string | null
  company_nature: string | null
  target: string | null
  degree: string | null
  updated_at: string | null
  deadline: string | null
  apply_url: string | null
  announcement_url: string | null
  note: string | null
}

export interface FeishuJobQuery {
  keyword?: string
  target?: string
  degree?: string
  city?: string
  nature?: string
  recruitType?: string
  bigTech?: boolean
  deadlineWithin?: number
  updatedWithin?: number
  pageToken?: string
}

export interface NatureFilterOption {
  key: string
  label: string
}

export interface BigTechFilterMeta {
  label: string
  note: string
}

export interface FeishuJobsResponse {
  source: string
  total: number
  has_more: boolean
  page_token?: string
  items: FeishuJobItem[]
}

export interface FeishuJobsMeta {
  source: string
  filters: {
    target: string[]
    degree: string[]
    nature: NatureFilterOption[]
    recruitType: string[]
    bigTech: BigTechFilterMeta
    deadline: number[]
    updated: number[]
  }
  totals: { all: number; target27: number; bachelor: number }
}

// ---- NextOffer 校招实习库（本地快照，响应信封与飞书岗位接口一致）----

export interface NextOfferJobQuery {
  keyword?: string
  target?: string
  city?: string
  nature?: string
  recruitType?: string
  bigTech?: boolean
  pageToken?: string
}

export interface NextOfferJobsMeta {
  source: string
  snapshotAt: string | null
  total: number
  target27: number
  deliveryResolved: number
  filters: {
    target: string[]
    recruitType: string[]
    nature: NatureFilterOption[]
  }
}

// ---- 投递记录同步到飞书看板（仅站长） ----

export interface BoardSyncPayload {
  company: string
  job_title: string
  job_url?: string
  note?: string
  city?: string | null
  industry?: string | null
  recruit_type?: string | null
  company_nature?: string | null
  target?: string | null
  degree?: string | null
}

export interface BoardSyncResult {
  status: 'created' | 'duplicate'
  record_id: string
  /** 看板表无对应选项而被跳过的多选字段名 */
  skipped_fields: string[]
}
