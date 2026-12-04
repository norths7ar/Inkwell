# 架构与开发

## 系统边界

墨匣由 React 前端、FastAPI 单进程后端和本地 SQLite 数据库组成。后端同源托管 `frontend/dist`，前端通过相对路径访问 REST 与 SSE；开发时由 Vite 代理 `/api`。操作系统相关的进程管理集中在 `service/`，与写作业务分离。

前端采用无样式交互原语和共享组件，适配多栏工作区与编辑器的定制需要。常驻外壳承载内容区和对话区，切换展示方式不重新创建对话实例。同类目录与列表的交互由共享实现维护，设计依据见 [设计原则与取舍](design.md)。

模型接入层按协议而非厂商组织，与小说业务和工具逻辑隔离。同一提供商下的模型可能使用不同协议，因此连接与鉴权配置属于提供商，协议允许按模型覆盖。内部消息表示保留文本、推理和工具调用等结构，供不同协议的续轮请求使用。

## 状态与数据

正式内容、修订、会话和待审建议存入 SQLite；附件另存于数据目录。使用标准库 `sqlite3`、显式 SQL 与事务迁移，减少持久化行为被框架隐含处理的部分。检索使用 FTS5，优先满足名称、原句等可核对的查找需求；没有实际检索瓶颈前，不增加向量库与嵌入模型的维护成本。

浏览器中的编辑状态与服务端内容有不同生命周期：

- 创作区每分钟保存有变化的正文；切换文档、发起 AI 请求、导出和备份前，通过统一的保存协调入口完成相关写入。浏览器草稿保留尚未确认写入成功的内容，用于异常恢复。
- 正文写入与历史快照分开：自动版本最多每五分钟新增一次，手动与重要操作版本独立保留。正文保存接口在同一事务内校验编辑基线并更新内容，冲突返回前端处理；丢失响应后的重复提交不会重复写入相同内容。
- URL 表达当前位置，`sessionStorage` 保存各作品的标签页与编辑位置，使不同浏览器标签页的工作现场独立。
- 编辑偏好保存在 `localStorage`，与工作现场分开。恢复现场不等于恢复撤销历史，也不替代草稿恢复。

CodeMirror 的 Markdown 原文是编辑、保存与 AI 选文定位的共同依据，显示装饰不改写原文，视觉折行不改变引用行号。待审建议保留提出时的文本基线；应用前校验基线，冲突时保留建议供作者处理，避免旧建议覆盖新稿。

SQLite 运行于 WAL 模式，数据库快照通过 SQLite 备份接口生成，不直接复制运行中的主数据库文件。备份与凭据密钥的迁移说明见 [README](../README.md#数据与保存)。

## AI 运行与同步

Agent Loop 负责上下文组装、模型调用、工具执行及挂起和终止处理。模式决定工具权限，提示词负责协作指导；工具自身校验输入并表达执行失败。标题生成和对话压缩采用独立后台调用，不参与多角色编排。

运行中的消息、工具结果与挂起提问需要持久化，刷新后据此恢复界面；SSE 负责实时通知，不能作为持久化历史的替代。写操作与运行控制走 REST，前端只维护一条全局 `EventSource`。

SSE 的补发缓冲位于进程内。断线后按事件 ID 补发；服务重启或游标超出缓冲范围时发出 `resync_required`，前端重新读取 REST 状态。重同步必须保留浏览器尚未保存的编辑，不能用服务端快照整体替换本地草稿。

模型错误在 HTTP、SSE 和运行历史中使用一致的分类及重试信息。面向用户的提示由本地生成，不透传可能含凭据或正文的上游错误；请求校验失败也不回显原始输入。具体结构以接口类型为准。

## 运行与开发

首次构建和启动见 [README](../README.md#开始使用)。数据路径、监听地址与端口由 `INKWELL_DATA_DIR`、`INKWELL_HOST`、`INKWELL_PORT` 配置，命令行参数优先。后台服务可在仓库根目录管理：

```powershell
uv run python -m service start --json
uv run python -m service status --json
uv run python -m service restart --json
uv run python -m service stop --json
```

进程记录与日志分别位于数据目录的 `runtime/` 和 `logs/`。服务管理器通过服务标识、端口和进程身份识别实例，不仅凭端口号停止进程。`/health` 遵循 Service Desk v1 契约，只反映进程就绪状态，不检查数据库或模型连通性；就绪返回 200，否则返回 503。

开发前端时，在 `frontend/` 运行 `pnpm dev`，后端使用默认端口 `18082`。依赖与工具版本以 `pyproject.toml`、`frontend/package.json` 和各自锁文件为准。

后端检查在仓库根目录运行：

```powershell
uv run ruff check backend service tests
uv run ruff format --check backend service tests
uv run pyright
uv run pytest -q -p no:cacheprovider
```

前端检查在 `frontend/` 运行：

```powershell
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test
pnpm build
```

测试使用模拟模型响应与独立临时数据，不需要真实模型凭据。
