# dsh-cr-tree

**[English](README.md) | 简体中文**

给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 会话用的**检查点树**：
每个检查点同时记录**工作区文件快照**与**会话上下文快照**，你可以只回滚其中一半，也可以两者一起回滚。

- 版本：`1.7.0`
- 宿主：DSH Web 与 Desktop
- 界面：右侧边栏面板、会话头部入口、最新助手消息底部的 Redo
- 依赖：系统 `git`（快照使用私有影子仓库，**绝不触碰你项目的 `.git`**）

---

## 为什么需要它

聊天记录只说明说过什么，不说明当时的文件长什么样；文件快照只说明磁盘状态，不说明是哪种上下文产生的。
`cr-tree` 把两者记在同一个节点里，于是"回到当时"只需要一个动作，而不是两次猜测。

---

## 安装

```bash
# Web（及 CLI profile）——从打包产物安装
npm pack            # 生成 dsh-cr-tree-<version>.tgz
dsh plugin --profile web add ./dsh-cr-tree-1.7.0.tgz

# 或直接从目录链接（开发用）
dsh plugin --profile web add .

# Desktop：通过插件页（Add plugin）或 Desktop 内置 CLI 安装；
# 独立 npm CLI 会拒绝保留的 `--profile desktop`。
```

安装后重启 DSH。本插件是一个 bundle：注册 `/cr` 命令、一个右侧边栏标签类型，以及下表列出的客户端插槽。

### 使用的插槽

| 插槽 | 用途 |
| --- | --- |
| `sidebar.right.pane.tab` | 检查点面板 |
| `sidebar.right.pane.tab.title` | 实时本地化的标签标题 |
| `conversation.session.header.actions` | 头部按钮（同时监听"打开面板"事件） |
| `conversation.chat.assistant-actions` | 最新回答下方的 Redo |
| `conversation.input.left` | 并行试错总开关 |
| `conversation.input.right` | 把草稿作为 N 路并行试错发送 |
| `conversation.input.dock` | 运行进度、对比面板、采纳 |

---

## 快速开始

```
/cr init          # 为本会话创建检查点树（显式操作，在此之前不记录任何内容）
/cr save          # 立刻打一个检查点
/cr status        # HEAD、同步基线、节点数量、git 可执行文件
/cr log 10        # 最新检查点
/cr restore n_… hard      # 文件 + 上下文
/cr restore n_… fs_only   # 仅文件
/cr restore n_… distilled <备注>   # 文件 + 一段蒸馏后的经验提示
/cr redo [补充约束]        # 重跑上一轮，可选加入新的约束
```

完整命令：直接输入 `/cr` 查看内置用法。

---

## 功能

### 显式检查点

在你执行 `/cr init` 之前不会记录任何内容。之后检查点来自三处：手动 `save`、固定 30 分钟周期定时（可配置），
以及每轮开始时自动打的轮前快照。轮前快照是临时的、会被裁剪；`pin` 可以把它提升为正式检查点。

### Shadow Git 隔离

快照使用插件数据目录下的**私有仓库**（`git --git-dir=<data>/sessions/<session>/shadow.git --work-tree=…`）。
你项目自己的 `.git`、索引与引用既不会被读取用于快照，也不会被写入。快照在会话锁内使用影子仓库的索引
（先清理陈旧的 `index.lock`）；并行试错则为每个 trial 使用独立的 `GIT_INDEX_FILE`，不会与普通快照互相争抢。

### 三种恢复模式

| 模式 | 文件 | 会话上下文 |
| --- | --- | --- |
| `hard` | 恢复 | 替换为更早的上下文，模型重新看到当时的状态 |
| `fs_only` | 恢复 | 保留；用一条提示把模型指向导出的上下文文件 |
| `distilled` | 恢复 | 保留，并在下一步注入一段简短的蒸馏提示 |

`hard`、`distilled` 与 redo 都以**符合 v4 规范**的 `user/message` + `surfaceOp` 写入（见下节）；
`/cr save` 只写检查点数据，`fs_only` 不写会话事件——它只导出上下文文件并在 inbox 排队一条提示。

### 跨压缩边界还原

DSH 压缩长对话时会用一条摘要 `user/message` 替换一段 surface 区间（`compaction/start` → `compaction/summary` → 替换 → `compaction/end`）。
日志仍是 append-only，但 `context_seq` 落在该区间内的检查点已不在当前 surface 上，原地 `surfaceOp: replace` 无法再定位它。

这类检查点依然可以**无损还原**：当宿主提供 `uiWorkspace.forkSession` / `openSession`（DSH 0.3.0+）时，
Hard 卡片变为可点击并显示"该检查点早于一次压缩，将通过新建分支还原。"。点击后会在该检查点的 `boundary_seq`（最新 `turn/end`，否则 `context_seq`）处 fork 会话；
Host 把检查点树（`tree.json`、`contexts/`、独立的 `shadow.git`）克隆进子会话，用目标节点还原工作区，固定子会话基线，然后打开新会话。
fork 的日志止于该检查点，因此原始多轮结构完整、压缩从未在那里发生。旧宿主上卡片保持禁用，仍可用「仅文件」。
每次 `compaction/end` 成功后插件还会对齐陈旧基线并广播一次 `change` 事件，压缩一结束面板就能拿到最新的可用性状态。

### 带补充约束的 Redo

最新助手消息下有 Redo 入口：把文件恢复到轮前快照、把失败的那次尝试从模型可见面上移除、重新提交原始指令，
并可以附加一条新的约束（`/cr redo 改用流式 API`）。

### 并行试错 + LLM 验收

在输入框可以把当前草稿**并行跑 N 路**（2–4）。每一路在自己的隔离目录中执行，各自生成一个节点。

- 会话的检查点树未初始化时，并行入口**隐藏**——并行试错是派生功能，插件不会背着你初始化会话。
- 由另一个模型读取每一路的回复与 diff，给出逐分支结论、评分与推荐；对比面板展示所有分支。
  验收降级时显示**未验收**，绝不会误标成"未通过"。
- 在面板点 `✓ 采纳` 或执行 `/cr adopt <node>`：恢复该分支文件、HEAD 移到该节点、写入一条上下文通知，
  并在通知**之后**才固定同步基线，因此采纳完成后不会立刻出现"未保存"的幽灵节点。

### Config 设置中心

工具栏的 **Config（设置）** 按钮打开三个标签页：

1. **语言** — `跟随宿主 (Auto)` / `English` / `简体中文`。手动选择保存在 `localStorage`
   的 `dsh-cr-tree:lang`；`Auto` 跟随 DSH 宿主语言及其后续变化。
2. **依赖** — 展示当前**实际生效**的 Git 路径与版本，并可填写另一个可执行文件。路径会先被执行一次
   （`git --version`）验证后才保存，写错不会破坏已有配置；`恢复默认` 清空覆写。
3. **存储** — 各会话磁盘占用、清理其他会话、删除本会话的检查点树（含二次确认）。工作区与聊天日志不受影响。

### 安全设计

- 所有写入都通过 `/cr` 命令；HTTP 层只暴露下文列出的路由。
- 每个写路由都强制 `Content-Type: application/json`、`X-CR-Tree-Client: 1` 请求头与同源 `Origin`。
- 会话 ID 在拼路径前首先校验，拒绝 `..`、路径分隔符与控制字符。
- 试错期间子 Agent 的审批请求默认交给宿主策略处理。显式设置 `parallel.autoApprove: true` 才启用
  **启发式文本检查**：请求中出现路径穿越、`~`/环境变量引用、裸根路径或 UNC 路径，或试错目录之外的
  绝对路径时会被拒绝。这不是沙箱；底层仍受宿主 `sandboxPolicy` 约束。

---

## 配置

插件配置（DSH profile 中的配置行）：

```jsonc
{
  "dataDir": null,           // 默认 <DSH_HOME>/cr-tree
  "gitBinary": null,         // null 时探测 PATH 与常见安装位置
  "autoSave": { "enabled": true, "intervalMinutes": 30 },
  "preTurn": { "enabled": true, "keepTemps": 5, "maxMs": 8000 },
  "restore": { "autoBackup": true },
  "parallel": { "autoApprove": false },  // 显式开启的 trial 启发式审批
  "extraExcludes": [],       // 回滚时保留的未追踪路径；旧快照中已记录的路径仍会还原
  "protect": { "submodules": true }
}
```

由设置面板写入的用户级覆盖位于 `<data root>/user-config.json`
（`{ "gitBinary": string | null }`），优先级高于插件配置，且**无需重启**即可生效：
覆写变化时运行时会丢弃已缓存的引擎。

数据布局：

```
<data root>/
  user-config.json
  sessions/<session-id>/
    tree.json               树文档（DAG）
    contexts/<ref>.json     序列化的上下文快照
    exports/<node>.md       fs_only 使用的只读导出
    shadow.git/             私有快照仓库
    trials/<runId>/t<N>/    试错工作区
```

---

## HTTP 接口

所有路由都在宿主同源的 `/cr-tree` 下。

### 只读

| 路由 | 返回 |
| --- | --- |
| `GET`/`HEAD /cr-tree/state?session=<id>` | 树、节点、HEAD、脏状态、可用性、当前并行运行快照 |
| `GET`/`HEAD /cr-tree/storage?session=<id>` | 各会话存储列表（session 可选） |
| `GET`/`HEAD /cr-tree/diff?session=<id>&node=<id>&mode=…` | unified diff（对比工作区或父节点） |
| `GET`/`HEAD /cr-tree/config` | `{ gitBinary, resolvedGit, gitVersion, gitError }` |
| `GET /cr-tree/events?session=<id>` | SSE：`ready`、`change`、`open`、`ping` |

`HEAD` 返回与 GET 完全一致的响应头，但没有响应体。

### 写 / 执行

| 路由 | 请求体 | 效果 |
| --- | --- | --- |
| `POST /cr-tree/parallel` | `{ sessionId, prompt, count, autoVerify, criteria?, autoAdopt }` | 启动 N 路试错（202） |
| `POST /cr-tree/parallel/cancel` | `{ sessionId }` | 取消正在运行的试错 |
| `POST /cr-tree/parallel/adopt` | `{ sessionId, nodeId }` | 采纳某一分支 |
| `POST /cr-tree/config` | `{ gitBinary: string \| null }` | 校验、保存并热切换 Git 路径 |
| `POST /cr-tree/branch-restore` | `{ sourceSessionId, targetSessionId, nodeId }` | 把检查点树克隆进已 fork 的子会话并还原工作区（跨压缩 Hard 还原的后端） |

每个 `POST` 必须满足：

1. `Content-Type: application/json`（允许 charset 参数），否则 `415`；
2. 携带 `X-CR-Tree-Client: 1`，否则 `403`；
3. 若带 `Origin`，其 host 必须与 `Host` 头一致，否则 `403`。

跨站页面无法发送自定义头，而 DSH 页面自己的同源请求始终可以；本插件从不设置任何
`Access-Control-Allow-*` 响应头。

**DSH 0.3.0 及以后**要求每个宿主路由都处于已认证会话中：浏览器持有由启动 token
签发的 Cookie，来自 DSH 页面的同源调用会自动携带它；不带该 Cookie 的脚本访问
`/cr-tree/*` 会在上述校验之前直接得到 `401`。本插件在每个路由上显式声明
`auth: 'required'`，而不依赖宿主默认值。

错误码：`400` 非法 JSON / 非法会话 ID / 非法 Git 路径，`404` 节点不存在，`405` 方法不允许（带 `Allow`），
`409` 已有试错在运行，`415` / `403` 见上。

---

## DSH v4 日志合规

空闲态下会话日志只接受带 `surfaceOp` 的 `user/message`；在未打开的 turn/step 之外写
`developer/message` 会被 v4 关系校验器拒绝。因此 `cr-tree`：

- 所有恢复 / 重做替换都写成 `user/message`，带
  `surfaceOp: { op: 'replace', startSeq, endSeq }` 与 `sourceEventSeqs`；
- 采纳通知写成 `user/message` + `surfaceOp: 'append'`；
- 从不伪造 `assistant/message`。

当 `DSH_INSTALL_DIR` 指向一个 DSH 安装时，测试套件会加载宿主真实的 surface fold 与 v4 关系校验器来校验
生成的日志（`test/session-format-v4.test.js`、`test/distilled-e2e.test.js`）；没有该变量时这 10 条
依赖宿主的测试会自动跳过。

---

## 开发

```bash
node --test                       # 全量测试
node tools/check-css.mjs index.client.js   # CSS token / 类名 / 重复选择器审计
node tools/check-integrity.mjs .   # U+FFFD 乱码与宿主结构标记检查
```

环境要求：Node 20+，以及可用的 `git`（PATH 中或另行配置）。

---

## 许可证

[MIT](LICENSE) © 2026 dsh-cr-tree contributors
