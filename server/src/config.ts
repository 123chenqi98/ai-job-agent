import dotenv from 'dotenv'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// 配置固定从 server/.env 读取，与前端工程隔离
const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../')
dotenv.config({ path: path.join(serverDir, '.env') })

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`缺少环境变量 ${name}，请参照 server/.env.example 配置 server/.env`)
  return value
}

function normalizeBaseUrl(raw: string): string {
  const withProtocol = /^https?:\/\//.test(raw) ? raw : `https://${raw}`
  return withProtocol.replace(/\/+$/, '')
}

export const config = {
  feishu: {
    appId: required('FEISHU_APP_ID'),
    appSecret: required('FEISHU_APP_SECRET'),
    baseUrl: normalizeBaseUrl(process.env.FEISHU_BASE_URL || 'open.feishu.cn'),
    wikiNode: required('FEISHU_WIKI_NODE'),
    boardTableId: required('FEISHU_BOARD_TABLE_ID'),
    jobsTableId: process.env.FEISHU_JOBS_TABLE_ID || '',
  },
  // 本地简历 PDF：默认 server/data/resume.pdf，可用 RESUME_PDF_PATH 覆盖
  resume: {
    pdfPath: process.env.RESUME_PDF_PATH
      ? path.resolve(process.env.RESUME_PDF_PATH)
      : path.join(serverDir, 'data', 'resume.pdf'),
  },
  // 火山方舟豆包：可选配置，缺失时 AI 相关接口返回 503，不影响其他功能
  ark: {
    apiKey: process.env.ARK_API_KEY || '',
    model: process.env.ARK_MODEL || '',
    baseUrl: normalizeBaseUrl(process.env.ARK_BASE_URL || 'ark.cn-beijing.volces.com'),
  },
  // 飞书 token 中继（可选）：生产云 IP 直连飞书 token 接口被风控时，
  // 配置 FEISHU_TOKEN_RELAY_URL 改为经 Cloudflare Worker 代取 token；留空则直连（本地开发）。
  // RELAY_SECRET 为中继接口的 Bearer 校验密钥，需与 Worker 端一致。
  feishuRelay: {
    url: process.env.FEISHU_TOKEN_RELAY_URL ? normalizeBaseUrl(process.env.FEISHU_TOKEN_RELAY_URL) : '',
    secret: process.env.FEISHU_RELAY_SECRET || '',
  },
  // 外部刷新的 token 文件（可选）：云 IP 取 token 被风控时，由本机脚本
  // scripts/refresh-feishu-token.mjs 在住宅网络取到 token 后推送到该文件，
  // getTenantAccessToken() 优先读取；文件缺失或过期则静默回退到中继/直连。
  feishuTokenFile: process.env.FEISHU_TOKEN_FILE || path.join(serverDir, 'data', 'feishu-token.json'),
  // 账号会话：AUTH_SECRET 用于对登录 Cookie（aj_session）做 HMAC 签名
  // OWNER_USER_ID 指定站长账号：仅该 uid 可访问 /api/admin/*（留空则管理接口全部关闭）
  auth: {
    secret: process.env.AUTH_SECRET || '',
    ownerUserId: process.env.OWNER_USER_ID || '',
  },
  port: Number(process.env.PORT || 8787),
}
