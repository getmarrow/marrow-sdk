import {
  MarrowClient,
  governVercelTools,
  withMarrowGovernance,
  createMarrowStepUsageRecorder,
  governToolExecutor,
  governToolMap,
  recordProviderUsage,
  type MarrowActivationCoverage,
  type MarrowDecisionTraceResult,
  type MarrowIntegrationCapabilityLevel,
  type MarrowInterventionDisposition,
  type MarrowLifecycleEventInput,
  type MarrowLifecycleEventResult,
  type MarrowLifecycleEventType,
  type MarrowPassiveRuntime,
  type MarrowPassiveInstallResult,
  type MarrowPassiveRuntimeWithLifecycle,
  type VercelToolLike,
  type MarrowToolBlockedResult,
} from '../src';

declare function deploy(): Promise<{ releaseId: string }>;

async function governedDeploy(marrow: MarrowClient) {
  const result = await marrow.runGuarded({
    action: 'deploy the production worker',
    type: 'deploy',
    role: 'deploy',
    surfaces: ['repository', 'deployment', 'production'],
    riskPolicy: 'block_high',
    execute: async () => deploy(),
  });

  if (result.blocked) {
    throw new Error(result.summary);
  }

  return result.result;
}

void governedDeploy;
type LegacyRuntimeHasNoRequiredLifecycleMethods = Extract<
  keyof MarrowPassiveRuntime,
  'lifecycleBacklog' | 'flushLifecycleEvents'
> extends never ? true : never;
const legacyRuntimeCompatibility: LegacyRuntimeHasNoRequiredLifecycleMethods = true;
declare const lifecycleRuntime: MarrowPassiveRuntimeWithLifecycle;
declare const installResult: MarrowPassiveInstallResult;
void lifecycleRuntime.lifecycleBacklog;
void lifecycleRuntime.flushLifecycleEvents;
void lifecycleRuntime.recoverLifecycleEvents;
void legacyRuntimeCompatibility;
void installResult.coverageScope;
void installResult.fetchControlMode;
void installResult.governedFetchAvailable;
void installResult.governanceEnforced;
void (null as unknown as MarrowActivationCoverage);
void (null as unknown as MarrowDecisionTraceResult);
void (null as unknown as MarrowIntegrationCapabilityLevel);
void (null as unknown as MarrowInterventionDisposition);
void (null as unknown as MarrowLifecycleEventInput);
void (null as unknown as MarrowLifecycleEventResult);
void (null as unknown as MarrowLifecycleEventType);
void (null as unknown as VercelToolLike);
void (null as unknown as MarrowToolBlockedResult);

async function checkAdapters(marrow: MarrowClient) {
  const vercelTools = governVercelTools(marrow, {
    deploy: {
      description: 'Deploy a worker',
      inputSchema: { type: 'object' },
      execute: async (args: { env: string }, _opts: { toolCallId: string }) => ({ env: args.env }),
    },
    clientOnly: {
      description: 'Client-side tool without execute',
      parameters: { type: 'object' },
    },
  }, { onBlocked: 'return_error' });
  const envTools = withMarrowGovernance(vercelTools, { client: marrow });
  const onStepFinish = createMarrowStepUsageRecorder(marrow, { provider: 'openai' });
  const exec = governToolExecutor(marrow, async (name, args: Record<string, unknown>) => ({ name, args }));
  const map = governToolMap(marrow, {
    ping: () => 'pong',
    deploy: async (args: { env: string }) => ({ ok: true, env: args.env }),
  });
  await onStepFinish({ usage: { inputTokens: 10, outputTokens: 5 } });
  await exec.handleToolCalls([{ id: 'call_1', type: 'function', function: { name: 'ping', arguments: '{}' } }]);
  await map.deploy({ env: 'staging' });
  await recordProviderUsage(marrow, { id: 'chatcmpl-1', model: 'gpt-4o', usage: { prompt_tokens: 10, completion_tokens: 5 } });
  return envTools;
}
void checkAdapters;
