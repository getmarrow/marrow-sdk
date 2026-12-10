import type { MarrowClient } from './client';
import { marrowFromEnv } from './factory';
import { isMarrowToolBlockedResult, type MarrowToolActionContext, type MarrowToolBlockedContext, type MarrowToolBlockedResult, type MarrowToolGovernanceOptions, type MarrowToolOnBlocked } from './adapter-core';
import { MarrowRuntimeGateBlockedError } from './runtime-gate-verdict';
import type { MarrowModelUsageResult } from './types';
export { MarrowRuntimeGateBlockedError, isMarrowToolBlockedResult, marrowFromEnv, };
export type { MarrowToolActionContext, MarrowToolBlockedContext, MarrowToolBlockedResult, MarrowToolGovernanceOptions, MarrowToolOnBlocked, };
/**
 * Generic tool executor signature: `(name, args, meta?) => Promise<TResult> | TResult`.
 */
export type ToolExecutorFn<TArgs = Record<string, unknown>, TResult = unknown, TMeta = unknown> = (name: string, args: TArgs, meta?: TMeta) => Promise<TResult> | TResult;
/**
 * Structural OpenAI / OpenRouter chat-completion tool call object.
 */
export interface OpenAIToolCallLike {
    id: string;
    type?: 'function' | string;
    function: {
        name: string;
        arguments: string | Record<string, unknown>;
    };
    [key: string]: unknown;
}
/**
 * Structural Anthropic `tool_use` content block.
 */
export interface AnthropicToolUseBlockLike {
    id: string;
    type: 'tool_use';
    name: string;
    input: unknown;
    [key: string]: unknown;
}
/**
 * Any recognized provider tool call, or a non-tool content block (such as an Anthropic text block)
 * that `handleToolCalls()` will safely skip.
 */
export type ProviderToolCallLike = OpenAIToolCallLike | AnthropicToolUseBlockLike | {
    type?: string;
    [key: string]: unknown;
};
export type ProviderToolResultMessage = {
    role: 'tool';
    tool_call_id: string;
    content: string;
} | {
    type: 'tool_result';
    tool_use_id: string;
    content: string;
    is_error?: boolean;
};
export interface ProviderToolCallResult<TResult = unknown> {
    id: string;
    name: string;
    format: 'openai' | 'anthropic';
    ok: boolean;
    blocked: boolean;
    result?: TResult;
    error?: string;
    /** Ready-to-send provider message (OpenAI/OpenRouter) or `tool_result` block (Anthropic). */
    message: ProviderToolResultMessage;
}
export interface HandleToolCallsOptions<TMeta = unknown> {
    /** Optional metadata passed as the third argument to the wrapped executor. */
    meta?: TMeta;
    /**
     * When `true`, catches runtime exceptions thrown by tool handlers and encodes them
     * as `{ ok: false, error, message }` entries instead of rethrowing.
     * Defaults to `false` (tool exceptions propagate after Marrow records the failed outcome).
     */
    catchToolErrors?: boolean;
}
export interface GovernedToolExecutor<TArgs = Record<string, unknown>, TResult = unknown, TMeta = unknown> {
    (name: string, args: TArgs, meta?: TMeta): Promise<TResult>;
    handleToolCalls(toolCalls: ReadonlyArray<ProviderToolCallLike>, options?: HandleToolCallsOptions<TMeta>): Promise<ProviderToolCallResult<TResult>[]>;
}
export type MarrowToolExecutorOptions<TMeta = unknown> = MarrowToolGovernanceOptions<TMeta>;
/**
 * Wraps a generic `(name, args, meta?) => Promise<TResult> | TResult` tool executor
 * with Marrow pre-action governance and outcome closeout, and attaches `.handleToolCalls()`
 * for OpenAI, OpenRouter, and Anthropic tool-call arrays.
 */
export declare function governToolExecutor<TArgs = Record<string, unknown>, TResult = unknown, TMeta = unknown>(client: MarrowClient, executor: ToolExecutorFn<TArgs, TResult, TMeta>, options?: MarrowToolExecutorOptions<TMeta>): GovernedToolExecutor<TArgs, TResult, TMeta>;
export type GovernedToolMap<T extends Record<string, (...args: any[]) => any>> = {
    [K in keyof T]: (...args: Parameters<T[K]>) => Promise<Awaited<ReturnType<T[K]>>>;
};
/**
 * Wraps a plain `{ toolName: handler }` object with Marrow pre-action governance
 * and outcome closeout while preserving each handler's argument and return types.
 */
export declare function governToolMap<T extends Record<string, (...args: any[]) => any>>(client: MarrowClient, handlers: T, options?: MarrowToolExecutorOptions): GovernedToolMap<T>;
/**
 * Structural provider SDK response accepted by `recordProviderUsage()`.
 * Compatible with OpenAI, Anthropic, and OpenRouter SDK responses with zero dependencies.
 */
export interface ProviderUsageResponseLike {
    id?: string;
    model?: string;
    type?: string;
    created?: number;
    created_at?: number;
    service_tier?: string;
    usage?: Record<string, unknown> | null;
    response?: {
        id?: string;
        model?: string;
        created_at?: number;
        service_tier?: string;
        usage?: Record<string, unknown> | null;
        [key: string]: unknown;
    } | null;
    message?: {
        id?: string;
        model?: string;
        usage?: Record<string, unknown> | null;
        [key: string]: unknown;
    } | null;
    [key: string]: unknown;
}
export interface RecordProviderUsageOptions {
    /** Provider label override (`'openai'`, `'anthropic'`, `'openrouter'`, etc.). */
    provider?: string;
    /** Model label override; defaults to `response.model`. */
    model?: string;
    /** Billing host label override (`'first_party'` or `'openrouter'`). */
    billingHost?: string;
    sessionId?: string;
    agentId?: string;
    workflowId?: string;
    decisionId?: string;
    taskType?: string;
    actionType?: string;
    source?: string;
}
/**
 * Extracts real provider-reported token counts (and OpenRouter `usage.cost` when present)
 * from OpenAI, Anthropic, or OpenRouter SDK responses and records them via `client.modelUsage()`.
 * Strictly returns `null` without calling Marrow when usage counts are absent or malformed;
 * never invents token counts or savings.
 */
export declare function recordProviderUsage(client: MarrowClient, response: ProviderUsageResponseLike | null | undefined, options?: RecordProviderUsageOptions): Promise<MarrowModelUsageResult | null>;
//# sourceMappingURL=tool-executor.d.ts.map