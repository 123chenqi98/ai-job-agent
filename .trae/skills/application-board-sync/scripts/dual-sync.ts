// 投递记录双写执行器（在生产 ECS /opt/ai-job-agent 下用 tsx 运行）
// 运行方式：
//   cat payload.json | NODE_OPTIONS=--experimental-sqlite node_modules/.bin/tsx tmp-dual-sync.ts
// stdin payload: { userId: string, items: BoardSyncInput[] }
// 对每条先写工作台 applications（createApplication），再写飞书看板（syncApplicationToBoard），
// 两处互不阻断；结果汇总为一行 DUAL_SYNC_RESULT= JSON。跑完由调用方删除本临时文件。
import { createApplication } from "./server/src/applications/store.js"
import { syncApplicationToBoard } from "./server/src/feishu/boardWriter.js"

let raw = ""
process.stdin.setEncoding("utf8")
for await (const chunk of process.stdin) raw += chunk

const { userId, items } = JSON.parse(raw) as {
  userId: string
  items: Array<{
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
  }>
}

const out: Array<Record<string, unknown>> = []
for (const it of items) {
  const row: Record<string, unknown> = { company: it.company }

  try {
    const app = await createApplication({
      userId,
      company: it.company,
      job_title: it.job_title,
      job_url: it.job_url,
      status: "applied",
      note: it.note ?? "",
    })
    row.workbench = { id: app.id, status: app.status }
  } catch (e) {
    row.workbench = { error: String((e as Error)?.message || e) }
  }

  try {
    const board = await syncApplicationToBoard({
      company: it.company,
      job_title: it.job_title,
      job_url: it.job_url,
      city: it.city,
      industry: it.industry,
      recruit_type: it.recruit_type,
      company_nature: it.company_nature,
      target: it.target,
      degree: it.degree,
    })
    row.board = board
  } catch (e) {
    row.board = { error: String((e as Error)?.message || e) }
  }

  out.push(row)
}

console.log("DUAL_SYNC_RESULT=" + JSON.stringify(out))
