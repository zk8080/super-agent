# 双工具代理模式（方案 2 + 方案 3）

在不改动项目原有代码的前提下，独立实现的 **分层混合 + 严格双工具代理（`tool_search` + `call_tool`）** 模块。

## 推荐阅读顺序（按步骤一眼看懂）

| 顺序 | 文件 | 职责 |
|---|---|---|
| 0 | `types.ts` | 核心接口与错误码定义（门禁模式、代理调用结果等） |
| 1 | `schema-validator.ts` | 运行时 JSON Schema 校验 + JSON 字符串参数容错 |
| 2 | `rw-lock.ts` | FIFO 公平读写锁（读并发、写独占、不饿死写操作） |
| 3 | `search.ts` | 混合检索打分（精确名 + 逗号多选 + 中英文分词）+ 精简领域概览 |
| 4 | `proxy-registry.ts` | **核心编排**：固定暴露层、门禁、校验、批量调用与锁下沉 |
| 5 | `proxy-loop.ts` | 代理感知的 Agent Loop（固定 `tools` 保护 Prompt Cache + 解包循环检测） |
| 6 | `fixtures.ts` | 模拟 MCP 工具集 + 离线 `ProxyMockModel` |
| 7 | `cli.ts` | 交互式 CLI 入口（支持真实模型与 `--mock`） |
| 8 | `dual-proxy.test.ts` | 独立测试文件（10 项核心断言） |

## 一次工具调用的数据流

```text
LLM (tools 列表全程固定 = Core原生工具 + tool_search + call_tool)
  │
  ├─ 1) tool_search({ query }) ──▶ search.ts 混合打分 ──▶ 记录 discoveredTools + 返回 Schema
  │
  └─ 2) call_tool({ name, arguments } 或 { calls: [...] })
          │  (bypassExecutionWrapper: 跳过外层静态锁，防止嵌套死锁)
          ▼
     proxy-registry.ts
          ├─ 检查 1：禁止递归调元工具 & 工具存在性（拼错返回 Top-3 候选）
          ├─ 检查 2：Discovery Gate 门禁（strict 拒绝 / self-heal 解锁并返 Schema）
          ├─ 检查 3：schema-validator.ts 校验参数（失败返回结构化自愈提示）
          └─ 执行 4：rw-lock.ts 按真实目标工具加共享锁/独占锁 + 目标粒度单次截断
```

## `runProxyAgentLoop` 主循环流程图

对应代码：`proxy-loop.ts` + `proxy-registry.ts`

```mermaid
flowchart TD
    Start["用户输入写入 messages 数组"] --> Freeze["固定生成一次 fixedTools (Core + tool_search + call_tool)"]
    Freeze --> Loop{"step < MAX_STEPS (15)?"}
    Loop -- "否" --> EndMax["达到最大步数，强制停止"]
    Loop -- "是" --> CallLLM["streamText(system, fixedTools, messages) + 失败自动退避重试"]

    CallLLM --> Stream{"流式事件 fullStream"}
    Stream -- "text-delta" --> Print["实时打印文本"]
    Stream -- "tool-call" --> Unpack["解包 call_tool->真实工具名 + 循环检测"]
    Unpack --> Breaker{"触发严重熔断?"}
    Breaker -- "是" --> EndLoop["循环熔断，立即停止"]
    Breaker -- "否" --> Exec["本地执行: 门禁 -> Schema校验 -> FairRWLock加锁 -> 截断"]
    Exec --> Result["产生 tool-result 并记录到循环检测器"]

    Print --> Append["messages.push(...stepResponse.messages)"]
    Result --> Append

    Append --> Budget{"Token 超出 budget.limit?"}
    Budget -- "是" --> EndBudget["预算耗尽，强制停止"]
    Budget -- "否" --> HasTool{"本步有 tool-call?"}
    HasTool -- "是" --> Loop
    HasTool -- "否" --> Done["本轮完成，返回等待下一次用户输入"]
```

## 真实示例：每一步执行与上下文流转

示例请求：**「查数据库有哪些表，并在 Notion 新建一篇《表清单》页面」**（假设 Step 2 中模型故意漏传了一次必填项 `title`，演示参数校验自愈）。

### 时序总览

```mermaid
sequenceDiagram
    participant U as 用户 / CLI
    participant L as ProxyLoop (messages[])
    participant M as LLM (固定 fixedTools)
    participant R as ProxyRegistry (门禁/校验/锁)

    U->>L: 写入 user 消息，冻结 fixedTools (指纹 a9076983)

    Note over L,R: Step 1: 先搜工具
    L->>M: system + fixedTools + messages[0]
    M-->>L: tool-call: tool_search("supabase,notion")
    L->>R: 混合打分命中 6 个工具，写入 discoveredTools
    R-->>L: tool-result: 6 个工具完整 Schema
    Note right of L: messages[] 追加 [assistant, tool]

    Note over L,R: Step 2: 批量调用 + 部分失败自愈
    L->>M: system + fixedTools (Cache命中) + messages[0..2]
    M-->>L: tool-call: call_tool(calls: [list_tables, create_page(缺title)])
    L->>R: list_tables 获取共享锁成功 / create_page 校验失败返回 INVALID_ARGUMENTS
    R-->>L: tool-result: [0] 3张表 + [1] 缺 title & expectedSchema
    Note right of L: messages[] 追加 [assistant, tool]

    Note over L,R: Step 3: 参数自愈 + 独占写执行
    L->>M: system + fixedTools (Cache命中) + messages[0..4]
    M-->>L: tool-call: call_tool(create_page, {title:"表清单", content:"..."})
    L->>R: 校验通过 -> FairRWLock 获取独占锁串行执行 -> 截断
    R-->>L: tool-result: 已创建 Notion 页面《表清单》
    Note right of L: messages[] 追加 [assistant, tool]

    Note over L,R: Step 4: 最终回复，退出 Loop
    L->>M: system + fixedTools (Cache命中) + messages[0..6]
    M-->>L: 纯文本汇总（无 tool-call）
    Note right of L: messages[] 追加 [assistant]，!hasToolCall -> break
    L-->>U: 流式输出最终答案
```

### 逐步上下文快照对照

| 阶段 | 发给 LLM 的固定前缀 | `messages[]` 新增内容 | Registry / 锁状态 | Loop 下一步 |
|---|---|---|---|---|
| **Init** | `system`(领域概览) + `fixedTools`(14个, 指纹 `a9076983`) | `[0] user`: 查表 + 建 Notion 页 | `discoveredTools`: 0 个；锁空闲 | 进入 `while` |
| **Step 1** | **不变**（Cache 命中） | `[1] assistant`: `tool_search("supabase,notion")`<br>`[2] tool`: 6 个工具完整 Schema | `discoveredTools`: 6 个；元工具跳过外层锁 | `hasToolCall=true` → 继续 |
| **Step 2** | **不变**（Cache 命中） | `[3] assistant`: `call_tool({ calls: [list_tables, create_page(缺title)] })`<br>`[4] tool`: `[0] ✅ 3张表 \| [1] ❌ 缺 title + Schema` | `list_tables` 走共享锁；`create_page` 校验早退不占锁 | `hasToolCall=true` → 继续 |
| **Step 3** | **不变**（Cache 命中） | `[5] assistant`: `call_tool(create_page, { title:"表清单", content:"..." })`<br>`[6] tool`: `✅ 已创建 Notion 页面:《表清单》` | `create_page` 走**独占锁**串行执行 + 目标粒度截断 | `hasToolCall=true` → 继续 |
| **Step 4** | **不变**（Cache 命中） | `[7] assistant`: 汇总 3 张表与建页结果（纯文本） | `discoveredTools`: 6 个（跨轮保留）；锁空闲 | `!hasToolCall` → `break` |

### 上下文流转的 3 条核心规律

1. **头部永远不动（保护 Prompt Cache）**：每次 `streamText` 传入的 `system` 与 `fixedTools` 全程一字不变，KV Cache 前缀每一步都能命中。
2. **上下文靠 `messages[]` 只增不改地滚雪球**：Vercel AI SDK 自动在本地跑完当前步的工具并打包 `stepResponse.messages`，Loop 只需 `messages.push(...stepResponse.messages)` 再喂给下一步。
3. **Schema 与状态分开放**：`tool_search` 查出的参数 Schema 作为普通 `tool-result` 放进 `messages[]` 给模型看；已解锁清单 `discoveredTools` 保存在 `ProxyToolRegistry` 内存里，跨步、跨轮持续有效。

## 本地测试命令

```bash
# 1. 运行独立自动化测试（10 项全链路断言，无需 API Key）
pnpm exec tsx src/dual-proxy/dual-proxy.test.ts

# 2. 离线交互体验（严格门禁 / 自愈门禁）
pnpm exec tsx src/dual-proxy/cli.ts --mock
pnpm exec tsx src/dual-proxy/cli.ts --mock --gate=self-heal

# 3. 真实大模型实测（读取根目录 .env 中的 OPENAI_API_KEY）
pnpm exec tsx src/dual-proxy/cli.ts

# 4. 真实模型一键管道快测
printf "帮我查一下数据库里有哪些表，再看看 users 表的结构\n/stats\nexit\n" | pnpm exec tsx src/dual-proxy/cli.ts
```
