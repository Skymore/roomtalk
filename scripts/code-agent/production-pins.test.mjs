import assert from 'node:assert/strict'
import { test } from 'node:test'
import lock from '../../ops/code-agent-sandbox/artifact.lock.json' with { type: 'json' }
import { productionSandboxPins } from './production-pins.mjs'

const old = {
  CODE_AGENT_SANDBOX_PROVIDER: 'e2b',
  CODE_AGENT_ARTIFACT_MODE: 'production',
  CODE_AGENT_ARTIFACT_VERSION: 'roomtalk-code-agent-2026-10-06-openmuse-parity-v7',
  CODE_AGENT_SOURCE_REF: 'old',
}

test('an older Keychain entry cannot roll back a versioned RoomTalk template on redeploy', () => {
  for (const prefix of ['', 'my-team/']) {
    const pins = productionSandboxPins({ ...old, CODE_AGENT_E2B_TEMPLATE_ID: prefix + old.CODE_AGENT_ARTIFACT_VERSION })
    assert.deepEqual(pins, {
      CODE_AGENT_E2B_TEMPLATE_ID: prefix + lock.artifactVersion,
      CODE_AGENT_ARTIFACT_VERSION: lock.artifactVersion,
      CODE_AGENT_SOURCE_REF: lock.codeAgentEngine.sourceRef,
    })
  }
})

test('custom template IDs, development and non-E2B environments are left alone', () => {
  const env = { ...old, CODE_AGENT_E2B_TEMPLATE_ID: old.CODE_AGENT_ARTIFACT_VERSION }
  assert.deepEqual(productionSandboxPins({ ...env, CODE_AGENT_E2B_TEMPLATE_ID: 'my-team/roomtalk-code-agent-custom' }), {})
  assert.deepEqual(productionSandboxPins({ ...env, CODE_AGENT_ARTIFACT_MODE: 'development' }), {})
  assert.deepEqual(productionSandboxPins({ ...env, CODE_AGENT_SANDBOX_PROVIDER: 'fake' }), {})
})
