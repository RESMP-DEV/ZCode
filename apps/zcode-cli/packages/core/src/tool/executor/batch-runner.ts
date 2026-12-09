import {
  CoreErrorType,
  createCoreError,
  createRootTraceContext,
  traceContextToLogContext,
} from "@zcode/contracts";
import type { ToolSchedule } from "../scheduler.js";
import type { ExecutableToolCall, ToolBatchEvent, ToolExecutionResult } from "../types.js";
import { createErrorResult } from "./errors.js";
import { emitToolCallError } from "./events.js";
// import { emitSkippedToolError } from "./events.js";
import type { ToolBatchExecuteOptions, ToolExecuteOptions, ToolExecutorDeps } from "./types.js";

// const TOOL_SKIPPED_AFTER_BLOCKING_FAILURE =
//   "Tool skipped because a previous tool call in the scheduled sequence failed.";
const TOOL_CANCELLED_AFTER_TURN_STOP =
  "Tool cancelled because a previous tool result requested a turn stop.";

type ExecuteToolCall = (
  toolCall: ExecutableToolCall,
  options?: ToolExecuteOptions,
) => Promise<ToolExecutionResult>;

export async function executeToolBatch(
  deps: ToolExecutorDeps,
  executeOne: ExecuteToolCall,
  toolCalls: ExecutableToolCall[],
  options?: ToolBatchExecuteOptions,
): Promise<ToolExecutionResult[]> {
  const maxConcurrency = options?.maxConcurrency ?? deps.maxConcurrency;

  if (toolCalls.length <= maxConcurrency) {
    return settleBatch(toolCalls.map((tc) => executeOne(tc, options)));
  }

  const results: ToolExecutionResult[] = [];
  for (let i = 0; i < toolCalls.length; i += maxConcurrency) {
    const batch = toolCalls.slice(i, i + maxConcurrency);
    // 与上方并发充足路径一致直接透传 options：逐字段手抄会在新增选项（如 offPeakTurn、
    // 上游 v3.18 的 pluginDiscoveryUi、v4.0 的 responseId、v4.2 的 onFileMutation）时
    // 静默丢失，分批执行的批间行为随之与快路径分叉。
    const batchResults = await settleBatch(batch.map((tc) => executeOne(tc, options)));
    results.push(...batchResults);
  }
  return results;
}

export async function* executeToolSchedule(
  deps: ToolExecutorDeps,
  executeBatch: (
    toolCalls: ExecutableToolCall[],
    options?: ToolBatchExecuteOptions,
  ) => Promise<ToolExecutionResult[]>,
  toolCalls: ExecutableToolCall[],
  schedule: ToolSchedule,
  options?: ToolBatchExecuteOptions,
): AsyncGenerator<ToolBatchEvent, ToolExecutionResult[], void> {
  const toolMap = new Map(toolCalls.map((tc) => [tc.id, tc]));
  const allResults: ToolExecutionResult[] = [];
  const maxConcurrency = options?.maxConcurrency ?? deps.maxConcurrency;

  for (let groupIndex = 0; groupIndex < schedule.parallelGroups.length; groupIndex++) {
    const group = schedule.parallelGroups[groupIndex];
    const groupTools = group
      .map((id) => toolMap.get(id))
      .filter((tc): tc is ExecutableToolCall => tc !== undefined);

    if (groupTools.length === 0) continue;

    yield { type: "batch_start", parallelGroupIndex: groupIndex, toolCallIds: group };

    // 逐字段手抄曾在这里丢掉 offPeakTurn（上游 v3.18 的 pluginDiscoveryUi、v4.0 的
    // responseId、v4.2 的 onFileMutation 同样被透传覆盖），调度组内的闲时轮身份判定
    // 随之失效；透传全部 options 仅覆盖 maxConcurrency。
    const groupResults = await executeBatch(groupTools, { ...options, maxConcurrency });
    allResults.push(...groupResults);

    yield { type: "batch_complete", parallelGroupIndex: groupIndex, results: groupResults };

    const shouldStopTurn = groupResults.some(
      (result) => result.turnControl?.stopTurnAfterResult === true,
    );
    if (shouldStopTurn) {
      const skippedTools = schedule.parallelGroups
        .slice(groupIndex + 1)
        .flat()
        .map((id) => toolMap.get(id))
        .filter((toolCall): toolCall is ExecutableToolCall => toolCall !== undefined);
      const eventTraceContext =
        options?.traceContext ??
        deps.traceContext ??
        createRootTraceContext({ sessionId: deps.sessionId, turnId: deps.turnId });
      const turnId = eventTraceContext.turnId ?? deps.turnId;

      for (const toolCall of skippedTools) {
        const result = createErrorResult(
          toolCall,
          createCoreError(CoreErrorType.ToolCancelled, TOOL_CANCELLED_AFTER_TURN_STOP, {
            context: { toolCallId: toolCall.id, toolName: toolCall.name },
            recoverable: true,
          }),
        );
        allResults.push(result);
        await emitToolCallError(deps, result.toolCallId, eventTraceContext, turnId, result.error);
        deps.logger?.warn("Tool call cancelled after turn stop", {
          ...traceContextToLogContext(eventTraceContext),
          event: "tool.call.cancelled_after_turn_stop",
          module: "core.tool.executor",
          status: "cancelled",
          toolCallId: result.toolCallId,
          toolName: result.toolName,
        });
      }

      break;
    }

    // 旧策略会在前序非 concurrentSafe 工具失败后，跳过所有后续调度组。
    // 连续 subagent 场景里，TodoWrite 这类本地失败会误截断后续 Agent；现在改为继续按
    // parallelGroups 顺序执行，后续工具由自己的权限、取消信号和 handler 决定结果。
    // const hasBlockingFailure = groupResults.some(
    //   (result) => !result.success && !deps.registry.get(result.toolName)?.metadata.concurrentSafe,
    // );
    // if (!hasBlockingFailure) continue;
    //
    // const skippedTools = schedule.parallelGroups
    //   .slice(groupIndex + 1)
    //   .flat()
    //   .map((id) => toolMap.get(id))
    //   .filter((toolCall): toolCall is ExecutableToolCall => toolCall !== undefined);
    //
    // for (const toolCall of skippedTools) {
    //   const result = createErrorResult(
    //     toolCall,
    //     createCoreError(CoreErrorType.ToolExecutionFailed, TOOL_SKIPPED_AFTER_BLOCKING_FAILURE, {
    //       context: { toolCallId: toolCall.id, toolName: toolCall.name },
    //       recoverable: true,
    //     }),
    //   );
    //   allResults.push(result);
    //   await emitSkippedToolError(deps, result, options?.traceContext);
    // }
    //
    // break;
  }

  return allResults;
}

async function settleBatch(calls: Promise<ToolExecutionResult>[]): Promise<ToolExecutionResult[]> {
  // 单个工具事件保存失败不能让仍在写文件的 sibling 脱离本轮生命周期。
  const settled = await Promise.allSettled(calls);
  const failure = settled.find((result) => result.status === "rejected");
  if (failure?.status === "rejected") throw failure.reason;
  return settled.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
}
