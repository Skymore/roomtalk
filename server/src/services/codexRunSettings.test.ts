import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  getCodexMessageAIModel,
  normalizeCodexRunSettings,
} from './codexRunSettings';

describe('codexRunSettings', () => {
  it('keeps the selected Codex model and Fast tier', () => {
    for (const model of ['gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-terra']) {
      const settings = normalizeCodexRunSettings(model, 'high', 'edit', 'priority');
      assert.equal(settings.model, model);
      assert.equal(settings.serviceTier, 'priority');
    }
  });

  it('normalizes requested Codex model and reasoning effort', () => {
    assert.deepEqual(normalizeCodexRunSettings('gpt-6.1-sol', 'high', 'fullAccess', 'priority'), {
      model: 'gpt-6.1-sol',
      reasoningEffort: 'high',
      permissionMode: 'fullAccess',
      serviceTier: 'priority',
    });
    assert.equal(normalizeCodexRunSettings('gpt-5.3-codex-spark', 'high', 'fullAccess', 'priority').model, 'gpt-6.1-sol');
    assert.deepEqual(normalizeCodexRunSettings('unknown', 'invalid', 'invalid'), {
      model: 'gpt-6.1-sol',
      reasoningEffort: 'high',
      permissionMode: 'edit',
      serviceTier: 'default',
    });
  });

  it('builds message model metadata without pricing', () => {
    assert.deepEqual(getCodexMessageAIModel({
      model: 'gpt-5.5',
      reasoningEffort: 'xhigh',
      permissionMode: 'approveForMe',
      serviceTier: 'default',
    }), {
      id: 'gpt-5.5',
      apiModel: 'gpt-5.5',
      provider: 'openai',
      label: 'GPT-5.5 Extra High',
    });
  });
});
