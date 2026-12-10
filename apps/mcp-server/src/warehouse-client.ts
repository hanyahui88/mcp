import { config } from "./config.js";
import { tokenStorage } from "./token-storage.js";

/**
 * 后端 ImportDomain.batchImportCheck 用 MultipartFile.getContentType() 判断文件格式：
 * 含 ".sheet" / ".ms-excel" 走 Excel 分支，含 "zip" 走压缩包分支（会解压并导入 pic/ 下的商标图片），
 * 其余一律抛「文件类型错误」。因此必须按扩展名给出准确的 MIME，不能统一用 octet-stream。
 */
function contentTypeOf(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".zip")) return "application/zip";
  if (lower.endsWith(".xlsx")) return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  if (lower.endsWith(".xls")) return "application/vnd.ms-excel";
  return "application/octet-stream";
}

export class WarehouseImportClient {
  async importExcel(fileName: string, bytes: Buffer, importType: string, requestSignal?: AbortSignal): Promise<string> {
    const url = new URL(config.warehouse.batchImportPath, config.warehouse.baseUrl);
    // 后端按 userId -> agencyId -> 文件类型 的顺序校验，缺任一项都在解析 Excel 前直接失败。
    const identity = config.warehouse.identity;
    if (!identity.userId || !identity.agencyId) {
      throw new Error(
        "缺少导入身份配置：请在 .env 中设置 WAREHOUSE_IMPORT_USER_ID（SwAesUtils 加密后的密文）" +
        "和 WAREHOUSE_IMPORT_AGENCY_ID。缺失时后端会返回 A0004「数据校验失败」，文件不会被解析。"
      );
    }

    const form = new FormData();
    const file = new Blob([new Uint8Array(bytes)], { type: contentTypeOf(fileName) });
    form.append(config.warehouse.fileField, file, fileName);
    if (config.warehouse.typeField.trim()) form.append(config.warehouse.typeField, importType);
    form.append("userId", identity.userId);
    form.append("agencyId", identity.agencyId);
    if (identity.agencyName) form.append("agencyName", identity.agencyName);

    const timeoutSignal = AbortSignal.timeout(config.warehouse.timeoutMs);
    const signal = requestSignal ? AbortSignal.any([requestSignal, timeoutSignal]) : timeoutSignal;

    // 每次请求前读取最新凭证，避免进程启动后更新 Token 仍使用旧值。
    const token = await tokenStorage.getToken();
    if (!token) throw new Error("商标仓库尚未授权，请先打开 MCP 授权页面完成登录。");

    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        body: form,
        // 后端 RequestTokenUtils 只解析 satoken / token / Authorization 三个 header，
        // 与 web 前端既有契约保持一致，故使用 token。
        headers: { token },
        signal
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === "TimeoutError") {
        throw new Error("商标仓库接口调用超时，请确认后端状态后再重试。");
      }
      throw new Error("无法连接商标仓库接口：" + (error instanceof Error ? error.message : String(error)));
    }

    const responseText = await response.text();
    if (response.status === 401 || response.status === 403) {
      // 凭证失效后清除本地 Token；不自动重试导入，避免重复写入业务数据。
      await tokenStorage.clear();
      throw new Error("商标仓库授权已失效（HTTP " + response.status + "），请重新授权后再发起导入。");
    }
    if (!response.ok) {
      throw new Error("商标仓库接口返回 HTTP " + response.status + "，请检查后端日志和文件格式。");
    }
    return "仓库接口调用成功，HTTP " + response.status + "\n后端响应：\n" + responseText;
  }
}

export const warehouseImportClient = new WarehouseImportClient();
