"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MarrowRuntimeGateBlockedError = void 0;
exports.readRuntimeGateVerdict = readRuntimeGateVerdict;
exports.ownerApprovalHoldFromRuntime = ownerApprovalHoldFromRuntime;
exports.runtimeVerdictStop = runtimeVerdictStop;
/**
 * Reads the runtime gate verdict from either wire shape of POST /v1/agent/runtime.
 *
 * The expanded shape carries `risk_gate.{allow, decision, enforcement_decision,
 * enforced}`. The slim shape (served to @getmarrow/sdk by default) carries no
 * `risk_gate`; it has the same verdict as top-level `decision`,
 * `enforcement_decision` and `risk_gate_enforced`. Every field read here is
 * present in both shapes or has an exact equivalent, so a guarded run reaches
 * the same verdict from either response.
 */
const BLOCK_DECISIONS = new Set(['block', 'blocked', 'deny', 'denied']);
const HOLD_DECISIONS = new Set(['review_required', 'owner_approval_required']);
const WARN_DECISIONS = new Set(['warn']);
// `selected` and `synthesized` are accepted arbitration resolutions; the
// backend reports them in enforcement_decision.
const ALLOW_DECISIONS = new Set(['allow', 'proceed', 'owner_approved', 'selected', 'synthesized']);
// `advisory` is the enforcement_decision of a plan without production
// enforcement. It describes the plan, not the verdict.
const NON_VERDICT_DECISIONS = new Set(['advisory']);
const DECISION_RANK = {
    allow: 0,
    warn: 1,
    unknown: 2,
    owner_approval_required: 3,
    block: 4,
};
const RISK_RANK = { low: 0, medium: 1, high: 2 };
const SERVER_ENDPOINT = /^\/v1\/[A-Za-z0-9/_.:{}-]{1,200}$/;
function record(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}
function text(value, maximum = 500) {
    if (typeof value !== 'string')
        return null;
    const trimmed = value.trim();
    return trimmed ? trimmed.slice(0, maximum) : null;
}
function classifyDecision(value) {
    // An absent field says nothing; a present field the SDK cannot read is an
    // unrecognised verdict, never an allow.
    if (value === undefined || value === null)
        return null;
    if (typeof value !== 'string')
        return 'unknown';
    const normalized = value.trim().toLowerCase();
    if (NON_VERDICT_DECISIONS.has(normalized))
        return null;
    if (!normalized)
        return 'unknown';
    if (BLOCK_DECISIONS.has(normalized))
        return 'block';
    if (HOLD_DECISIONS.has(normalized))
        return 'owner_approval_required';
    if (WARN_DECISIONS.has(normalized))
        return 'warn';
    if (ALLOW_DECISIONS.has(normalized))
        return 'allow';
    return 'unknown';
}
function riskLevel(value) {
    return value === 'low' || value === 'medium' || value === 'high' ? value : null;
}
/**
 * The strictest verdict across every decision field the response carries:
 * block > owner_approval_required > unknown > warn > allow.
 */
function readRuntimeGateVerdict(runtime) {
    const data = (record(runtime) || {});
    const riskGate = record(data.risk_gate);
    const sdkFallback = data.source === 'unavailable' || data.source === 'last_known' || data.stale === true;
    const slimFields = typeof data.decision === 'string' || typeof data.enforcement_decision === 'string'
        || typeof data.risk_gate_enforced === 'boolean' || data.response_mode === 'slim';
    const decisionFields = [
        riskGate?.decision,
        riskGate?.enforcement_decision,
        data.decision,
        data.enforcement_decision,
    ];
    let decision = null;
    for (const field of decisionFields) {
        const classified = classifyDecision(field);
        if (classified && (decision === null || DECISION_RANK[classified] > DECISION_RANK[decision]))
            decision = classified;
    }
    const enforcementFlags = [riskGate?.enforced, data.risk_gate_enforced].filter((flag) => typeof flag === 'boolean');
    let enforced = enforcementFlags.includes(true) ? true : enforcementFlags.includes(false) ? false : null;
    if (enforced === null) {
        const advisory = [riskGate?.enforcement_decision, data.enforcement_decision]
            .some((field) => typeof field === 'string' && field.trim().toLowerCase() === 'advisory');
        const planEnforcement = record(record(data.plan_access)?.features)?.production_action_enforcement;
        if (advisory)
            enforced = false;
        else if (typeof planEnforcement === 'boolean')
            enforced = planEnforcement;
    }
    const authorization = record(data.runtime_authorization);
    const gateReceipt = record(data.gate_receipt);
    const performance = record(data.performance);
    const degraded = sdkFallback
        || data.available === false
        || record(performance?.status_authority)?.state === 'degraded'
        || record(performance?.gate_authority)?.state === 'degraded'
        || authorization?.kind === 'degraded_gate_no_authority'
        || gateReceipt?.kind === 'degraded_gate_no_authority'
        || record(riskGate?.policy)?.mode === 'agent_runtime_degraded';
    const noAuthority = sdkFallback
        || authorization?.kind === 'degraded_gate_no_authority'
        || authorization?.authorization_granted === false
        || riskGate?.authorization_granted === false
        || gateReceipt?.authorization_granted === false;
    let risk = null;
    for (const candidate of [riskLevel(riskGate?.risk_level), riskLevel(data.risk_level)]) {
        if (candidate && (risk === null || RISK_RANK[candidate] > RISK_RANK[risk]))
            risk = candidate;
    }
    const arbitrationResolution = record(data.arbitration)?.resolution;
    const arbitrationHolds = arbitrationResolution === 'blocked' || arbitrationResolution === 'review_required';
    const resolved = decision ?? 'unknown';
    // Expanded risk_gate.allow when the response carries it; otherwise the same
    // value derived from slim fields. An owner-approval hold is "not blocked"
    // (allow: true) on the expanded shape, so it stays true here too.
    const expandedAllow = riskGate?.allow;
    // A present risk_gate without a boolean allow is not an allow (3.7.64 read
    // `!risk_gate.allow` the same way).
    const allow = riskGate
        ? expandedAllow === true
        : decision === null
            ? null
            : !(resolved === 'block'
                || resolved === 'unknown'
                || arbitrationHolds
                || (degraded && resolved === 'owner_approval_required'));
    const gateReceiptId = text(gateReceipt?.id, 200) || text(gateReceipt?.receipt_id, 200)
        || text(data.gate_receipt_id, 200) || text(riskGate?.gate_receipt_id, 200) || text(authorization?.id, 200);
    const decisionId = text(data.decision_id, 200) || text(authorization?.decision_id, 200);
    const proofPack = record(data.proof_pack);
    return {
        shape: sdkFallback ? 'sdk_fallback' : riskGate ? 'expanded' : slimFields ? 'slim' : 'none',
        decision: resolved,
        server_decision: text(riskGate?.decision, 64) || text(data.decision, 64),
        enforcement_decision: text(riskGate?.enforcement_decision, 64) || text(data.enforcement_decision, 64),
        enforced,
        allow,
        degraded: Boolean(degraded),
        authority_unavailable: Boolean(noAuthority),
        risk_level: risk,
        gate_receipt_id: gateReceiptId,
        decision_id: decisionId,
        proof_required: proofPack?.required === true || data.proof_required === true,
        server_reasons: Array.isArray(riskGate?.reasons)
            ? riskGate.reasons.slice(0, 8).map((reason) => {
                const item = record(reason) || {};
                return {
                    code: text(item.code, 120) || 'unspecified',
                    severity: text(item.severity, 32) || 'unknown',
                    message: text(item.message, 300) || '',
                };
            })
            : [],
    };
}
/** Owner-approval guidance the server published for a held gate receipt, never caller-written. */
function ownerApprovalHoldFromRuntime(runtime, verdict) {
    const data = (record(runtime) || {});
    const guidance = record(record(data.completion_contract)?.owner_approval);
    const authorization = record(data.runtime_authorization);
    const endpoint = (value) => {
        const candidate = text(value, 240);
        return candidate && SERVER_ENDPOINT.test(candidate) ? candidate : null;
    };
    // Advisory plans have no owner approval to wait for; a degraded advisory
    // hold clears only when Marrow recovers and a fresh verdict allows the action.
    const advisoryDegraded = verdict.degraded && verdict.enforced === false;
    const approvable = !verdict.authority_unavailable
        && !advisoryDegraded
        && Boolean(verdict.gate_receipt_id)
        && authorization?.durable !== false;
    const pollAfter = guidance?.approval_status_poll_after_ms;
    const receiptField = text(guidance?.receipt_field, 64);
    const approvalEndpoint = approvable ? endpoint(guidance?.approval_endpoint) : null;
    const statusEndpoint = approvable ? endpoint(guidance?.approval_status_endpoint) : null;
    const statusPollMs = statusEndpoint && typeof pollAfter === 'number' && Number.isInteger(pollAfter) && pollAfter > 0
        ? pollAfter
        : null;
    const receipt = verdict.gate_receipt_id;
    const decision = verdict.decision_id ? `decision ${verdict.decision_id}` : 'the held decision';
    return {
        state: 'owner_approval_required',
        gate_receipt_id: verdict.gate_receipt_id,
        decision_id: verdict.decision_id,
        enforced: verdict.enforced,
        degraded: verdict.degraded,
        approvable,
        receipt_field: approvable && receiptField === 'owner_approval_receipt_id' ? receiptField : null,
        approval_endpoint: approvalEndpoint,
        approval_authority: approvable ? text(guidance?.approval_authority, 64) : null,
        approval_status_endpoint: statusEndpoint,
        approval_status_poll_after_ms: statusPollMs,
        trusted_completion_receipt_required: approvable && guidance?.trusted_completion_receipt_required === true,
        reason: verdict.degraded
            ? 'Marrow could not establish full gate authority for this action. This is not a policy denial, but a high-risk action does not run on a degraded verdict.'
            : verdict.enforced === false
                ? 'Marrow returned an owner-approval verdict for this action.'
                : 'Marrow returned an enforced owner-approval verdict for this action.',
        // SDK-authored next step. It never relays server text that tells an agent
        // to carry on or to write its own approval.
        exact_next_action: !approvable
            ? advisoryDegraded
                ? 'Do not run this action yet. Marrow could not establish full gate authority, and this plan has no owner approval to wait for. Retry the guarded run when Marrow recovers.'
                : 'Do not run this action yet. This response authorizes nothing and cannot be approved. Retry the guarded run when Marrow recovers to get a fresh, durable runtime gate verdict.'
            : approvalEndpoint && statusEndpoint
                ? `Do not run this action yet. Wait for the account owner to approve gate receipt ${receipt} from an authenticated Marrow dashboard session (POST ${approvalEndpoint}): read GET ${statusEndpoint}${statusPollMs ? ` every ${Math.ceil(statusPollMs / 1000)}s` : ''} and follow the next step it reports (approved, declined or expired).`
                : approvalEndpoint
                    ? `Do not run this action yet. Wait for the account owner to approve gate receipt ${receipt} from an authenticated Marrow dashboard session (POST ${approvalEndpoint}). Only after that approval, run only the approved action and commit ${decision} with this gate_receipt_id.`
                    : `Do not run this action yet. It needs explicit approval from the account owner for gate receipt ${receipt}, and this Marrow API publishes no owner-approval endpoint for it. A caller-written approval is not an approval; treat the action as not done.`,
    };
}
/**
 * Decides whether a runtime gate verdict must stop execution before the action runs.
 * Advisory verdicts, allow, proceed and warn continue unchanged unless riskPolicy is block_high.
 */
function runtimeVerdictStop(verdict, riskPolicy, ownerApprovalSupplied) {
    const enforcedOrUnstated = verdict.enforced !== false;
    if (verdict.degraded && (verdict.decision === 'block'
        || verdict.decision === 'owner_approval_required'
        || verdict.decision === 'unknown'
        || verdict.risk_level === 'high')) {
        return verdict.decision === 'block' ? 'block' : 'owner_approval_required';
    }
    if (verdict.decision === 'block' && enforcedOrUnstated)
        return 'block';
    if (verdict.decision === 'owner_approval_required' && enforcedOrUnstated
        && !(ownerApprovalSupplied && !verdict.authority_unavailable)) {
        return 'owner_approval_required';
    }
    if (verdict.decision === 'unknown' && verdict.enforced === true)
        return 'block';
    if (riskPolicy === 'block_high' && verdict.allow === false) {
        return verdict.decision === 'block'
            ? 'block'
            : verdict.decision === 'owner_approval_required'
                ? 'owner_approval_required'
                : 'policy';
    }
    return null;
}
/**
 * Typed error for a runtime gate stop: an enforced block (`MARROW_RUNTIME_GATE_BLOCKED`)
 * or a verdict the SDK does not recognise on a plan that enforces the gate
 * (`MARROW_RUNTIME_GATE_UNRECOGNIZED`). runGuarded() returns it on
 * `result.gate_error` (it does not throw), so callers can `throw result.gate_error`.
 */
class MarrowRuntimeGateBlockedError extends Error {
    code;
    gateReceiptId;
    decisionId;
    reason;
    enforced;
    degraded;
    verdict;
    constructor(verdict) {
        const unrecognized = verdict.decision === 'unknown';
        const hold = verdict.decision === 'owner_approval_required';
        const reason = unrecognized
            ? `Marrow returned a runtime gate verdict this SDK does not recognise (${verdict.server_decision || verdict.enforcement_decision || 'missing or unreadable'}) on a plan that enforces the gate; it is not treated as an allow.`
            : hold
                ? verdict.degraded
                    ? 'Marrow could not establish full gate authority for this action. This is not a policy denial, but a high-risk action does not run on a degraded verdict.'
                    : verdict.enforced === false
                        ? 'Marrow returned an owner-approval verdict for this action.'
                        : 'Marrow returned an enforced owner-approval verdict for this action.'
                : verdict.degraded
                    ? 'Marrow returned a block verdict while its gate authority was degraded; a block stays a block.'
                    : verdict.enforced === false
                        ? 'Marrow returned a block verdict for this action.'
                        : 'Marrow returned an enforced block verdict for this action.';
        super(`${reason}${verdict.gate_receipt_id ? ` Gate receipt ${verdict.gate_receipt_id}.` : ''} The action did not run.`);
        this.name = 'MarrowRuntimeGateBlockedError';
        this.code = unrecognized ? 'MARROW_RUNTIME_GATE_UNRECOGNIZED' : 'MARROW_RUNTIME_GATE_BLOCKED';
        this.gateReceiptId = verdict.gate_receipt_id;
        this.decisionId = verdict.decision_id;
        this.reason = reason;
        this.enforced = verdict.enforced;
        this.degraded = verdict.degraded;
        this.verdict = verdict;
    }
}
exports.MarrowRuntimeGateBlockedError = MarrowRuntimeGateBlockedError;
//# sourceMappingURL=runtime-gate-verdict.js.map