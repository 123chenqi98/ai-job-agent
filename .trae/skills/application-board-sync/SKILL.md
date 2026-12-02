---
name: application-board-sync
description: 把已实际投递的公司同步写入工作台 applications 表与飞书实习面经看板，并做双端只读核验。当用户说同步投递、更新投递记录、把这几家写入看板或工作台、投递完了帮我记录时使用。不用于仅推荐岗位、或未实际投递就预记状态。
---

# 投递记录双写同步（工作台 + 飞书看板）

用户确认「已实际投递」若干公司后，把它们一次性写入两处并各自核验：

1. 工作台私有表 `applications`（`accounts.db`，按 `user_id` 物理隔离），状态 `applied`
2. 飞书「实习面经看板」多维表格，状态固定「已投递/待筛选」

两套数据相互独立，必须都写、都核验。只做投递跟踪记录，不代用户网申。

## 环境事实（直接使用）

- 生产 ECS `8.133.193.224`，目录 `/opt/ai-job-agent`，Node 24，跑 tsx 必须带 `NODE_OPTIONS=--experimental-sqlite`
- 站长 user_id 动态获取，不要硬编码：
  `ssh root@8.133.193.224 'grep -E "^OWNER_USER_ID=" /opt/ai-job-agent/server/.env | cut -d= -f2-'`
- 本地后端 `127.0.0.1:8787` 提供岗位池 `/api/jobs?q=`（飞书网申总表，含真实链接）；前端 5180
- 飞书 token 约 2 小时有效，存在 ECS `server/data/feishu-token.json`；看板 base-token `Jozab13a6aYJFesPha6csyIfnIf`、table-id `tbl2Mi3xbjeMHRtI`
- 双写函数：`createApplication`（`server/src/applications/store.js`）、`syncApplicationToBoard`（`server/src/feishu/boardWriter.js`）。HTTP 接口有登录+站长双重鉴权，curl 调不通，故在 ECS 用临时 tsx 直接 import 调用
- 固化执行器：本技能 `scripts/dual-sync.ts`，从 stdin 读 `{userId, items}`，对每条先写工作台再写看板、互不阻断，输出一行 `DUAL_SYNC_RESULT=` JSON

## 步骤

### 1. 前置检查

- 本地后端健康：`curl -s -m 20 127.0.0.1:8787/api/health`。连接拒绝则后台启动 `NODE_OPTIONS=--experimental-sqlite npm run server`，等待返回 `{"ok":true}` 再继续。
- 检查 ECS token 剩余分钟（负数即过期）：
  `ssh root@8.133.193.224 'cd /opt/ai-job-agent && node -e "const f=require(\"./server/data/feishu-token.json\");console.log(Math.round((f.expire_at-Date.now())/60000))"'`
  - 过期或临近（小于约 10 分钟）时，先在本机项目目录跑 `npm run feishu:token`（住宅网络取 token 后 SSH 推送），再继续。token 有效期内尽快完成写入。

### 2. 取岗位池真实记录（禁止杜撰链接）

- 用本地 python 调 `/api/jobs?q=<公司名/关键词>` 拉全量分页（带 4 次重试，后端可能重启断连），按公司名匹配出每条的 `company / job_title / apply_url / city / industry / recruit_type / company_nature / target / degree`。
- 同名甄别（关键，避免选错主体）：
  - 「唯品会」总部岗 vs「唯品会物流中心」仓储岗；「明阳集团」数据岗 vs「明阳电气」；「Wind」秋招岗 vs「Wind万得」日常实习条目。以用户实际投递的校招分析岗为准，排除实习条目与异名子公司。
- `apply_url` 只允许用岗位池返回的真实值。NextOffer 来源 `apply_url` 为空，绝不编造，改为留空并在备注说明「库内投递/平台检索公司名」。
- 岗位名用精简对口名（如「数据分析师」「AI数据决策工程师」），与工作台既有记录风格一致；不要照搬多岗位拼盘长串。
- 写入前可先只读查工作台，确认这些公司不存在，避免重复。

### 3. 组装 payload 并上传执行器

payload 形如：

```json
{
  "userId": "<第1步取到的 OWNER_USER_ID>",
  "items": [
    {"company":"唯品会","job_title":"数据分析师","job_url":"https://...","city":"广州、上海","industry":"IT/互联网/游戏","recruit_type":"秋招","company_nature":"民企","target":"27届","degree":"本科起"}
  ]
}
```

上传固化执行器并通过 stdin 喂数据，跑完立即删除远端临时脚本：

```bash
scp -o ConnectTimeout=15 .trae/skills/application-board-sync/scripts/dual-sync.ts \
  root@8.133.193.224:/opt/ai-job-agent/tmp-dual-sync.ts
cat /tmp/dual_payload.json | ssh root@8.133.193.224 'cd /opt/ai-job-agent && NODE_OPTIONS=--experimental-sqlite node_modules/.bin/tsx tmp-dual-sync.ts; rm -f tmp-dual-sync.ts'
```

- 每条返回 `workbench.id` 与 `board.record_id`；`board.status` 为 `created` 或 `duplicate`（同公司+同岗位查重命中不新建）。
- `skipped_fields` 里出现工作地点/行业/招聘类型/企业性质属正常——看板表无对应多选选项，函数只写表内已有选项、不制造脏数据，不是故障。

### 4. 双端只读核验（必须，不能只看写入返回）

- 工作台：ssh 进 ECS 以 `readOnly` 打开 `server/data/accounts.db`，按 user_id 查 `applications`，核对总数与新增公司/岗位/状态。
- 飞书：用 lark-cli 按第 3 步返回的 record_id 逐条直查：
  `lark-cli base +record-get --base-token Jozab13a6aYJFesPha6csyIfnIf --table-id tbl2Mi3xbjeMHRtI --record-id <id>... --field-id 公司名称 --field-id 投递岗位 --field-id 状态 --field-id 投递时间 --format ndjson --as user`
  - 核对公司名、岗位、状态「已投递/待筛选」、投递日期均正确。

### 5. 清理与汇报

- 删除本地 `/tmp/dual_payload.json`、lark 输出临时文件；确认 ECS 上 `tmp-dual-sync.ts` 已删。
- 用中文汇报：每条公司的工作台 id、看板 record_id、状态；工作台投递总数变化；提示用户强刷（Cmd+Shift+R）查看，飞书新记录在「已投递/待筛选」分组底部、可按公司名搜索。

## 边界与易错点

- 仅在用户明确「已投递」后写入，状态据实；未投递的推荐岗位绝不预记成 applied。
- 真实密钥、密码、恢复码绝不写入技能、日志或 payload；owner 只用 user_id，不碰凭证字段。
- 终端手写完整飞书/招聘 URL 易被环境改写成占位符导致 curl 失败，命令内一律用变量或从接口取值，不手敲长 URL。
- 看板多选字段跳过是安全行为；若核心字段（公司名/岗位/状态/时间）缺失才算失败，需排查重跑。
- 临时 tsx 脚本含业务调用、用完必删，不得遗留在 ECS 或入库 Git；本技能脚本本身可入库（无密钥）。
