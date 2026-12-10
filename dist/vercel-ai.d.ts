import type { MarrowClient } from './client';
import { marrowFromEnv } from './factory';
import { isMarrowToolBlockedResult, type MarrowToolActionContext, type MarrowToolBlockedContext, type MarrowToolBlockedResult, type MarrowToolGovernanceOptions, type MarrowToolOnBlocked } from './adapter-core';
import { MarrowRuntimeGateBlockedError } from './runtime-gate-verdict';
import type { MarrowModelUsageResult } from './types';
export { MarrowRuntimeGateBlockedError, isMarrowToolBlockedResult, marrowFromEnv, };
export type { MarrowToolActionContext, MarrowToolBlockedContext, MarrowToolBlockedResult, MarrowToolGovernanceOptions, MarrowToolOnBlocked, };
/**
 * Structural execution options passed by Vercel AI SDK (`ai` v4/v5/v6) to tool `execute()`.
 */
export interface VercelToolExecutionOptions {
    toolCallId?: string;
    messages?: unknown[];
    abortSignal?: AbortSignal;
    experimental_context?: unknown;
    [key: string]: unknown;
}
/**
 * Structural interface compatible with Vercel AI SDK (`ai` v4, v5, and v6) tools
 * without requiring `ai` as a dependency.
 */
export interface VercelToolLike<TArgs = any, TResult = any> {
    description?: string;
    parameters?: unknown;
    inputSchema?: unknown;
    outputSchema?: unknown;
    toModelOutput?: unknown;
    needsApproval?: unknown;
    execute?: (args: TArgs, options: any) => Promise<TResult> | TResult | AsyncIterable<TResult>;
    [key: string]: unknown;
}
export type MarrowVercelToolsOptions = MarrowToolGovernanceOptions<VercelToolExecutionOptions>;
export interface MarrowWithGovernanceOptions extends MarrowVercelToolsOptions {
    /** Optional explicit MarrowClient; defaults to `marrowFromEnv()`. */
    client?: MarrowClient;
}
/**
 * Wraps a Vercel AI SDK (`ai` v4/v5/v6) tool map with Marrow pre-action governance
 * and outcome closeout while preserving every tool property untouched.
 */
export declare function governVercelTools<T extends Record<string, VercelToolLike>>(client: MarrowClient, tools: T, options?: MarrowVercelToolsOptions): T;
/**
 * Convenience 1-liner that wraps a Vercel AI SDK tool map using `options.client`
 * or `marrowFromEnv()`.
 */
export declare function withMarrowGovernance<T extends Record<string, VercelToolLike>>(tools: T, options?: MarrowWithGovernanceOptions): T;
/**
 * Structural representation of Vercel AI SDK (`ai` v4/v5/v6) step usage counts.
 */
export interface VercelStepUsageLike {
    promptTokens?: number;
    completionTokens?: number;
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
    cachedInputTokens?: number;
    reasoningTokens?: number;
    inputTokenDetails?: {
        cacheReadTokens?: number;
        cacheWriteTokens?: number;
        noCacheTokens?: number;
        [key: string]: unknown;
    };
    outputTokenDetails?: {
        textTokens?: number;
        reasoningTokens?: number;
        [key: string]: unknown;
    };
    prompt_tokens?: number;
    completion_tokens?: number;
    input_tokens?: number;
    output_tokens?: number;
    total_tokens?: number;
    cached_input_tokens?: number;
    cached_tokens?: number;
    reasoning_tokens?: number;
    [key: string]: unknown;
}
/**
 * Structural representation of the step object passed to Vercel AI SDK `onStepFinish`.
 */
export interface VercelStepResultLike {
    usage?: VercelStepUsageLike | null;
    response?: {
        id?: string;
        modelId?: string;
        timestamp?: Date | string;
        [key: string]: unknown;
    } | null;
    provider?: string;
    model?: string;
    [key: string]: unknown;
}
export interface MarrowStepUsageRecorderOptions {
    /** Provider label (for example `'openai'`, `'anthropic'`, `'openrouter'`). */
    provider?: string;
    /** Model label override; defaults to `step.response.modelId` when present. */
    model?: string;
    /** Optional billing host label (for example `'first_party'` or `'openrouter'`). */
    billingHost?: string;
    sessionId?: string;
    agentId?: string;
    workflowId?: string;
    decisionId?: string;
    taskType?: string;
    actionType?: string;
    source?: string;
    /** Optional error hook; defaults to logging a sanitized warning to stderr without throwing. */
    onError?: (error: unknown) => void;
}
/**
 * Creates a Vercel AI SDK `onStepFinish` callback that forwards real provider-reported
 * token counts to `client.modelUsage()`. Strictly no-ops when usage counts are absent
 * and never invents token counts or savings.
 */
export declare function createMarrowStepUsageRecorder(client: MarrowClient, options?: MarrowStepUsageRecorderOptions): (step: VercelStepResultLike) => Promise<MarrowModelUsageResult | null>;
//# sourceMappingURL=vercel-ai.d.ts.map