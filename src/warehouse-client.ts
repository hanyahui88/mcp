import { config } from "./config.js";

export class WarehouseImportClient {
  async importExcel(fileName: string, bytes: Buffer, importType: string, requestSignal?: AbortSignal): Promise<string> {
    const url = new URL(config.warehouse.batchImportPath, config.warehouse.baseUrl);
    const form = new FormData();
    const file = new Blob([new Uint8Array(bytes)], { type: "application/octet-stream" });
    form.append(config.warehouse.fileField, file, fileName);
    if (config.warehouse.typeField.trim()) form.append(config.warehouse.typeField, importType);

    const timeoutSignal = AbortSignal.timeout(config.warehouse.timeoutMs);
    const signal = requestSignal ? AbortSignal.any([requestSignal, timeoutSignal]) : timeoutSignal;

    let response: Response;
    try {
      response = await fetch(url, { method: "POST", body: form, signal });
    } catch (error) {
      if (error instanceof DOMException && error.name === "TimeoutError") {
        throw new Error("商标仓库接口调用超时，请确认后端状态后再重试。");
      }
      throw new Error("无法连接商标仓库接口：" + (error instanceof Error ? error.message : String(error)));
    }

    const responseText = await response.text();
    if (!response.ok) {
      throw new Error("商标仓库接口返回 HTTP " + response.status + "：" + responseText.slice(0, 4000));
    }
    return "仓库接口调用成功，HTTP " + response.status + "\n后端响应：\n" + responseText;
  }
}

export const warehouseImportClient = new WarehouseImportClient();
