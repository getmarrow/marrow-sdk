import type { MarrowClient } from './client';
import { marrowFromEnv } from './factory';
import {
  executeGovernedTool,
  firstValidTokenCount,
  isForbiddenToolKey,
  isMarrowToolBlockedResult,
  redactToolText,
  safeUsageLabel,
  truncateText,
  validTokenCount,
  type MarrowToolActionContext,
  type MarrowToolBlockedContext,
  type MarrowToolBlockedResult,
  type MarrowToolGovernanceOptions,
  type MarrowToolOnBlocked,
} from './adapter-core';
import { MarrowRuntimeGateBlockedError } from './runtime-gate-verdict';
import type { MarrowModelUsageInput, MarrowModelUsageResult } from './types';

export {
  MarrowRuntimeGateBlockedError,
  isMarrowToolBlockedResult,
  marrowFromEnv,
};
export type {
  MarrowToolActionContext,
  MarrowToolBlockedContext,
  MarrowToolBlockedResult,
  MarrowToolGovernanceOptions,
  MarrowToolOnBlocked,
};

/**
 * Generic tool executor signature: `(name, args, meta?) => Promise<TResult> | TResult`.
 */
export type ToolExecutorFn<TArgs = Record<string, unknown>, TResult = unknown, TMeta = unknown> = (
  name: string,
  args: TArgs,
  meta?: TMeta,
) => Promise<TResult> | TResult;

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
export type ProviderToolCallLike =
  | OpenAIToolCallLike
  | AnthropicToolUseBlockLike
  | { type?: string; [key: string]: unknown };

export type ProviderToolResultMessage =
  | { role: 'tool'; tool_call_id: string; content: string }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean };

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

export interface GovernedToolExecutor<
  TArgs = Record<string, unknown>,
  TResult = unknown,
  TMeta = unknown,
> {
  (name: string, args: TArgs, meta?: TMeta): Promise<TResult>;
  handleToolCalls(
    toolCalls: ReadonlyArray<ProviderToolCallLike>,
    options?: HandleToolCallsOptions<TMeta>,
  ): Promise<ProviderToolCallResult<TResult>[]>;
}

export type MarrowToolExecutorOptions<TMeta = unknown> = MarrowToolGovernanceOptions<TMeta>;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function isOpenAIToolCall(call: unknown): call is OpenAIToolCallLike {
  const rec = asRecord(call);
  if (!rec || typeof rec.id !== 'string') return false;
  const fn = asRecord(rec.function);
  return Boolean(fn && typeof fn.name === 'string' && ('arguments' in fn));
}

function isAnthropicToolUse(call: unknown): call is AnthropicToolUseBlockLike {
  const rec = asRecord(call);
  return Boolean(rec && rec.type === 'tool_use' && typeof rec.id === 'string' && typeof rec.name === 'string');
}

function serializeToolOutput(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    const serialized = JSON.stringify(value ?? null);
    return serialized === undefined ? 'null' : serialized;
  } catch {
    return String(value);
  }
}

function formatProviderMessage(
  format: 'openai' | 'anthropic',
  id: string,
  content: string,
  isError: boolean,
): ProviderToolResultMessage {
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
export function governToolExecutor<
  TArgs = Record<string, unknown>,
  TResult = unknown,
  TMeta = unknown,
>(
  client: MarrowClient,
  executor: ToolExecutorFn<TArgs, TResult, TMeta>,
  options: MarrowToolExecutorOptions<TMeta> = {},
): GovernedToolExecutor<TArgs, TResult, TMeta> {
  const governed = async (name: string, args: TArgs, meta?: TMeta): Promise<TResult> => executeGovernedTool(
    client,
    {
      toolName: name,
      args,
      meta,
      defaultHarness: 'tool-executor',
      options,
    },
    () => executor(name, args, meta),
  );

  governed.handleToolCalls = async (
    toolCalls: ReadonlyArray<ProviderToolCallLike>,
    callOptions: HandleToolCallsOptions<TMeta> = {},
  ): Promise<ProviderToolCallResult<TResult>[]> => {
    const results: ProviderToolCallResult<TResult>[] = [];

    for (const call of toolCalls) {
      let id: string;
      let name: string;
      let format: 'openai' | 'anthropic';
      let parsedArgs: unknown;

      if (isOpenAIToolCall(call)) {
        id = call.id;
        name = call.function.name;
        format = 'openai';
        const rawArgs = call.function.arguments;
        if (typeof rawArgs === 'string') {
          const trimmed = rawArgs.trim();
          if (!trimmed) {
            parsedArgs = {};
          } else {
            try {
              parsedArgs = JSON.parse(trimmed);
            } catch {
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
        } else {
          parsedArgs = rawArgs ?? {};
        }
      } else if (isAnthropicToolUse(call)) {
        id = call.id;
        name = call.name;
        format = 'anthropic';
        parsedArgs = call.input ?? {};
      } else {
        // Safely skip non-tool blocks (e.g. Anthropic text blocks when passing response.content).
        continue;
      }

      try {
        const result = await governed(name, parsedArgs as TArgs, callOptions.meta);
        if (isMarrowToolBlockedResult(result)) {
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
        } else {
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
      } catch (error) {
        if (!callOptions.catchToolErrors || error instanceof MarrowRuntimeGateBlockedError) {
          throw error;
        }
        const safeErr = truncateText(
          redactToolText(error instanceof Error ? error.message : String(error ?? 'Tool execution failed')),
          500,
        );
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

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type GovernedToolMap<T extends Record<string, (...args: any[]) => any>> = {
  [K in keyof T]: (...args: Parameters<T[K]>) => Promise<Awaited<ReturnType<T[K]>>>;
};

/**
 * Wraps a plain `{ toolName: handler }` object with Marrow pre-action governance
 * and outcome closeout while preserving each handler's argument and return types.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function governToolMap<T extends Record<string, (...args: any[]) => any>>(
  client: MarrowClient,
  handlers: T,
  options: MarrowToolExecutorOptions = {},
): GovernedToolMap<T> {
  const governed = Object.create(null) as Record<string, unknown>;

  for (const [toolName, handler] of Object.entries(handlers)) {
    if (isForbiddenToolKey(toolName)) {
      continue;
    }
    if (typeof handler !== 'function') {
      governed[toolName] = handler;
      continue;
    }

    governed[toolName] = async (...callArgs: unknown[]) => executeGovernedTool(
      client,
      {
        toolName,
        args: callArgs[0],
        meta: callArgs[1],
        defaultHarness: 'tool-executor',
        options,
      },
      () => handler(...callArgs),
    );
  }

  return governed as GovernedToolMap<T>;
}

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

function readNested(obj: Record<string, unknown>, dottedKey: string): unknown {
  let current: unknown = obj;
  for (const segment of dottedKey.split('.')) {
    const rec = asRecord(current);
    if (!rec) return undefined;
    current = rec[segment];
  }
  return current;
}

function inferProviderFromResponse(
  data: Record<string, unknown>,
  usage: Record<string, unknown>,
): string | undefined {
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
  if (
    rawId.startsWith('msg_')
    || data.type === 'message'
    || usage.cache_read_input_tokens !== undefined
    || usage.cache_creation_input_tokens !== undefined
  ) {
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
export async function recordProviderUsage(
  client: MarrowClient,
  response: ProviderUsageResponseLike | null | undefined,
  options: RecordProviderUsageOptions = {},
): Promise<MarrowModelUsageResult | null> {
  const data = asRecord(response);
  if (!data) return null;

  const nestedResponse = asRecord(data.response);
  const nestedMessage = asRecord(data.message);
  const usage = asRecord(data.usage ?? nestedResponse?.usage ?? nestedMessage?.usage);
  if (!usage || Object.keys(usage).length === 0) return null;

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
    if (value !== undefined && validTokenCount(value) === undefined) {
      return null;
    }
  }

  const inputTokens = firstValidTokenCount(usage.input_tokens, usage.prompt_tokens);
  const outputTokens = firstValidTokenCount(usage.output_tokens, usage.completion_tokens);
  const cachedTokens = firstValidTokenCount(
    usage.cached_tokens,
    usage.cache_read_input_tokens,
    readNested(usage, 'prompt_tokens_details.cached_tokens'),
    readNested(usage, 'input_tokens_details.cached_tokens'),
  );
  let cacheWriteTokens = firstValidTokenCount(
    usage.cache_creation_input_tokens,
    readNested(usage, 'input_tokens_details.cache_write_tokens'),
  );
  const reasoningTokens = firstValidTokenCount(
    readNested(usage, 'completion_tokens_details.reasoning_tokens'),
    readNested(usage, 'output_tokens_details.reasoning_tokens'),
    usage.reasoning_tokens,
  );
  const totalTokens = firstValidTokenCount(usage.total_tokens);

  const pricingDimensions: Record<string, string | number> = {};
  if (reasoningTokens !== undefined) {
    pricingDimensions.reasoning_output = reasoningTokens;
  }

  const provider = safeUsageLabel(options.provider ?? inferProviderFromResponse(data, usage));
  const model = safeUsageLabel(options.model ?? data.model ?? nestedResponse?.model ?? nestedMessage?.model);

  // Anthropic cache creation TTL breakdown when present.
  const cacheCreation = asRecord(usage.cache_creation);
  if (provider === 'anthropic' && cacheCreation) {
    const five = validTokenCount(cacheCreation.ephemeral_5m_input_tokens);
    const hour = validTokenCount(cacheCreation.ephemeral_1h_input_tokens);
    if (five !== undefined && hour !== undefined) {
      const sum = validTokenCount(five + hour);
      if (sum === undefined) return null;
      if (cacheWriteTokens === undefined) cacheWriteTokens = sum;
      else if (sum !== cacheWriteTokens) return null;
      if (five > 0 && hour === 0) pricingDimensions.cache_ttl = '5m';
      else if (hour > 0 && five === 0) pricingDimensions.cache_ttl = '1h';
      else if (five > 0 && hour > 0) pricingDimensions.cache_ttl = 'mixed_unresolved';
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

  let costUsd: number | undefined;
  let costSource: 'provider_response' | undefined;
  if (usage.cost !== undefined) {
    if (typeof usage.cost === 'number' && Number.isFinite(usage.cost) && usage.cost >= 0) {
      costUsd = usage.cost;
      costSource = 'provider_response';
    }
  }

  let tokenSemantics: MarrowModelUsageInput['token_semantics'];
  if (provider === 'openai' && cachedTokens !== undefined) {
    tokenSemantics = 'input_includes_cache';
  } else if (provider === 'anthropic' && cachedTokens !== undefined && cacheWriteTokens !== undefined) {
    tokenSemantics = 'disjoint';
  }

  const billingHost = safeUsageLabel(
    options.billingHost
    ?? (provider === 'openrouter' ? 'openrouter' : provider === 'openai' || provider === 'anthropic' ? 'first_party' : undefined),
  );

  const rawId = safeUsageLabel(data.id ?? nestedResponse?.id ?? nestedMessage?.id);
  const usageEventId = rawId
    ? (provider ? safeUsageLabel(`${provider}:${rawId}`) : rawId)
    : undefined;

  const rawCreated = data.created_at ?? data.created ?? nestedResponse?.created_at;
  const occurredAt = typeof rawCreated === 'number' && Number.isFinite(rawCreated) && rawCreated > 0 && rawCreated < 8640000000000
    ? new Date(rawCreated * 1000).toISOString()
    : undefined;

  const actualTier = usage.service_tier ?? data.service_tier ?? nestedResponse?.service_tier;
  if (actualTier === 'default' && provider === 'openai') {
    pricingDimensions.tier = 'standard';
  } else if (['standard', 'priority', 'flex', 'fast', 'batch'].includes(String(actualTier))) {
    pricingDimensions.tier = String(actualTier);
  }

  const payload: MarrowModelUsageInput = {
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
