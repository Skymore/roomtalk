import { readFileSync } from 'node:fs'

const lock = JSON.parse(readFileSync(new URL('../../ops/code-agent-sandbox/artifact.lock.json', import.meta.url), 'utf8'))

// The versioned E2B alias is published under the account named in Keychain.
// Keep that namespace but deploy all three pins from the same checkout.
export function productionSandboxPins(env) {
  if (env.CODE_AGENT_SANDBOX_PROVIDER !== 'e2b' || env.CODE_AGENT_ARTIFACT_MODE === 'development') return {}
  const template = env.CODE_AGENT_E2B_TEMPLATE_ID || ''
  const nameStart = template.lastIndexOf('/') + 1
  const name = template.slice(nameStart)
  const prefix = lock.artifactName + '-'
  if (!name.startsWith(prefix) || !/^\d{4}-\d{2}-\d{2}-/.test(name.slice(prefix.length))) return {}

  return {
    CODE_AGENT_E2B_TEMPLATE_ID: template.slice(0, nameStart) + lock.artifactVersion,
    CODE_AGENT_ARTIFACT_VERSION: lock.artifactVersion,
    CODE_AGENT_SOURCE_REF: lock.codeAgentEngine.sourceRef,
  }
}
