import { getJson } from './feishuRepository'
import type {
  FeishuJobsResponse,
  NextOfferJobQuery,
  NextOfferJobsMeta,
} from '@/types/feishu'

// NextOffer 数据出口：读取本机采集、经本地服务托管的校招实习快照，
// 响应信封与 /api/jobs 完全一致，前端表格 / 分页 / 加入投递可直接复用。

export function getNextOfferJobs(
  query: NextOfferJobQuery,
  signal?: AbortSignal,
): Promise<FeishuJobsResponse> {
  const params = new URLSearchParams()
  if (query.keyword?.trim()) params.set('q', query.keyword.trim())
  if (query.target) params.set('target', query.target)
  if (query.city?.trim()) params.set('city', query.city.trim())
  if (query.nature) params.set('nature', query.nature)
  if (query.recruitType) params.set('recruit_type', query.recruitType)
  if (query.bigTech) params.set('big_tech', '1')
  if (query.pageToken) params.set('page_token', query.pageToken)
  const suffix = params.toString()
  return getJson<FeishuJobsResponse>(`/api/jobs/nextoffer${suffix ? `?${suffix}` : ''}`, signal)
}

export function getNextOfferJobsMeta(signal?: AbortSignal): Promise<NextOfferJobsMeta> {
  return getJson<NextOfferJobsMeta>('/api/jobs/nextoffer/meta', signal)
}
