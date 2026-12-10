const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');

const rootSdk = require('../dist/index.js');
const toolsDist = require('../dist/tool-executor.js');

const {
  MarrowClient,
  MarrowRuntimeGateBlockedError,
  governToolExecutor,
  governToolMap,
  recordProviderUsage,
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
  process.env.MARROW_API_KEY = ['mrw', 'test', 'tool', 'executor', '1234567890'].join('_');
  const client = new MarrowClient(process.env.MARROW_API_KEY, {
    baseUrl,
    agentId: 'tool-exec-test-agent',
    sessionId: 'tool-exec-test-session',
    durableEventSpool: false,
  });
  if (previous === undefined) delete process.env.MARROW_API_KEY;
  else process.env.MARROW_API_KEY = previous;
  return client;
}

test('subpath export @getmarrow/sdk/tools resolves and matches root & dist exports', () => {
  const subpath = require('@getmarrow/sdk/tools');
  assert.equal(subpath.governToolExecutor, governToolExecutor);
  assert.equal(subpath.governToolMap, governToolMap);
  assert.equal(subpath.recordProviderUsage, recordProviderUsage);
  assert.equal(subpath.MarrowRuntimeGateBlockedError, MarrowRuntimeGateBlockedError);
  assert.equal(typeof subpath.marrowFromEnv, 'function');
  assert.equal(toolsDist.governToolExecutor, governToolExecutor);
});

test('governToolExecutor handles OpenAI/OpenRouter tool_calls and malformed JSON safely', async () => {
  const stub = await startStubServer((req) => {
    if (req.url === '/v1/agent/runtime') {
      const isDangerous = String(req.body.target).includes('deleteProd');
      if (isDangerous) {
        return {
          body: {
            data: {
              ok: true,
              decision: 'block',
              enforcement_decision: 'block',
              risk_gate_enforced: true,
              risk_level: 'high',
              decision_id: 'rtdec_oai_block',
              gate_receipt_id: 'gr_oai_block',
            },
          },
        };
      }
      return {
        body: {
          data: {
            ok: true,
            decision: 'allow',
            risk_level: 'low',
            decision_id: 'rtdec_oai_allow',
            gate_receipt_id: 'gr_oai_allow',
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
    const executed = [];
    const runTool = governToolExecutor(
      client,
      async (name, args, meta) => {
        executed.push({ name, args, meta });
        return { ok: true, tool: name, env: args.env };
      },
      { onBlocked: 'return_error', harness: 'openai-sdk' },
    );

    const syntheticSecretArg = ['sk', 'secret1234567890abcdef'].join('-');
    const results = await runTool.handleToolCalls(
      [
        {
          id: 'call_1',
          type: 'function',
          function: { name: 'deployWorker', arguments: '{"env":"staging"}' },
        },
        {
          id: 'call_2',
          type: 'function',
          function: { name: 'deleteProd', arguments: '{"force":true}' },
        },
        {
          id: 'call_3',
          type: 'function',
          function: { name: 'brokenArgs', arguments: `{"apiKey":"${syntheticSecretArg}"` },
        },
      ],
      { meta: { traceId: 'tr_1' } },
    );

    assert.equal(results.length, 3);

    // 1. Allowed OpenAI tool call
    assert.equal(results[0].id, 'call_1');
    assert.equal(results[0].format, 'openai');
    assert.equal(results[0].ok, true);
    assert.equal(results[0].blocked, false);
    assert.deepEqual(results[0].result, { ok: true, tool: 'deployWorker', env: 'staging' });
    assert.equal(results[0].message.role, 'tool');
    assert.equal(results[0].message.tool_call_id, 'call_1');
    assert.deepEqual(JSON.parse(results[0].message.content), { ok: true, tool: 'deployWorker', env: 'staging' });

    // 2. Blocked OpenAI tool call (never executed!)
    assert.equal(results[1].id, 'call_2');
    assert.equal(results[1].ok, false);
    assert.equal(results[1].blocked, true);
    assert.equal(results[1].result.gate_receipt_id, 'gr_oai_block');
    assert.equal(results[1].message.role, 'tool');
    assert.equal(results[1].message.tool_call_id, 'call_2');
    assert.equal(JSON.parse(results[1].message.content).blocked, true);

    // 3. Malformed JSON arguments (never executed, never leaks raw secret!)
    assert.equal(results[2].id, 'call_3');
    assert.equal(results[2].ok, false);
    assert.equal(results[2].blocked, false);
    assert.match(results[2].error, /Invalid JSON/);
    assert.ok(!results[2].message.content.includes(syntheticSecretArg));

    // Only call_1 actually executed.
    assert.equal(executed.length, 1);
    assert.equal(executed[0].name, 'deployWorker');
    assert.deepEqual(executed[0].meta, { traceId: 'tr_1' });
    assert.equal(stub.requests[0].body.harness, 'openai-sdk');
  } finally {
    await stub.close();
  }
});

test('governToolExecutor handles Anthropic tool_use blocks and skips sibling text blocks', async () => {
  const stub = await startStubServer((req) => {
    if (req.url === '/v1/agent/runtime') {
      if (String(req.body.target).includes('rotateKeys')) {
        return {
          body: {
            data: {
              ok: true,
              decision: 'review_required',
              enforcement_decision: 'owner_approval_required',
              risk_gate_enforced: true,
              risk_level: 'high',
              gate_receipt_id: 'gr_anth_hold',
              runtime_authorization: { id: 'gr_anth_hold', kind: 'durable_gate_receipt', durable: true },
            },
          },
        };
      }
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
    const executed = [];
    const runTool = governToolExecutor(
      client,
      async (name, args) => {
        executed.push({ name, args });
        return `read:${args.path}`;
      },
      { onBlocked: 'return_error' },
    );

    const anthropicContent = [
      { type: 'text', text: 'Let me inspect the config and rotate keys.' },
      { type: 'tool_use', id: 'toolu_1', name: 'readConfig', input: { path: 'app.json' } },
      { type: 'tool_use', id: 'toolu_2', name: 'rotateKeys', input: { scope: 'prod' } },
    ];

    const results = await runTool.handleToolCalls(anthropicContent);
    assert.equal(results.length, 2);

    assert.equal(results[0].id, 'toolu_1');
    assert.equal(results[0].format, 'anthropic');
    assert.equal(results[0].ok, true);
    assert.equal(results[0].blocked, false);
    assert.deepEqual(results[0].message, {
      type: 'tool_result',
      tool_use_id: 'toolu_1',
      content: 'read:app.json',
    });

    assert.equal(results[1].id, 'toolu_2');
    assert.equal(results[1].format, 'anthropic');
    assert.equal(results[1].ok, false);
    assert.equal(results[1].blocked, true);
    assert.equal(results[1].message.type, 'tool_result');
    assert.equal(results[1].message.tool_use_id, 'toolu_2');
    assert.equal(results[1].message.is_error, true);
    assert.equal(JSON.parse(results[1].message.content).decision, 'owner_approval_required');

    assert.equal(executed.length, 1);
    assert.equal(executed[0].name, 'readConfig');
    // Read-only skip commit for readConfig + held rotateKeys -> 0 commits!
    assert.deepEqual(stub.requests.map((r) => r.url), ['/v1/agent/runtime', '/v1/agent/runtime']);
  } finally {
    await stub.close();
  }
});

test('governToolExecutor propagates MarrowRuntimeGateBlockedError by default in handleToolCalls', async () => {
  const stub = await startStubServer(() => ({
    body: {
      data: {
        ok: true,
        decision: 'block',
        enforcement_decision: 'block',
        risk_gate_enforced: true,
        gate_receipt_id: 'gr_throw_1',
      },
    },
  }));

  try {
    const client = makeClient(stub.baseUrl);
    let ran = false;
    const runTool = governToolExecutor(client, async () => {
      ran = true;
      return 'nope';
    });

    await assert.rejects(
      () => runTool.handleToolCalls([
        { id: 'call_x', type: 'function', function: { name: 'nuke', arguments: '{}' } },
      ]),
      (err) => {
        assert.ok(err instanceof MarrowRuntimeGateBlockedError);
        assert.equal(err.gateReceiptId, 'gr_throw_1');
        return true;
      },
    );
    assert.equal(ran, false);
  } finally {
    await stub.close();
  }
});

test('governToolMap wraps plain tool objects, commits success and failure, and redacts secrets', async () => {
  const stub = await startStubServer((req) => {
    if (req.url === '/v1/agent/runtime') {
      if (String(req.body.target).includes('blockedTool')) {
        return {
          body: {
            data: {
              ok: true,
              decision: 'block',
              enforcement_decision: 'block',
              risk_gate_enforced: true,
              gate_receipt_id: 'gr_map_block',
            },
          },
        };
      }
      return {
        body: {
          data: {
            ok: true,
            decision: 'allow',
            risk_level: 'low',
            decision_id: `rtdec_${stub.requests.length}`,
            gate_receipt_id: `gr_${stub.requests.length}`,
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
    const syntheticProjToken = ['sk', 'proj', 'supersecret1234567890'].join('-');
    const tools = governToolMap(client, {
      ping: () => 'pong',
      deploy: async (args, meta) => ({ env: args.env, caller: meta?.caller }),
      failingTool: async () => {
        throw new Error(`boom with ${syntheticProjToken}`);
      },
      blockedTool: async () => 'never',
    });

    assert.equal(await tools.ping(), 'pong');
    assert.deepEqual(
      await tools.deploy({ env: 'staging', apiKey: 'secret-value-123' }, { caller: 'agent-1' }),
      { env: 'staging', caller: 'agent-1' },
    );

    await assert.rejects(() => tools.failingTool({}), /boom/);
    await assert.rejects(() => tools.blockedTool({}), MarrowRuntimeGateBlockedError);

    // Ensure no raw secret leaked into any HTTP request body.
    const allBodies = stub.requests.map((r) => r.rawBody).join('\n');
    assert.doesNotMatch(allBodies, /secret-value-123/);
    assert.ok(!allBodies.includes(syntheticProjToken));

    // Verify failingTool committed success: false.
    const commits = stub.requests.filter((r) => r.url === '/v1/agent/commit');
    assert.equal(commits.length, 3);
    assert.equal(commits[0].body.success, true);
    assert.equal(commits[1].body.success, true);
    assert.equal(commits[2].body.success, false);
  } finally {
    await stub.close();
  }
});

test('recordProviderUsage captures real OpenAI, Anthropic, and OpenRouter usage and skips missing/malformed counts', async () => {
  const stub = await startStubServer((req) => {
    if (req.url === '/v1/agent/model-usage') {
      return {
        body: {
          data: {
            recorded: true,
            usage_id: `u_${stub.requests.length}`,
          },
        },
      };
    }
    throw new Error(`Unexpected path: ${req.url}`);
  });

  try {
    const client = makeClient(stub.baseUrl);

    // Strict no-ops on missing, zero, or malformed counts.
    assert.equal(await recordProviderUsage(client, null), null);
    assert.equal(await recordProviderUsage(client, {}), null);
    assert.equal(await recordProviderUsage(client, { id: 'chatcmpl-0', usage: {} }), null);
    assert.equal(await recordProviderUsage(client, { id: 'chatcmpl-0', usage: { prompt_tokens: 0, completion_tokens: 0 } }), null);
    assert.equal(await recordProviderUsage(client, { id: 'chatcmpl-bad', usage: { prompt_tokens: '100', completion_tokens: 20 } }), null);
    assert.equal(await recordProviderUsage(client, { id: 'chatcmpl-bad2', usage: { prompt_tokens: 100, completion_tokens: null } }), null);
    assert.equal(stub.requests.length, 0);

    // 1. OpenAI chat completion with cached + reasoning tokens
    const oaiRes = await recordProviderUsage(client, {
      id: 'chatcmpl-abc123',
      model: 'gpt-4.1',
      created: 1764547200,
      service_tier: 'default',
      usage: {
        prompt_tokens: 1200,
        completion_tokens: 300,
        total_tokens: 1500,
        prompt_tokens_details: { cached_tokens: 400 },
        completion_tokens_details: { reasoning_tokens: 120 },
      },
    });
    assert.equal(oaiRes.recorded, true);
    const oaiBody = stub.requests[0].body;
    assert.equal(oaiBody.provider, 'openai');
    assert.equal(oaiBody.model, 'gpt-4.1');
    assert.equal(oaiBody.billing_host, 'first_party');
    assert.equal(oaiBody.usage_event_id, 'openai:chatcmpl-abc123');
    assert.equal(oaiBody.input_tokens, 1200);
    assert.equal(oaiBody.output_tokens, 300);
    assert.equal(oaiBody.cached_tokens, 400);
    assert.equal(oaiBody.total_tokens, 1500);
    assert.equal(oaiBody.token_semantics, 'input_includes_cache');
    assert.equal(oaiBody.pricing_dimensions.reasoning_output, 120);
    assert.equal(oaiBody.pricing_dimensions.tier, 'standard');
    assert.equal(oaiBody.estimated_tokens_saved, undefined);

    // 2. Anthropic messages API with cache read + cache creation TTL
    const anthRes = await recordProviderUsage(client, {
      id: 'msg_01XYZ',
      type: 'message',
      model: 'claude-sonnet-4-5',
      usage: {
        input_tokens: 800,
        output_tokens: 250,
        cache_read_input_tokens: 600,
        cache_creation_input_tokens: 150,
        cache_creation: {
          ephemeral_5m_input_tokens: 150,
          ephemeral_1h_input_tokens: 0,
        },
      },
    });
    assert.equal(anthRes.recorded, true);
    const anthBody = stub.requests[1].body;
    assert.equal(anthBody.provider, 'anthropic');
    assert.equal(anthBody.model, 'claude-sonnet-4-5');
    assert.equal(anthBody.billing_host, 'first_party');
    assert.equal(anthBody.usage_event_id, 'anthropic:msg_01XYZ');
    assert.equal(anthBody.input_tokens, 800);
    assert.equal(anthBody.output_tokens, 250);
    assert.equal(anthBody.cached_tokens, 600);
    assert.equal(anthBody.cache_write_tokens, 150);
    assert.equal(anthBody.token_semantics, 'disjoint');
    assert.equal(anthBody.pricing_dimensions.cache_ttl, '5m');

    // 3. OpenRouter response with provider-reported usage.cost
    const orRes = await recordProviderUsage(client, {
      id: 'gen-987654',
      model: 'anthropic/claude-sonnet-4.5',
      usage: {
        prompt_tokens: 1000,
        completion_tokens: 400,
        total_tokens: 1400,
        cost: 0.0091,
      },
    });
    assert.equal(orRes.recorded, true);
    const orBody = stub.requests[2].body;
    assert.equal(orBody.provider, 'openrouter');
    assert.equal(orBody.billing_host, 'openrouter');
    assert.equal(orBody.model, 'anthropic/claude-sonnet-4.5');
    assert.equal(orBody.input_tokens, 1000);
    assert.equal(orBody.output_tokens, 400);
    assert.equal(orBody.total_tokens, 1400);
    assert.equal(orBody.cost_usd, 0.0091);
    assert.equal(orBody.cost_source, 'provider_response');
    assert.equal(orBody.estimated_cost_saved_usd, undefined);
  } finally {
    await stub.close();
  }
});

test('governToolMap uses null-prototype map and skips __proto__, constructor, prototype, and inherited toString', async () => {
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
    malicious.ping = () => 'pong';
    malicious.__proto__ = () => 'polluted';
    malicious.constructor = () => 'ctor-bypass';
    malicious.prototype = () => 'proto-bypass';

    const governed = governToolMap(client, malicious);
    assert.equal(Object.getPrototypeOf(governed), null);
    assert.equal(governed.__proto__, undefined);
    assert.equal(governed.constructor, undefined);
    assert.equal(governed.prototype, undefined);
    assert.equal(governed.toString, undefined);
    assert.equal(({}).polluted, undefined);
    assert.equal(await governed.ping(), 'pong');
  } finally {
    await stub.close();
  }
});
