import { type MarrowClient } from './client';
import { MarrowRuntimeGateBlockedError } from './runtime-gate-verdict';
import type { MarrowAgentRuntimeResult, MarrowDecisionBriefRole, MarrowGovernanceProject, MarrowGuardedRiskPolicy, MarrowOwnerApprovalHold, MarrowRuntimeGateVerdict, MarrowRuntimeGateVerdictDecision, MarrowWorkflowGateRiskTolerance } from './types';
export declare function isForbiddenToolKey(key: string): boolean;
/**
 * Structured return value emitted when a governed tool is blocked or held
 * and `onBlocked: 'return_error'` is configured.
 */
export interface MarrowToolBlockedResult {
    blocked: true;
    error: string;
    decision: MarrowRuntimeGateVerdictDecision;
    gate_receipt_id: string | null;
    decision_id: string | null;
    exact_next_action: string;
    owner_approval?: MarrowOwnerApprovalHold | null;
}
/**
 * Context passed to a custom `onBlocked(verdict, ctx)` handler.
 */
export interface MarrowToolBlockedContext<TMeta = unknown> {
    toolName: string;
    action: string;
    args: unknown;
    meta?: TMeta;
    runtime: MarrowAgentRuntimeResult | null;
    ownerApproval: MarrowOwnerApprovalHold | null;
    error: MarrowRuntimeGateBlockedError;
    blockedResult: MarrowToolBlockedResult;
}
export type MarrowToolOnBlocked<TMeta = unknown> = 'throw' | 'return_error' | ((verdict: MarrowRuntimeGateVerdict, ctx: MarrowToolBlockedContext<TMeta>) => unknown | Promise<unknown>);
export interface MarrowToolActionContext<TMeta = unknown> {
    toolName: string;
    args: unknown;
    meta?: TMeta;
}
/**
 * Shared governance options for drop-in framework tool adapters.
 */
export interface MarrowToolGovernanceOptions<TMeta = unknown> {
    /** Override the action string sent to Marrow for a tool invocation. */
    resolveAction?: (ctx: MarrowToolActionContext<TMeta>) => string;
    /** Override the surfaces reported to Marrow for a tool invocation. */
    resolveSurfaces?: (ctx: MarrowToolActionContext<TMeta>) => string[];
    /** Override the action type reported to Marrow for a tool invocation. */
    resolveType?: (ctx: MarrowToolActionContext<TMeta>) => string;
    /** Role label sent to Marrow (defaults to `'general'`). */
    role?: MarrowDecisionBriefRole | string;
    /** Optional sanitized project signals bound to this workspace. */
    project?: MarrowGovernanceProject & {
        fingerprint?: string;
        harness?: string;
    };
    /** Harness label reported with runtime coverage. */
    harness?: string;
    /** Risk policy applied to runtime gate verdicts (defaults to `'warn'`). */
    riskPolicy?: MarrowGuardedRiskPolicy;
    /** Request explicit approval evaluation from Marrow. */
    requiresApproval?: boolean;
    /** Workflow gate risk tolerance override. */
    riskTolerance?: MarrowWorkflowGateRiskTolerance;
    /** Server-issued owner approval receipt for resuming a held action. */
    ownerApprovalReceiptId?: string;
    /** Require a signed Marrow action permit before executing the tool. */
    requireActionPermit?: boolean;
    /**
     * Behavior when Marrow blocks or holds a tool call:
     * - `'throw'` (default): throws `MarrowRuntimeGateBlockedError`.
     * - `'return_error'`: returns a structured `{ blocked: true, error, decision, gate_receipt_id, exact_next_action }` object.
     * - callback: invokes `(verdict, ctx)` and returns its result.
     */
    onBlocked?: MarrowToolOnBlocked<TMeta>;
}
/**
 * Runtime type guard for `MarrowToolBlockedResult`.
 */
export declare function isMarrowToolBlockedResult(value: unknown): value is MarrowToolBlockedResult;
export declare function truncateText(value: string, maxLength: number): string;
export declare function redactToolText(value: string): string;
export declare function sanitizeBoundedToolArgs(value: unknown, depth?: number, seen?: WeakSet<object>): unknown;
export declare function formatBoundedArgsSummary(boundedArgs: unknown, maxLength?: number): string;
export declare function inferToolSurfaces(value: string): string[];
export declare function inferToolType(value: string): string;
/**
 * Executes a single tool invocation under Marrow runtime governance,
 * matching `runGuarded()`'s verdict, receipt, hold, block, and commit semantics
 * while respecting read-only `completion_contract.must_commit_outcome === false`
 * and rethrowing original tool exceptions after recording failed outcomes.
 */
export declare function executeGovernedTool<TResult, TMeta = unknown>(client: MarrowClient, params: {
    toolName: string;
    args: unknown;
    meta?: TMeta;
    defaultHarness: string;
    options?: MarrowToolGovernanceOptions<TMeta>;
}, execute: () => Promise<TResult> | TResult): Promise<TResult>;
/**
 * Helper for safe nonnegative safe-integer token count parsing.
 */
export declare function validTokenCount(value: unknown): number | undefined;
export declare function firstValidTokenCount(...values: unknown[]): number | undefined;
export declare function safeUsageLabel(value: unknown): string | undefined;
//# sourceMappingURL=adapter-core.d.ts.map