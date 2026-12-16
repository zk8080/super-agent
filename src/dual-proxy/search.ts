import type { ProxyToolDefinition, SearchMatch } from "./types.js";

/**
 * Step 3：工具混合检索 + 领域分组概览
 *
 * 1. 检索能力：支持精确名、逗号多选（"notion,supabase"）、英文词、中文短语（带 2-gram 召回）。
 * 2. System Prompt 减负：把延迟工具按 domain 分组汇总，不再逐条塞进 System Prompt。
 */

export function inferToolDomain(tool: ProxyToolDefinition): string {
  if (tool.domain) return tool.domain;
  const mcpMatch = tool.name.match(/^mcp__([^_]+)__/);
  if (mcpMatch) return mcpMatch[1];
  return "extension";
}

/** 中英文友好的轻量分词器 */
export function tokenizeQuery(query: string): string[] {
  const tokens = new Set<string>();
  const rawParts = query
    .toLowerCase()
    .split(/[\s,，、/\\:：;；|_-]+/)
    .filter(Boolean);

  for (const part of rawParts) {
    tokens.add(part);

    // 拆分中英文粘连（如 "notion创建" -> "notion" + "创建"）
    for (const word of part.match(/[a-z0-9]+/g) ?? []) {
      if (word.length >= 2) tokens.add(word);
    }

    for (const seg of part.match(/[\u4e00-\u9fff]+/g) ?? []) {
      tokens.add(seg);
      // 长度 > 2 的中文短语拆出 2-gram 提升召回（如 "页面截图" -> "页面", "面截", "截图"）
      if (seg.length > 2) {
        for (let i = 0; i < seg.length - 1; i++) {
          tokens.add(seg.slice(i, i + 2));
        }
      }
    }
  }

  return Array.from(tokens);
}

/** 对候选工具进行混合打分并返回 Top-K */
export function rankToolsByQuery(
  allTools: ProxyToolDefinition[],
  query: string,
  limit = 5,
): SearchMatch[] {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const candidates = allTools.filter(
    (t) => t.name !== "tool_search" && t.name !== "call_tool",
  );

  const exactPieces = new Set(
    trimmed
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
  const tokens = tokenizeQuery(trimmed);
  const scored: SearchMatch[] = [];

  for (const tool of candidates) {
    const nameLower = tool.name.toLowerCase();
    const nameSegments = nameLower.split(/[_-]+/).filter(Boolean);
    const hintLower = (tool.searchHint ?? "").toLowerCase();
    const descLower = tool.description.toLowerCase();
    const domainLower = inferToolDomain(tool).toLowerCase();

    let score = 0;

    // 精确工具名直出
    if (exactPieces.has(nameLower)) score += 1000;

    // 精确领域名命中（如 "notion,supabase"）
    for (const piece of exactPieces) {
      if (piece.length >= 2 && domainLower === piece) score += 120;
    }

    // 分词加权打分
    let matchedTokenCount = 0;
    for (const token of tokens) {
      let hit = false;
      if (nameSegments.includes(token) || domainLower === token) {
        score += 50;
        hit = true;
      } else if (nameLower.includes(token)) {
        score += 30;
        hit = true;
      }
      if (hintLower.includes(token)) {
        score += 20;
        hit = true;
      }
      if (descLower.includes(token)) {
        score += 15;
        hit = true;
      }
      if (hit) matchedTokenCount++;
    }

    // 多词全命中额外加权
    if (tokens.length > 1 && matchedTokenCount === tokens.length) {
      score += 35;
    }

    // 优先推荐延迟工具（Core 工具已直接暴露在顶层）
    if (score > 0 && tool.shouldDefer) {
      score += 5;
    }

    if (score > 0) scored.push({ tool, score });
  }

  scored.sort(
    (a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name),
  );
  return scored.slice(0, limit);
}

/** 按能力域统计延迟工具数量 */
export function summarizeDomains(
  deferredTools: ProxyToolDefinition[],
): Record<string, number> {
  const stats: Record<string, number> = {};
  for (const tool of deferredTools) {
    const domain = inferToolDomain(tool);
    stats[domain] = (stats[domain] ?? 0) + 1;
  }
  return stats;
}

/** 生成写进 System Prompt 的精简领域概览（替代逐条列出全部工具） */
export function buildDeferredDomainOverview(
  deferredTools: ProxyToolDefinition[],
): string {
  if (deferredTools.length === 0) return "";

  const byDomain = new Map<string, ProxyToolDefinition[]>();
  for (const tool of deferredTools) {
    const domain = inferToolDomain(tool);
    const list = byDomain.get(domain) ?? [];
    list.push(tool);
    byDomain.set(domain, list);
  }

  const lines: string[] = [];
  for (const [domain, list] of byDomain.entries()) {
    const sampleActions = list
      .slice(0, 4)
      .map((t) => t.name.replace(new RegExp(`^mcp__${domain}__`), ""))
      .join(", ");
    const suffix =
      list.length > 4 ? ` 等共 ${list.length} 个` : `（${list.length} 个）`;
    lines.push(`  - ${domain}: ${sampleActions}${suffix}`);
  }

  return (
    `\n以下扩展领域工具采用「双工具代理模式」按需加载（先用 tool_search 查 Schema，再用 call_tool 执行）：\n` +
    lines.join("\n")
  );
}
