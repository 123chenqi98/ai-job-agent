import { config } from '../config.js'
import {
  createRecord,
  listFields,
  resolveApp,
  searchRecords,
  type FieldMeta,
} from './bitable.js'
import { toText } from './fields.js'

// 投递记录 → 飞书「实习面经看板」多维表格写入
// 仅站长可触发；严格按看板表既有字段格式填写，多选值只写表中已存在的选项，避免制造脏选项

export interface BoardSyncInput {
  company: string
  job_title: string
  job_url?: string
  note?: string
  // 岗位池带入的元信息（可选，命中看板选项才写入）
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
  /** 因看板表无对应选项而被跳过的字段名，便于前端提示 */
  skipped_fields: string[]
}

const BOARD_FIELDS = {
  company: '公司名称',
  jobTitle: '投递岗位',
  status: '状态',
  appliedAt: '投递时间',
  note: '备注',
} as const

const APPLIED_STATUS_OPTION = '已投递/待筛选'

function buildMultiSelectMapping(input: BoardSyncInput) {
  return [
    { field: '工作地点', value: input.city },
    { field: '公司行业', value: input.industry },
    { field: '招聘类型', value: input.recruit_type },
    { field: '企业性质', value: input.company_nature },
    { field: '招聘对象', value: input.target },
    { field: '学历要求', value: input.degree },
  ]
}

// 与 fields.ts 的安全口径一致：仅允许 http/https，拦截 javascript:/data: 等
function safeHttpUrl(raw: string): string | null {
  const text = raw.trim()
  if (!text) return null
  try {
    const url = new URL(text, 'http://placeholder.invalid')
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.href
    return null
  } catch {
    return null
  }
}

function normalize(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, '')
}

// 取某字段的全部单选/多选选项名
function optionNames(meta: FieldMeta | undefined): Set<string> {
  return new Set((meta?.property?.options ?? []).map((o) => o.name))
}

// 查重：同公司 + 同岗位已存在则视为重复（公司在看板是超链接字段，取其文本比对）
async function findDuplicate(
  appToken: string,
  tableId: string,
  company: string,
  jobTitle: string,
): Promise<string | null> {
  const page = await searchRecords(appToken, tableId, {
    pageSize: 50,
    filter: {
      conjunction: 'and',
      conditions: [
        { field_name: BOARD_FIELDS.jobTitle, operator: 'is', value: [jobTitle] },
      ],
    },
  })
  const targetCompany = normalize(company)
  for (const record of page.items) {
    const existingCompany = normalize(toText(record.fields[BOARD_FIELDS.company]))
    if (existingCompany === targetCompany) return record.record_id
  }
  return null
}

export async function syncApplicationToBoard(input: BoardSyncInput): Promise<BoardSyncResult> {
  const company = input.company.trim()
  const jobTitle = input.job_title.trim()
  if (!company || !jobTitle) {
    throw new Error('公司名称与岗位名称不能为空。')
  }

  const resolved = await resolveApp()
  const tableId = config.feishu.boardTableId

  const duplicateId = await findDuplicate(resolved.appToken, tableId, company, jobTitle)
  if (duplicateId) {
    return { status: 'duplicate', record_id: duplicateId, skipped_fields: [] }
  }

  // 拉字段元信息，用于多选选项校验
  const fieldMetas = await listFields(resolved.appToken, tableId)
  const metaByName = new Map(fieldMetas.map((f) => [f.field_name, f]))

  const fields: Record<string, unknown> = {}

  // 公司名称：超链接字段（type=15），飞书要求对象形式；有安全链接时挂 link，否则只给文本
  const url = input.job_url ? safeHttpUrl(input.job_url) : null
  fields[BOARD_FIELDS.company] = url ? { text: company, link: url } : { text: company }
  fields[BOARD_FIELDS.jobTitle] = jobTitle
  fields[BOARD_FIELDS.status] = APPLIED_STATUS_OPTION
  fields[BOARD_FIELDS.appliedAt] = Date.now()
  if (input.note?.trim()) fields[BOARD_FIELDS.note] = input.note.trim().slice(0, 1000)

  // 多选字段：仅写入看板已存在的选项，未命中则记录跳过
  const skipped: string[] = []
  for (const { field, value } of buildMultiSelectMapping(input)) {
    if (!value) continue
    const options = optionNames(metaByName.get(field))
    if (options.has(value.trim())) {
      fields[field] = [value.trim()]
    } else {
      skipped.push(field)
    }
  }

  const record = await createRecord(resolved.appToken, tableId, fields)
  return { status: 'created', record_id: record.record_id, skipped_fields: skipped }
}
