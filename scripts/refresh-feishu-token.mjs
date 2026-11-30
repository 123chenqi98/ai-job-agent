#!/usr/bin/env node
/**
 * 飞书 tenant_access_token 手动刷新脚本（在本机 / 住宅网络运行）
 *
 * 背景：
 *   生产 ECS 出口是云数据中心 IP，被飞书 WAF 拦截 token 接口（403 空体），
 *   但住宅网络取 token 正常、ECS 持有效 token 直连业务接口也正常。
 *   因此在本机取到新 token 后，经 SSH 原子写入 ECS 的 token 文件，
 *   服务端 getTenantAccessToken() 会优先读取该文件（见 server/src/feishu/token.ts）。
 *
 * 用法：
 *   node scripts/refresh-feishu-token.mjs            # 本机取 token 并推送到 ECS
 *   node scripts/refresh-feishu-token.mjs --dry-run  # 只在本机取 token，不推送
 *
 * 凭证来源（优先级）：
 *   1. 环境变量 FEISHU_APP_ID / FEISHU_APP_SECRET
 *   2. 本地 server/.env（已被 .gitignore 忽略，不会入库）
 *
 * 推送目标（可用环境变量覆盖）：
 *   FEISHU_REFRESH_SSH        默认 root@8.133.193.224
 *   FEISHU_TOKEN_REMOTE_PATH  默认 /opt/ai-job-agent/server/data/feishu-token.json
 */
import { readFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, '..')

const DRY_RUN = process.argv.includes('--dry-run')
const SSH_TARGET = process.env.FEISHU_REFRESH_SSH || 'root@8.133.193.224'
const REMOTE_PATH =
  process.env.FEISHU_TOKEN_REMOTE_PATH || '/opt/ai-job-agent/server/data/feishu-token.json'

function loadCredentials() {
  if (process.env.FEISHU_APP_ID && process.env.FEISHU_APP_SECRET) {
    return {
      appId: process.env.FEISHU_APP_ID,
      appSecret: process.env.FEISHU_APP_SECRET,
      baseUrl: process.env.FEISHU_BASE_URL || 'open.larkoffice.com',
    }
  }

  const envPath = path.join(root, 'server', '.env')
  const map = {}
  for (const line of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/)
    if (m) map[m[1]] = m[2].replace(/^['"]|['"]$/g, '')
  }
  if (!map.FEISHU_APP_ID || !map.FEISHU_APP_SECRET) {
    throw new Error('未找到 FEISHU_APP_ID / FEISHU_APP_SECRET，请检查 server/.env 或用环境变量传入')
  }
  return {
    appId: map.FEISHU_APP_ID,
    appSecret: map.FEISHU_APP_SECRET,
    baseUrl: map.FEISHU_BASE_URL || 'open.larkoffice.com',
  }
}

async function fetchToken({ appId, appSecret, baseUrl }) {
  const url = `https://${baseUrl}/open-apis/auth/v3/tenant_access_token/internal`
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
  })
  const text = await res.text()
  if (!res.ok || !text) {
    throw new Error(`取 token 失败：HTTP ${res.status} 空响应，当前网络可能也被风控，请换网络后重试`)
  }
  let json
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error(`token 响应解析失败：${text.slice(0, 120)}`)
  }
  if (json.code !== 0 || !json.tenant_access_token) {
    throw new Error(`飞书返回错误：code=${json.code} msg=${json.msg}`)
  }
  return json
}

function pushOverSsh(payload) {
  return new Promise((resolve, reject) => {
    const remoteDir = path.posix.dirname(REMOTE_PATH)
    // 原子写：先写 .tmp 再 mv，避免服务端读到写了一半的文件
    const remoteCmd = `mkdir -p '${remoteDir}' && cat > '${REMOTE_PATH}.tmp' && mv '${REMOTE_PATH}.tmp' '${REMOTE_PATH}'`
    const child = spawn('ssh', [SSH_TARGET, remoteCmd], { stdio: ['pipe', 'inherit', 'inherit'] })
    child.on('error', reject)
    child.on('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`ssh 推送失败，退出码 ${code}`)),
    )
    child.stdin.end(JSON.stringify(payload))
  })
}

const cred = loadCredentials()
console.log(`[1/2] 本机网络向 ${cred.baseUrl} 申请 token（app_id=${cred.appId}）...`)
const data = await fetchToken(cred)
const payload = {
  tenant_access_token: data.tenant_access_token,
  expire_at: Date.now() + data.expire * 1000,
  expire_in_seconds: data.expire,
  updated_at: new Date().toISOString(),
  source: 'manual-refresh',
}
console.log(`      成功，有效期 ${data.expire}s（约 ${Math.round(data.expire / 60)} 分钟）`)

if (DRY_RUN) {
  console.log(`[dry-run] 未推送（token 长度 ${data.tenant_access_token.length}）`)
  process.exit(0)
}

console.log(`[2/2] 经 SSH 写入 ${SSH_TARGET}:${REMOTE_PATH} ...`)
await pushOverSsh(payload)
console.log('完成：服务端下次取 token 时将读取该文件。请在约 2 小时有效期内完成看板同步。')
