# 墨匣 HTTP 接口速查

用 `GET /health` 检查实例，`GET /openapi.json` 查当前接口定义。以下路径均相对 `/api`。已知作品 ID 时直接用 `GET /books/{book}` 核对书名并读取写作规则。未知 ID 时用 `GET /books` 按书名查找；同名且无法区分时请作者确认。下文 `{book}`、`{id}` 和 `{change}` 使用接口返回的实际 ID。

## 查找与阅读

| GET 路径 | 用途 |
| --- | --- |
| `/settings` | 全局设置，读取 `global_rules_markdown` 获取作者的全局写作规则 |
| `/books/{book}` | 作品信息，读取 `rules_markdown` 获取作品专属写作规则 |
| `/books/{book}/volumes`、`/books/{book}/folders` | 分卷和资料分类 |
| `/books/{book}/chapters`、`/chapters/{id}` | 章节目录和正文；目录可按 `volume_id` 筛选 |
| `/books/{book}/entries`、`/entries/{id}` | 资料目录和正文；目录可按 `kind`、`visibility` 筛选 |
| `/books/{book}/search?q=...` | 在章节和资料中定位原句 |
| `/books/{book}/sessions/search?q=...` | 跨对话检索作者和助手消息，按片段定位会话和消息 |
| `/books/{book}/sessions`、`/sessions/{id}/messages` | 讨论目录和上下文，读取相关作者与助手的可见文本 |
| `/books/{book}/revisions?target_type=entry&target_id={id}`、`/revisions/{id}` | 文档历史与版本详情；查章节时改用 `target_type=chapter` |
| `/books/{book}/pending-changes?status=pending`、`/pending-changes/{change}` | 审阅列表和建议详情 |

章节、资料、建议和修订历史列表默认返回摘要，单条详情返回全文。需要整个筛选结果的全文时加 `view=full`。资料类型 `kind` 为 `character`（人物）、`world`（世界观）、`outline`（提纲）、`note`（笔记）。

资料摘要含 `visibility`：`local` 公开、`global` 仅全局、`private` 仅自己。默认读取全书时省略该筛选。作者限定资料范围时，按允许的值分别请求目录，再按 ID 取详情。全书搜索会直接返回匹配片段，无法按可见范围过滤；受限时在已筛选的内容中查找。

两种搜索的 `q` 按 UTF-8 做 URL 编码，`limit` 默认 20、最多 200。若 `has_more` 为真，用 `next_offset` 作为下一页的 `offset`。

## 直接整理

以下操作直接生效。只提交作者授权的字段。更新已有对象时，从详情或目录取该对象的 `revision_token`，在请求体中填为 `expected_revision`。缺少版本请停止写入并检查实例版本。收到 409 时重新读取，核对差异后再决定如何调整；成功后核对返回值，连续修改同一对象用新版令牌。写作规则是整段替换，作者刚改过时先确认合并后的全文。

| 路径 | 可整理的字段 |
| --- | --- |
| `PATCH /books/{book}` | `rules_markdown`，作者确认的本书规则全文 |
| `PATCH /entries/{id}` | `kind`、`category`（文件夹名，空串移至未分类）、`visibility`、`sort_order` |
| `PATCH /chapters/{id}` | `volume_id`（未分卷为 `null`）、`sort_order` |
| `PATCH /folders/{id}`、`PATCH /volumes/{id}` | `title`、`sort_order`；文件夹改名会同步修改其中资料的分类 |
| `POST /chapters/{id}/move` | 指定 `volume_id` 和 `before_id`，后者为目标卷中排在本章之后的章节 ID。省略时仅改变分卷，保留原排序值。成功后重读目录 |

例如将已有资料移入「北江」并限制为仅全局，向 `PATCH /entries/{id}` 提交：

```json
{"expected_revision":"<资料 revision_token>","category":"北江","visibility":"global"}
```

指定新分类会自动创建对应文件夹。新文件夹按首次创建顺序追加到本书同类文件夹末尾，新分卷追加到末尾。若需要特定顺序，可先按该顺序创建文件夹，再分配资料。单独建文件夹用 `POST /books/{book}/folders`，填写 `kind` 和 `title`；建分卷用 `POST /books/{book}/volumes`，填写 `title`。新建对象无需旧版本。

## 提交第一份建议

`POST /books/{book}/pending-changes` 每次提交一个 JSON 对象，`source` 填写实际客户端名称。成功返回 201 和建议记录。下例的 ID 和版本占位符须替换为本次读取的值。

**新建**：提供标题和完整正文。新资料填写 `kind`，可用 `category` 指定初始分类，用 `visibility` 指定初始范围（省略为 `local`）。新章节用 `target_type: "chapter"`，可指定本书的 `volume_id`，省略资料字段。采纳后，根目录的章节或资料置顶，分卷或文件夹内的追加到末尾。新建建议没有目标 ID，后续凭建议 ID 修订。

```json
{"source":"Codex","target_type":"entry","action":"create","kind":"character","category":"北江","visibility":"global","title":"摆渡人","content":"他只在初雪那天渡人。"}
```

**修改**：先按 `target_type` 和 `target_id` 核对审阅列表。没有现存建议时，`expected_revision` 取所读正式稿的 `revision_token`。只传要改的标题或正文，也可以同时修改两者。

```json
{"source":"Codex","target_type":"chapter","target_id":"<章节 ID>","action":"update","expected_revision":"<正式稿 revision_token>","title":"渡雪","edits":[{"search":"渡船还没有来。","replace":"江上不见船影。"}]}
```

整篇改写用 `content`，局部替换用 `edits`，二选一。每次可按顺序替换 1–50 处，每个 `search` 应能在前一步的结果中唯一定位。

**删除整份文档**：同样核对正式稿版本，只提交目标、来源、动作和版本。

```json
{"source":"Codex","target_type":"entry","target_id":"<资料 ID>","action":"delete","expected_revision":"<正式稿 revision_token>"}
```

## 继续修改同一条建议

已有建议或收到 409 且 `detail.code=pending_exists` 时，用已有 ID 或 `detail.change_id` 读取详情，核对作品、目标和作者意图。对仍在审阅的建议使用 `PATCH /pending-changes/{change}`，`expected_revision` 改取**建议**的 `revision_token`。

普通修订省略 `action`，在建议的 `title` 和 `after_content` 上继续修改。未指定的字段保留原值。

**尚未采纳的新建资料**可单改 `category`（空串移至未分类）或 `visibility`，也可与改稿一起提交。资料类型和新章节的分卷在首次提交时确定。下例只调整新建拟稿的归属和范围，采纳时生效：

```json
{"expected_revision":"<建议 revision_token>","category":"北江","visibility":"global"}
```

继续润色时使用上次修订返回的新版本：

```json
{"expected_revision":"<建议 revision_token>","edits":[{"search":"初雪那天","replace":"初雪落下的那一晚"}]}
```

已有文档的修改建议可用 `revert_fields` 撤回标题或正文改动，如 `["title"]` 保留正文改动、撤回改名。同一字段只能设置或撤回其一。

### 正式稿也发生了变化

查看建议详情的 `preview`。新建建议没有预览；已有文档缺少预览时先核对目标状态。移入回收站的文档会暂停关联建议，恢复后重新读详情。

- `clean`：可按普通流程修订。仅分类、范围、分卷或排序变化时仍属普通审阅，采纳时保留最新属性。
- `merged`：预览已合并作者对标题或正文的改动，仅为合并无需再提交。
- `conflict`：按 `conflict_fields` 核对标题与正文。对照 `before_content`、`after_content` 和 `preview.current_content`，逐处确认重叠改动。
- 当前稿已包含全部修改时，建议自动结束，返回的状态可为 `applied`。

需要在最新正式稿上继续写或解决冲突时，向同一条建议提交两个版本。参考 `preview.merged_content` 整合全文，核对已保留作者修改。正文冲突时提交整合后的完整正文；标题冲突时明确给出最终标题。选择保留作者当前值时，将对应的 `content` 或 `title` 放进 `revert_fields`。

```json
{"expected_revision":"<建议 revision_token>","expected_document_revision":"<preview.document_revision>","content":"<整合后的完整正文>"}
```

任一版本过期都要重读并比较差异再改稿。请求超时先查审阅列表和建议详情，尤其注意新建建议重试可能产生重复条目。

### 修改转删除与取回拟稿

以下操作都对原建议使用 PATCH，同时提交建议和正式稿两个版本。

- 修改转删除：先核对未采纳的内容，再传 `action: "delete"`，保留最后一份拟稿和原基线。删除建议遇到正式稿变化时，说明差异，作者确认后再用同一动作重新提议删除。
- 删除转修改：重新拟稿时传 `action: "update"`，以当前正式稿为基础提交修改。要取回转换前的拟稿，先确认 `has_previous_draft` 为真，按下例恢复，再核对预览与作者后来的手改。
- 尚未采纳的新建建议没有对应的正式文档，作者可在审阅中拒绝新建。

```json
{"action":"update","restore_draft":true,"expected_revision":"<建议 revision_token>","expected_document_revision":"<preview.document_revision>"}
```
