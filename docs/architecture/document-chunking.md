# 文档分块与索引 · 设计说明

更新日期：2026-12-09。记录资料问答（RAG）阶段「publish 之后」的完整加工流程：算法逐行、具体算例、其他方案对比、落库细节与排障调参。

> 本文针对「`publish()` 之后卡住」的理解盲点，把那之后的全部加工彻底拆开。理解前提：`publish()` 完成即逐页密文正文已入 `eap.document_pages`。

---

# 0. 先建立数据全景：三张表，三种粒度

一份 PDF 解析完，数据分三层存：

| 表 | 粒度 | 存什么 | 用途 |
|---|---|---|---|
| `eap.documents` | 1 行/文档 | 文件名、大小、hash、状态 | 档案元数据 |
| `eap.document_pages` | 1 行/页 | 逐页**密文**正文 + 长度 | 「给人看原文」 |
| `eap.document_chunks` | 1 行/块 | 块的密文 + 明文 + 512维向量 | 「给检索用」 |

`publish()` 只填完了第二张表。**第三张表就是 publish 之后要填的**，由 `indexDocument` 负责。

为什么不能直接用 `document_pages` 检索？两个原因：
1. **粒度太粗**：一页可能几千字，做成一个向量语义被平均掉，命中还定位不到句子。
2. **那列是纯密文**：加密后没法做模糊匹配/向量检索。

所以要额外切一层「块」。

![三张表数据全景](./images/01-data-panorama.png)

---

# 1. 分块算法彻底展开（[chunking.ts](file:///Users/qihaibing/Documents/Trae/enterprise-agent-platform/src/modules/qa/chunking.ts)）

## 1.1 三个常量与三个小工具

```
CHUNK_MAX_CHARS   = 400   // 单块字符数上限（“软目标”）
CHUNK_OVERLAP_CHARS = 60  // 相邻块的重叠长度
CHUNK_MAX_COUNT   = 4096  // 单文档最多多少块（DB 里 chunk_index 上限 4095 对应）
```

- `points(text) = [...text]`：按 **Unicode 码点**拆成数组。用码点而不是 `.length`，是为了不把 emoji/生僻字的代理对劈成半个。
- `paragraphs(text)`：把 `\r\n` 归一成 `\n`，再按**空行**（`\n[ \t]*\n+`）切段，每段 `trim`，丢掉空段。
- `slice(text, size)`：把长文本按 `size` 个码点硬切成若干片。

## 1.2 主函数 `chunkPage` 的完整逻辑

```
maxChars = max(2, options.maxChars ?? 400)
overlap  = min(max(0, options.overlapChars ?? 60), maxChars - 1)
unitSize = overlap > 0 ? maxChars - overlap - 1 : maxChars    // = 400-60-1 = 339

units = 段落列表.flatMap(段 =>
          段长度 > 400 ? slice(段, 339)   // 太长 → 先硬切成 339 的小片
                       : [段])            // 不长 → 整段作为一片

current = ""
遍历每个 unit:
    若 current 非空 且 current长 + 1(分隔符) + unit长 > 400:
        push(current)                       // 封箱：当前块结束
        tail = current 末尾 60 字           // 重叠前缀
        current = (tail 拼 unit 不超 400) ? tail + "\n" + unit : unit
        继续
    否则:
        current = current ? current + "\n" + unit : unit
结束后若 current 非空则 push(current)
```

自然语言版规则：

> **按段装箱**：一段一段往当前块里塞，塞完下一段会超过 400 就「封箱」；封箱时把刚封那块的**结尾 60 字**抄到新块开头当搭接。**段落是原子的**——除非它自己就超过 400 字，那才先硬切成 339 字的小片再装箱。

注意两个细节：
- 重叠长度是**软约束**：如果 `tail + unit` 会超 400，`tail` 就被丢掉（`current = unit`），保证绝不超过上限。
- `unitSize = 339` 这个数不是随手写的：它保证 `tail(60) + "\n"(1) + unit(339) = 400` 恰好不超。

## 1.3 三个具体算例（`maxChars=400, overlap=60, unitSize=339`）

![分块算法三算例](./images/02-chunking-algorithm.png)

### 例 A：短页 → 合并成 1 块

设第 7 页正文（`⏎⏎` 是空行）：

```
工业质检系统说明。
⏎⏎
支持缺陷检测与尺寸测量。
```

- `paragraphs` → `["工业质检系统说明。"(9字), "支持缺陷检测与尺寸测量。"(12字)]`
- 两段都 ≤400，`units` 同上。
- 循环：`current="工业…"(9)` → 下一段 `9+1+12=22 ≤400` → `current="工业质检系统说明。\n支持缺陷检测与尺寸测量。"`
- 结束 push。

**结果：1 块，22 字。** 说明**短页不会被强行拆**，块可以远小于 400。

### 例 B：单个超长段（无空行）500 字 → 硬切 + 重叠

设这一段 `G` 长 500 字，中间没有任何空行。

- `paragraphs` → `[G]`，`|G|=500 > 400` → `slice(G, 339)`：
  - `g1 = G[0..339)`（339 字）
  - `g2 = G[339..500)`（161 字）
- `units=[g1(339), g2(161)]`
- 循环：`current=g1(339)` → 下一片 `339+1+161=501 > 400` → 封箱 `chunk0=g1`；`tail=g1 末 60 字`，`60+1+161=222 ≤400` → `current = tail + "\n" + g2`（222 字）→ 结束 push。

**结果：2 块**——`chunk0`=339 字，`chunk1`=222 字（**开头带 chunk0 结尾 60 字的重叠**）。

这就是「重叠」出现的地方：**只有发生硬切时才有重叠**，正常段落聚合不产生重叠。

### 例 C：多段聚合 + 滚动重叠（最典型）

设 5 个段落 P1~P5，每段 150 字，都 ≤400。

| 步 | 计算 | 动作 | 结果 |
|---|---|---|---|
| ① | current=150 | | current=150 |
| ② | 150+1+150=301 ≤400 | | current=301（P1+P2） |
| ③ | 301+1+150=452 >400 | 封箱 chunk0(301)；tail=60，60+1+150=211≤400 | current=211（tail+P3） |
| ④ | 211+1+150=362 ≤400 | | current=362（…+P4） |
| ⑤ | 362+1+150=513 >400 | 封箱 chunk1(362)；tail=60 | current=211（tail+P5） |
| ⑥ | 结束 | push chunk2(211) | |

**结果：3 块，长度 301 / 362 / 211。** 关键观察：
- 段落**从不被从中间切断**（除了超过 400 的那一段）；
- 每个新块带上一块末尾 60 字的搭接；
- 块长不整齐（因为按段对齐），这正是「按段聚合」的代价与好处。

### 例 D（举一反三）：空页 → 0 块

若某页提取结果是空串（`extraction_status='no_text'`），`paragraphs("")` → `[]` → `units=[]` → 循环不执行 → `chunks=[]`。**不产生任何块，也不报错。**

### 例 E（举一反三）：重叠被丢弃

如果 P3 是 380 字（≤400 所以不硬切），在例 C 第③步 `tail(60)+1+380=441 >400` → 丢 tail，`current=380`。**块与块之间就没有重叠了**。也就是说重叠是「有余量才加」。

## 1.4 `chunkPages`：跨页分配**全局连续** chunkIndex

```
for each page:
  for each text of chunkPage(page.text):
     chunks.push({ pageNumber: page.pageNumber, chunkIndex: chunks.length, text })
```

注意 `chunkIndex: chunks.length` 是**跨所有页累加**的，不按页归零：

```
第1页 → chunkIndex 0, 1
第2页 → chunkIndex 2, 3, 4     ← 接着数，不是从 0 重来
```

**为什么全局连续？** 因为 DB 主键是 `(document_id, chunk_index)`。若每页都从 0 开始，第 2 页的 0 会和第 1 页的 0 主键冲突。`page_no` 是**另一个独立列**，用来记录「这个块属于第几页」，供之后引用回原文页码。

---

# 2. 为什么这样拆？其他拆法对比

## 2.1 可选方案对比

| 方案 | 做法 | 优点 | 缺点 | 本项目 |
|---|---|---|---|---|
| **定长字符硬切** | 每 400 字切一刀 | 最简单、可预测 | 从句子中间断开，语义破碎 | ✗ |
| **按句子切** | 用标点/分句器切句再拼 | 语义自然 | 需分句器；句子长短悬殊，块长不稳；表格/诗歌异常 | ✗ |
| **按 token 切** | 用模型 tokenizer 对齐 512 上限 | 精确对齐模型上限 | 依赖分词器、慢、耦合模型 | ✗ |
| **递归字符切分**（LangChain 风格） | 先 `\n\n` → `\n` → 标点逐级降级切 | 通用、层级合理 | 要引依赖或自实现，参数多 | **本项目是它的简化版**（只做「空行分段 + 超长硬切 + 重叠」） |
| **语义分块** | 算相邻句向量，相似度骤降处切 | 质量最高，块内语义内聚 | 要先跑 embedding、两遍流程、慢、贵 | ✗ |
| **版面感知分块** | 按 PDF 版式/表格结构切 | 最贴合文档原貌 | 需版面分析，当前 parser 只产纯文本 | ✗ |

## 2.2 为什么最终定了现在这套

1. **确定性 + 可测**：同样的输入必得同样的块，便于写单测（[chunking.test.ts](file:///Users/qihaibing/Documents/Trae/enterprise-agent-platform/src/modules/qa/chunking.test.ts)）和排查。
2. **零额外依赖**：不引入分句器/tokenizer/语义模型，本地进程轻。
3. **块长有硬上界**：单块 ≤400 字，适配 `bge-small` 的 512 token 窗口，不会超长被模型截断。
4. **与页边界对齐**：`pageNumber` 保留下来，检索命中后能精确跳回「第几页」。
5. **重叠兜底切点**：只有硬切才产生重叠，用 60 字（约 15%）防止关键词正好落在切口两侧漏召回。
6. **暗合「递归切分」思路**：优先尊重最大的分隔符（空行段落），其次才退化到硬切——这类方案在 RAG 里是公认够用的基线。

一句话：**不是最先进，但是「够用 + 确定 + 零依赖 + 可定位」的平衡点**。

---

# 3. 拆完怎么落库（[qa-repository.ts](file:///Users/qihaibing/Documents/Trae/enterprise-agent-platform/src/db/qa-repository.ts) + [003_document_qa.sql](file:///Users/qihaibing/Documents/Trae/enterprise-agent-platform/src/db/migrations/003_document_qa.sql)）

![落库事务与降级](./images/03-persist-and-degrade.png)

## 3.1 块对象 → 表字段的映射

`chunkPages` 产出的是 `{pageNumber, chunkIndex, text}`，再加 `embedding`，落库时这样对应：

| 内存对象 | 列名 | 类型/约束 | 说明 |
|---|---|---|---|
| `documentId` | `document_id` | uuid, PK 一半 | 哪份文档 |
| `chunkIndex` | `chunk_index` | int, 0~4095, PK 一半 | 全局块序号，**唯一标识块** |
| `pageNumber` | `page_no` | int, 1~200 | 属于第几页（元数据） |
| `jobId` | `job_id` | uuid, FK | 关联解析任务 |
| `text`（经加密） | `text_cipher` | bytea, 28~1048604 字节 | **密文**，供展示/解密引用 |
| `text`（原文） | `search_text` | text, 1~1048576 | **明文**！供关键词路 |
| `[...text].length` | `char_count` | int, 1~1048576 | 码点数 |
| `embedding` | `embedding` | `vector(512)` | 语义向量 |
| `embeddingModel` | `embedding_model` | text, 1~100 | 与向量同写同空 |
| `embeddingVersion` | `embedding_version` | text, 1~100 | 与向量同写同空 |
| — | `created_at` | timestamptz | 默认 `now()` |

**关键点：明文 `search_text` 和密文 `text_cipher` 都存。** 因为加密后就无法做 `LIKE`/模糊匹配，关键词检索必须读明文列；密文列则是为了之后展示原句时能解回来。

维度那一列是**写死的 `vector(512)`**——这是个非常重要的排障点，后面第 5 节会讲。

## 3.2 加密怎么做（[crypto.ts](file:///Users/qihaibing/Documents/Trae/enterprise-agent-platform/src/modules/qa/crypto.ts)）

```
key = HKDF-SHA256(masterKey, salt="eap-chunk-v1", info="document-chunk-text", 32字节)
aad = JSON.stringify([2, documentId, jobId, pageNumber, chunkIndex])
密文 = iv(12) || authTag(16) || AES-256-GCM(text, key, iv, aad)
```

- 用**独立派生密钥**（salt/info 与整页密文不同），块密文与页密文互不通用；
- AAD 绑定了文档/任务/页/块四个值 → 密文**不能**跨文档、跨页、跨块位置重用（挪位置就解密失败）；
- 解密时校验长度范围（28~1048604 字节），失败抛 `storage_failed`。

## 3.3 事务里的读写顺序

`replaceChunks` 的流程：

```
1. 结构校验（内存里先做，不合法直接 database_failed）
   - 块数 ≤ 4096
   - chunkIndex 必须是 0..N-1 连续（new Set 去重后个数==总数，且逐个 == index）
   - pageNumber 是 1..200 整数
   - text 非空、≤1048576 码点
   - 有向量就必须有 model+version
2. 先给每块生成密文（内存里）
3. BEGIN
   accessible(): SELECT ... FROM documents d JOIN document_acl a
                  WHERE d.id=$1 AND d.owner_id='local-demo' AND d.status='stored'
                    AND a.subject_id='local-demo' AND a.can_read
                  FOR UPDATE OF d          ← 锁住文档行
   - 查不到 → return false（一个块都不写，也不报错！）
   - DELETE FROM eap.document_chunks WHERE document_id=$1   ← 整篇删旧块
   - 逐条 INSERT 10 列
   COMMIT
```

**为什么先删再插？** 解析可能重跑。若只插不删，同一文档会累积新旧两批块（旧块 `chunk_index` 已被占用 → 主键冲突，或留下过期片段）。整篇替换保证「一个文档 = 当前这一批块」。

## 3.4 表上的约束与索引

- **主键** `(document_id, chunk_index)` → 定位块、整篇替换去重；
- **外键** `(job_id, document_id) → document_parse_jobs(id, document_id) ON DELETE RESTRICT` → 任务没删块就不能删；
- **CHECK**：`page_no 1..200`、`chunk_index 0..4095`、`(embedding IS NULL)=(embedding_model IS NULL)`（三者同空同有）；
- **索引**（给阶段 2 检索用）：
  - `btree(document_id, page_no)` — 按文档/页取块；
  - `gin(search_text gin_trgm_ops)` — **关键词路**（模糊匹配）；
  - `hnsw(embedding vector_cosine_ops)` — **向量路**（近邻检索）。
- **权限**：`eap_v1_app` 只有 `SELECT/INSERT/DELETE`，**没有 UPDATE**（集成测试专门断言改块会报 `42501`）。

---

# 4. 一条数据从文本到落库的完整旅程（带真实值）

假设文档 `id=doc-a1…`，解析任务 `job=c3…`，共 2 页。第 1 页产出 1 块，第 2 页是按例 C 的那个 5 段页。

**分块后（内存）：**
```
[{pageNumber:1, chunkIndex:0, text:"<第1页正文>"},
 {pageNumber:2, chunkIndex:1, text:"P1\nP2"},      // 301字
 {pageNumber:2, chunkIndex:2, text:"…tail\nP3\nP4"},// 362字
 {pageNumber:2, chunkIndex:3, text:"…tail\nP5"}]    // 211字
```

**嵌入后：** 每个 `text` 得到 512 个 float，`embeddingModel="Xenova/bge-small-zh-v1.5"`、`embeddingVersion="local-cls-normalized-v1"`。

**加密后：** 每个 `text` → `text_cipher` 字节串。

**INSERT 进 `document_chunks`（以 chunkIndex=1 那行为例）：**

| 列 | 值 |
|---|---|
| document_id | `doc-a1…` |
| job_id | `c3…` |
| page_no | `2` |
| chunk_index | `1` |
| text_cipher | `<iv+tag+密文的字节串>` |
| search_text | `P1\nP2`（明文，301 字） |
| char_count | `301` |
| embedding | `[0.013,-0.21,0.004,…]`（512 个数） |
| embedding_model | `Xenova/bge-small-zh-v1.5` |
| embedding_version | `local-cls-normalized-v1` |

阶段 2 检索时：关键词路读 `search_text`，向量路读 `embedding`，两路 RRF 融合后按 `(document_id, chunk_index, page_no)` 定位，再用 `text_cipher` 解出原句给答案引用。

---

# 5. 结果不对怎么判断 + 怎么调

## 5.1 排障决策树（先看现象，再查表）

| 现象 | 最可能原因 | 查什么（SQL/日志） | 怎么修 |
|---|---|---|---|
| `document_chunks` **0 行** | 解析没成功 | `SELECT status FROM eap.document_parse_jobs` | 若非 succeeded，先修解析 |
| `document_chunks` **0 行** | 归属/ACL 不符 → `accessible()` 返回 false（**静默**） | `SELECT owner_id,status FROM eap.documents`；`SELECT * FROM eap.document_acl` | owner 必须是 `local-demo`、status=`stored`、ACL 有 `can_read` |
| `document_chunks` **0 行** | 整页无文本（no_text） | `SELECT extraction_status FROM eap.document_pages` | 扫描件/图片 PDF 无文本层，属预期 |
| `document_chunks` **0 行** | 索引抛错被吞 | worker 日志 `分块索引未完成，逐页正文已保留。` | 看堆栈定位（多在 replaceChunks 校验或 DB） |
| 有块但 **embedding 全 NULL** | 嵌入失败 → 降级纯关键词 | 日志 `语义指纹生成失败，分块已按纯关键词索引。` | 查 `EMBEDDING_HOST` 可达性（被墙→`hf-mirror`）、模型是否已下载到 `cacheDir`、维度 |
| INSERT 报 **维度不符** | 配置维度 ≠ 列 `vector(512)` | 看报错 `expected 512 dimensions` | 改 `EMBEDDING_DIMENSIONS=512` 或迁移改列（换模型常见坑） |
| 整批被拒 `database_failed` | 结构校验不过 | 代码/数据：chunkIndex 是否 0 连续、page 是否越界、text 是否空 | 属代码 bug；页数 >200 也会触发 |
| 有块但**页数 >200 的页面缺块** | `page_no CHECK 1..200` | 文档页数 | 超 200 页资料当前模型不支持 |
| 检索召回**太碎/太粗** | 块大小不合适 | — | 调 `CHUNK_MAX_CHARS` |
| 关键词**漏召回**（正好在切口） | 重叠不足 | — | 调大 `CHUNK_OVERLAP_CHARS` |
| 重跑后**数量对不上** | 整篇替换是「先删后插」 | `SELECT count(*), max(created_at)` | 事务失败会回滚保留旧数据；成功则 created_at 更新 |

> **重点提醒**：解析成功与索引成功是**解耦**的（[worker-task.ts](file:///Users/qihaibing/Documents/Trae/enterprise-agent-platform/src/modules/parsing/worker-task.ts#L49-L56) 用 try/catch 吞掉索引异常）。所以「任务 succeeded 但 chunks 空/无向量」不会反映在任务状态里，**只能靠 worker stdout 日志 + 直接查表**。这是刻意的取舍：正文落库才是成功，索引是增值品。

## 5.2 可调参数一览

| 参数 | 位置 | 默认 | 调大 | 调小 |
|---|---|---|---|---|
| `CHUNK_MAX_CHARS` | [chunking.ts](file:///Users/qihaibing/Documents/Trae/enterprise-agent-platform/src/modules/qa/chunking.ts#L2) | 400 | 块更少更粗，上下文更全，但定位更模糊 | 块更多更细，定位准，但可能语义不全 |
| `CHUNK_OVERLAP_CHARS` | [chunking.ts](file:///Users/qihaibing/Documents/Trae/enterprise-agent-platform/src/modules/qa/chunking.ts#L3) | 60 | 搭接更多，切口漏召回更少，但冗余/存储增加 | 减小则搭接少，0 则无重叠 |
| `EMBEDDING_BATCH` | [indexing.ts](file:///Users/qihaibing/Documents/Trae/enterprise-agent-platform/src/modules/qa/indexing.ts#L7) | 32 | 吞吐高、内存占用大 | 更省内存、更慢 |
| `CHUNK_MAX_COUNT` | [chunking.ts](file:///Users/qihaibing/Documents/Trae/enterprise-agent-platform/src/modules/qa/chunking.ts#L4) | 4096 | 受 DB `chunk_index 0..4095` 限制，改需同步迁移 | — |
| `EMBEDDING_DIMENSIONS` | [config.ts](file:///Users/qihaibing/Documents/Trae/enterprise-agent-platform/src/db/config.ts#L20-L59) | 512 | **必须 == 列维度 512**，否则写入失败 | 同上 |
| `EMBEDDING_PROVIDER/MODEL/HOST/CACHE_DIR` | 同 config | local / bge-small / hf / ~/.cache | 见 [.env.example](file:///Users/qihaibing/Documents/Trae/enterprise-agent-platform/.env.example) | — |

## 5.3 常用排查 SQL

```sql
-- 某文档有哪些块、每页几块
SELECT page_no, count(*), min(char_count), max(char_count)
FROM eap.document_chunks WHERE document_id = $1
GROUP BY page_no ORDER BY page_no;

-- 有多少块没有向量（降级了多少）
SELECT count(*) FILTER (WHERE embedding IS NULL) AS no_vec, count(*) AS total
FROM eap.document_chunks WHERE document_id = $1;

-- 向量维度是否 512
SELECT vector_dims(embedding), count(*) FROM eap.document_chunks
WHERE document_id = $1 GROUP BY 1;

-- 关键词路能否命中
SELECT chunk_index, page_no, left(search_text, 40)
FROM eap.document_chunks
WHERE document_id = $1 AND search_text ILIKE '%缺陷检测%';
```

---

## 一句话总结整条链

```
publish 成功（逐页密文正文入 document_pages）
  → chunkPages：按空行段落「装箱」，超长段硬切+60字重叠，产出跨页全局连续的 chunkIndex
  → embedder.embed：每块算 512 维向量（32 一批）
  → replaceChunks：加密正文 + 明文 search_text + 向量 → 事务内 ACL 复查、整篇删旧插新
  → 任一步失败都不改写「解析成功」，最多退化为纯关键词（信息只在 worker 日志里）
检索侧（阶段2）：search_text 走 pg_trgm 关键词路，embedding 走 pgvector 向量路，RRF 融合
```

---

## 附：配图与可编辑源

上文三张配图存于 `docs/architecture/images/`：

| 图 | 文件 | 对应章节 |
|---|---|---|
| 三张表数据全景 | `01-data-panorama.png` | 第 0 节 |
| 分块算法三算例 | `02-chunking-algorithm.png` | 第 1.3 节 |
| 落库事务与降级 | `03-persist-and-degrade.png` | 第 3 节 |

可编辑源：`docs/architecture/images/chunking-diagrams.drawio`（draw.io 打开，含 3 页：数据全景 / 分块算法 / 落库与降级），改图后重新导出同名 PNG 覆盖即可。
