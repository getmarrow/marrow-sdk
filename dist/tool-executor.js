"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.marrowFromEnv = exports.isMarrowToolBlockedResult = exports.MarrowRuntimeGateBlockedError = void 0;
exports.governToolExecutor = governToolExecutor;
exports.governToolMap = governToolMap;
exports.recordProviderUsage = recordProviderUsage;
const factory_1 = require("./factory");
Object.defineProperty(exports, "marrowFromEnv", { enumerable: true, get: function () { return factory_1.marrowFromEnv; } });
const adapter_core_1 = require("./adapter-core");
Object.defineProperty(exports, "isMarrowToolBlockedResult", { enumerable: true, get: function () { return adapter_core_1.isMarrowToolBlockedResult; } });
const runtime_gate_verdict_1 = require("./runtime-gate-verdict");
Object.defineProperty(exports, "MarrowRuntimeGateBlockedError", { enumerable: true, get: function () { return runtime_gate_verdict_1.MarrowRuntimeGateBlockedError; } });
function asRecord(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}
function isOpenAIToolCall(call) {
    const rec = asRecord(call);
    if (!rec || typeof rec.id !== 'string')
        return false;
    const fn = asRecord(rec.function);
    return Boolean(fn && typeof fn.name === 'string' && ('arguments' in fn));
}
function isAnthropicToolUse(call) {
    const rec = asRecord(call);
    return Boolean(rec && rec.type === 'tool_use' && typeof rec.id === 'string' && typeof rec.name === 'string');
}
function serializeToolOutput(value) {
    if (typeof value === 'string')
        return value;
    try {
        const serialized = JSON.stringify(value ?? null);
        return serialized === undefined ? 'null' : serialized;
    }
    catch {
        return String(value);
    }
}
function formatProviderMessage(format, id, content, isError) {
    if (format === 'anthropic') {
        return isError
            ? { type: 'tool_result', tool_use_id: id, content, is_error: true }
            : { type: 'tool_result', tool_use_id: id, content };
    }
    return { role: 'tool', tool_call_id: id, content };
}
/**
 * Wraps a generic `(name, args, meta?) => Promise<TResult> | TResult` tool executor
 * with Marrow pre-action governance and outcome closeout, and attaches `.handleToolCalls()`
 * for OpenAI, OpenRouter, and Anthropic tool-call arrays.
 */
function governToolExecutor(client, executor, options = {}) {
    const governed = async (name, args, meta) => (0, adapter_core_1.executeGovernedTool)(client, {
        toolName: name,
        args,
        meta,
        defaultHarness: 'tool-executor',
        options,
    }, () => executor(name, args, meta));
    governed.handleToolCalls = async (toolCalls, callOptions = {}) => {
        const results = [];
        for (const call of toolCalls) {
            let id;
            let name;
            let format;
            let parsedArgs;
            if (isOpenAIToolCall(call)) {
                id = call.id;
                name = call.function.name;
                format = 'openai';
                const rawArgs = call.function.arguments;
                if (typeof rawArgs === 'string') {
                    const trimmed = rawArgs.trim();
                    if (!trimmed) {
                        parsedArgs = {};
                    }
                    else {
                        try {
                            parsedArgs = JSON.parse(trimmed);
                        }
                        catch {
                            const errorMessage = 'Invalid JSON in tool call arguments';
                            results.push({
                                id,
                                name,
                                format,
                                ok: false,
                                blocked: false,
                                error: errorMessage,
                                message: formatProviderMessage(format, id, JSON.stringify({ error: errorMessage }), true),
                            });
                            continue;
                        }
                    }
                }
                else {
                    parsedArgs = rawArgs ?? {};
                }
            }
            else if (isAnthropicToolUse(call)) {
                id = call.id;
                name = call.name;
                format = 'anthropic';
                parsedArgs = call.input ?? {};
            }
            else {
                // Safely skip non-tool blocks (e.g. Anthropic text blocks when passing response.content).
                continue;
            }
            try {
                const result = await governed(name, parsedArgs, callOptions.meta);
                if ((0, adapter_core_1.isMarrowToolBlockedResult)(result)) {
                    results.push({
                        id,
                        name,
                        format,
                        ok: false,
                        blocked: true,
                        result,
                        error: result.error,
                        message: formatProviderMessage(format, id, serializeToolOutput(result), true),
                    });
                }
                else {
                    results.push({
                        id,
                        name,
                        format,
                        ok: true,
                        blocked: false,
                        result,
                        message: formatProviderMessage(format, id, serializeToolOutput(result), false),
                    });
                }
            }
            catch (error) {
                if (!callOptions.catchToolErrors || error instanceof runtime_gate_verdict_1.MarrowRuntimeGateBlockedError) {
                    throw error;
                }
                const safeErr = (0, adapter_core_1.truncateText)((0, adapter_core_1.redactToolText)(error instanceof Error ? error.message : String(error ?? 'Tool execution failed')), 500);
                results.push({
                    id,
                    name,
                    format,
                    ok: false,
                    blocked: false,
                    error: safeErr,
                    message: formatProviderMessage(format, id, JSON.stringify({ error: safeErr }), true),
                });
            }
        }
        return results;
    };
    return governed;
}
/**
 * Wraps a plain `{ toolName: handler }` object with Marrow pre-action governance
 * and outcome closeout while preserving each handler's argument and return types.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function governToolMap(client, handlers, options = {}) {
    const governed = Object.create(null);
    for (const [toolName, handler] of Object.entries(handlers)) {
        if ((0, adapter_core_1.isForbiddenToolKey)(toolName)) {
            continue;
        }
        if (typeof handler !== 'function') {
            governed[toolName] = handler;
            continue;
        }
        governed[toolName] = async (...callArgs) => (0, adapter_core_1.executeGovernedTool)(client, {
            toolName,
            args: callArgs[0],
            meta: callArgs[1],
            defaultHarness: 'tool-executor',
            options,
        }, () => handler(...callArgs));
    }
    return governed;
}
function readNested(obj, dottedKey) {
    let current = obj;
    for (const segment of dottedKey.split('.')) {
        const rec = asRecord(current);
        if (!rec)
            return undefined;
        current = rec[segment];
    }
    return current;
}
function inferProviderFromResponse(data, usage) {
    const rawId = typeof data.id === 'string'
        ? data.id
        : typeof asRecord(data.response)?.id === 'string'
            ? String(asRecord(data.response)?.id)
            : typeof asRecord(data.message)?.id === 'string'
                ? String(asRecord(data.message)?.id)
                : '';
    if (typeof usage.cost === 'number' || rawId.startsWith('gen-')) {
        return 'openrouter';
    }
    if (rawId.startsWith('msg_')
        || data.type === 'message'
        || usage.cache_read_input_tokens !== undefined
        || usage.cache_creation_input_tokens !== undefined) {
        return 'anthropic';
    }
    if (rawId.startsWith('chatcmpl-') || rawId.startsWith('resp_')) {
        return 'openai';
    }
    return undefined;
}
/**
 * Extracts real provider-reported token counts (and OpenRouter `usage.cost` when present)
 * from OpenAI, Anthropic, or OpenRouter SDK responses and records them via `client.modelUsage()`.
 * Strictly returns `null` without calling Marrow when usage counts are absent or malformed;
 * never invents token counts or savings.
 */
async function recordProviderUsage(client, response, options = {}) {
    const data = asRecord(response);
    if (!data)
        return null;
    const nestedResponse = asRecord(data.response);
    const nestedMessage = asRecord(data.message);
    const usage = asRecord(data.usage ?? nestedResponse?.usage ?? nestedMessage?.usage);
    if (!usage || Object.keys(usage).length === 0)
        return null;
    const tokenPaths = [
        'input_tokens',
        'prompt_tokens',
        'output_tokens',
        'completion_tokens',
        'total_tokens',
        'cached_tokens',
        'cache_read_input_tokens',
        'prompt_tokens_details.cached_tokens',
        'input_tokens_details.cached_tokens',
        'cache_creation_input_tokens',
        'input_tokens_details.cache_write_tokens',
        'cache_creation.ephemeral_5m_input_tokens',
        'cache_creation.ephemeral_1h_input_tokens',
        'reasoning_tokens',
        'completion_tokens_details.reasoning_tokens',
        'output_tokens_details.reasoning_tokens',
    ];
    for (const key of tokenPaths) {
        const value = readNested(usage, key);
        if (value !== undefined && (0, adapter_core_1.validTokenCount)(value) === undefined) {
            return null;
        }
    }
    const inputTokens = (0, adapter_core_1.firstValidTokenCount)(usage.input_tokens, usage.prompt_tokens);
    const outputTokens = (0, adapter_core_1.firstValidTokenCount)(usage.output_tokens, usage.completion_tokens);
    const cachedTokens = (0, adapter_core_1.firstValidTokenCount)(usage.cached_tokens, usage.cache_read_input_tokens, readNested(usage, 'prompt_tokens_details.cached_tokens'), readNested(usage, 'input_tokens_details.cached_tokens'));
    let cacheWriteTokens = (0, adapter_core_1.firstValidTokenCount)(usage.cache_creation_input_tokens, readNested(usage, 'input_tokens_details.cache_write_tokens'));
    const reasoningTokens = (0, adapter_core_1.firstValidTokenCount)(readNested(usage, 'completion_tokens_details.reasoning_tokens'), readNested(usage, 'output_tokens_details.reasoning_tokens'), usage.reasoning_tokens);
    const totalTokens = (0, adapter_core_1.firstValidTokenCount)(usage.total_tokens);
    const pricingDimensions = {};
    if (reasoningTokens !== undefined) {
        pricingDimensions.reasoning_output = reasoningTokens;
    }
    const provider = (0, adapter_core_1.safeUsageLabel)(options.provider ?? inferProviderFromResponse(data, usage));
    const model = (0, adapter_core_1.safeUsageLabel)(options.model ?? data.model ?? nestedResponse?.model ?? nestedMessage?.model);
    // Anthropic cache creation TTL breakdown when present.
    const cacheCreation = asRecord(usage.cache_creation);
    if (provider === 'anthropic' && cacheCreation) {
        const five = (0, adapter_core_1.validTokenCount)(cacheCreation.ephemeral_5m_input_tokens);
        const hour = (0, adapter_core_1.validTokenCount)(cacheCreation.ephemeral_1h_input_tokens);
        if (five !== undefined && hour !== undefined) {
            const sum = (0, adapter_core_1.validTokenCount)(five + hour);
            if (sum === undefined)
                return null;
            if (cacheWriteTokens === undefined)
                cacheWriteTokens = sum;
            else if (sum !== cacheWriteTokens)
                return null;
            if (five > 0 && hour === 0)
                pricingDimensions.cache_ttl = '5m';
            else if (hour > 0 && five === 0)
                pricingDimensions.cache_ttl = '1h';
            else if (five > 0 && hour > 0)
                pricingDimensions.cache_ttl = 'mixed_unresolved';
        }
    }
    const hasObservedTokens = [
        inputTokens,
        outputTokens,
        cachedTokens,
        cacheWriteTokens,
        totalTokens,
    ].some((value) => value !== undefined && value > 0);
    if (!hasObservedTokens) {
        return null;
    }
    let costUsd;
    let costSource;
    if (usage.cost !== undefined) {
        if (typeof usage.cost === 'number' && Number.isFinite(usage.cost) && usage.cost >= 0) {
            costUsd = usage.cost;
            costSource = 'provider_response';
        }
    }
    let tokenSemantics;
    if (provider === 'openai' && cachedTokens !== undefined) {
        tokenSemantics = 'input_includes_cache';
    }
    else if (provider === 'anthropic' && cachedTokens !== undefined && cacheWriteTokens !== undefined) {
        tokenSemantics = 'disjoint';
    }
    const billingHost = (0, adapter_core_1.safeUsageLabel)(options.billingHost
        ?? (provider === 'openrouter' ? 'openrouter' : provider === 'openai' || provider === 'anthropic' ? 'first_party' : undefined));
    const rawId = (0, adapter_core_1.safeUsageLabel)(data.id ?? nestedResponse?.id ?? nestedMessage?.id);
    const usageEventId = rawId
        ? (provider ? (0, adapter_core_1.safeUsageLabel)(`${provider}:${rawId}`) : rawId)
        : undefined;
    const rawCreated = data.created_at ?? data.created ?? nestedResponse?.created_at;
    const occurredAt = typeof rawCreated === 'number' && Number.isFinite(rawCreated) && rawCreated > 0 && rawCreated < 8640000000000
        ? new Date(rawCreated * 1000).toISOString()
        : undefined;
    const actualTier = usage.service_tier ?? data.service_tier ?? nestedResponse?.service_tier;
    if (actualTier === 'default' && provider === 'openai') {
        pricingDimensions.tier = 'standard';
    }
    else if (['standard', 'priority', 'flex', 'fast', 'batch'].includes(String(actualTier))) {
        pricingDimensions.tier = String(actualTier);
    }
    const payload = {
        ...(provider ? { provider } : {}),
        ...(model ? { model } : {}),
        ...(billingHost ? { billing_host: billingHost } : {}),
        ...(usageEventId ? { usage_event_id: usageEventId } : {}),
        ...(occurredAt ? { occurred_at: occurredAt } : {}),
        ...(inputTokens !== undefined ? { input_tokens: inputTokens } : {}),
        ...(outputTokens !== undefined ? { output_tokens: outputTokens } : {}),
        ...(cachedTokens !== undefined ? { cached_tokens: cachedTokens } : {}),
        ...(cacheWriteTokens !== undefined ? { cache_write_tokens: cacheWriteTokens } : {}),
        ...(totalTokens !== undefined ? { total_tokens: totalTokens } : {}),
        ...(tokenSemantics ? { token_semantics: tokenSemantics } : {}),
        ...(costUsd !== undefined ? { cost_usd: costUsd, cost_source: costSource } : {}),
        ...(Object.keys(pricingDimensions).length > 0 ? { pricing_dimensions: pricingDimensions } : {}),
        ...(options.sessionId ? { session_id: options.sessionId } : {}),
        ...(options.agentId ? { agent_id: options.agentId } : {}),
        ...(options.workflowId ? { workflow_id: options.workflowId } : {}),
        ...(options.decisionId ? { decision_id: options.decisionId } : {}),
        ...(options.taskType ? { task_type: options.taskType } : {}),
        ...(options.actionType ? { action_type: options.actionType } : {}),
        usage_kind: 'delta',
        source: options.source || 'sdk_provider_usage',
        marrow_intervention: 'provider_usage_capture',
    };
    return client.modelUsage(payload);
}
//# sourceMappingURL=tool-executor.js.map