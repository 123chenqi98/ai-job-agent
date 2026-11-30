import type {
  UserApplication,
  UserApplicationStats,
  UserApplicationStatus,
} from '@/types'
import type { BoardSyncPayload, BoardSyncResult } from '@/types/feishu'

// 用户私有投递记录 API：按 user_id 隔离，仅登录用户可访问自己的数据

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await fetch(path, init)
  } catch {
    throw new Error('网络请求失败，请检查服务是否启动。')
  }
  const json = (await res.json().catch(() => null)) as
    | ({ error?: string; msg?: string } & Partial<T>)
    | null
  if (!res.ok || !json || json.error) {
    const detail = json?.msg ? `：${json.msg}` : ''
    const err = new Error(`请求失败（HTTP ${res.status}）${detail}`) as Error & {
      status?: number
    }
    err.status = res.status
    throw err
  }
  return json as T
}

export function listApplications(): Promise<{ items: UserApplication[] }> {
  return requestJson<{ items: UserApplication[] }>('/api/applications')
}

export function getApplicationStats(): Promise<UserApplicationStats> {
  return requestJson<UserApplicationStats>('/api/applications/stats')
}

export function createApplication(input: {
  company: string
  job_title: string
  job_url?: string
  status?: UserApplicationStatus
  note?: string
}): Promise<UserApplication> {
  return requestJson<UserApplication>('/api/applications', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
}

export function updateApplication(
  id: string,
  input: {
    company?: string
    job_title?: string
    job_url?: string
    status?: UserApplicationStatus
    note?: string
  },
): Promise<UserApplication> {
  return requestJson<UserApplication>(`/api/applications/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
}

export function deleteApplication(id: string): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>(`/api/applications/${id}`, {
    method: 'DELETE',
  })
}

// 站长专用：把投递记录按看板表格式同步写入飞书「实习面经看板」
// 失败时抛出带 status 的错误（403 = 飞书未授予编辑权限），由调用方提示且不影响本地记录
export function syncToBoard(payload: BoardSyncPayload): Promise<BoardSyncResult> {
  return requestJson<BoardSyncResult>('/api/board/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}
