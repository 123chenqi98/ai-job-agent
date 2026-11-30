import { readFile } from 'node:fs/promises'
import { config } from '../config.js'

// tenant_access_token 在有效期内复用，过期前 2 分钟主动刷新
let cache: { token: string; expireAt: number } = { token: '', expireAt: 0 }

export async function getTenantAccessToken(): Promise<string> {
  if (cache.token && cache.expireAt - Date.now() > 120_000) {
    return cache.token
  }

  // 优先读取本机脚本推送的外部 token 文件（生产云 IP 取 token 被风控时的主路径）
  const external = await readExternalToken()
  if (external) {
    cache = external
    return cache.token
  }

  // 配置了中继（生产云 IP 被风控时）→ 经 Cloudflare Worker 代取；否则直连飞书
  const data = config.feishuRelay.url
    ? await requestTokenViaRelay()
    : await requestTokenDirect()

  if (data.code !== 0 || !data.tenant_access_token) {
    throw new Error(`获取 tenant_access_token 失败：code=${data.code} msg=${data.msg}`)
  }

  cache = {
    token: data.tenant_access_token as string,
    expireAt: Date.now() + (data.expire as number) * 1000,
  }
  return cache.token
}

// 直连飞书 token 接口（本地/未被风控的网络）
async function requestTokenDirect(): Promise<{ code?: number; msg?: string; tenant_access_token?: string; expire?: number }> {
  const res = await fetch(`${config.feishu.baseUrl}/open-apis/auth/v3/tenant_access_token/internal`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ app_id: config.feishu.appId, app_secret: config.feishu.appSecret }),
  })
  return res.json()
}

// 经 token 中继代取：请求体不含飞书凭证，仅用 RELAY_SECRET 鉴权
async function requestTokenViaRelay(): Promise<{ code?: number; msg?: string; tenant_access_token?: string; expire?: number }> {
  if (!config.feishuRelay.secret) {
    throw new Error('已配置 FEISHU_TOKEN_RELAY_URL 但缺少 FEISHU_RELAY_SECRET')
  }
  const res = await fetch(config.feishuRelay.url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.feishuRelay.secret}`,
      'Content-Type': 'application/json; charset=utf-8',
    },
  })
  // 中继或飞书返回非 2xx / 空响应体时给出明确错误，避免 res.json() 抛出模糊的 end of input
  const text = await res.text()
  if (!text) {
    throw new Error(`token 中继返回空响应：HTTP ${res.status}`)
  }
  let json: { code?: number; msg?: string; tenant_access_token?: string; expire?: number; error?: string }
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error(`token 中继响应解析失败：HTTP ${res.status} body=${text.slice(0, 200)}`)
  }
  if (!res.ok || json.error) {
    throw new Error(`token 中继请求被拒：HTTP ${res.status} ${json.error || ''} ${json.msg || ''}`.trim())
  }
  return json
}

// 读取本机脚本推送的外部 token 文件；缺失/损坏/过期均返回 null，由调用方静默回退
async function readExternalToken(): Promise<{ token: string; expireAt: number } | null> {
  const file = config.feishuTokenFile
  if (!file) return null
  try {
    const json = JSON.parse(await readFile(file, 'utf8')) as {
      tenant_access_token?: string
      expire_at?: number
    }
    const token = String(json.tenant_access_token || '')
    const expireAt = Number(json.expire_at || 0)
    // 预留 5 分钟安全窗口，规避时钟漂移与临界过期
    if (token && expireAt - Date.now() > 300_000) {
      return { token, expireAt }
    }
  } catch {
    // 文件不存在或格式错误：忽略，回退到中继/直连
  }
  return null
}
