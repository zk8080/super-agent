/**
 * Step 1：运行时 JSON Schema 校验 + 参数容错解析
 *
 * 为什么需要它？
 * 双工具代理模式下，call_tool 的 arguments 字段只是泛化 object，
 * 模型失去原生 Function Calling 的受限解码保护，容易漏传/错传参数。
 * 在真正执行工具前做一次轻量校验，失败时不抛异常，而是返回结构化纠错提示让模型自愈。
 */

export function isPlainObject(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getJsonType(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

/** 容错解析模型传入的参数：兼容 undefined / object / JSON 字符串 */
export function parseArgumentsInput(
  raw: unknown,
):
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; message: string } {
  if (raw === undefined || raw === null) {
    return { ok: true, value: {} };
  }

  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return { ok: true, value: {} };
    try {
      const parsed = JSON.parse(trimmed);
      if (!isPlainObject(parsed)) {
        return {
          ok: false,
          message: `arguments 解析后必须是 JSON 对象，实际为 ${getJsonType(parsed)}`,
        };
      }
      return { ok: true, value: parsed };
    } catch (err) {
      return {
        ok: false,
        message: `arguments 不是合法的 JSON 字符串: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  if (!isPlainObject(raw)) {
    return {
      ok: false,
      message: `arguments 必须是对象（object），实际为 ${getJsonType(raw)}`,
    };
  }

  return { ok: true, value: raw };
}

/** 轻量级递归 JSON Schema 校验器（零外部依赖） */
export function validateJsonSchema(
  schema: Record<string, unknown> | undefined,
  value: unknown,
  path = "arguments",
): string[] {
  if (!schema || typeof schema !== "object") return [];
  const errors: string[] = [];

  // 1. 组合分支：anyOf / oneOf
  if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) {
    const okAny = schema.anyOf.some(
      (sub) =>
        validateJsonSchema(sub as Record<string, unknown>, value, path)
          .length === 0,
    );
    if (!okAny) errors.push(`${path} 不满足 anyOf 中的任一 Schema 分支`);
  }

  if (Array.isArray(schema.oneOf) && schema.oneOf.length > 0) {
    const validCount = schema.oneOf.filter(
      (sub) =>
        validateJsonSchema(sub as Record<string, unknown>, value, path)
          .length === 0,
    ).length;
    if (validCount !== 1) {
      errors.push(
        `${path} 必须恰好满足 oneOf 中的一个分支（当前满足 ${validCount} 个）`,
      );
    }
  }

  // 2. 枚举值校验
  if (Array.isArray(schema.enum)) {
    const matched = schema.enum.some(
      (allowed) => JSON.stringify(allowed) === JSON.stringify(value),
    );
    if (!matched) {
      errors.push(
        `${path} 的值 ${JSON.stringify(value)} 不在允许的枚举范围内: ${JSON.stringify(schema.enum)}`,
      );
    }
  }

  // 3. 基础类型校验
  if (schema.type !== undefined) {
    const allowedTypes = Array.isArray(schema.type)
      ? schema.type
      : [schema.type];
    const actualType = getJsonType(value);
    const typeOk = allowedTypes.some((expected) => {
      if (expected === "integer") {
        return typeof value === "number" && Number.isInteger(value);
      }
      if (expected === "number") {
        return typeof value === "number" && !Number.isNaN(value);
      }
      return actualType === expected;
    });

    if (!typeOk) {
      errors.push(
        `${path} 类型错误：期望 ${allowedTypes.join(" | ")}，实际为 ${actualType}`,
      );
      return errors;
    }
  }

  // 4. 字符串约束
  if (typeof value === "string") {
    if (
      typeof schema.minLength === "number" &&
      value.length < schema.minLength
    ) {
      errors.push(`${path} 长度不能小于 ${schema.minLength}`);
    }
    if (
      typeof schema.maxLength === "number" &&
      value.length > schema.maxLength
    ) {
      errors.push(`${path} 长度不能大于 ${schema.maxLength}`);
    }
    if (typeof schema.pattern === "string") {
      try {
        if (!new RegExp(schema.pattern).test(value)) {
          errors.push(`${path} 不匹配正则 ${schema.pattern}`);
        }
      } catch {
        // 忽略非法正则
      }
    }
  }

  // 5. 数值约束
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) {
      errors.push(`${path} 不能小于 ${schema.minimum}`);
    }
    if (typeof schema.maximum === "number" && value > schema.maximum) {
      errors.push(`${path} 不能大于 ${schema.maximum}`);
    }
  }

  // 6. 数组约束
  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) {
      errors.push(`${path} 元素数量不能少于 ${schema.minItems}`);
    }
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
      errors.push(`${path} 元素数量不能多于 ${schema.maxItems}`);
    }
    if (schema.items && typeof schema.items === "object") {
      const itemSchema = schema.items as Record<string, unknown>;
      value.forEach((item, idx) => {
        errors.push(...validateJsonSchema(itemSchema, item, `${path}[${idx}]`));
      });
    }
  }

  // 7. 对象字段约束
  if (isPlainObject(value)) {
    const required = Array.isArray(schema.required)
      ? (schema.required as string[])
      : [];
    for (const key of required) {
      if (!(key in value) || value[key] === undefined) {
        errors.push(`缺少必填字段: ${path}.${key}`);
      }
    }

    const props = isPlainObject(schema.properties)
      ? (schema.properties as Record<string, Record<string, unknown>>)
      : {};

    for (const [key, propVal] of Object.entries(value)) {
      if (propVal === undefined) continue;
      if (key in props) {
        errors.push(
          ...validateJsonSchema(props[key], propVal, `${path}.${key}`),
        );
      } else if (schema.additionalProperties === false) {
        const validKeys = Object.keys(props);
        errors.push(
          `未知参数字段: ${path}.${key}（允许的字段: ${validKeys.join(", ") || "无"}）`,
        );
      }
    }
  }

  return errors;
}
