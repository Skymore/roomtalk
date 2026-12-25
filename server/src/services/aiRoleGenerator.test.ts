import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createAIRoleDraftGenerator, parseAIRoleDraft } from './aiRoleGenerator';
import { AIModelOption } from '../types';

const model: AIModelOption = {
  id: 'gpt-6-luna',
  apiModel: 'openai/gpt-6-luna',
  provider: 'openrouter',
  label: 'GPT-6 Luna',
  description: 'GPT-6 Luna via OpenRouter',
};

describe('AI role generator', () => {
  it('generates a structured draft with GPT-6 Luna through OpenRouter', async () => {
    const requests: any[] = [];
    const generateDraft = createAIRoleDraftGenerator({
      model,
      getAIClientForModel: () => ({
        provider: 'openrouter',
        client: {
          chat: {
            completions: {
              create: async (request: unknown) => {
                requests.push(request);
                return { choices: [{ message: { content: '{"name":"Reviewer","systemPrompt":"Review code rigorously."}' } }] };
              },
            },
          },
        } as any,
      }),
    });

    assert.deepEqual(await generateDraft('Create a code reviewer'), {
      name: 'Reviewer',
      systemPrompt: 'Review code rigorously.',
    });
    assert.equal(requests[0].model, 'openai/gpt-6-luna');
    assert.equal(requests[0].messages[1].content, 'Create a code reviewer');
    assert.deepEqual(requests[0].response_format, { type: 'json_object' });
  });

  it('reports usage for the authenticated caller before returning the draft', async () => {
    const reports: unknown[] = [];
    const generateDraft = createAIRoleDraftGenerator({
      model, onUsage: async (clientId, usage) => { reports.push({ clientId, usage }); },
      getAIClientForModel: () => ({ provider: 'openrouter', client: { chat: { completions: { create: async () => ({ choices: [{ message: { content: '{"name":"Reviewer","systemPrompt":"Review code."}' } }], usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.001 } }) } } } as any }),
    });
    await generateDraft('Reviewer', 'account-client');
    assert.deepEqual(reports, [{ clientId: 'account-client', usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.001 } }]);
  });

  it('rejects malformed or incomplete structured output', () => {
    assert.throws(() => parseAIRoleDraft('not json'), /invalid JSON/);
    assert.throws(() => parseAIRoleDraft('{"name":"Only a name"}'), /incomplete draft/);
  });
});
