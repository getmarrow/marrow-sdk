"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.marrowFromEnv = exports.isMarrowToolBlockedResult = exports.MarrowRuntimeGateBlockedError = void 0;
exports.governVercelTools = governVercelTools;
exports.withMarrowGovernance = withMarrowGovernance;
exports.createMarrowStepUsageRecorder = createMarrowStepUsageRecorder;
const factory_1 = require("./factory");
Object.defineProperty(exports, "marrowFromEnv", { enumerable: true, get: function () { return factory_1.marrowFromEnv; } });
const adapter_core_1 = require("./adapter-core");
Object.defineProperty(exports, "isMarrowToolBlockedResult", { enumerable: true, get: function () { return adapter_core_1.isMarrowToolBlockedResult; } });
const runtime_gate_verdict_1 = require("./runtime-gate-verdict");
Object.defineProperty(exports, "MarrowRuntimeGateBlockedError", { enumerable: true, get: function () { return runtime_gate_verdict_1.MarrowRuntimeGateBlockedError; } });
/**
 * Wraps a Vercel AI SDK (`ai` v4/v5/v6) tool map with Marrow pre-action governance
 * and outcome closeout while preserving every tool property untouched.
 */
function governVercelTools(client, tools, options = {}) {
    const governed = Object.create(null);
    for (const [toolName, tool] of Object.entries(tools)) {
        if ((0, adapter_core_1.isForbiddenToolKey)(toolName)) {
            continue;
        }
        if (!tool || typeof tool !== 'object' || typeof tool.execute !== 'function') {
            governed[toolName] = tool;
            continue;
        }
        const originalExecute = tool.execute;
        const wrappedTool = {
            ...tool,
            execute: async (args, execOptions) => (0, adapter_core_1.executeGovernedTool)(client, {
                toolName,
                args,
                meta: execOptions,
                defaultHarness: 'vercel-ai',
                options,
            }, () => originalExecute.call(tool, args, execOptions)),
        };
        governed[toolName] = wrappedTool;
    }
    return governed;
}
/**
 * Convenience 1-liner that wraps a Vercel AI SDK tool map using `options.client`
 * or `marrowFromEnv()`.
 */
function withMarrowGovernance(tools, options = {}) {
    const { client, ...governanceOptions } = options;
    const resolvedClient = client ?? (0, factory_1.marrowFromEnv)();
    return governVercelTools(resolvedClient, tools, governanceOptions);
}
function asRecord(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}
function hasMalformedSuppliedCount(values) {
    return values.some((value) => value !== undefined && (0, adapter_core_1.validTokenCount)(value) === undefined);
}
/**
 * Creates a Vercel AI SDK `onStepFinish` callback that forwards real provider-reported
 * token counts to `client.modelUsage()`. Strictly no-ops when usage counts are absent
 * and never invents token counts or savings.
 */
function createMarrowStepUsageRecorder(client, options = {}) {
    return async (step) => {
        const usage = asRecord(step?.usage);
        if (!usage)
            return null;
        const inputDetails = asRecord(usage.inputTokenDetails);
        const outputDetails = asRecord(usage.outputTokenDetails);
        const suppliedCandidates = [
            usage.inputTokens,
            usage.promptTokens,
            usage.input_tokens,
            usage.prompt_tokens,
            usage.outputTokens,
            usage.completionTokens,
            usage.output_tokens,
            usage.completion_tokens,
            usage.cachedInputTokens,
            usage.cached_input_tokens,
            usage.cached_tokens,
            inputDetails?.cacheReadTokens,
            inputDetails?.cacheWriteTokens,
            usage.reasoningTokens,
            usage.reasoning_tokens,
            outputDetails?.reasoningTokens,
            usage.totalTokens,
            usage.total_tokens,
        ];
        if (hasMalformedSuppliedCount(suppliedCandidates)) {
            return null;
        }
        const inputTokens = (0, adapter_core_1.firstValidTokenCount)(usage.inputTokens, usage.promptTokens, usage.input_tokens, usage.prompt_tokens);
        const outputTokens = (0, adapter_core_1.firstValidTokenCount)(usage.outputTokens, usage.completionTokens, usage.output_tokens, usage.completion_tokens);
        const cachedTokens = (0, adapter_core_1.firstValidTokenCount)(usage.cachedInputTokens, usage.cached_input_tokens, usage.cached_tokens, inputDetails?.cacheReadTokens);
        const cacheWriteTokens = (0, adapter_core_1.firstValidTokenCount)(inputDetails?.cacheWriteTokens);
        const reasoningTokens = (0, adapter_core_1.firstValidTokenCount)(usage.reasoningTokens, usage.reasoning_tokens, outputDetails?.reasoningTokens);
        const totalTokens = (0, adapter_core_1.firstValidTokenCount)(usage.totalTokens, usage.total_tokens);
        const hasObservedCount = [
            inputTokens,
            outputTokens,
            cachedTokens,
            cacheWriteTokens,
            reasoningTokens,
            totalTokens,
        ].some((value) => value !== undefined && value > 0);
        if (!hasObservedCount) {
            return null;
        }
        const response = asRecord(step?.response);
        const provider = (0, adapter_core_1.safeUsageLabel)(options.provider ?? step?.provider);
        const model = (0, adapter_core_1.safeUsageLabel)(options.model ?? response?.modelId ?? step?.model);
        const rawResponseId = (0, adapter_core_1.safeUsageLabel)(response?.id);
        const usageEventId = rawResponseId
            ? (provider ? (0, adapter_core_1.safeUsageLabel)(`${provider}:${rawResponseId}`) : rawResponseId)
            : undefined;
        let occurredAt;
        const rawTimestamp = response?.timestamp;
        if (rawTimestamp instanceof Date && !Number.isNaN(rawTimestamp.getTime())) {
            occurredAt = rawTimestamp.toISOString();
        }
        else if (typeof rawTimestamp === 'string' && Number.isFinite(Date.parse(rawTimestamp))) {
            occurredAt = new Date(rawTimestamp).toISOString();
        }
        const pricingDimensions = {};
        if (reasoningTokens !== undefined) {
            pricingDimensions.reasoning_output = reasoningTokens;
        }
        const payload = {
            ...(provider ? { provider } : {}),
            ...(model ? { model } : {}),
            ...(options.billingHost ? { billing_host: (0, adapter_core_1.safeUsageLabel)(options.billingHost) } : {}),
            ...(usageEventId ? { usage_event_id: usageEventId } : {}),
            ...(occurredAt ? { occurred_at: occurredAt } : {}),
            ...(inputTokens !== undefined ? { input_tokens: inputTokens } : {}),
            ...(outputTokens !== undefined ? { output_tokens: outputTokens } : {}),
            ...(cachedTokens !== undefined ? { cached_tokens: cachedTokens } : {}),
            ...(cacheWriteTokens !== undefined ? { cache_write_tokens: cacheWriteTokens } : {}),
            ...(totalTokens !== undefined ? { total_tokens: totalTokens } : {}),
            ...(Object.keys(pricingDimensions).length > 0 ? { pricing_dimensions: pricingDimensions } : {}),
            ...(options.sessionId ? { session_id: options.sessionId } : {}),
            ...(options.agentId ? { agent_id: options.agentId } : {}),
            ...(options.workflowId ? { workflow_id: options.workflowId } : {}),
            ...(options.decisionId ? { decision_id: options.decisionId } : {}),
            ...(options.taskType ? { task_type: options.taskType } : {}),
            ...(options.actionType ? { action_type: options.actionType } : {}),
            usage_kind: 'delta',
            source: options.source || 'sdk_vercel_ai',
            marrow_intervention: 'vercel_ai_step_usage',
        };
        try {
            return await client.modelUsage(payload);
        }
        catch (error) {
            if (options.onError) {
                options.onError(error);
            }
            else {
                const msg = error instanceof Error ? error.message : String(error ?? 'Unknown error');
                process.stderr.write(`[marrow] Warning: Vercel AI step usage capture failed: ${(0, adapter_core_1.truncateText)((0, adapter_core_1.redactToolText)(msg), 300)}\n`);
            }
            return null;
        }
    };
}
//# sourceMappingURL=vercel-ai.js.map