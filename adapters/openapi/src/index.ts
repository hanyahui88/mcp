/**
 * OpenAPI 3.x 解析与 Tool Draft 生成适配器。
 *
 * 只做纯解析/转换，不访问网络、不做授权、不写数据库；URL 拉取必须由
 * Web 服务通过 SEC-01 Connector 完成，生成的 Draft 由 Tool Registry 审核后
 * 才能发布。
 */
export {
  MAX_DOCUMENT_BYTES,
  MAX_OPERATIONS,
  MAX_PATHS,
  dereference,
  escapePointer,
  isRecord,
  parseOpenApiText,
  readOpenApiDocument,
  rejectRemoteRefs,
  resolveLocalRef
} from "./document.js";
export { buildOpenApiDrafts, importOpenApi } from "./draft-generator.js";
export { OpenApiAdapterError } from "./types.js";
export type {
  OpenApiCandidate,
  OpenApiHttpMethod,
  OpenApiImportOptions,
  OpenApiImportResult,
  OpenApiIssue,
  OpenApiToolDraft
} from "./types.js";