/**
 * TestLlm — multi-mode LLM adapter for agent tests.
 *
 * Modes:
 *   scripted  — return pre-defined responses (default in CI)
 *   record    — call real LLM, save request/response to __recordings__/{name}.json
 *   replay    — load previously recorded responses from JSON
 *   live      — pass through to real LLM every time (for dev/debugging)
 *
 * Registered under test/* model pattern so it coexists with finai/* in production.
 */

import { BaseLlm, LLMRegistry } from '@google/adk';
import type { LlmRequest, LlmResponse, BaseLlmConnection } from '@google/adk';
import type { Part, FunctionCall } from '@google/genai';
import * as fs from 'fs';
import * as path from 'path';

// ── Types ───────────────────────────────────────────────────────────────────

export interface ScriptedToolCall {
  name: string;
  args: Record<string, unknown>;
}

export interface ScriptedResponse {
  text?: string;
  toolCalls?: ScriptedToolCall[];
}

interface RecordedExchange {
  request: { systemInstruction?: string; messages: string[] };
  response: { content: { role: string; parts: Part[] }; turnComplete: boolean };
}

type TestLlmMode = 'scripted' | 'record' | 'replay' | 'live';

const RECORDINGS_DIR = path.resolve(
  new URL('.', import.meta.url).pathname,
  '../__recordings__',
);

// ── TestLlm ─────────────────────────────────────────────────────────────────
//
// Uses a static shared state so that instances created by ADK's LLMRegistry
// (which constructs via `new TestLlm({ model })`) share the same response
// queue as instances created by the test via factory methods.

export class TestLlm extends BaseLlm {
  static override readonly supportedModels: Array<string | RegExp> = [/^test\/.+/];

  // Shared state across all instances (ADK creates its own instances via registry)
  private static _mode: TestLlmMode = 'scripted';
  private static _scriptedResponses: ScriptedResponse[] = [];
  private static _callIndex = 0;
  private static _recordingName: string | null = null;
  private static _recordedExchanges: RecordedExchange[] = [];
  private static _requests: LlmRequest[] = [];
  private static _responses: LlmResponse[] = [];

  get requests(): LlmRequest[] { return TestLlm._requests; }
  get responses(): LlmResponse[] { return TestLlm._responses; }

  constructor({ model }: { model: string }) {
    super({ model });
  }

  // ── Factory methods (set up shared state, return instance for assertions) ──

  static scripted(responses: ScriptedResponse[]): TestLlm {
    TestLlm._mode = 'scripted';
    TestLlm._scriptedResponses = responses;
    TestLlm._callIndex = 0;
    TestLlm._requests = [];
    TestLlm._responses = [];
    return new TestLlm({ model: 'test/scripted' });
  }

  static live(): TestLlm {
    TestLlm._mode = 'live';
    TestLlm._callIndex = 0;
    TestLlm._requests = [];
    TestLlm._responses = [];
    return new TestLlm({ model: 'test/live' });
  }

  static record(name: string): TestLlm {
    TestLlm._mode = 'record';
    TestLlm._recordingName = name;
    TestLlm._recordedExchanges = [];
    TestLlm._callIndex = 0;
    TestLlm._requests = [];
    TestLlm._responses = [];
    return new TestLlm({ model: 'test/record' });
  }

  static replay(name: string): TestLlm {
    TestLlm._mode = 'replay';
    TestLlm._recordingName = name;
    TestLlm._callIndex = 0;
    TestLlm._requests = [];
    TestLlm._responses = [];
    // Load recording into shared state
    const file = path.join(RECORDINGS_DIR, `${name}.json`);
    if (fs.existsSync(file)) {
      TestLlm._recordedExchanges = JSON.parse(fs.readFileSync(file, 'utf8')) as RecordedExchange[];
    } else {
      console.warn(`[test-llm] Recording not found: ${file} — falling back to scripted`);
      TestLlm._mode = 'scripted';
    }
    return new TestLlm({ model: 'test/replay' });
  }

  static auto(responses: ScriptedResponse[], recordingName?: string): TestLlm {
    const mode = (process.env['TEST_LLM_MODE'] ?? 'scripted') as TestLlmMode;
    if (mode === 'replay' && recordingName) return TestLlm.replay(recordingName);
    if (mode === 'record' && recordingName) return TestLlm.record(recordingName);
    if (mode === 'live') return TestLlm.live();
    return TestLlm.scripted(responses);
  }

  // ── BaseLlm implementation ──────────────────────────────────────────────

  override async *generateContentAsync(
    llmRequest: LlmRequest,
    _stream?: boolean,
  ): AsyncGenerator<LlmResponse, void> {
    TestLlm._requests.push(llmRequest);

    let response: LlmResponse;

    switch (TestLlm._mode) {
      case 'scripted':
        response = this.buildScriptedResponse();
        break;

      case 'replay':
        response = this.buildReplayResponse();
        break;

      case 'live':
      case 'record':
        response = await this.callRealLlm(llmRequest);
        if (TestLlm._mode === 'record') {
          this.recordExchange(llmRequest, response);
        }
        break;

      default:
        throw new Error(`[test-llm] Unknown mode: ${TestLlm._mode}`);
    }

    TestLlm._responses.push(response);
    yield response;
  }

  override async connect(_llmRequest: LlmRequest): Promise<BaseLlmConnection> {
    throw new Error('[test-llm] Streaming connections not supported in tests');
  }

  // ── Scripted mode ─────────────────────────────────────────────────────

  private buildScriptedResponse(): LlmResponse {
    const idx = TestLlm._callIndex++;
    const scripted = TestLlm._scriptedResponses[idx];
    if (!scripted) {
      return {
        content: { role: 'model', parts: [{ text: '[test-llm] No more scripted responses' }] },
        turnComplete: true,
      };
    }

    const parts: Part[] = [];
    if (scripted.text) parts.push({ text: scripted.text });
    for (const tc of scripted.toolCalls ?? []) {
      parts.push({
        functionCall: {
          name: tc.name,
          args: tc.args,
          id: `test_${idx}_${tc.name}`,
        } as FunctionCall,
      });
    }
    if (parts.length === 0) parts.push({ text: '' });

    const hasToolCalls = (scripted.toolCalls?.length ?? 0) > 0;
    return {
      content: { role: 'model', parts },
      turnComplete: !hasToolCalls,
    };
  }

  private buildReplayResponse(): LlmResponse {
    const idx = TestLlm._callIndex++;
    const recorded = TestLlm._recordedExchanges[idx];
    if (!recorded) {
      return {
        content: { role: 'model', parts: [{ text: '[test-llm] No more recorded responses' }] },
        turnComplete: true,
      };
    }
    return {
      content: recorded.response.content,
      turnComplete: recorded.response.turnComplete,
    };
  }

  // ── Record / Live mode ────────────────────────────────────────────────

  private async callRealLlm(llmRequest: LlmRequest): Promise<LlmResponse> {
    // Dynamically import FinAILlm to call the real LLM
    const { FinAILlm } = await import('../../adk/finai-llm.js');
    const realLlm = new FinAILlm({ model: 'finai/strategic_reasoning' });

    let lastResponse: LlmResponse | null = null;
    for await (const resp of realLlm.generateContentAsync(llmRequest)) {
      lastResponse = resp;
    }

    if (!lastResponse) {
      throw new Error('[test-llm] Real LLM returned no response');
    }
    return lastResponse;
  }

  private recordExchange(request: LlmRequest, response: LlmResponse): void {
    const sysInstr = request.config?.systemInstruction;
    let systemText = '';
    if (typeof sysInstr === 'string') systemText = sysInstr;
    else if (sysInstr && typeof sysInstr === 'object' && 'parts' in sysInstr) {
      systemText = (sysInstr.parts ?? []).map((p: Part) => p.text ?? '').join('\n');
    }

    const messages = (request.contents ?? []).map(c =>
      (c.parts ?? []).map((p: Part) => p.text ?? JSON.stringify(p.functionCall ?? p.functionResponse ?? '')).join('\n'),
    );

    TestLlm._recordedExchanges.push({
      request: { systemInstruction: systemText || undefined, messages },
      response: {
        content: response.content
          ? { role: response.content.role ?? 'model', parts: response.content.parts ?? [{ text: '' }] }
          : { role: 'model', parts: [{ text: '' }] },
        turnComplete: response.turnComplete ?? true,
      },
    });
  }

  /** Save all recorded exchanges to disk. Call in afterAll(). */
  saveRecording(): void {
    if (TestLlm._mode !== 'record' || !TestLlm._recordingName) return;
    if (TestLlm._recordedExchanges.length === 0) return;

    if (!fs.existsSync(RECORDINGS_DIR)) {
      fs.mkdirSync(RECORDINGS_DIR, { recursive: true });
    }
    const file = path.join(RECORDINGS_DIR, `${TestLlm._recordingName}.json`);
    fs.writeFileSync(file, JSON.stringify(TestLlm._recordedExchanges, null, 2));
    console.log(`[test-llm] Saved ${TestLlm._recordedExchanges.length} exchanges to ${file}`);
  }

  // ── Test assertions ───────────────────────────────────────────────────

  get callCount(): number {
    return TestLlm._callIndex;
  }

  static resetAll(): void {
    TestLlm._callIndex = 0;
    TestLlm._requests = [];
    TestLlm._responses = [];
    TestLlm._recordedExchanges = [];
    TestLlm._scriptedResponses = [];
    TestLlm._mode = 'scripted';
  }
}

// Register with ADK
LLMRegistry.register(TestLlm);
