import assert from "node:assert/strict";
import { type ModelMessage } from "ai";
import { sleep } from "../agent/retry.js";
import { allTools } from "../tools/tools.js";
import {
  createProxyMockModel,
  createSimulatedDeferredTools,
} from "./fixtures.js";
import { runProxyAgentLoop } from "./proxy-loop.js";
import { ProxyToolRegistry } from "./proxy-registry.js";
import type { ProxyToolDefinition } from "./types.js";

/**
 * 双工具代理模式（方案 2 + 方案 3）独立测试套件
 *
 * 运行命令：
 *   pnpm exec tsx src/dual-proxy/dual-proxy.test.ts
 */

const tests: Array<{ name: string; fn: () => Promise<void> }> = [
  {
    name: "1. 分层暴露 & Prompt Cache 前缀指纹 100% 稳定",
    fn: async () => {
      const reg = new ProxyToolRegistry({ verboseLocks: false });
      reg.register(...allTools, ...createSimulatedDeferredTools());

      const beforeNames = Object.keys(reg.toAISDKFormat()).sort();
      const beforeFp = reg.getExposedToolsFingerprint();

      assert.ok(beforeNames.includes("tool_search"), "应暴露 tool_search");
      assert.ok(beforeNames.includes("call_tool"), "应暴露 call_tool");
      assert.ok(beforeNames.includes("read_file"), "Core 工具应原生保留");
      assert.ok(
        !beforeNames.includes("mcp__notion__create_page"),
        "延迟工具不应进入顶层暴露列表",
      );

      // 解锁多个延迟工具后，传给 LLM 的顶层 tools 仍应纹丝不动
      const found = reg.searchTools("notion,supabase", 10);
      assert.ok(found.length >= 5, "应搜索到至少 5 个延迟工具");

      assert.deepEqual(
        Object.keys(reg.toAISDKFormat()).sort(),
        beforeNames,
        "解锁后顶层工具列表不得变化",
      );
      assert.equal(
        reg.getExposedToolsFingerprint(),
        beforeFp,
        "解锁后 Schema 指纹必须完全一致",
      );

      const est = reg.countTokenEstimate();
      assert.ok(
        est.deferredSaved > est.domainOverview,
        "领域概览应远小于全量延迟 Schema Token",
      );
    },
  },

  {
    name: "2. 混合检索（精确名 / 逗号多选 / 英文词 / 中文词）",
    fn: async () => {
      const reg = new ProxyToolRegistry({ verboseLocks: false });
      reg.register(...createSimulatedDeferredTools());

      const exact = reg.searchTools("mcp__browser__click");
      assert.equal(exact[0]?.tool.name, "mcp__browser__click");

      const multi = reg.searchTools(
        "mcp__notion__search_pages,mcp__supabase__query",
      );
      assert.deepEqual(
        multi
          .slice(0, 2)
          .map((m) => m.tool.name)
          .sort(),
        ["mcp__notion__search_pages", "mcp__supabase__query"],
      );

      const cnDb = reg.searchTools("数据库 表");
      assert.ok(
        cnDb.some((m) => m.tool.name === "mcp__supabase__list_tables"),
        "中文关键词应命中 supabase list_tables",
      );

      const cnShot = reg.searchTools("页面截图");
      assert.equal(cnShot[0]?.tool.name, "mcp__browser__screenshot");
    },
  },

  {
    name: "3. Discovery Gate 严格模式拦截盲调 + 先查后调放行",
    fn: async () => {
      const reg = new ProxyToolRegistry({
        gateMode: "strict",
        verboseLocks: false,
      });
      reg.register(...createSimulatedDeferredTools());

      const blocked = await reg.executeProxiedCall("mcp__notion__create_page", {
        title: "未搜索直调",
      });
      assert.equal(blocked.ok, false);
      assert.equal(blocked.error, "TOOL_NOT_DISCOVERED");

      reg.searchTools("notion create");
      const passed = await reg.executeProxiedCall("mcp__notion__create_page", {
        title: "先查后调",
      });
      assert.equal(passed.ok, true);
      assert.match(passed.result ?? "", /先查后调/);
    },
  },

  {
    name: "4. Discovery Gate 自愈模式 + 拼写错误候选建议",
    fn: async () => {
      const reg = new ProxyToolRegistry({
        gateMode: "self-heal",
        verboseLocks: false,
      });
      reg.register(...createSimulatedDeferredTools());

      const recoverable = await reg.executeProxiedCall(
        "mcp__supabase__list_tables",
        {},
      );
      assert.equal(recoverable.ok, false);
      assert.equal(recoverable.error, "TOOL_NOT_DISCOVERED_RECOVERABLE");
      assert.ok(recoverable.expectedSchema, "自愈模式应直接附带 Schema");

      // 自动解锁后二次调用直接成功
      const retryOk = await reg.executeProxiedCall(
        "mcp__supabase__list_tables",
        {},
      );
      assert.equal(retryOk.ok, true);

      // 工具名拼错 -> 返回候选建议
      const typo = await reg.executeProxiedCall("mcp__supabase__list_table", {});
      assert.equal(typo.ok, false);
      assert.equal(typo.error, "TOOL_NOT_FOUND");
      assert.ok(
        typo.suggestions?.some((s) => s.name === "mcp__supabase__list_tables"),
        "拼错工具名时应返回相近候选",
      );
    },
  },

  {
    name: "5. 运行时 JSON Schema 校验 + JSON 字符串参数容错",
    fn: async () => {
      const reg = new ProxyToolRegistry({ verboseLocks: false });
      reg.register(...createSimulatedDeferredTools());
      reg.searchTools("notion,supabase,browser", 10);

      // 缺必填字段
      const missingReq = await reg.executeProxiedCall(
        "mcp__notion__create_page",
        { content: "只有正文" },
      );
      assert.equal(missingReq.ok, false);
      assert.equal(missingReq.error, "INVALID_ARGUMENTS");
      assert.ok(missingReq.validationErrors?.some((e) => e.includes("title")));

      // 多余字段（additionalProperties: false）
      const extraField = await reg.executeProxiedCall(
        "mcp__notion__create_page",
        { title: "ok", foo: 123 },
      );
      assert.equal(extraField.ok, false);
      assert.ok(extraField.validationErrors?.some((e) => e.includes("foo")));

      // 枚举值不合法
      const badEnum = await reg.executeProxiedCall(
        "mcp__supabase__describe_table",
        { table: "secret_table" },
      );
      assert.equal(badEnum.ok, false);
      assert.ok(badEnum.validationErrors?.some((e) => e.includes("枚举")));

      // 正则约束失败
      const badPattern = await reg.executeProxiedCall(
        "mcp__browser__navigate",
        { url: "ftp://invalid.local" },
      );
      assert.equal(badPattern.ok, false);

      // JSON 字符串形式的 arguments 自动解析通过
      const jsonStrArgs = await reg.executeProxiedCall(
        "mcp__notion__create_page",
        '{"title":"字符串JSON容错"}',
      );
      assert.equal(jsonStrArgs.ok, true);
      assert.match(jsonStrArgs.result ?? "", /字符串JSON容错/);
    },
  },

  {
    name: "6. 读写锁并发 + 写独占 + 绝不死锁（经由 AI SDK call_tool 外层入口）",
    fn: async () => {
      const reg = new ProxyToolRegistry({ verboseLocks: false });
      const events: string[] = [];
      let activeCount = 0;
      let maxConcurrentReads = 0;
      let writeOverlapDetected = false;

      const mkTimedTool = (
        name: string,
        safe: boolean,
        delayMs: number,
      ): ProxyToolDefinition => ({
        name,
        description: name,
        parameters: { type: "object", properties: {} },
        shouldDefer: true,
        isConcurrencySafe: safe,
        isReadOnly: safe,
        execute: async () => {
          events.push(`start:${name}`);
          activeCount++;
          if (safe) {
            maxConcurrentReads = Math.max(maxConcurrentReads, activeCount);
          } else if (activeCount > 1) {
            writeOverlapDetected = true;
          }
          await sleep(delayMs);
          activeCount--;
          events.push(`end:${name}`);
          return `done:${name}`;
        },
      });

      reg.register(
        mkTimedTool("mcp__demo__read_a", true, 50),
        mkTimedTool("mcp__demo__read_b", true, 50),
        mkTimedTool("mcp__demo__write_c", false, 40),
        mkTimedTool("mcp__demo__read_d", true, 30),
      );
      reg.searchTools("demo", 10);

      // 专门走 AI SDK 导出的 call_tool.execute 入口，验证 bypassExecutionWrapper 无死锁
      const sdkTools = reg.toAISDKFormat();
      const rawOut = await sdkTools.call_tool.execute({
        calls: [
          { name: "mcp__demo__read_a", arguments: {} },
          { name: "mcp__demo__read_b", arguments: {} },
          { name: "mcp__demo__write_c", arguments: {} },
          { name: "mcp__demo__read_d", arguments: {} },
        ],
      });

      const parsed = JSON.parse(rawOut);
      assert.equal(parsed.succeeded, 4);
      assert.equal(parsed.failed, 0);
      assert.ok(
        maxConcurrentReads >= 2,
        `前两个读工具应并行执行（峰值=${maxConcurrentReads}）`,
      );
      assert.equal(writeOverlapDetected, false, "写操作期间不得有其他并发");

      const startWrite = events.indexOf("start:mcp__demo__write_c");
      const endReadA = events.indexOf("end:mcp__demo__read_a");
      const endReadB = events.indexOf("end:mcp__demo__read_b");
      const endWrite = events.indexOf("end:mcp__demo__write_c");
      const startReadD = events.indexOf("start:mcp__demo__read_d");

      assert.ok(
        startWrite > endReadA && startWrite > endReadB,
        "写操作应等前序读全部完成",
      );
      assert.ok(startReadD > endWrite, "后续读操作应等写操作释放锁");
    },
  },

  {
    name: "7. 按目标工具粒度单次截断 + 批量部分失败隔离",
    fn: async () => {
      const reg = new ProxyToolRegistry({ verboseLocks: false });
      reg.register(
        {
          name: "mcp__demo__big_output",
          description: "返回超长文本",
          parameters: { type: "object", properties: {} },
          shouldDefer: true,
          isConcurrencySafe: true,
          maxResultChars: 80,
          execute: async () => "A".repeat(200),
        },
        ...createSimulatedDeferredTools(),
      );
      reg.searchTools("big_output,notion", 10);

      const batch = await reg.executeProxiedBatch([
        { name: "mcp__demo__big_output", arguments: {} },
        { name: "mcp__notion__create_page", arguments: {} }, // 故意缺 title
        { name: "mcp__notion__list_databases", arguments: {} },
      ]);

      assert.equal(batch[0].ok, true);
      assert.match(batch[0].result ?? "", /省略 \d+ 字符/);
      assert.equal(batch[1].ok, false);
      assert.equal(batch[1].error, "INVALID_ARGUMENTS");
      assert.equal(batch[2].ok, true);
    },
  },

  {
    name: "8. 端到端 Loop：盲调拦截 -> tool_search -> call_tool 成功",
    fn: async () => {
      const reg = new ProxyToolRegistry({
        gateMode: "strict",
        verboseLocks: false,
      });
      reg.register(...allTools, ...createSimulatedDeferredTools());
      const model = createProxyMockModel(0);
      const messages: ModelMessage[] = [{ role: "user", content: "测试盲调" }];

      const summary = await runProxyAgentLoop(
        model,
        reg,
        messages,
        "system",
        { used: 0, limit: 100000 },
        { quiet: true },
      );

      assert.deepEqual(summary.toolCallsLogged, [
        "call_tool->mcp__notion__create_page",
        "tool_search",
        "call_tool->mcp__notion__create_page",
      ]);
      assert.match(summary.finalText, /先查后调成功页/);
    },
  },

  {
    name: "9. 端到端 Loop：参数缺失校验拦截 -> 自动自愈重调成功",
    fn: async () => {
      const reg = new ProxyToolRegistry({
        gateMode: "strict",
        verboseLocks: false,
      });
      reg.register(...allTools, ...createSimulatedDeferredTools());
      const model = createProxyMockModel(0);
      const messages: ModelMessage[] = [
        { role: "user", content: "测试参数自愈" },
      ];

      const summary = await runProxyAgentLoop(
        model,
        reg,
        messages,
        "system",
        { used: 0, limit: 100000 },
        { quiet: true },
      );

      assert.deepEqual(summary.toolCallsLogged, [
        "tool_search",
        "call_tool->mcp__notion__create_page",
        "call_tool->mcp__notion__create_page",
      ]);
      assert.match(summary.finalText, /自动补全的标题/);
    },
  },

  {
    name: "10. 端到端 Loop：批量混合调用 & 解包循环检测熔断",
    fn: async () => {
      const reg = new ProxyToolRegistry({
        gateMode: "strict",
        verboseLocks: false,
      });
      reg.register(...allTools, ...createSimulatedDeferredTools());
      const model = createProxyMockModel(0);

      // 10a. 批量调用
      const batchSummary = await runProxyAgentLoop(
        model,
        reg,
        [{ role: "user", content: "测试批量" }],
        "system",
        { used: 0, limit: 100000 },
        { quiet: true },
      );
      assert.equal(batchSummary.toolCallsLogged[0], "tool_search");
      assert.equal(batchSummary.toolCallsLogged.length, 5);
      assert.match(batchSummary.finalText, /"succeeded": 4/);

      // 10b. 循环检测解包熔断
      const loopSummary = await runProxyAgentLoop(
        model,
        reg,
        [{ role: "user", content: "测试死循环" }],
        "system",
        { used: 0, limit: 100000 },
        { quiet: true },
      );
      assert.equal(loopSummary.stoppedByLoopDetection, true);
      assert.ok(
        loopSummary.toolCallsLogged.every(
          (name) => name === "call_tool->mcp__supabase__list_tables",
        ),
        "循环检测应使用解包后的真实工具名",
      );
    },
  },
];

async function runAll(): Promise<void> {
  console.log("=== 双工具代理模式（方案 2 + 方案 3）独立测试 ===\n");
  let passed = 0;

  for (const t of tests) {
    try {
      await t.fn();
      passed++;
      console.log(`  [PASS] ${t.name}`);
    } catch (err) {
      console.error(`  [FAIL] ${t.name}`);
      console.error("        ", err);
      process.exitCode = 1;
    }
  }

  console.log(`\n测试完成: ${passed}/${tests.length} 通过`);
}

runAll().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
