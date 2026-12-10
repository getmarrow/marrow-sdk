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
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface VercelToolLike<TArgs = any, TResult = any> {
  description?: string;
  parameters?: unknown;
  inputSchema?: unknown;
  outputSchema?: unknown;
  toModelOutput?: unknown;
  needsApproval?: unknown;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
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
export function governVercelTools<T extends Record<string, VercelToolLike>>(
  client: MarrowClient,
  tools: T,
  options: MarrowVercelToolsOptions = {},
): T {
  const governed = Object.create(null) as Record<string, VercelToolLike>;

  for (const [toolName, tool] of Object.entries(tools)) {
    if (isForbiddenToolKey(toolName)) {
      continue;
    }
    if (!tool || typeof tool !== 'object' || typeof tool.execute !== 'function') {
      governed[toolName] = tool;
      continue;
    }

    const originalExecute = tool.execute;
    const wrappedTool: VercelToolLike = {
      ...tool,
      execute: async (args: unknown, execOptions?: VercelToolExecutionOptions) => executeGovernedTool(
        client,
        {
          toolName,
          args,
          meta: execOptions,
          defaultHarness: 'vercel-ai',
          options,
        },
        () => originalExecute.call(tool, args, execOptions),
      ),
    };
    governed[toolName] = wrappedTool;
  }

  return governed as T;
}

/**
 * Convenience 1-liner that wraps a Vercel AI SDK tool map using `options.client`
 * or `marrowFromEnv()`.
 */
export function withMarrowGovernance<T extends Record<string, VercelToolLike>>(
  tools: T,
  options: MarrowWithGovernanceOptions = {},
): T {
  const { client, ...governanceOptions } = options;
  const resolvedClient = client ?? marrowFromEnv();
  return governVercelTools(resolvedClient, tools, governanceOptions);
}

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
  // Snake-case provider fallbacks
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

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function hasMalformedSuppliedCount(values: unknown[]): boolean {
  return values.some((value) => value !== undefined && validTokenCount(value) === undefined);
}

/**
 * Creates a Vercel AI SDK `onStepFinish` callback that forwards real provider-reported
 * token counts to `client.modelUsage()`. Strictly no-ops when usage counts are absent
 * and never invents token counts or savings.
 */
export function createMarrowStepUsageRecorder(
  client: MarrowClient,
  options: MarrowStepUsageRecorderOptions = {},
): (step: VercelStepResultLike) => Promise<MarrowModelUsageResult | null> {
  return async (step: VercelStepResultLike): Promise<MarrowModelUsageResult | null> => {
    const usage = asRecord(step?.usage);
    if (!usage) return null;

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

    const inputTokens = firstValidTokenCount(
      usage.inputTokens,
      usage.promptTokens,
      usage.input_tokens,
      usage.prompt_tokens,
    );
    const outputTokens = firstValidTokenCount(
      usage.outputTokens,
      usage.completionTokens,
      usage.output_tokens,
      usage.completion_tokens,
    );
    const cachedTokens = firstValidTokenCount(
      usage.cachedInputTokens,
      usage.cached_input_tokens,
      usage.cached_tokens,
      inputDetails?.cacheReadTokens,
    );
    const cacheWriteTokens = firstValidTokenCount(
      inputDetails?.cacheWriteTokens,
    );
    const reasoningTokens = firstValidTokenCount(
      usage.reasoningTokens,
      usage.reasoning_tokens,
      outputDetails?.reasoningTokens,
    );
    const totalTokens = firstValidTokenCount(
      usage.totalTokens,
      usage.total_tokens,
    );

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
    const provider = safeUsageLabel(options.provider ?? step?.provider);
    const model = safeUsageLabel(options.model ?? response?.modelId ?? step?.model);
    const rawResponseId = safeUsageLabel(response?.id);
    const usageEventId = rawResponseId
      ? (provider ? safeUsageLabel(`${provider}:${rawResponseId}`) : rawResponseId)
      : undefined;

    let occurredAt: string | undefined;
    const rawTimestamp = response?.timestamp;
    if (rawTimestamp instanceof Date && !Number.isNaN(rawTimestamp.getTime())) {
      occurredAt = rawTimestamp.toISOString();
    } else if (typeof rawTimestamp === 'string' && Number.isFinite(Date.parse(rawTimestamp))) {
      occurredAt = new Date(rawTimestamp).toISOString();
    }

    const pricingDimensions: Record<string, string | number> = {};
    if (reasoningTokens !== undefined) {
      pricingDimensions.reasoning_output = reasoningTokens;
    }

    const payload: MarrowModelUsageInput = {
      ...(provider ? { provider } : {}),
      ...(model ? { model } : {}),
      ...(options.billingHost ? { billing_host: safeUsageLabel(options.billingHost) } : {}),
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
    } catch (error) {
      if (options.onError) {
        options.onError(error);
      } else {
        const msg = error instanceof Error ? error.message : String(error ?? 'Unknown error');
        process.stderr.write(`[marrow] Warning: Vercel AI step usage capture failed: ${truncateText(redactToolText(msg), 300)}\n`);
      }
      return null;
    }
  };
}
