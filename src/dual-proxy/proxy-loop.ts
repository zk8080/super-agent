import { streamText, type ModelMessage } from "ai";
import {
  detect,
  recordCall,
  recordResult,
  resetHistory,
} from "../agent/loop-detection.js";
import { calculateDelay, isRetryable, sleep } from "../agent/retry.js";
import type { ProxyToolRegistry } from "./proxy-registry.js";
import { isPlainObject } from "./schema-validator.js";
import type { BudgetState, LoopRunSummary } from "./types.js";

/**
 * Step 5：代理感知的 Agent Loop
 *
 * 与原 src/agent/loop.ts 的两处关键区别：
 * 1. 循环开始前固定导出一次 tools（不再每步动态扩容，保护 Prompt Cache 前缀）；
 * 2. 对 call_tool（含批量 calls）解包出真实目标名 call_tool->xxx 再送入循环检测与日志。
 */

const MAX_STEPS = 15;
const MAX_RETRIES = 3;

interface UnpackedCall {
  displayName: string;
  input: unknown;
}

export function unpackToolCallsForDetection(
  toolName: string,
  input: unknown,
): UnpackedCall[] {
  if (toolName !== "call_tool" || !isPlainObject(input)) {
    return [{ displayName: toolName, input }];
  }

  if (Array.isArray(input.calls)) {
    return input.calls.map((c) => {
      if (isPlainObject(c) && typeof c.name === "string") {
        return {
          displayName: `call_tool->${c.name}`,
          input: c.arguments ?? {},
        };
      }
      return { displayName: "call_tool->invalid", input: c };
    });
  }

  if (typeof input.name === "string") {
    return [
      {
        displayName: `call_tool->${input.name}`,
        input: input.arguments ?? {},
      },
    ];
  }

  return [{ displayName: "call_tool", input }];
}

export async function runProxyAgentLoop(
  model: any,
  registry: ProxyToolRegistry,
  messages: ModelMessage[],
  system: string,
  budget: BudgetState,
  options: { quiet?: boolean } = {},
): Promise<LoopRunSummary> {
  let step = 0;
  let stoppedByLoopDetection = false;
  let stoppedByBudget = false;
  let finalText = "";
  const toolCallsLogged: string[] = [];

  resetHistory();

  // 整场对话固定使用同一份 tools Schema
  const fixedTools = registry.toAISDKFormat();
  const log = (...args: unknown[]) => {
    if (!options.quiet) console.log(...args);
  };

  while (step < MAX_STEPS) {
    step++;
    log(`\n--- Step ${step} ---`);

    let hasToolCall = false;
    let fullText = "";
    let shouldBreak = false;
    const unpackedByCallId = new Map<string, UnpackedCall[]>();
    let stepResponse: Awaited<ReturnType<typeof streamText>["response"]>;
    let stepUsage: Awaited<ReturnType<typeof streamText>["usage"]>;

    for (let attempt = 1; ; attempt++) {
      try {
        const result = streamText({
          model,
          system,
          tools: fixedTools,
          messages,
          maxRetries: 0,
          onError: () => {},
        });

        for await (const part of result.fullStream) {
          switch (part.type) {
            case "text-delta":
              if (!options.quiet) process.stdout.write(part.text);
              fullText += part.text;
              break;

            case "tool-call": {
              hasToolCall = true;
              const unpacked = unpackToolCallsForDetection(
                part.toolName,
                part.input,
              );
              unpackedByCallId.set(part.toolCallId, unpacked);

              for (const u of unpacked) {
                toolCallsLogged.push(u.displayName);
                log(`  [调用: ${u.displayName}(${JSON.stringify(u.input)})]`);

                const detection = detect(u.displayName, u.input);
                if (detection.stuck) {
                  log(`  ${detection.message}`);
                  if (detection.level === "critical") {
                    shouldBreak = true;
                  } else {
                    messages.push({
                      role: "user" as const,
                      content: `[系统提醒] ${detection.message}。请换一个思路解决问题，不要重复同样的操作。`,
                    });
                  }
                }
                recordCall(u.displayName, u.input);
              }
              break;
            }

            case "tool-result": {
              log(`  [结果: ${JSON.stringify(part.output)}]`);
              const unpacked = unpackedByCallId.get(part.toolCallId) ?? [];
              for (const u of unpacked) {
                recordResult(u.displayName, u.input, part.output);
              }
              break;
            }
          }
        }

        stepResponse = await result.response;
        stepUsage = await result.usage;
        break;
      } catch (error) {
        if (attempt > MAX_RETRIES || !isRetryable(error as Error)) throw error;
        const delay = calculateDelay(attempt);
        log(`  [重试] 第 ${attempt}/${MAX_RETRIES} 次失败，${delay}ms 后重试...`);
        await sleep(delay);
        hasToolCall = false;
        fullText = "";
        shouldBreak = false;
        unpackedByCallId.clear();
      }
    }

    if (shouldBreak) {
      stoppedByLoopDetection = true;
      log("\n[循环检测触发，Agent 已停止]");
      break;
    }

    messages.push(...stepResponse!.messages);
    if (fullText) {
      finalText = fullText;
      log();
    }

    const inp = stepUsage?.inputTokens ?? 0;
    const out = stepUsage?.outputTokens ?? 0;
    budget.used += inp + out;
    const pct = Math.round((budget.used / budget.limit) * 100);
    log(`  [Token] ${budget.used}/${budget.limit} (${pct}%)`);
    if (budget.used > budget.limit) {
      stoppedByBudget = true;
      log("\n[Token 预算耗尽，强制停止]");
      break;
    }

    if (!hasToolCall) break;
    log("  → 继续下一步...");
  }

  const stoppedByMaxSteps =
    step >= MAX_STEPS && !stoppedByLoopDetection && !stoppedByBudget;
  if (stoppedByMaxSteps) {
    log("\n[达到最大步数限制，强制停止]");
  }

  return {
    steps: step,
    stoppedByLoopDetection,
    stoppedByBudget,
    stoppedByMaxSteps,
    finalText,
    toolCallsLogged,
  };
}
