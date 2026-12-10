/**
 * @getmarrow/sdk - Runtime control, proof, and fleet intelligence for AI agents
 *
 * @packageDocumentation
 */

import { MarrowClient } from './client';

export { MarrowClient, MarrowLoopRequiredError, classifyMarrowFailure } from './client';
export { formatHabitLoopCopy } from './habit-loop-copy';
export type { MarrowHabitLoopCopy } from './habit-loop-copy';
export { createMarrowClient, marrowFromEnv } from './factory';
export { resolveMarrowEnv } from './env';
export { marrowEvidence } from './evidence-adapters';
export { MarrowRuntimeGateBlockedError, readRuntimeGateVerdict } from './runtime-gate-verdict';
export { isMarrowToolBlockedResult } from './adapter-core';
export type {
  MarrowToolActionContext,
  MarrowToolBlockedContext,
  MarrowToolBlockedResult,
  MarrowToolGovernanceOptions,
  MarrowToolOnBlocked,
} from './adapter-core';
export {
  governVercelTools,
  withMarrowGovernance,
  createMarrowStepUsageRecorder,
} from './vercel-ai';
export type {
  VercelToolExecutionOptions,
  VercelToolLike,
  MarrowVercelToolsOptions,
  MarrowWithGovernanceOptions,
  VercelStepUsageLike,
  VercelStepResultLike,
  MarrowStepUsageRecorderOptions,
} from './vercel-ai';
export {
  governToolExecutor,
  governToolMap,
  recordProviderUsage,
} from './tool-executor';
export type {
  ToolExecutorFn,
  OpenAIToolCallLike,
  AnthropicToolUseBlockLike,
  ProviderToolCallLike,
  ProviderToolResultMessage,
  ProviderToolCallResult,
  HandleToolCallsOptions,
  GovernedToolExecutor,
  MarrowToolExecutorOptions,
  GovernedToolMap,
  ProviderUsageResponseLike,
  RecordProviderUsageOptions,
} from './tool-executor';
export { verifySignedRecords, GATE_RECEIPT_TYPE, OUTCOME_CLOSE_TYPE, SIGNED_RECORDS_FORMAT, SIGNING_KEYS_PATH, SIGNED_RECORD_FAILURE_CODES } from './signed-records';
export type { SignedRecordFailureCode, SignedRecordsExpect, SignedRecordsVerdict, VerifiedSignedRecord } from './signed-records';
export type { MarrowResolvedEnv, MarrowResolveEnvOptions } from './env';

export type {
  // Core Types
  MarrowDecisionType,
  MarrowEnforcementMode,
  MarrowDecisionSourceKind,
  MarrowDecisionSourceChannel,
  MarrowDecisionSourceClient,
  MarrowDecisionUserIntent,
  MarrowDecisionSourceMeta,
  MarrowDecisionProvenanceInput,
  Narrative,
  MarrowLoopRecommendation,
  MarrowBlockReasonCode,
  MarrowActionClass,
  MarrowChokePoint,

  // Memory Types
  MemoryStatus,
  MemoryAuditAction,
  MarrowMemory,
  MarrowMemoryAuditEntry,
  MarrowMemoryRetrievalResult,
  MemoryShareOptions,
  MemoryExportOptions,
  MemoryImportOptions,
  MemoryRetrieveOptions,
  ApiKeyType,
  ApiKeyScope,
  CreateApiKeyParams,
  MarrowApiKey,
  CreateApiKeyResult,
  ListApiKeysResult,
  RevokeApiKeyResult,
  RotateApiKeyResult,
  ApiKeyAuditEntry,
  GetKeyAuditParams,
  GetKeyAuditResult,

  // Loop Types
  MarrowLoopState,
  MarrowCheckResult,
  MarrowEnforceOptions,
  MarrowActionMeta,
  MarrowAutoWrapOptions,
  MarrowPassiveRuntimeSurface,
  MarrowPassiveFetchControlMode,
  MarrowPassiveInstallResult,
  MarrowPassiveRuntimeOptions,
  MarrowPassiveActionOptions,
  MarrowPassiveRuntime,
  MarrowPassiveRuntimeWithLifecycle,
  MarrowFailureType,
  MarrowGuardedRiskPolicy,
  MarrowGuardedRunOptions,
  MarrowGuardedRunResult,
  MarrowRuntimeGateVerdict,
  MarrowRuntimeGateVerdictDecision,
  MarrowOwnerApprovalHold,
  MarrowGuardedResultClassification,
  MarrowCompletionEvidence,
  MarrowActionPermitIssueInput,
  MarrowActionPermitPublic,
  MarrowActionPermitIssueResult,
  MarrowActionPermitVerifyInput,
  MarrowActionPermitVerifyResult,
  MarrowActionPermitCloseInput,
  MarrowActionPermitCloseResult,
  MarrowEnforcementHeartbeatInput,
  MarrowEnforcementCoverageResult,
  MarrowLifecycleEventType,
  MarrowLifecycleEventInput,
  MarrowLifecycleEventResult,
  MarrowLifecycleBacklog,
  MarrowActivationCoverage,
  MarrowIntegrationCapabilityLevel,
  MarrowInterventionDisposition,
  MarrowDecisionTraceResult,
  MarrowInterventionReceipt,

  // Result Types
  MarrowOrientResult,
  MarrowThinkResult,
  MarrowCommitResult,
  MarrowModelUsageInput,
  MarrowModelUsageResult,
  MarrowTokenValueSignal,
  MarrowAskResult,
  MarrowClientUpdateAdvisory,
  MarrowQuickStatusResult,
  ActionableInsight,
  MarrowDashboardResult,
  MarrowDigestResult,
  MarrowAgentStatusState,
  MarrowAgentStatusResult,
  MarrowValueReportResult,
  MarrowDecisionBriefRole,
  MarrowDecisionBriefRiskLevel,
  MarrowDecisionBriefRequest,
  MarrowDecisionBriefResult,
  MarrowArbitrationRiskLevel,
  MarrowArbitrationResolution,
  MarrowArbitrationEvidence,
  MarrowArbitrationProposal,
  MarrowArbitrationRequest,
  MarrowArbitrationProposalScore,
  MarrowArbitrationReceipt,
  MarrowGovernanceMode,
  MarrowGovernanceProject,
  MarrowGovernanceWorkflow,
  MarrowGovernanceAgent,
  MarrowModeRecommendationRequest,
  MarrowModeRecommendationResult,
  MarrowPolicyRule,
  MarrowPolicyProfile,
  MarrowPolicyProfilesResult,
  MarrowCreatePolicyProfileRequest,
  MarrowPolicyProfileResult,
  MarrowAssignProjectPolicyProfileRequest,
  MarrowProjectPolicyProfileAssignment,
  MarrowProjectPolicyProfileAssignmentResult,
  MarrowPolicyResolveRequest,
  MarrowPolicyResolveResult,
  MarrowFleetLessonType,
  MarrowFleetVisibility,
  MarrowHandoffStatus,
  MarrowDeploymentMemoryStatus,
  MarrowMemoryPermission,
  MarrowFleetLesson,
  MarrowFleetLessonsResult,
  MarrowRecordFleetLessonInput,
  MarrowDeploymentMemory,
  MarrowDeploymentMemoryInput,
  MarrowAgentHandoff,
  MarrowCreateHandoffInput,
  MarrowUpdateHandoffInput,
  MarrowMemoryPermissionRecord,
  MarrowSetMemoryPermissionInput,
  MarrowAgentPerformanceResult,
  ImprovementMetricDelta,
  ImprovementActive,
  ImprovementOnboarding,
  Improvement,
  MarrowSessionEndResult,
  MarrowTemplateSummary,
  MarrowTemplateDetail,
  GateReceiptChain, SignedExportText, SigningKeysText,

  // Config Types
  MarrowClientOptions,
} from './types';

export default MarrowClient;
