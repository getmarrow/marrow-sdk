"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isForbiddenToolKey = isForbiddenToolKey;
exports.isMarrowToolBlockedResult = isMarrowToolBlockedResult;
exports.truncateText = truncateText;
exports.redactToolText = redactToolText;
exports.sanitizeBoundedToolArgs = sanitizeBoundedToolArgs;
exports.formatBoundedArgsSummary = formatBoundedArgsSummary;
exports.inferToolSurfaces = inferToolSurfaces;
exports.inferToolType = inferToolType;
exports.executeGovernedTool = executeGovernedTool;
exports.validTokenCount = validTokenCount;
exports.firstValidTokenCount = firstValidTokenCount;
exports.safeUsageLabel = safeUsageLabel;
const client_1 = require("./client");
const runtime_gate_verdict_1 = require("./runtime-gate-verdict");
const SENSITIVE_KEY_PATTERN = /(?:secret|token|api[_-]?key|apikey|password|passwd|credential|authorization|private[_-]?key|access[_-]?key|client[_-]?secret|cookie|bearer|jwt)/i;
const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
function isForbiddenToolKey(key) {
    return FORBIDDEN_PROTO_KEYS.has(key);
}
const MAX_BOUNDED_DEPTH = 3;
const MAX_BOUNDED_KEYS = 12;
const MAX_BOUNDED_ITEMS = 10;
const MAX_BOUNDED_STRING = 120;
const MAX_SUMMARY_LENGTH = 180;
const MAX_ACTION_LENGTH = 500;
/**
 * Runtime type guard for `MarrowToolBlockedResult`.
 */
function isMarrowToolBlockedResult(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return false;
    const candidate = value;
    return candidate.blocked === true
        && typeof candidate.error === 'string'
        && typeof candidate.decision === 'string'
        && typeof candidate.exact_next_action === 'string';
}
function truncateText(value, maxLength) {
    if (value.length <= maxLength)
        return value;
    return `${value.slice(0, Math.max(0, maxLength - 3))}...`;
}
function redactToolText(value) {
    return value
        .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/gi, '[REDACTED_PRIVATE_KEY]')
        .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*$/gi, '[REDACTED_PRIVATE_KEY]')
        .replace(/(?<![a-z0-9+.-])([a-z][a-z0-9+.-]{0,15}:\/\/)([^/\s@?#]+@)/gi, '$1[REDACTED]@')
        .replace(/(\B--(?:password|pass|secret|api-key|apikey|token|auth|access-token|client-secret|private-key|key)=)([^\s"'`]+|"[^"]*"|'[^']*')/gi, '$1[REDACTED]')
        .replace(/(\B--(?:password|pass|secret|api-key|apikey|token|auth|access-token|client-secret|private-key|key)\s+)([^\s"'`]+|"[^"]*"|'[^']*')/gi, '$1[REDACTED]')
        .replace(/(\B-(?:p|k)\s+)([^\s"'`]+|"[^"]*"|'[^']*')/g, '$1[REDACTED]')
        .replace(/\b(Bearer|Token|ApiKey|API_KEY|MARROW_API_KEY|MARROW_KEY)\s+[\w.\-+/=]{12,}/gi, '$1 [REDACTED]')
        .replace(/\b([A-Z0-9_]*(?:SECRET|TOKEN|API[_-]?KEY|CREDENTIAL|PASSWORD|PRIVATE[_-]?KEY)[A-Z0-9_]*)\s*[:=]\s*['"]?[^'"\s,;]{6,}/gi, '$1=[REDACTED]')
        .replace(/\b(mrw_(?:live|test)_[A-Za-z0-9_\-]{8,})\b/g, '[REDACTED_MARROW_KEY]')
        .replace(/\bmrw_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}_[A-Fa-f0-9]{16,}\b/gi, '[REDACTED_MARROW_KEY]')
        .replace(/\b(?:sk|pk|ghp|github_pat|npm|cfut)[_-][A-Za-z0-9_\-]{12,}\b/g, '[REDACTED_TOKEN]')
        .replace(/\b(?:AIza[0-9A-Za-z\-_]{20,}|xox[baprs]-[0-9A-Za-z\-]{10,})\b/g, '[REDACTED_TOKEN]')
        .replace(/([?&])([^=&#\s]*(?:code|token|secret|signature|sig|credential|password|session|auth|api[_-]?key|apikey|client[_-]?secret|(?:^|[-_])key|key(?:[-_]|$))[^=&#\s]*=)[^&#\s]*/gi, '$1$2[redacted]')
        .replace(/([?&](?:token|key|secret|password|auth|signature|sig|session)=)[^&#\s]*/gi, '$1[redacted]');
}
function sanitizeBoundedToolArgs(value, depth = 0, seen = new WeakSet()) {
    if (value === null || value === undefined)
        return value;
    if (typeof value === 'boolean' || typeof value === 'number')
        return value;
    if (typeof value === 'bigint')
        return value.toString();
    if (typeof value === 'string') {
        const redacted = redactToolText(value);
        return truncateText(redacted, MAX_BOUNDED_STRING);
    }
    if (typeof Buffer !== 'undefined' && Buffer.isBuffer(value)) {
        return `[binary ${value.byteLength} bytes]`;
    }
    if (ArrayBuffer.isView(value)) {
        return `[binary ${value.byteLength} bytes]`;
    }
    if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? '[invalid-date]' : value.toISOString();
    }
    if (value instanceof Error) {
        return truncateText(redactToolText(`${value.name}: ${value.message}`), MAX_BOUNDED_STRING);
    }
    if (depth >= MAX_BOUNDED_DEPTH)
        return '[truncated-depth]';
    if (typeof value === 'object') {
        if (seen.has(value))
            return '[circular]';
        seen.add(value);
        try {
            if (Array.isArray(value)) {
                const sliced = value.slice(0, MAX_BOUNDED_ITEMS).map((item) => sanitizeBoundedToolArgs(item, depth + 1, seen));
                if (value.length > MAX_BOUNDED_ITEMS) {
                    sliced.push(`[+${value.length - MAX_BOUNDED_ITEMS} more items]`);
                }
                return sliced;
            }
            const entries = Object.entries(value);
            const out = Object.create(null);
            for (const [key, item] of entries.slice(0, MAX_BOUNDED_KEYS)) {
                if (isForbiddenToolKey(key))
                    continue;
                const safeKey = truncateText(redactToolText(key), 64);
                if (isForbiddenToolKey(safeKey))
                    continue;
                if (SENSITIVE_KEY_PATTERN.test(key)) {
                    out[safeKey] = '[redacted]';
                }
                else {
                    out[safeKey] = sanitizeBoundedToolArgs(item, depth + 1, seen);
                }
            }
            if (entries.length > MAX_BOUNDED_KEYS) {
                out._truncated_keys = entries.length - MAX_BOUNDED_KEYS;
            }
            return out;
        }
        finally {
            seen.delete(value);
        }
    }
    return truncateText(redactToolText(String(value)), MAX_BOUNDED_STRING);
}
function formatBoundedArgsSummary(boundedArgs, maxLength = MAX_SUMMARY_LENGTH) {
    if (boundedArgs === undefined || boundedArgs === null)
        return '';
    if (typeof boundedArgs === 'string')
        return truncateText(boundedArgs, maxLength);
    if (typeof boundedArgs === 'number' || typeof boundedArgs === 'boolean')
        return String(boundedArgs);
    if (typeof boundedArgs === 'object' && !Array.isArray(boundedArgs) && Object.keys(boundedArgs).length === 0) {
        return '';
    }
    try {
        const serialized = JSON.stringify(boundedArgs);
        if (!serialized || serialized === '{}' || serialized === '[]')
            return '';
        return truncateText(redactToolText(serialized), maxLength);
    }
    catch {
        return '[unserializable-args]';
    }
}
function inferToolSurfaces(value) {
    const lower = value.toLowerCase();
    const surfaces = new Set();
    if (/\b(git|github|gh|pull request|pr|commit|merge|push)\b/.test(lower))
        surfaces.add('github');
    if (/\b(cloudflare|worker|wrangler)\b/.test(lower))
        surfaces.add('cloudflare');
    if (/\b(npm|package|publish)\b/.test(lower))
        surfaces.add('npm');
    if (/\b(doc|docs|readme|getmarrow\.ai)\b/.test(lower))
        surfaces.add('docs');
    if (/\b(prod|production|deploy|release)\b/.test(lower))
        surfaces.add('production');
    if (/\b(secret|token|credential|key|permission)\b/.test(lower))
        surfaces.add('secrets');
    return surfaces.size > 0 ? Array.from(surfaces) : ['tool'];
}
function inferToolType(value) {
    const lower = value.toLowerCase();
    if (/\b(deploy|release|cloudflare|worker|wrangler)\b/.test(lower))
        return 'deploy';
    if (/\b(publish|npm|package)\b/.test(lower))
        return 'publish';
    if (/\b(audit|security|secret|token|credential|permission|opsec)\b/.test(lower))
        return 'security';
    if (/\b(patch|fix|bug|harden|remediate)\b/.test(lower))
        return 'implementation';
    if (/\b(review|merge|pr|pull request)\b/.test(lower))
        return 'process';
    return 'general';
}
function riskToleranceForPolicy(policy) {
    if (policy === 'block_high')
        return 'medium';
    if (policy === 'off')
        return 'high';
    return 'high';
}
function safeErrorText(error) {
    if (error instanceof Error) {
        return truncateText(redactToolText(error.message || error.name || 'Error'), 500);
    }
    return truncateText(redactToolText(String(error ?? 'Unknown error')), 500);
}
function asRecord(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}
function unavailableVerdict() {
    return {
        shape: 'sdk_fallback',
        decision: 'owner_approval_required',
        server_decision: 'review_required',
        enforcement_decision: null,
        enforced: null,
        allow: false,
        degraded: true,
        authority_unavailable: true,
        risk_level: 'high',
        gate_receipt_id: null,
        decision_id: null,
        proof_required: true,
        server_reasons: [],
    };
}
function buildBlockedOutcome(stop, verdict, runtime, toolName, action, args, meta, policyReasonOverride) {
    const ownerApproval = stop === 'owner_approval_required'
        ? (0, runtime_gate_verdict_1.ownerApprovalHoldFromRuntime)(runtime, verdict)
        : null;
    const gateError = new runtime_gate_verdict_1.MarrowRuntimeGateBlockedError(verdict);
    const receiptSuffix = verdict.gate_receipt_id ? ` Gate receipt ${verdict.gate_receipt_id}.` : '';
    const errorMessage = policyReasonOverride
        ? `${policyReasonOverride}${receiptSuffix} The action did not run.`
        : ownerApproval
            ? `${ownerApproval.reason}${receiptSuffix} The action did not run.`
            : stop === 'policy'
                ? `Marrow runtime verdict ${verdict.server_decision || verdict.decision} (${verdict.risk_level || 'unknown'}) does not allow this action under riskPolicy block_high.${receiptSuffix}`
                : gateError.message;
    const exactNextAction = ownerApproval
        ? ownerApproval.exact_next_action
        : `Do not run this action. ${errorMessage}`;
    const blockedResult = {
        blocked: true,
        error: errorMessage,
        decision: verdict.decision,
        gate_receipt_id: verdict.gate_receipt_id,
        decision_id: verdict.decision_id,
        exact_next_action: exactNextAction,
        ...(ownerApproval ? { owner_approval: ownerApproval } : {}),
    };
    const ctx = {
        toolName,
        action,
        args,
        meta,
        runtime,
        ownerApproval,
        error: gateError,
        blockedResult,
    };
    return { error: gateError, blockedResult, ctx };
}
async function handleBlocked(onBlocked, verdict, outcome) {
    if (typeof onBlocked === 'function') {
        return onBlocked(verdict, outcome.ctx);
    }
    if (onBlocked === 'return_error') {
        return outcome.blockedResult;
    }
    throw outcome.error;
}
/**
 * Executes a single tool invocation under Marrow runtime governance,
 * matching `runGuarded()`'s verdict, receipt, hold, block, and commit semantics
 * while respecting read-only `completion_contract.must_commit_outcome === false`
 * and rethrowing original tool exceptions after recording failed outcomes.
 */
async function executeGovernedTool(client, params, execute) {
    const options = params.options || {};
    const riskPolicy = options.riskPolicy ?? 'warn';
    if (riskPolicy === 'off') {
        return await execute();
    }
    const harness = options.harness || params.defaultHarness;
    const safeToolName = truncateText(redactToolText(params.toolName), 120);
    const boundedArgs = sanitizeBoundedToolArgs(params.args);
    const argsSummary = formatBoundedArgsSummary(boundedArgs);
    const actionCtx = {
        toolName: params.toolName,
        args: params.args,
        meta: params.meta,
    };
    const rawAction = options.resolveAction
        ? options.resolveAction(actionCtx)
        : argsSummary
            ? `run tool ${safeToolName}: ${argsSummary}`
            : `run tool ${safeToolName}`;
    const safeAction = truncateText(redactToolText(rawAction), MAX_ACTION_LENGTH);
    const surfaces = options.resolveSurfaces
        ? options.resolveSurfaces(actionCtx)
        : inferToolSurfaces(`${safeToolName} ${safeAction}`);
    const actionType = options.resolveType
        ? options.resolveType(actionCtx)
        : inferToolType(`${safeToolName} ${safeAction}`);
    const target = `tool:${safeToolName}`;
    const context = {
        tool_name: safeToolName,
        harness,
        marrow_sdk_tool_adapter: true,
        ...(boundedArgs !== undefined ? { args_summary: boundedArgs } : {}),
    };
    let runtime = null;
    try {
        runtime = await client.agentRuntime({
            action: safeAction,
            target,
            type: actionType,
            role: options.role || 'general',
            surfaces,
            project: options.project,
            harness,
            context,
            risk_tolerance: options.riskTolerance || riskToleranceForPolicy(riskPolicy),
            requires_approval: options.requiresApproval,
        });
    }
    catch (runtimeError) {
        if (riskPolicy === 'block_high') {
            const verdict = unavailableVerdict();
            const blocked = buildBlockedOutcome('owner_approval_required', verdict, null, safeToolName, safeAction, params.args, params.meta, `Blocked before execution because Marrow could not run the agent runtime check (${(0, client_1.classifyMarrowFailure)(runtimeError)}).`);
            return await handleBlocked(options.onBlocked, verdict, blocked);
        }
    }
    const verdict = runtime ? (0, runtime_gate_verdict_1.readRuntimeGateVerdict)(runtime) : null;
    if (runtime && verdict) {
        let stop = (0, runtime_gate_verdict_1.runtimeVerdictStop)(verdict, riskPolicy, Boolean(options.ownerApprovalReceiptId));
        if (!stop && verdict.decision === 'unknown' && (verdict.enforced !== false || riskPolicy === 'block_high')) {
            stop = 'block';
        }
        if (!stop && riskPolicy === 'block_high' && (verdict.risk_level === 'high' || runtime.decision_brief?.risk?.level === 'high')) {
            stop = 'policy';
        }
        if (stop) {
            const blocked = buildBlockedOutcome(stop, verdict, runtime, safeToolName, safeAction, params.args, params.meta);
            return await handleBlocked(options.onBlocked, verdict, blocked);
        }
    }
    const completionContract = asRecord(runtime?.completion_contract);
    const mustCommitOutcome = completionContract?.must_commit_outcome !== false;
    const gateReceiptId = verdict?.gate_receipt_id
        || runtime?.gate_receipt?.id
        || (typeof runtime?.gate_receipt_id === 'string' ? runtime.gate_receipt_id : null)
        || undefined;
    let decisionId = verdict?.decision_id
        || (typeof completionContract?.decision_id === 'string' && completionContract.decision_id.trim()
            ? completionContract.decision_id.trim()
            : undefined)
        || undefined;
    if (mustCommitOutcome && !decisionId && completionContract?.decision_creation_required !== false) {
        try {
            const thinkResult = await client.think({
                action: safeAction,
                target,
                surfaces,
                type: actionType,
                context: {
                    ...context,
                    role: options.role || 'general',
                    surfaces,
                },
                checkLoop: false,
            });
            if (typeof thinkResult?.decisionId === 'string' && thinkResult.decisionId.trim()) {
                decisionId = thinkResult.decisionId.trim();
            }
        }
        catch {
            // Best-effort decision creation when /v1/agent/runtime did not create one.
        }
    }
    const ownerApprovalResume = Boolean(options.ownerApprovalReceiptId)
        && verdict?.decision === 'owner_approval_required'
        && verdict.enforced !== false;
    const permitRequired = Boolean(options.requireActionPermit || ownerApprovalResume);
    let actionPermit = null;
    if (permitRequired) {
        try {
            actionPermit = await client.issueActionPermit({
                action: safeAction,
                action_type: actionType,
                target,
                surfaces,
                decision_id: decisionId || undefined,
                gate_receipt_id: gateReceiptId || null,
                owner_approval_receipt_id: options.ownerApprovalReceiptId || null,
                proof_requirements: runtime?.proof_pack?.fields || [],
                policy_mode: riskPolicy === 'block_high' ? 'enforce' : 'warn',
            });
            const verified = await client.verifyActionPermit({
                permit: actionPermit.permit,
                action: safeAction,
                action_type: actionType,
                target,
                surfaces,
            });
            if (verified.verified !== true) {
                throw new Error('Marrow action permit verification failed');
            }
        }
        catch (permitError) {
            const permitVerdict = verdict || unavailableVerdict();
            const blocked = buildBlockedOutcome('block', permitVerdict, runtime, safeToolName, safeAction, params.args, params.meta, `Blocked before execution because the required Marrow action permit was not verified: ${safeErrorText(permitError)}.`);
            return await handleBlocked(options.onBlocked, permitVerdict, blocked);
        }
    }
    const evidenceSource = `sdk_${harness.replace(/[^a-z0-9_]+/gi, '_')}`;
    try {
        const result = await execute();
        if (mustCommitOutcome) {
            const outcomeText = `Tool ${safeToolName} completed: ${safeAction}`;
            const proof = {
                summary: safeAction,
                checks: ['tool_execution_returned'],
                evidence_source: evidenceSource,
                evidence_state: 'observed_only',
                verified_completion: false,
                outcome: outcomeText,
                tool_name: safeToolName,
                ...(gateReceiptId ? { gate_receipt_id: gateReceiptId } : {}),
            };
            try {
                await client.commit({
                    decisionId,
                    gateReceiptId,
                    success: true,
                    outcome: outcomeText,
                    proof,
                });
            }
            catch (commitError) {
                process.stderr.write(`[marrow] Warning: governed tool outcome commit failed: ${safeErrorText(commitError)}\n`);
            }
            if (actionPermit?.permit) {
                try {
                    await client.closeActionPermit({
                        permit: actionPermit.permit,
                        permit_id: actionPermit.permit_id,
                        decision_id: decisionId,
                        success: true,
                        evidence: proof,
                    });
                }
                catch (closeError) {
                    process.stderr.write(`[marrow] Warning: governed tool permit close failed: ${safeErrorText(closeError)}\n`);
                }
            }
        }
        return result;
    }
    catch (toolError) {
        if (mustCommitOutcome) {
            const failureType = (0, client_1.classifyMarrowFailure)(toolError);
            const publicError = safeErrorText(toolError);
            const outcomeText = `Tool ${safeToolName} failed (${failureType}): ${publicError}`;
            const proof = {
                summary: safeAction,
                checks: ['tool_execution_failed'],
                evidence_source: evidenceSource,
                evidence_state: 'failed',
                verified_completion: false,
                outcome: outcomeText,
                tool_name: safeToolName,
                error: publicError,
                ...(gateReceiptId ? { gate_receipt_id: gateReceiptId } : {}),
            };
            try {
                await client.commit({
                    decisionId,
                    gateReceiptId,
                    success: false,
                    outcome: outcomeText,
                    proof,
                });
            }
            catch (commitError) {
                process.stderr.write(`[marrow] Warning: governed tool failure commit failed: ${safeErrorText(commitError)}\n`);
            }
            if (actionPermit?.permit) {
                try {
                    await client.closeActionPermit({
                        permit: actionPermit.permit,
                        permit_id: actionPermit.permit_id,
                        decision_id: decisionId,
                        success: false,
                        evidence: proof,
                    });
                }
                catch (closeError) {
                    process.stderr.write(`[marrow] Warning: governed tool failure permit close failed: ${safeErrorText(closeError)}\n`);
                }
            }
        }
        throw toolError;
    }
}
/**
 * Helper for safe nonnegative safe-integer token count parsing.
 */
function validTokenCount(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}
function firstValidTokenCount(...values) {
    for (const value of values) {
        const parsed = validTokenCount(value);
        if (parsed !== undefined)
            return parsed;
    }
    return undefined;
}
const SAFE_USAGE_LABEL = /^[a-zA-Z0-9_.:/@-]{1,160}$/;
const CREDENTIAL_LIKE = /(?:mrw_(?:live|test)_[A-Za-z0-9_-]{8,}|mrw_[0-9a-f-]{36}_[a-f0-9]{16,}|(?:sk|pk|ghp|github_pat|npm|cfut)[_-][A-Za-z0-9_-]{12,})/i;
function safeUsageLabel(value) {
    if (typeof value !== 'string')
        return undefined;
    const trimmed = value.trim();
    return trimmed && SAFE_USAGE_LABEL.test(trimmed) && !CREDENTIAL_LIKE.test(trimmed) ? trimmed : undefined;
}
//# sourceMappingURL=adapter-core.js.map