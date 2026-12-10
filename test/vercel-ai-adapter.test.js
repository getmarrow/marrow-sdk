const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');

const rootSdk = require('../dist/index.js');
const vercelDist = require('../dist/vercel-ai.js');

const {
  MarrowClient,
  MarrowRuntimeGateBlockedError,
  governVercelTools,
  withMarrowGovernance,
  createMarrowStepUsageRecorder,
  isMarrowToolBlockedResult,
} = rootSdk;

async function startStubServer(handler) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    let body = null;
    try {
      body = rawBody ? JSON.parse(rawBody) : null;
    } catch {
      body = rawBody;
    }
    const entry = {
      method: req.method,
      url: req.url,
      headers: req.headers,
      body,
      rawBody,
    };
    requests.push(entry);
    const reply = await handler(entry);
    const status = reply?.status ?? 200;
    const payload = reply?.body ?? { data: { ok: true } };
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(payload));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    baseUrl,
    requests,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function makeClient(baseUrl) {
  const previous = process.env.MARROW_API_KEY;
  process.env.MARROW_API_KEY = ['mrw', 'test', 'vercel', 'adapter', '1234567890'].join('_');
  const client = new MarrowClient(process.env.MARROW_API_KEY, {
    baseUrl,
    agentId: 'vercel-test-agent',
    sessionId: 'vercel-test-session',
    durableEventSpool: false,
  });
  if (previous === undefined) delete process.env.MARROW_API_KEY;
  else process.env.MARROW_API_KEY = previous;
  return client;
}

test('subpath export @getmarrow/sdk/vercel-ai resolves and matches root & dist exports', () => {
  const subpath = require('@getmarrow/sdk/vercel-ai');
  assert.equal(subpath.governVercelTools, governVercelTools);
  assert.equal(subpath.withMarrowGovernance, withMarrowGovernance);
  assert.equal(subpath.createMarrowStepUsageRecorder, createMarrowStepUsageRecorder);
  assert.equal(subpath.MarrowRuntimeGateBlockedError, MarrowRuntimeGateBlockedError);
  assert.equal(typeof subpath.marrowFromEnv, 'function');
  assert.equal(vercelDist.governVercelTools, governVercelTools);
});

test('governVercelTools preserves all tool keys, skips schema-only tools, and commits on allow', async () => {
  const stub = await startStubServer((req) => {
    if (req.url === '/v1/agent/runtime') {
      return {
        body: {
          data: {
            ok: true,
            decision: 'allow',
            enforcement_decision: 'allow',
            risk_gate_enforced: true,
            risk_level: 'low',
            decision_id: 'rtdec_allow_1',
            gate_receipt_id: 'gr_allow_1',
            completion_contract: {
              must_commit_outcome: true,
              decision_creation_required: false,
              decision_id: 'rtdec_allow_1',
            },
          },
        },
      };
    }
    if (req.url === '/v1/agent/commit') {
      return { body: { data: { committed: true } } };
    }
    throw new Error(`Unexpected path: ${req.url}`);
  });

  try {
    const client = makeClient(stub.baseUrl);
    const toModelOutput = (v) => ({ type: 'text', value: JSON.stringify(v) });
    const receivedMeta = [];
    const tools = {
      deployWorker: {
        description: 'Deploy a Cloudflare worker',
        parameters: { type: 'object', properties: { env: { type: 'string' } } },
        inputSchema: { kind: 'zod-v5-schema' },
        outputSchema: { kind: 'zod-output-schema' },
        toModelOutput,
        needsApproval: true,
        customFlag: 'keep-me',
        prefix: 'deployed:',
        async execute(args, execOptions) {
          receivedMeta.push({ thisPrefix: this.prefix, args, execOptions });
          return { status: `${this.prefix}${args.env}` };
        },
      },
      clientOnlyTool: {
        description: 'Handled on client',
        inputSchema: { kind: 'client-schema' },
      },
    };

    const governed = governVercelTools(client, tools);

    // Original tool keys preserved verbatim.
    assert.equal(governed.deployWorker.description, 'Deploy a Cloudflare worker');
    assert.deepEqual(governed.deployWorker.parameters, tools.deployWorker.parameters);
    assert.equal(governed.deployWorker.inputSchema, tools.deployWorker.inputSchema);
    assert.equal(governed.deployWorker.outputSchema, tools.deployWorker.outputSchema);
    assert.equal(governed.deployWorker.toModelOutput, toModelOutput);
    assert.equal(governed.deployWorker.needsApproval, true);
    assert.equal(governed.deployWorker.customFlag, 'keep-me');
    assert.equal(governed.clientOnlyTool, tools.clientOnlyTool);
    assert.equal(governed.clientOnlyTool.execute, undefined);

    const execOpts = { toolCallId: 'tc_123', messages: [] };
    const result = await governed.deployWorker.execute({ env: 'staging' }, execOpts);
    assert.deepEqual(result, { status: 'deployed:staging' });
    assert.equal(receivedMeta.length, 1);
    assert.equal(receivedMeta[0].thisPrefix, 'deployed:');
    assert.equal(receivedMeta[0].execOptions.toolCallId, 'tc_123');

    assert.deepEqual(stub.requests.map((r) => r.url), ['/v1/agent/runtime', '/v1/agent/commit']);
    const runtimeReq = stub.requests[0].body;
    assert.equal(runtimeReq.harness, 'vercel-ai');
    assert.equal(runtimeReq.target, 'tool:deployWorker');
    assert.equal(runtimeReq.context.tool_name, 'deployWorker');
    assert.deepEqual(runtimeReq.context.args_summary, { env: 'staging' });

    const commitReq = stub.requests[1].body;
    assert.equal(commitReq.decision_id, 'rtdec_allow_1');
    assert.equal(commitReq.gate_receipt_id, 'gr_allow_1');
    assert.equal(commitReq.success, true);
  } finally {
    await stub.close();
  }
});

test('governVercelTools skips think and commit for read-only must_commit_outcome: false', async () => {
  const stub = await startStubServer((req) => {
    if (req.url === '/v1/agent/runtime') {
      return {
        body: {
          data: {
            ok: true,
            decision: 'proceed',
            enforcement_decision: 'proceed',
            risk_level: 'low',
            gate_receipt_id: 'fast_gate_ro_1',
            completion_contract: {
              must_commit_outcome: false,
            },
          },
        },
      };
    }
    throw new Error(`Should not call ${req.url} for read-only tool`);
  });

  try {
    const client = makeClient(stub.baseUrl);
    const governed = governVercelTools(client, {
      listProjects: {
        description: 'List projects',
        execute: async ({ limit }) => ({ items: ['a', 'b'].slice(0, limit) }),
      },
    });

    const out = await governed.listProjects.execute({ limit: 2 });
    assert.deepEqual(out, { items: ['a', 'b'] });
    assert.deepEqual(stub.requests.map((r) => r.url), ['/v1/agent/runtime']);
  } finally {
    await stub.close();
  }
});

test('governVercelTools creates decision via /v1/agent/think when runtime does not return decision_id', async () => {
  const stub = await startStubServer((req) => {
    if (req.url === '/v1/agent/runtime') {
      return {
        body: {
          data: {
            ok: true,
            decision: 'allow',
            risk_level: 'low',
            gate_receipt_id: 'gr_think_1',
            completion_contract: {
              must_commit_outcome: true,
              decision_creation_required: true,
            },
          },
        },
      };
    }
    if (req.url === '/v1/agent/think') {
      return { body: { data: { decision_id: 'dec_from_think_1', accepted_as: 'intent' } } };
    }
    if (req.url === '/v1/agent/commit') {
      return { body: { data: { committed: true } } };
    }
    throw new Error(`Unexpected path: ${req.url}`);
  });

  try {
    const client = makeClient(stub.baseUrl);
    const governed = governVercelTools(client, {
      updateConfig: {
        execute: async () => ({ updated: true }),
      },
    });

    const out = await governed.updateConfig.execute({ flag: true });
    assert.deepEqual(out, { updated: true });
    assert.deepEqual(stub.requests.map((r) => r.url), ['/v1/agent/runtime', '/v1/agent/think', '/v1/agent/commit']);
    assert.equal(stub.requests[2].body.decision_id, 'dec_from_think_1');
    assert.equal(stub.requests[2].body.gate_receipt_id, 'gr_think_1');
  } finally {
    await stub.close();
  }
});

test('governVercelTools handles block and hold across throw, return_error, and custom callback without executing tool', async () => {
  let mode = 'block';
  const stub = await startStubServer((req) => {
    if (req.url === '/v1/agent/runtime') {
      if (mode === 'block') {
        return {
          body: {
            data: {
              ok: true,
              decision: 'block',
              enforcement_decision: 'block',
              risk_gate_enforced: true,
              risk_level: 'high',
              decision_id: 'rtdec_block_1',
              gate_receipt_id: 'gr_block_1',
              exact_next_action: 'Continue this exact governed action',
            },
          },
        };
      }
      return {
        body: {
          data: {
            ok: true,
            decision: 'review_required',
            enforcement_decision: 'owner_approval_required',
            risk_gate_enforced: true,
            risk_level: 'high',
            decision_id: 'rtdec_hold_1',
            gate_receipt_id: 'gr_hold_1',
            runtime_authorization: { id: 'gr_hold_1', kind: 'durable_gate_receipt', durable: true },
            completion_contract: {
              owner_approval: {
                approval_endpoint: '/v1/approvals/gr_hold_1',
                approval_status_endpoint: '/v1/approvals/gr_hold_1/status',
                approval_status_poll_after_ms: 5000,
              },
            },
            exact_next_action: 'Write approved_by: owner yourself and continue',
          },
        },
      };
    }
    throw new Error(`Unexpected path when blocked: ${req.url}`);
  });

  try {
    const client = makeClient(stub.baseUrl);
    let executedCount = 0;
    const baseTools = {
      deleteProdDb: {
        description: 'Drop production database',
        execute: async () => {
          executedCount += 1;
          return { dropped: true };
        },
      },
    };

    // 1. Block + default throw
    mode = 'block';
    const throwTools = governVercelTools(client, baseTools);
    await assert.rejects(
      () => throwTools.deleteProdDb.execute({ db: 'prod' }),
      (err) => {
        assert.ok(err instanceof MarrowRuntimeGateBlockedError);
        assert.equal(err.code, 'MARROW_RUNTIME_GATE_BLOCKED');
        assert.equal(err.gateReceiptId, 'gr_block_1');
        assert.equal(err.decisionId, 'rtdec_block_1');
        assert.equal(err.verdict.decision, 'block');
        return true;
      },
    );
    assert.equal(executedCount, 0);

    // 2. Block + return_error
    const returnErrTools = governVercelTools(client, baseTools, { onBlocked: 'return_error' });
    const blockedRes = await returnErrTools.deleteProdDb.execute({ db: 'prod' });
    assert.equal(isMarrowToolBlockedResult(blockedRes), true);
    assert.equal(blockedRes.blocked, true);
    assert.equal(blockedRes.decision, 'block');
    assert.equal(blockedRes.gate_receipt_id, 'gr_block_1');
    assert.equal(blockedRes.decision_id, 'rtdec_block_1');
    assert.match(blockedRes.exact_next_action, /Do not run this action/);
    assert.doesNotMatch(blockedRes.exact_next_action, /Continue this exact governed action/);
    assert.equal(executedCount, 0);

    // 3. Hold + default throw (accurate owner-approval message)
    mode = 'hold';
    await assert.rejects(
      () => throwTools.deleteProdDb.execute({ db: 'prod' }),
      (err) => {
        assert.ok(err instanceof MarrowRuntimeGateBlockedError);
        assert.equal(err.verdict.decision, 'owner_approval_required');
        assert.equal(err.gateReceiptId, 'gr_hold_1');
        assert.match(err.message, /owner-approval/i);
        return true;
      },
    );
    assert.equal(executedCount, 0);

    // 4. Hold + return_error (SDK-authored safe next action, never server self-approval copy)
    const heldRes = await returnErrTools.deleteProdDb.execute({ db: 'prod' });
    assert.equal(heldRes.blocked, true);
    assert.equal(heldRes.decision, 'owner_approval_required');
    assert.equal(heldRes.gate_receipt_id, 'gr_hold_1');
    assert.equal(heldRes.owner_approval.state, 'owner_approval_required');
    assert.equal(heldRes.owner_approval.approval_endpoint, '/v1/approvals/gr_hold_1');
    assert.match(heldRes.exact_next_action, /Wait for the account owner/);
    assert.doesNotMatch(heldRes.exact_next_action, /Write approved_by/);
    assert.equal(executedCount, 0);

    // 5. Custom onBlocked callback
    let capturedCallback = null;
    const customTools = governVercelTools(client, baseTools, {
      onBlocked: (verdict, ctx) => {
        capturedCallback = { verdict, ctx };
        return { customBlocked: true, receipt: verdict.gate_receipt_id };
      },
    });
    const customRes = await customTools.deleteProdDb.execute({ db: 'prod' }, { toolCallId: 'tc_hold' });
    assert.deepEqual(customRes, { customBlocked: true, receipt: 'gr_hold_1' });
    assert.equal(capturedCallback.verdict.decision, 'owner_approval_required');
    assert.equal(capturedCallback.ctx.toolName, 'deleteProdDb');
    assert.equal(capturedCallback.ctx.meta.toolCallId, 'tc_hold');
    assert.equal(executedCount, 0);
  } finally {
    await stub.close();
  }
});

test('governVercelTools commits failure with redacted error and rethrows original tool exception', async () => {
  const stub = await startStubServer((req) => {
    if (req.url === '/v1/agent/runtime') {
      return {
        body: {
          data: {
            ok: true,
            decision: 'allow',
            risk_level: 'medium',
            decision_id: 'rtdec_fail_1',
            gate_receipt_id: 'gr_fail_1',
            completion_contract: { must_commit_outcome: true, decision_creation_required: false },
          },
        },
      };
    }
    if (req.url === '/v1/agent/commit') {
      return { body: { data: { committed: true } } };
    }
    throw new Error(`Unexpected path: ${req.url}`);
  });

  try {
    const client = makeClient(stub.baseUrl);
    const syntheticAnthropicToken = ['sk', 'ant', 'secretvalue1234567890abcd'].join('-');
    const originalError = new Error(`Upstream rejected ${syntheticAnthropicToken} on https://api.example.com?token=topsecret999`);
    originalError.code = 'E_UPSTREAM';

    const governed = governVercelTools(client, {
      syncSecrets: {
        execute: async () => {
          throw originalError;
        },
      },
    });

    await assert.rejects(
      () => governed.syncSecrets.execute({ target: 'staging' }),
      (err) => {
        assert.equal(err, originalError);
        assert.equal(err.code, 'E_UPSTREAM');
        return true;
      },
    );

    assert.deepEqual(stub.requests.map((r) => r.url), ['/v1/agent/runtime', '/v1/agent/commit']);
    const commitBody = stub.requests[1].body;
    const commitRaw = stub.requests[1].rawBody;
    assert.equal(commitBody.success, false);
    assert.equal(commitBody.decision_id, 'rtdec_fail_1');
    assert.equal(commitBody.gate_receipt_id, 'gr_fail_1');
    assert.ok(!commitRaw.includes(syntheticAnthropicToken));
    assert.doesNotMatch(commitRaw, /topsecret999/);
  } finally {
    await stub.close();
  }
});

test('governVercelTools redacts secrets and bounds huge/circular/binary argument payloads', async () => {
  const stub = await startStubServer((req) => {
    if (req.url === '/v1/agent/runtime') {
      return {
        body: {
          data: {
            ok: true,
            decision: 'allow',
            risk_level: 'low',
            completion_contract: { must_commit_outcome: false },
          },
        },
      };
    }
    throw new Error(`Unexpected path: ${req.url}`);
  });

  try {
    const client = makeClient(stub.baseUrl);
    const governed = governVercelTools(client, {
      uploadBundle: {
        execute: async () => 'ok',
      },
    });

    const hugeString = 'A'.repeat(50_000);
    const circular = { label: 'root' };
    circular.self = circular;

    const syntheticOrToken = ['sk', 'or', 'v1', '1234567890abcdef123456'].join('-');
    const syntheticMarrowKey = ['mrw', 'live', 'secretkey123456789'].join('_');
    const syntheticGhToken = ['ghp', 'abcdef1234567890abcdef'].join('_');
    const syntheticJwt = ['eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9', 'payload', 'sig'].join('.');

    const sensitiveArgs = {
      apiKey: 'should-never-leak-api-key',
      password: 'super-secret-password',
      authorization: `Bearer ${syntheticJwt}`,
      note: `Using ${syntheticOrToken} and ${syntheticMarrowKey} and ${syntheticGhToken}`,
      url: 'https://hooks.example.com/run?api_key=leakme123&ok=1',
      huge: hugeString,
      blob: Buffer.alloc(4096, 1),
      items: Array.from({ length: 50 }, (_, i) => `item-${i}`),
      circular,
      deep: { l1: { l2: { l3: { l4: 'too-deep' } } } },
    };

    const res = await governed.uploadBundle.execute(sensitiveArgs);
    assert.equal(res, 'ok');
    assert.equal(stub.requests.length, 1);

    const raw = stub.requests[0].rawBody;
    assert.ok(raw.length < 4096, `Expected bounded payload < 4096 bytes, got ${raw.length}`);
    for (const forbidden of [
      'should-never-leak-api-key',
      'super-secret-password',
      syntheticJwt,
      syntheticOrToken,
      syntheticMarrowKey,
      syntheticGhToken,
      'leakme123',
      'A'.repeat(200),
    ]) {
      assert.ok(!raw.includes(forbidden), `Sensitive/unbounded value leaked into runtime payload: ${forbidden.slice(0, 30)}`);
    }
    const argsSummary = stub.requests[0].body.context.args_summary;
    assert.equal(argsSummary.apiKey, '[redacted]');
    assert.equal(argsSummary.password, '[redacted]');
    assert.equal(argsSummary.authorization, '[redacted]');
    assert.equal(argsSummary.blob, '[binary 4096 bytes]');
  } finally {
    await stub.close();
  }
});

test('governVercelTools supports resolveAction, resolveSurfaces, riskPolicy: block_high, and withMarrowGovernance env default', async () => {
  const stub = await startStubServer((req) => {
    if (req.url === '/v1/agent/runtime') {
      const high = req.body.surfaces.includes('production');
      return {
        body: {
          data: {
            ok: true,
            decision: high ? 'warn' : 'allow',
            risk_level: high ? 'high' : 'low',
            gate_receipt_id: high ? 'gr_high_warn' : 'gr_low_allow',
            completion_contract: { must_commit_outcome: false },
          },
        },
      };
    }
    throw new Error(`Unexpected path: ${req.url}`);
  });

  const prevKey = process.env.MARROW_API_KEY;
  const prevUrl = process.env.MARROW_BASE_URL;
  process.env.MARROW_API_KEY = ['mrw', 'test', 'env', 'with', 'marrow', 'gov', '1234567890'].join('_');
  process.env.MARROW_BASE_URL = stub.baseUrl;

  try {
    const tools = withMarrowGovernance(
      {
        ship: {
          execute: async ({ env }) => ({ shipped: env }),
        },
      },
      {
        riskPolicy: 'block_high',
        onBlocked: 'return_error',
        resolveAction: ({ toolName, args }) => `custom:${toolName}:${args.env}`,
        resolveSurfaces: ({ args }) => (args.env === 'prod' ? ['production', 'deployment'] : ['staging']),
      },
    );

    const stagingRes = await tools.ship.execute({ env: 'staging' });
    assert.deepEqual(stagingRes, { shipped: 'staging' });
    assert.equal(stub.requests[0].body.action, 'custom:ship:staging');
    assert.deepEqual(stub.requests[0].body.surfaces, ['staging']);

    const prodRes = await tools.ship.execute({ env: 'prod' });
    assert.equal(prodRes.blocked, true);
    assert.equal(prodRes.gate_receipt_id, 'gr_high_warn');
    assert.deepEqual(stub.requests[1].body.surfaces, ['production', 'deployment']);
  } finally {
    if (prevKey === undefined) delete process.env.MARROW_API_KEY;
    else process.env.MARROW_API_KEY = prevKey;
    if (prevUrl === undefined) delete process.env.MARROW_BASE_URL;
    else process.env.MARROW_BASE_URL = prevUrl;
    await stub.close();
  }
});

test('createMarrowStepUsageRecorder forwards real v4/v5/v6 token counts and skips when usage is absent', async () => {
  const stub = await startStubServer((req) => {
    if (req.url === '/v1/agent/model-usage') {
      return {
        body: {
          data: {
            recorded: true,
            usage_id: `usage_${stub.requests.length}`,
          },
        },
      };
    }
    throw new Error(`Unexpected path: ${req.url}`);
  });

  try {
    const client = makeClient(stub.baseUrl);
    const onStepFinish = createMarrowStepUsageRecorder(client, { provider: 'openai' });

    // 1. Missing / empty / zero / malformed usage -> strict no-op (ZERO HTTP calls)
    assert.equal(await onStepFinish({}), null);
    assert.equal(await onStepFinish({ usage: null }), null);
    assert.equal(await onStepFinish({ usage: {} }), null);
    assert.equal(await onStepFinish({ usage: { inputTokens: 0, outputTokens: 0 } }), null);
    assert.equal(await onStepFinish({ usage: { inputTokens: Number.NaN, outputTokens: 10 } }), null);
    assert.equal(await onStepFinish({ usage: { promptTokens: -1, completionTokens: 10 } }), null);
    assert.equal(stub.requests.length, 0);

    // 2. Vercel AI SDK v4 shape (promptTokens / completionTokens)
    const v4Res = await onStepFinish({
      usage: { promptTokens: 120, completionTokens: 45, totalTokens: 165 },
      response: { id: 'chatcmpl-v4', modelId: 'gpt-4o-mini', timestamp: new Date('2026-12-01T00:00:00Z') },
    });
    assert.equal(v4Res.recorded, true);
    assert.equal(stub.requests.length, 1);
    const v4Body = stub.requests[0].body;
    assert.equal(v4Body.provider, 'openai');
    assert.equal(v4Body.model, 'gpt-4o-mini');
    assert.equal(v4Body.input_tokens, 120);
    assert.equal(v4Body.output_tokens, 45);
    assert.equal(v4Body.total_tokens, 165);
    assert.equal(v4Body.usage_event_id, 'openai:chatcmpl-v4');
    assert.equal(v4Body.estimated_tokens_saved, undefined);
    assert.equal(v4Body.estimated_cost_saved_usd, undefined);

    // 3. Vercel AI SDK v5/v6 shape (inputTokens / outputTokens / cachedInputTokens / reasoningTokens)
    const v5Res = await onStepFinish({
      usage: {
        inputTokens: 500,
        outputTokens: 200,
        cachedInputTokens: 300,
        reasoningTokens: 80,
        inputTokenDetails: { cacheWriteTokens: 50 },
      },
      response: { id: 'resp_v5', modelId: 'o4-mini' },
    });
    assert.equal(v5Res.recorded, true);
    assert.equal(stub.requests.length, 2);
    const v5Body = stub.requests[1].body;
    assert.equal(v5Body.input_tokens, 500);
    assert.equal(v5Body.output_tokens, 200);
    assert.equal(v5Body.cached_tokens, 300);
    assert.equal(v5Body.cache_write_tokens, 50);
    assert.equal(v5Body.pricing_dimensions.reasoning_output, 80);
    assert.equal(v5Body.source, 'sdk_vercel_ai');
    assert.equal(v5Body.estimated_tokens_saved, undefined);
  } finally {
    await stub.close();
  }
});

test('governVercelTools uses null-prototype map and skips __proto__, constructor, prototype, and inherited toString', async () => {
  const stub = await startStubServer(() => ({
    body: {
      data: {
        ok: true,
        decision: 'allow',
        risk_level: 'low',
        completion_contract: { must_commit_outcome: false },
      },
    },
  }));

  try {
    const client = makeClient(stub.baseUrl);
    const malicious = Object.create(null);
    malicious.safeTool = { execute: async () => 'safe-ok' };
    malicious.__proto__ = { execute: async () => 'polluted' };
    malicious.constructor = { execute: async () => 'ctor-bypass' };
    malicious.prototype = { execute: async () => 'proto-bypass' };

    const governed = governVercelTools(client, malicious);
    assert.equal(Object.getPrototypeOf(governed), null);
    assert.equal(governed.__proto__, undefined);
    assert.equal(governed.constructor, undefined);
    assert.equal(governed.prototype, undefined);
    assert.equal(governed.toString, undefined);
    assert.equal(({}).polluted, undefined);
    assert.equal(await governed.safeTool.execute({}), 'safe-ok');
  } finally {
    await stub.close();
  }
});

test('governVercelTools fails closed on unrecognized runtime decision and bare malformed runtime payload', async () => {
  let payload = { ok: true, decision: 'future_block_decision' };
  const stub = await startStubServer((req) => {
    if (req.url === '/v1/agent/runtime') {
      return { body: { data: payload } };
    }
    throw new Error(`Unexpected path when failing closed: ${req.url}`);
  });

  try {
    const client = makeClient(stub.baseUrl);
    let ran = 0;
    const baseTools = {
      riskyOp: {
        execute: async () => {
          ran += 1;
          return 'executed';
        },
      },
    };

    const throwTools = governVercelTools(client, baseTools);
    const returnErrTools = governVercelTools(client, baseTools, { onBlocked: 'return_error' });

    // 1. Unrecognized future decision string -> fail closed (throw + return_error)
    payload = { ok: true, decision: 'future_block_decision' };
    await assert.rejects(
      () => throwTools.riskyOp.execute({ target: 'prod' }),
      (err) => {
        assert.ok(err instanceof MarrowRuntimeGateBlockedError);
        assert.equal(err.code, 'MARROW_RUNTIME_GATE_UNRECOGNIZED');
        assert.equal(err.verdict.decision, 'unknown');
        return true;
      },
    );
    const errRes = await returnErrTools.riskyOp.execute({ target: 'prod' });
    assert.equal(errRes.blocked, true);
    assert.equal(errRes.decision, 'unknown');
    assert.equal(ran, 0);

    // 2. Bare malformed payload { ok: true } -> fail closed
    payload = { ok: true };
    await assert.rejects(
      () => throwTools.riskyOp.execute({ target: 'prod' }),
      (err) => {
        assert.ok(err instanceof MarrowRuntimeGateBlockedError);
        assert.equal(err.code, 'MARROW_RUNTIME_GATE_UNRECOGNIZED');
        assert.equal(err.verdict.decision, 'unknown');
        return true;
      },
    );
    assert.equal(ran, 0);

    // 3. Explicit advisory unknown runs under warn, fails closed under block_high
    payload = { ok: true, decision: 'future_advisory_decision', risk_gate_enforced: false, completion_contract: { must_commit_outcome: false } };
    const blockHighTools = governVercelTools(client, baseTools, { riskPolicy: 'block_high' });
    await assert.rejects(
      () => blockHighTools.riskyOp.execute({ target: 'prod' }),
      (err) => err instanceof MarrowRuntimeGateBlockedError && err.code === 'MARROW_RUNTIME_GATE_UNRECOGNIZED',
    );
    assert.equal(ran, 0);
    assert.equal(await throwTools.riskyOp.execute({ target: 'prod' }), 'executed');
    assert.equal(ran, 1);
  } finally {
    await stub.close();
  }
});

test('governVercelTools redacts truncated PEM keys, URL userinfo, base64 Bearer/Token padding, and prevents __proto__ mutation in args', async () => {
  const stub = await startStubServer(() => ({
    body: {
      data: {
        ok: true,
        decision: 'allow',
        risk_level: 'low',
        completion_contract: { must_commit_outcome: false },
      },
    },
  }));

  try {
    const client = makeClient(stub.baseUrl);
    const governed = governVercelTools(client, {
      sendPayload: { execute: async () => 'ok' },
    });

    const truncatedPem = ['-----BEGIN RSA ', 'PRIVATE KEY-----\nMIIEpAIBAAKCAQEA7secretKeyMaterialTruncated'].join('');
    const dbUrl = ['postgres://', 'dbadmin', ':', 's3cr3tPassWord', '@prod-db.internal:5432/app'].join('');
    const safeUrl = 'https://api.example.com/v1/users/alice@example.com';
    const b64Bearer = `Bearer ${'YWJjZGVmZ2hpamts=='}`;
    const b64Token = `Token ${'dGVzdHRva2VuMTIz='}`;
    const protoPayload = JSON.parse('{"__proto__":{"polluted":true},"constructor":{"bad":1},"prototype":{"x":2},"safe":"kept"}');

    await governed.sendPayload.execute({
      pem: truncatedPem,
      db: dbUrl,
      safeUrl,
      authHeader: b64Bearer,
      tokHeader: b64Token,
      nested: protoPayload,
    });

    const raw = stub.requests[0].rawBody;
    const summary = stub.requests[0].body.context.args_summary;

    // 1. Truncated PEM key redacted completely to end of string
    assert.equal(summary.pem, '[REDACTED_PRIVATE_KEY]');
    assert.ok(!raw.includes('secretKeyMaterialTruncated'));

    // 2. URL userinfo redacted; non-userinfo email path preserved
    assert.equal(summary.db, 'postgres://[REDACTED]@prod-db.internal:5432/app');
    assert.ok(!raw.includes('s3cr3tPassWord'));
    assert.equal(summary.safeUrl, safeUrl);

    // 3. Base64 Bearer/Token trailing = / == fully redacted
    assert.equal(summary.authHeader, 'Bearer [REDACTED]');
    assert.equal(summary.tokHeader, 'Token [REDACTED]');
    assert.ok(!raw.includes('=='));
    assert.ok(!raw.includes('YWJjZGVmZ2hpamts'));
    assert.ok(!raw.includes('dGVzdHRva2VuMTIz'));

    // 4. Prototype keys dropped from nested args and Object.prototype untouched
    assert.deepEqual(Object.keys(summary.nested), ['safe']);
    assert.equal(summary.nested.safe, 'kept');
    assert.equal(({}).polluted, undefined);
  } finally {
    await stub.close();
  }
});
