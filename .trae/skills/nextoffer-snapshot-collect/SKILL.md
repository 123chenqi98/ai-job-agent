---
name: nextoffer-snapshot-collect
description: 用本机已登录浏览器分页采集 NextOffer 岗位库，IndexedDB 断点续传、自适应限流退避，publicId 去重落盘并热更新生产快照。当用户要求采集或更新 NextOffer 岗位、全量补齐、限流后续采、刷新岗位池快照时使用。不用于飞书岗位表，也不用于解析真实投递链接。
---

# NextOffer 岗位快照采集与生产热更新

把 `https://www.nextoffer.net/jobs` 的列表数据，通过本机已登录 Chrome 的同源 `fetch` 采集为本地快照，去重后落到项目 raw 目录，并 scp 热更新生产。全程不经对话传递数据、不落任何凭证；生产服务器不接触 NextOffer 鉴权。

## 红线

- 只用浏览器已登录态（Cookie 自动携带），不读取、不记录、不落盘任何 Cookie 或账号凭证。
- 429 是站点配额，不可硬闯；惩罚期内禁止提前探测（探测请求会重置倒计时）。
- 原始数据目录已 gitignore，数据不进代码库；本技能只改数据，不改代码，无需重新构建或重启 PM2。
- 单页 `browser_evaluate` 预算压在 22–25 秒（桥接硬超时 30 秒），长等待一律放 Shell `sleep`，不放进页面调用。

## 环境事实（直接使用）

- 列表端点：同源 `GET /api/jobs?page=N&pageSize=50&scope=all`，`credentials:'include'` 自动带 Cookie。
- `pageSize` 服务端硬限制，只允许 10/20/30/40/50；传 100/200 返回 400 `BAD_REQUEST`，不要尝试用大页减少请求。
- 429 响应体：`{"error":"...请 X 后重试","code":"RATE_LIMITED","remainSeconds":N}`，`remainSeconds` 是唯一可靠倒计时。
- 持久化在浏览器 IndexedDB：库 `nx-collect`，object store `pages`，keyPath `page`；数字键存 `{page, items}`，另存 `{page:'meta', snapshotAt}`。刷新、关标签、重启浏览器都不丢，只要不清该网站站点数据。
- 原始 item 主键 `publicId`；快照按收录时间倒序，跨页可能重复，落盘按 publicId 去重。
- 本地 raw 目录：`server/data/nextoffer/raw/`（gitignore）；store `server/src/nextoffer/store.ts` 按文件 mtime 缓存，替换文件后本地与生产均自动重载，无需重启。
- 生产 ECS `root@8.133.193.224`，远程目录 `/opt/ai-job-agent/server/data/nextoffer/raw/`，无 rsync 用 scp。
- 本地后端 8787；线上验证域名 `https://ai-job.chenqi2005.xin`。
- 去重落盘固化脚本：本技能 `scripts/dedup-snapshot.mjs`，直接调用，不要在 /tmp 重写。

## 步骤

### 1. 建标签并核对断点

1. `browser_tabs new` 后标签常停 about:blank，必须再 `browser_navigate` 到 `/jobs`，等待约 7 秒。
2. 求值读取 IDB，确认已有页数、末页、连续性，确定起始页 `lastPage + 1`：

```js
(async () => {
  const db = await new Promise((res, rej) => {
    const o = indexedDB.open('nx-collect');
    o.onsuccess = () => res(o.result); o.onerror = () => rej(o.error);
  });
  const keys = await new Promise((res, rej) => {
    const q = db.transaction('pages').objectStore('pages').getAllKeys();
    q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error);
  });
  const nums = keys.filter((k) => typeof k === 'number').sort((a, b) => a - b);
  return { pages: nums.length, last: nums[nums.length - 1], contiguous: nums.every((v, i) => v === i + 1) };
})()
```

### 2. 分批采集（逐页落 IDB，触限即停）

每批 4 页、页间 sleep 2400ms；每页请求带 12 秒 AbortController，成功即写 IDB，遇 429 读 remainSeconds 后整批返回，绝不继续打：

```js
(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const db = await new Promise((res, rej) => {
    const o = indexedDB.open('nx-collect');
    o.onsuccess = () => res(o.result); o.onerror = () => rej(o.error);
  });
  const putPage = (rec) => new Promise((res, rej) => {
    const tx = db.transaction('pages', 'readwrite');
    tx.objectStore('pages').put(rec);
    tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error);
  });
  const start = START_PAGE, end = END_PAGE, done = [];
  for (let page = start; page <= end; page++) {
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 12000);
    try {
      const res = await fetch(`/api/jobs?page=${page}&pageSize=50&scope=all`,
        { credentials: 'include', signal: ctrl.signal });
      clearTimeout(to);
      if (res.status === 429) {
        const b = await res.json();
        return { stoppedAt: page, rateLimited: true, remainSeconds: b.remainSeconds, done };
      }
      const data = await res.json();
      if (!Array.isArray(data.items))
        return { stoppedAt: page, badShape: true, sample: JSON.stringify(data).slice(0, 120), done };
      await putPage({ page, items: data.items });
      done.push({ page, n: data.items.length });
    } catch (e) { clearTimeout(to); return { stoppedAt: page, thrown: String(e), done }; }
    if (page < end) await sleep(2400);
  }
  return { finished: true, done };
})()
```

### 3. 限流退避纪律（实测规律）

- 节奏随累计请求升级：短窗期每窗放通 1–4 页、惩罚十几秒；累计增多后升级为 5–27 分钟，极端情况下触发约 20 小时日级硬封。
- 触限后用 Shell 后台等待 `remainSeconds + 5~10 秒缓冲`，期间不发任何页面请求；等待结束的通知到达后再发下一次采集请求。
- 长等待必须后台 `sleep`（`run_in_background`），用 `ps -p <PID> -o etime=` 查耗时，不要用 pgrep（会误匹配历史进程）。
- 窗口重置后配额可能恢复，可一次连采多页；再次触限就回到等待循环。日级硬封只能等满，无旁路。

### 4. 浏览器桥接故障恢复（高频，按序处理）

- 标签被回收：`browser_tabs list` 为空或求值报 `No active tab` → `new` → `activate index:0` → `navigate`，IDB 完好。
- 归属丢失报 `Tab does not belong to this browser owner`：`tabs list` 后 `activate index:0` 再导航；仍失败就关掉旧标签重开。
- 运行时卡死：同步求值正常但任何 async（含 setTimeout Promise）都 30 秒超时 → 该标签已坏，`close` 后用「new + activate + navigate」开干净标签，不要在坏标签上重试。
- 整个桥接挂死（连 `browser_navigate` 都超时、仅 tabs list 有响应）：AI 无法自愈，请用户重连 TRAE Chrome 扩展或重启浏览器，恢复后从 IDB 断点续采，已采页不重跑。

### 5. 导出快照（绕开同源多下载保护）

程序化 `a.click()` / `window.open` 对 4MB 以上文件会被 Chromium 拦截；可靠路径：

1. 先 `browser_navigate` 重新导航一次 `/jobs`，重置每会话下载计数（IDB 不受影响）。
2. 页面加载后从 IDB 重新组装 payload，注入可见下载按钮：

```js
(async () => {
  const db = await new Promise((res, rej) => {
    const o = indexedDB.open('nx-collect');
    o.onsuccess = () => res(o.result); o.onerror = () => rej(o.error);
  });
  const all = await new Promise((res, rej) => {
    const q = db.transaction('pages').objectStore('pages').getAll();
    q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error);
  });
  const recs = all.filter((r) => typeof r.page === 'number').sort((a, b) => a.page - b.page);
  const meta = all.find((r) => r.page === 'meta');
  const items = recs.flatMap((r) => r.items);
  const payload = { snapshotAt: meta ? meta.snapshotAt : new Date().toISOString(), totalPages: recs.length, items };
  const url = URL.createObjectURL(new Blob([JSON.stringify(payload)], { type: 'application/json' }));
  document.getElementById('nx-export-btn')?.remove();
  const a = document.createElement('a');
  a.id = 'nx-export-btn'; a.href = url; a.download = 'nextoffer-snapshot-' + recs.length + '.json';
  a.textContent = '下载NX快照';
  a.style.cssText = 'position:fixed;top:12px;right:12px;z-index:999999;padding:14px 22px;background:#e63946;color:#fff;border-radius:8px;';
  document.body.appendChild(a);
  return { pages: recs.length, items: items.length };
})()
```

3. `browser_snapshot` 取按钮 ref，用 `browser_click { ref }` 真实点击（不要用 selector 调 click，工具要求 ref）。
4. Shell `ls -la ~/Desktop/nextoffer-snapshot-*.json` 确认落盘；浏览器下载目录是 `~/Desktop`。

### 6. 去重落盘与本地验证

```bash
node .trae/skills/nextoffer-snapshot-collect/scripts/dedup-snapshot.mjs \
  ~/Desktop/nextoffer-snapshot-<页数>.json server/data/nextoffer/raw
```

脚本会输出 rawCount、uniqueTotal、duplicateRemoved、届别/企业性质分布；确认 uniqueTotal 与 IDB 去重数一致、字段缺失为 0。然后验证本地后端（mtime 自动重载）：

- `curl -s localhost:8787/api/jobs/nextoffer/meta`：total、target27、snapshotAt 为新值
- 筛选：`?target=27届&city=北京`（URL 编码）返回正常
- 深分页/尾页：用接近 total 的 `page_token`，确认末页 `has_more=false` 且不越界
- 飞书源回归：`curl -s 'localhost:8787/api/jobs?pageSize=1'` 总数不变

### 7. 生产热更新与端到端核验

```bash
scp server/data/nextoffer/raw/page_001.json \
  root@8.133.193.224:/opt/ai-job-agent/server/data/nextoffer/raw/page_001.json
```

远程目录不存在先 `mkdir -p`。推送后线上同样按 mtime 自动加载，逐项核验：

- `https://ai-job.chenqi2005.xin/api/jobs/nextoffer/meta` 的 total/target27/snapshotAt
- 线上尾页 `has_more=false`
- `/api/health` 返回 `{"ok":true}`
- 飞书岗位接口总数无回归

### 8. 收尾

- 删除桌面快照 JSON（含公开岗位数据，无凭证，但仍不留底稿）；废纸篓可由用户清空。
- 确认 `git status` 无代码改动、raw 文件被 `git check-ignore` 命中；本流程不产生提交。
- 告知用户强刷 `Cmd+Shift+R` 后在岗位池切到 NextOffer 查看新条数。

## 挂账项（不在本技能范围）

真实投递链接需带登录态逐条解析，当前 mapper 把 `apply_url` 恒置 null；该需求单独立项，不要在采集流程里顺带做。
