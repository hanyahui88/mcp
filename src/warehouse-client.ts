import { config } from "./config.js";
import { tokenStorage } from "./token-storage.js";

export class WarehouseImportClient {
  async importExcel(fileName: string, bytes: Buffer, importType: string, requestSignal?: AbortSignal): Promise<string> {
    const url = new URL(config.warehouse.batchImportPath, config.warehouse.baseUrl);
    const form = new FormData();
    const file = new Blob([new Uint8Array(bytes)], { type: "application/octet-stream" });
    form.append(config.warehouse.fileField, file, fileName);
    if (config.warehouse.typeField.trim()) form.append(config.warehouse.typeField, importType);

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
        headers: { Qdstoken: token },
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
