import assert from "node:assert/strict";
import { createProviderFromEnv, hasModelProviderConfigured } from "../dist/runtime/provider-factory.js";

// 验证默认环境不启用任何模型厂商，避免 MCP/Runtime 的基础能力被模型 Key 阻断。
const previousProvider = process.env.MODEL_PROVIDER;
const previousQwenKey = process.env.QWEN_API_KEY;
const previousQwenModel = process.env.QWEN_MODEL;
const previousQwenUrl = process.env.QWEN_BASE_URL;

try {
  delete process.env.MODEL_PROVIDER;
  delete process.env.QWEN_API_KEY;
  delete process.env.QWEN_MODEL;
  delete process.env.QWEN_BASE_URL;

  assert.equal(hasModelProviderConfigured(), false);
  assert.equal(createProviderFromEnv(), undefined);

  // 只有显式选择模型后才校验对应凭证；错误应留在可选 Runtime 内部。
  process.env.MODEL_PROVIDER = "qwen";
  assert.equal(hasModelProviderConfigured(), true);
  assert.throws(() => createProviderFromEnv(), /QWEN_API_KEY/);
} finally {
  if (previousProvider === undefined) delete process.env.MODEL_PROVIDER;
  else process.env.MODEL_PROVIDER = previousProvider;
  if (previousQwenKey === undefined) delete process.env.QWEN_API_KEY;
  else process.env.QWEN_API_KEY = previousQwenKey;
  if (previousQwenModel === undefined) delete process.env.QWEN_MODEL;
  else process.env.QWEN_MODEL = previousQwenModel;
  if (previousQwenUrl === undefined) delete process.env.QWEN_BASE_URL;
  else process.env.QWEN_BASE_URL = previousQwenUrl;
}
