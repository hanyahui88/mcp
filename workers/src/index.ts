/** Worker 进程的共享应用服务装配入口；具体 BullMQ 消费循环由 TASK-02 接入。 */
export { createWorkerToolExecutionRuntime } from "./tool-execution-runtime.js";
