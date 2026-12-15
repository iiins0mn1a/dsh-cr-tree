# dsh-cr-tree

**[English](README.md) | 简体中文**

为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 会话打造的**可分支检查点树**。
每个检查点同时保存**工作区文件快照**与**会话上下文快照**，随时按需还原文件、上下文，或两者一起回退。

- **版本：** `1.7.0`
- **宿主：** DSH Web 与 Desktop
- **入口：** 右侧边栏面板、会话顶栏按钮、最新助手消息底部的 Redo，以及输入框旁的并行试错控件
- **依赖：** 系统 `git`（快照存放在私有影子仓库中，**绝不触碰你项目自己的 `.git`**）

---

## 为什么做这个插件

用 Coding Agent 写代码很少是一条直线。重构改到一半方向走偏了，五轮对话、十几个文件动完之后，你想退回刚才的状态换条思路——这时候单靠 Git 只解决了一半问题：

- `git checkout` 能把代码还原，但模型的上下文里还塞满刚才走歪的推理过程，很容易继续顺着错误假设往下偏；
- 只回退对话或新开会话，工作区里又残留着半成品改动；拿项目自己的仓库随手 commit 当存档点，又会把真正的 `.git` 历史弄脏；
- 更常见的是，失败的那条路并非毫无价值——你可能踩出了真实约束（比如某个接口不兼容、某个依赖跑不通），直接彻底清空上下文，模型下一轮大概率会再踩一次同一个坑。

`dsh-cr-tree` 把**工作区文件**和**会话上下文**绑在一起，用一棵可分支的检查点树来管理，底层走插件私有的影子 Git 仓库，**绝不碰你项目自己的 `.git`**：

- **文件与上下文同步回滚**：一步还原文件、上下文或两者；即便长对话已经触发过压缩（compaction），依然可以通过 fork 新分支无损回到压缩前的检查点。
- **扔掉噪音，留住教训**：`distilled` 模式在回退分支的同时，把放弃路径里踩出的经验浓缩成一条简短提示带回上下文，避免重蹈覆辙。
- **同一起点并行试错**：从同一个检查点拉出 2–4 路隔离工作区并行跑不同方案，由独立模型对比 diff 打分，选好后一键采纳。

---

## 安装

```bash
# Web（及 CLI profile）——从打包产物安装
npm pack            # 生成 dsh-cr-tree-<version>.tgz
dsh plugin --profile web add ./dsh-cr-tree-1.7.0.tgz

# 或直接从当前目录链接（开发用）
dsh plugin --profile web add .

# Desktop：通过插件页（Add plugin）或 Desktop 内置 CLI 安装；
# 独立 npm CLI 会拒绝保留的 `--profile desktop`。
```

安装后重启 DSH。本插件是一个 bundle，会注册 `/cr` 命令、右侧边栏标签页以及下表中的客户端插槽。

### 客户端插槽

| 插槽 | 用途 |
| --- | --- |
| `sidebar.right.pane.tab` | 检查点树面板 |
| `sidebar.right.pane.tab.title` | 实时本地化的标签标题 |
| `conversation.session.header.actions` | 会话顶栏按钮（同时监听打开面板事件） |
| `conversation.chat.assistant-actions` | 最新回答底部的 Redo 入口 |
| `conversation.input.left` | 并行试错开关 |
| `conversation.input.right` | 把当前草稿按 N 路并行试错发送 |
| `conversation.input.dock` | 运行进度、分支对比与采纳面板 |

---

## 快速开始

```
/cr init                          # 为当前会话启用检查点树（显式开启）
/cr save [标签]                   # 立刻保存一个检查点
/cr status                        # 查看 HEAD、同步基线、节点数与生效的 git 路径
/cr log 10                        # 查看最近 10 个检查点
/cr restore n_… hard              # 还原文件 + 会话上下文
/cr restore n_… fs_only           # 仅还原文件（保留当前对话）
/cr restore n_… distilled [备注]  # 还原文件 + 回退上下文并带入经验摘要
/cr redo [补充约束]               # 带着可选约束重跑上一轮
```

直接输入 `/cr` 可查看完整命令列表。

---

## 核心功能

### 显式存档与影子 Git 隔离

在执行 `/cr init` 之前，插件不会记录任何内容。启用之后，检查点来自三个渠道：手动 `/cr save`、可配置的 30 分钟定时存档，以及每轮开始前自动生成的轮前临时快照。轮前快照会按保留数量自动裁剪，需要长期留存时可用 `pin` 提升为正式检查点。

所有文件快照都保存在插件数据目录下的**私有仓库**（`git --git-dir=<data>/sessions/<session>/shadow.git --work-tree=…`），不会读写你项目自己的 `.git`、索引或引用。普通快照在会话级锁内操作（先清理陈旧的 `index.lock`），并行试错则为每路 trial 分配独立的 `GIT_INDEX_FILE`，互不干扰。

### 三种恢复模式

| 模式 | 工作区文件 | 会话上下文 |
| --- | --- | --- |
| `hard` | 还原 | 回退到该检查点，让模型重新看到当时的对话状态 |
| `fs_only` | 还原 | 保持当前对话不变；通过收件箱提示指向导出的该节点 Markdown 对话记录 |
| `distilled` | 还原 | 回退到该检查点（或分叉点），并注入一条浓缩提示，保留放弃分支中踩出的经验与约束 |

`hard`、`distilled` 与 `redo` 均以**符合 v4 规范**的 `user/message` + `surfaceOp` 写入日志（见[DSH v4 日志合规](#dsh-v4-日志合规)）；`/cr save` 只写检查点数据，`fs_only` 不改动会话日志。

### 跨压缩边界的无损还原

DSH 压缩长对话时，会用一条摘要消息替换一段旧的 surface 区间（`compaction/start` → `compaction/summary` → 替换 → `compaction/end`）。虽然日志本身仍是追加写入，但 `context_seq` 落入被压缩区间的旧检查点已不在当前 surface 上，原地 `surfaceOp: replace` 无法再直接定位。

在 **DSH 0.3.0+**（宿主提供 `uiWorkspace.forkSession` 与 `openSession`）上，这类检查点依然可以**无损还原**。面板上的 Hard 恢复卡片会保持可用，并提示"该检查点早于一次压缩，将通过新建分支还原"。点击后会：

1. 在该检查点的 `boundary_seq`（最新 `turn/end`，否则回退到 `context_seq`）处 fork 会话，得到一条未发生过压缩的完整多轮日志；
2. 将检查点树（`tree.json`、`contexts/` 与独立的 `shadow.git`）克隆到新会话，用目标节点还原工作区并固定子会话基线；
3. 自动打开新分支会话。

在旧版宿主上，早于压缩的节点会禁用 Hard 卡片，但「仅文件（`fs_only`）」仍然可用。每次 `compaction/end` 完成后，插件都会自动对齐陈旧基线并广播 `change` 事件，面板状态即时刷新。

### 带约束重试（Redo）

最新助手消息底部自带 **Redo** 入口（也可执行 `/cr redo [补充约束]`）。它会把文件恢复到轮前快照、将失败尝试从模型可见上下文中移除，并重新提交原指令——同时允许附带新的约束条件（例如 `/cr redo 改用流式 API`）。

### 并行试错与 LLM 验收

在输入框可以将当前草稿**并行运行 2–4 路**，每一路都在独立工作目录中执行并沉淀为检查点节点：

- 未运行 `/cr init` 的会话会隐藏并行入口——并行试错建立在已有检查点树之上，插件不会擅自在后台替你初始化。
- 独立的验收模型会通读各路回复与完整 diff，给出逐分支判定、评分与推荐胜出者；若验收降级，界面会明确标为**未验收**，绝不会误报为"未通过"。
- 点击面板 `✓ 采纳` 或执行 `/cr adopt <node>`：还原对应分支文件、移动 `HEAD`、写入采纳通知，并在通知**之后**再固定同步基线，避免采纳完立刻冒出"未保存"幽灵节点。

### 内置设置面板

点击工具栏的 **Config（设置）** 可打开三个标签页：

1. **语言** — `跟随宿主 (Auto)`、`English`、`简体中文`。手动选择保存在 `localStorage`（`dsh-cr-tree:lang`）；`Auto` 跟随 DSH 宿主语言及实时切换。
2. **依赖** — 展示当前生效的 `git` 路径与版本，支持热切换自定义路径。保存前会先执行 `git --version` 校验，写错不会破坏现有配置；点 `恢复默认` 可清除覆写。
3. **存储** — 查看各会话磁盘占用、一键清理其他会话，或经二次确认后删除当前会话的检查点树。工作区文件与聊天记录均不受影响。

---

## 配置

插件配置（位于 DSH profile 中）：

```jsonc
{
  "dataDir": null,           // 默认 <DSH_HOME>/cr-tree
  "gitBinary": null,         // 为 null 时自动探测 PATH 与常见安装路径
  "autoSave": { "enabled": true, "intervalMinutes": 30 },
  "preTurn": { "enabled": true, "keepTemps": 5, "maxMs": 8000 },
  "restore": { "autoBackup": true },
  "parallel": { "autoApprove": false },  // 显式开启的并行试错启发式审批
  "extraExcludes": [],       // 回滚时保留的未追踪路径；旧快照中已记录的路径仍会还原
  "protect": { "submodules": true }
}
```

通过设置面板保存的用户级覆写存放在 `<data root>/user-config.json`（`{ "gitBinary": string | null }`），优先级高于 profile 配置，**无需重启即可生效**——覆写变更时运行时会主动丢弃已缓存的引擎。

### 数据目录结构

```
<data root>/
  user-config.json
  sessions/<session-id>/
    tree.json               检查点树文档（DAG）
    contexts/<ref>.json     序列化的上下文快照
    exports/<node>.md       fs_only 导出的只读对话记录
    shadow.git/             私有快照仓库
    trials/<runId>/t<N>/    并行试错隔离工作区
```

---

## 安全模型与 HTTP 接口

### 安全边界

- 常规写操作统一走 `/cr` 命令，HTTP 层只暴露下表列出的固定路由。
- 所有会话 ID 在拼接磁盘路径前都会经过严格校验，拒绝 `..`、路径分隔符与控制字符。
- 并行试错期间，子 Agent 的审批请求默认交由宿主策略处理（`parallel.autoApprove: false`）。显式开启 `parallel.autoApprove: true` 后会启用**启发式文本检查**，拦截路径穿越（`..`）、`~`/环境变量引用、裸根路径、UNC 路径以及试错目录之外的绝对路径。该机制并非沙箱，真正边界仍由宿主的 `sandboxPolicy` 保障。

### 路由列表

所有路由均挂载在宿主同源的 `/cr-tree` 下。

#### 只读接口

| 路由 | 返回内容 |
| --- | --- |
| `GET`/`HEAD /cr-tree/state?session=<id>` | 检查点树、节点列表、`HEAD`、脏状态、恢复可用性、当前并行运行快照 |
| `GET`/`HEAD /cr-tree/storage?session=<id>` | 各会话存储占用列表（`session` 可选） |
| `GET`/`HEAD /cr-tree/diff?session=<id>&node=<id>&mode=…` | Unified diff（对比工作区或父节点） |
| `GET`/`HEAD /cr-tree/config` | `{ gitBinary, resolvedGit, gitVersion, gitError }` |
| `GET /cr-tree/events?session=<id>` | SSE 事件流：`ready`、`change`、`open`、`ping` |

`HEAD` 返回与 `GET` 完全一致的响应头，但不包含响应体。

#### 写 / 执行接口

| 路由 | 请求体 | 作用 |
| --- | --- | --- |
| `POST /cr-tree/parallel` | `{ sessionId, prompt, count, autoVerify, criteria?, autoAdopt }` | 启动 N 路并行试错（返回 `202`） |
| `POST /cr-tree/parallel/cancel` | `{ sessionId }` | 取消正在运行的试错 |
| `POST /cr-tree/parallel/adopt` | `{ sessionId, nodeId }` | 采纳指定分支 |
| `POST /cr-tree/config` | `{ gitBinary: string \| null }` | 校验、保存并热切换 Git 路径 |
| `POST /cr-tree/branch-restore` | `{ sourceSessionId, targetSessionId, nodeId }` | 将检查点树克隆到已 fork 的子会话并还原工作区 |

所有 `POST` 接口均强制执行：

1. `Content-Type: application/json`（允许带 charset 参数），否则返回 `415`；
2. 请求头携带 `X-CR-Tree-Client: 1`，否则返回 `403`；
3. 当存在 `Origin` 头时，其 host 必须与 `Host` 头一致，否则返回 `403`。

插件从不设置任何 `Access-Control-Allow-*` 响应头。

在 **DSH 0.3.0 及以上版本**，所有宿主路由还要求已认证会话 Cookie（由启动 token 签发，DSH 同源页面自动携带）；未带 Cookie 的请求会在上述校验前直接收到 `401`。本插件在每个路由上均显式声明 `auth: 'required'`。

常见错误码：`400` 非法 JSON / 会话 ID / Git 路径，`404` 节点不存在，`405` 方法不允许（附带 `Allow` 头），`409` 已有试错在运行或目标会话已初始化，`415` / `403` 见上。

---

## DSH v4 日志合规

空闲态下，DSH v4 会话日志只允许写入带 `surfaceOp` 的 `user/message`；在未打开的 turn/step 之外写入 `developer/message` 会被 v4 关系校验器拒绝。因此 `dsh-cr-tree`：

- 将恢复与重做替换统一写为 `user/message`，附带 `surfaceOp: { op: 'replace', startSeq, endSeq }` 与 `sourceEventSeqs`；
- 将并行采纳通知写为 `user/message` + `surfaceOp: 'append'`；
- 从不伪造 `assistant/message`。

当环境变量 `DSH_INSTALL_DIR` 指向真实 DSH 安装目录时，测试套件会自动加载宿主的 surface fold 与 v4 关系校验器验证生成日志（`test/session-format-v4.test.js`、`test/distilled-e2e.test.js`）；未设置该变量时，这 10 条依赖宿主的测试会自动跳过。

---

## 开发

```bash
node --test                                # 运行全量测试
node tools/check-css.mjs index.client.js   # 审计 CSS token、类名与重复选择器
node tools/check-integrity.mjs .           # 检查编码损坏（U+FFFD）与宿主结构不变量
```

环境要求：Node 20+，以及可用的 `git` 可执行文件（在 `PATH` 中或通过配置指定）。

---

## 许可证

[MIT](LICENSE) © 2026 dsh-cr-tree contributors
