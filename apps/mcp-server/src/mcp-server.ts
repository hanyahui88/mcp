/**
 * 商标仓库 MCP Server 的功能注册入口。
 *
 * 这个文件只负责把“工具（Tools）”“资源（Resources）”和“提示词（Prompts）”
 * 注册到 MCP Server，并编排它们被客户端调用时的业务流程。
 *
 * 真正的文件保存由 file-storage.ts 负责；
 * 真正的商标仓库 HTTP 请求由 warehouse-client.ts 负责；
 * HTTP 服务启动和 /mcp 路由由 index.ts 负责。
 */

import {
  acceptedContent,
  fromJsonSchema,
  inputRequired,
  inputResponse,
  McpServer
} from "@modelcontextprotocol/server";
import type { CallToolResult, InputRequiredResult } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { fileStorage } from "./file-storage.js";
import { warehouseImportClient } from "./warehouse-client.js";
import { tokenStorage } from "./token-storage.js";
import { config } from "./config.js";
import type { InternalApiIdentity, WebInternalApiClient } from "./internal-api/client.js";

/**
 * 文件存储接口（依赖抽象）。
 *
 * MCP 工具只需要知道“给我一个 fileId，我能拿到文件信息和文件字节”，
 * 不需要关心文件具体存在哪个目录、如何命名或如何清理。
 *
 * 使用接口而不是直接绑定 FileStorage 类，也方便测试时传入模拟实现（mock）。
 */
interface FileStoragePort {
  get(fileId: string): Promise<{ file: { originalName: string }; bytes: Buffer }>;
}

/**
 * 商标仓库导入接口（依赖抽象）。
 *
 * 这里约定调用方提供文件名、文件二进制内容、导入类型；
 * warehouse-client.ts 负责把这些内容组装成 HTTP multipart 请求。
 *
 * signal 用于接收 MCP 请求的取消信号，客户端取消调用时可向后端请求流程传递取消状态。
 */
interface WarehouseImportPort {
  importExcel(fileName: string, bytes: Buffer, importType: string, signal?: AbortSignal): Promise<string>;
}

/**
 * 可注入的外部依赖。
 *
 * 正常运行时不传 dependencies，使用项目真正的 fileStorage 和 warehouseImportClient；
 * 自动化测试时可以传入假的存储和假的仓库客户端，避免测试真的读取文件或写入业务数据库。
 */
interface TokenStoragePort {
  hasToken(): Promise<boolean>;
}

interface SkillsExtensionPort {
  attach(server: McpServer): void;
}

interface McpServerDependencies {
  fileStorage?: FileStoragePort;
  warehouseImportClient?: WarehouseImportPort;
  tokenStorage?: TokenStoragePort;
  internalApiClient?: WebInternalApiClient;
  identity?: InternalApiIdentity;
}

/**
 * Elicitation 确认结果的校验规则。
 *
 * 用户确认弹窗提交的数据必须是一个对象，并且 confirm 必须是布尔值。
 * 不能仅凭“用户点了弹窗的接受”就认定他确认导入，还要检查 confirm === true。
 */
const confirmationSchema = z.object({
  confirm: z.boolean()
});

/**
 * 创建并注册完整的商标仓库 MCP Server。
 *
 * 参数：
 * - skills：官方 SkillsExtension；独立模式来自本地目录，SaaS 模式来自请求级远程 SkillSource。
 * - dependencies：可选依赖覆盖，主要用于自动化测试。
 *
 * 返回：
 * - 已经注册好 Tools、Resources、Prompts 和 Skills 的 MCP Server 实例。
 *
 * 注意：本函数只负责创建和注册 MCP 能力，不负责监听 HTTP 端口。
 * HTTP 服务由 src/index.ts 创建，并把请求转交给这个 Server。
 */
export async function createMcpServer(
  skills: SkillsExtensionPort,
  dependencies: McpServerDependencies = {}
): Promise<McpServer> {
  // 如果调用方传入了测试替身，就使用测试替身；否则使用项目真实的业务依赖。
  const storage = dependencies.fileStorage ?? fileStorage;
  const warehouse = dependencies.warehouseImportClient ?? warehouseImportClient;
  const credentials = dependencies.tokenStorage ?? tokenStorage;
  if (Boolean(dependencies.internalApiClient) !== Boolean(dependencies.identity)) {
    throw new Error("SaaS MCP 模式必须同时提供内部 API 客户端和已验证身份。");
  }

  // 创建 MCP Server，并声明服务名称和版本。
  // 客户端初始化连接时会看到这两个信息。
  const server = new McpServer({
    name: "trademark-warehouse-mcp",
    version: "2.0.0"
  });

  // 将 skills 目录加载的技能注册到当前 Server。
  // 这一步不是注册 Tool/Prompt，而是接入 SDK 的 Skills 扩展能力。
  skills.attach(server);

  // ---------------------------------------------------------------------------
  // Tool 1：ping
  // ---------------------------------------------------------------------------
  // Tool 是模型可以主动调用的函数。
  // ping 不接收任何参数，只返回一段文本，用于确认 MCP 服务可用。
  server.registerTool("ping", {
    title: "检查商标仓库 MCP 服务",
    description: "检查 MCP 服务是否正常运行。",
    // 空对象表示这个工具没有输入参数。
    inputSchema: z.object({}),
    // 告诉客户端：这是只读、可重复调用、不会访问外部世界的工具。
    annotations: {
      readOnlyHint: true,
      idempotentHint: true,
      openWorldHint: false
    }
  }, async () => ({
    // Tool 的标准返回结构：content 数组中放文本内容。
    content: [{ type: "text", text: "商标仓库 MCP 服务运行正常。" }]
  }));

  if (!dependencies.internalApiClient) {
  // ---------------------------------------------------------------------------
  // Tool 2：import_trademark_excel
  // ---------------------------------------------------------------------------
  // 这是有副作用的工具：它会调用业务后端并写入商标数据。
  // 因此必须先向用户请求明确确认，确认通过后才允许执行真正的导入。
  server.registerTool("import_trademark_excel", {
    title: "导入商标 Excel",
    description: [
      "将已上传到 MCP 服务端的业务文件提交给商标仓库导入接口。",
      "必须先通过 POST /api/files 上传文件并取得 fileId。",
      "本工具只接收 fileId 和导入类型，不接收、解析或返回 Excel 内容。",
      "调用后会先请求用户确认，只有用户明确确认才会执行导入。"
    ].join(" "),
    // 使用 z.strictObject：只允许声明过的两个参数，拒绝额外字段。
    // fileId 必须是 UUID；importType 必须是去除首尾空格后 1～100 个字符。
    inputSchema: z.strictObject({
      fileId: z.string().uuid().describe("POST /api/files 返回的文件 ID"),
      importType: z.string().trim().min(1).max(100).describe("商标导入类型，例如：中圆商标")
    }),
    // destructiveHint 表示该工具可能改变业务数据。
    // idempotentHint=false 表示重复调用可能产生重复导入等副作用。
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true
    }
  }, async ({ fileId, importType }, ctx): Promise<CallToolResult | InputRequiredResult> => {
    // 第一步：确认是否已经完成商标仓库授权。
    // Token 属于敏感凭证，只能通过 URL Elicitation 引导用户在服务端授权页输入，
    // 绝不能使用 form Elicitation 收集，也不能把 Token 放入工具参数或模型上下文。
    if (!(await credentials.hasToken())) {
      const authResponse = inputResponse(ctx.mcpReq.inputResponses, "warehouseSignIn");
      if (authResponse.kind === "elicit" && authResponse.action !== "accept") {
        return { content: [{ type: "text", text: "用户取消了商标仓库授权，尚未执行导入。" }] };
      }
      return inputRequired({
        inputRequests: {
          warehouseSignIn: inputRequired.elicitUrl({
            message: "导入前需要先登录商标仓库。请在本机授权页面完成 Qdstoken 授权，然后重试导入。",
            url: "http://127.0.0.1:" + config.port + "/auth"
          })
        }
      });
    }

    // 第二步：读取本轮请求中，客户端针对 confirmImport 提交的 Elicitation 响应。
    // 如果此前没有请求过确认，inputResponse 会告诉我们当前没有可用的确认结果。
    const confirmation = inputResponse(ctx.mcpReq.inputResponses, "confirmImport");

    // 第二步：如果用户在确认界面明确选择拒绝或取消，立即结束。
    // 这里直接返回成功格式的说明文本，但绝不会读取文件，也绝不会请求业务后端。
    if (confirmation.kind === "elicit" && confirmation.action !== "accept") {
      return {
        content: [{
          type: "text",
          text: "用户已取消商标 Excel 导入，没有调用仓库接口。"
        }]
      };
    }

    // 第三步：从 Elicitation 响应中提取并校验用户填写的内容。
    // acceptedContent 会根据 confirmationSchema 校验 confirm 是否为布尔值。
    const accepted = acceptedContent(
      ctx.mcpReq.inputResponses,
      "confirmImport",
      confirmationSchema
    );

    // 只有 confirm 严格等于 true 才允许继续。
    if (accepted?.confirm !== true) {
      // 一种特殊情况：用户点了“接受”，但没有勾选确认框。
      // 这种情况也必须中止，不能把“接受弹窗”误当成“同意导入”。
      if (confirmation.kind === "elicit" && confirmation.action === "accept") {
        return {
          content: [{
            type: "text",
            text: "用户未勾选确认，已取消导入，没有调用仓库接口。"
          }]
        };
      }

      // 第四步：当前还没有有效确认结果，向客户端发起 Elicitation。
      // inputRequired 表示工具暂时需要用户补充输入，MCP 客户端应展示确认界面。
      // confirm 默认 false，要求用户主动勾选，避免默认同意有副作用的操作。
      return inputRequired({
        inputRequests: {
          confirmImport: inputRequired.elicit({
            message: "请确认是否将已上传的文件提交给商标仓库导入。确认后将调用业务后端并写入数据。",
            requestedSchema: {
              type: "object",
              properties: {
                confirm: {
                  type: "boolean",
                  title: "我确认执行商标导入",
                  default: false
                }
              },
              required: ["confirm"]
            }
          })
        }
      });
    }

    // 到这里，用户已经明确确认导入。
    // 下面才开始执行有副作用的业务流程。

    // 第五步：从 MCP 请求元数据中取出客户端提供的 progressToken。
    // 只有客户端请求时携带 progressToken，服务端发送的进度才有接收方。
    const progressToken = ctx.mcpReq._meta?.progressToken;

    /**
     * 发送一条 MCP 标准进度通知。
     *
     * progress：当前阶段编号；
     * total：总阶段数；
     * message：给用户/客户端显示的阶段说明。
     *
     * 如果客户端没有提供 progressToken，就不发送通知，但业务流程照常执行。
     */
    const reportProgress = async (progress: number, message: string): Promise<void> => {
      if (progressToken === undefined) return;

      await ctx.mcpReq.notify({
        method: "notifications/progress",
        params: {
          progressToken,
          progress,
          total: 3,
          message
        }
      });
    };

    // 第六步：通知客户端正在读取服务端已经上传的临时文件。
    await reportProgress(1, "正在读取服务端临时文件。");

    // 根据 fileId 从文件存储中取回文件元信息和二进制内容。
    // 如果 fileId 不存在、文件过期或文件已被清理，这里会抛出异常并终止导入。
    const { file, bytes } = await storage.get(fileId);

    // 第七步：通知客户端文件已准备好，马上提交给商标仓库后端。
    await reportProgress(2, "文件已就绪，正在提交到商标仓库后端。");

    // 调用 warehouse-client.ts：
    // 它会把文件名、文件字节和导入类型组装成 multipart/form-data，
    // 再请求真正负责解析 Excel 和写入数据的商标仓库业务接口。
    // ctx.mcpReq.signal 是本次 MCP 请求的取消信号。
    const result = await warehouse.importExcel(
      file.originalName,
      bytes,
      importType,
      ctx.mcpReq.signal
    );

    // 第八步：业务后端已经返回结果，通知客户端最后一个阶段完成。
    await reportProgress(3, "商标仓库后端已返回导入结果。");

    // 第九步：把业务后端返回的结果作为 Tool 文本结果交给 MCP 客户端。
    // 注意：这里返回的是导入结果，不会把 Excel 文件内容返回给模型。
    return {
      content: [{ type: "text", text: result }]
    };
  });

  }

  // SaaS 模式按当前请求身份加载工具快照；每个 HTTP 请求创建独立 McpServer，
  // 不在不同租户之间共享注册表。工具调用只转发至 Web ToolExecutionService。
  if (dependencies.internalApiClient && dependencies.identity) {
    const identity = dependencies.identity;
    if (!identity.authorizationId) {
      throw new Error("SaaS MCP 身份缺少 authorizationId。");
    }
    const authorization = await dependencies.internalApiClient.introspect(identity, identity.authorizationId);
    if (!authorization.active || authorization.tenantId !== identity.tenantId ||
        !authorization.scopes.includes("tools:read")) {
      throw new Error("MCP 客户端授权已撤销、租户不匹配或缺少 tools:read。");
    }

    const remoteTools = await dependencies.internalApiClient.listTools(identity);
    const registeredNames = new Set(["ping", "import_trademark_excel"]);
    for (const tool of remoteTools) {
      if (!tool || typeof tool.name !== "string" || !/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+$/.test(tool.name) ||
          tool.name.length > 128 || registeredNames.has(tool.name) ||
          typeof tool.requiresConfirmation !== "boolean" ||
          !tool.inputSchema || typeof tool.inputSchema !== "object" || Array.isArray(tool.inputSchema)) {
        throw new Error("Web Tool Registry 返回了无效或冲突的 MCP 工具定义。");
      }
      registeredNames.add(tool.name);
      server.registerTool(tool.name, {
        title: tool.name,
        description: typeof tool.description === "string" ? tool.description : "",
        inputSchema: fromJsonSchema(tool.inputSchema as never)
      }, async (args, ctx): Promise<CallToolResult | InputRequiredResult> => {
        let confirmationId: string | undefined;
        if (tool.requiresConfirmation) {
          const confirmation = inputResponse(ctx.mcpReq.inputResponses, "confirmRemoteTool");
          if (confirmation.kind === "elicit" && confirmation.action !== "accept") {
            return { content: [{ type: "text", text: "用户取消了高风险工具操作，没有执行任何业务请求。" }] };
          }
          const accepted = acceptedContent(
            ctx.mcpReq.inputResponses,
            "confirmRemoteTool",
            confirmationSchema
          );
          if (accepted?.confirm !== true) {
            if (confirmation.kind === "elicit" && confirmation.action === "accept") {
              return { content: [{ type: "text", text: "用户未明确勾选确认，已取消高风险操作。" }] };
            }
            return inputRequired({
              inputRequests: {
                confirmRemoteTool: inputRequired.elicit({
                  message: `即将执行高风险工具 ${tool.name}。此操作可能修改外部业务数据；请确认你理解该工具用途并同意本次调用。`,
                  requestedSchema: {
                    type: "object",
                    properties: {
                      confirm: {
                        type: "boolean",
                        title: "我确认执行此高风险操作",
                        default: false
                      }
                    },
                    required: ["confirm"]
                  }
                })
              }
            });
          }
          const issued = await dependencies.internalApiClient!.confirmTool(identity, {
            toolName: tool.name,
            arguments: args as Record<string, unknown>
          });
          confirmationId = issued.confirmationId;
        }

        const result = await dependencies.internalApiClient!.callTool(identity, {
          toolName: tool.name,
          arguments: args as Record<string, unknown>,
          ...(confirmationId ? { confirmationId } : {})
        });
        return {
          content: [...result.content],
          isError: result.status === "failed"
        };
      });
    }
  }

  if (!dependencies.internalApiClient) {
  // ---------------------------------------------------------------------------
  // Resource：商标 Excel 导入说明
  // ---------------------------------------------------------------------------
  // Resource 是 MCP 服务向客户端提供的“可读取资料”，与 Tool 不同：
  // Tool 用来执行动作，Resource 用来提供上下文/文档。
  server.registerResource(
    "trademark-import-guide",
    "trademark://import-guide",
    {
      title: "商标 Excel 导入说明",
      description: "商标仓库 Excel 文件上传和导入流程、约束及恢复方式。",
      mimeType: "text/markdown"
    },
    async (uri) => ({
      // Resource 返回 contents 数组，每一项代表一个资源内容。
      contents: [{
        // 必须返回当前实际读取的 URI，客户端据此识别资源。
        uri: uri.href,
        mimeType: "text/markdown",
        // 这里把导入步骤拼成 Markdown，方便客户端/模型阅读。
        text: [
          "# 商标 Excel 导入",
          "",
          "1. 使用 POST /api/files，以 multipart/form-data 的 file 字段上传文件（不限制扩展名）。",
          "2. 上传成功后取得 fileId。",
          "3. 首次导入前按 URL Elicitation 打开本机 /auth 页面，粘贴从商标仓库 localStorage 复制的 Qdstoken。",
          "4. 调用 import_trademark_excel(fileId, importType)，服务会先向用户请求确认。",
          "5. 只有用户明确确认后，MCP 服务才会将文件转发给商标仓库后端。",
          "5. Excel 内容不会作为工具参数发送给模型。",
          "",
          "文件默认最大 20 MiB，有效期 2 小时。服务重启会使内存中的 fileId 失效。"
        ].join("\n")
      }]
    })
  );

  // ---------------------------------------------------------------------------
  // Prompt：商标 Excel 导入工作流
  // ---------------------------------------------------------------------------
  // Prompt 是一个可由用户主动选择的“提示词模板”，不是可直接执行的 Tool。
  // 客户端通常会把它展示成命令、模板或可选择的工作流。
  //
  // 注意 SDK v2 的 argsSchema 应传入完整 Zod Schema（z.object(...)）。
  // 不要传旧式的原始 shape：argsSchema: { importType: z.string() }。
  server.registerPrompt(
    "trademark_excel_import",
    {
      title: "商标 Excel 导入工作流",
      description: "引导用户按顺序上传并导入商标 Excel，不读取或分析文件内容。",
      // z.object 明确声明这是一个对象 Schema，避免使用已弃用的 raw-shape 简写。
      argsSchema: z.object({
        importType: z.string().trim().min(1).describe("商标导入类型")
      })
    },
    // 用户选择 Prompt 并填写 importType 后，SDK 把解析出的参数传入回调。
    async ({ importType }) => ({
      // Prompt 必须返回 messages 数组。
      messages: [{
        role: "user",
        content: {
          type: "text",
          // 这是提供给模型的工作流指令。
          // 它要求先拿到 fileId，再调用导入工具；模型不应该读取 Excel 文件内容。
          text:
            "请按商标仓库导入流程处理。先确认用户已上传 Excel 并取得 fileId，再调用 import_trademark_excel。导入类型为：" +
            importType +
            "。不要要求模型读取或总结 Excel 内容。工具会在实际导入前向用户请求确认。"
        }
      }]
    })
  );

  }

  // 返回已注册所有 MCP 能力的 Server 实例。
  // src/index.ts 会把它交给 createMcpHandler，再挂载到 /mcp HTTP 路由。
  return server;
}
