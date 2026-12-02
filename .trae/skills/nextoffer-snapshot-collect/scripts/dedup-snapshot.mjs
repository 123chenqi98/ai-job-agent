// NextOffer 浏览器快照去重落盘脚本（固化版，勿临时重写）
// 用法：node dedup-snapshot.mjs <浏览器导出的 snapshot.json> <项目 raw 目录>
// 作用：按 publicId 去重 → 字段健全性与分布校验 → 清空旧 page_*.json → 写单文件 page_001.json
import { readFileSync, writeFileSync, readdirSync, unlinkSync } from 'node:fs'
import path from 'node:path'

const [downloadPath, rawDir] = process.argv.slice(2)
if (!downloadPath || !rawDir) {
  console.error('usage: node dedup-snapshot.mjs <download.json> <rawDir>')
  process.exit(1)
}

const payload = JSON.parse(readFileSync(downloadPath, 'utf8'))
const rawItems = payload.items
if (!Array.isArray(rawItems)) throw new Error('payload.items 不是数组')

// 1. 按 publicId 去重，保留首次出现（快照按收录时间倒序，首次即最新收录记录）
const seen = new Set()
const items = []
for (const it of rawItems) {
  if (seen.has(it.publicId)) continue
  seen.add(it.publicId)
  items.push(it)
}
const duplicateRemoved = rawItems.length - items.length

// 2. 关键字段健全性（有缺失直接失败，不静默落盘）
const missingCompany = items.filter((it) => !it.companyName).length
const missingDirection = items.filter((it) => !it.recruitmentDirection).length
if (missingCompany || missingDirection) {
  throw new Error(`字段缺失 company=${missingCompany} direction=${missingDirection}`)
}

// 3. 分布统计，便于人工核对
const targetCount = {}
const typeCount = {}
for (const it of items) {
  const m = it.recruitmentBatch?.match(/(\d{4})\s*届/)
  const t = m ? `${m[1].slice(2)}届` : '无届别'
  targetCount[t] = (targetCount[t] || 0) + 1
  typeCount[it.companyType || '空'] = (typeCount[it.companyType || '空'] || 0) + 1
}

// 4. 清空旧分页文件，写单文件快照（store 接受任意 page_*.json，单文件即可被读取）
for (const name of readdirSync(rawDir)) {
  if (/^page_\d+\.json$/.test(name)) unlinkSync(path.join(rawDir, name))
}
const outPath = path.join(rawDir, 'page_001.json')
writeFileSync(
  outPath,
  JSON.stringify({ snapshotAt: payload.snapshotAt, total: items.length, items }),
)

console.log(JSON.stringify({
  ok: true,
  outPath,
  rawCount: rawItems.length,
  uniqueTotal: items.length,
  duplicateRemoved,
  sourcePages: payload.totalPages,
  missingCompany,
  missingDirection,
  targetCount,
  typeCount,
  snapshotAt: payload.snapshotAt,
}, null, 2))
