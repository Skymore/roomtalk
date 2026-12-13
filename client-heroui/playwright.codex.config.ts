import { defineConfig, devices } from '@playwright/test';
import { requireSafeE2EDatabaseUrl, requireSafeE2ERedisUrl, shellQuote } from './playwright.e2e-env';

const clientPort = Number(process.env.E2E_CLIENT_PORT || 3331);
const serverPort = Number(process.env.E2E_SERVER_PORT || 3332);
const clientURL = `http://127.0.0.1:${clientPort}`;
const serverURL = `http://127.0.0.1:${serverPort}`;
const titlePort = serverPort + 2;
const databaseUrl = requireSafeE2EDatabaseUrl();
const redisUrl = requireSafeE2ERedisUrl();
const fakeCodexStateDir = `/tmp/roomtalk-codex-ui-e2e-${serverPort}`;
const chromiumExecutablePath = process.env.E2E_CHROMIUM_EXECUTABLE_PATH;

export default defineConfig({
  testDir: './e2e',
  testMatch: /.*\/(codex-connection|personal-agent)\.spec\.ts/,
  timeout: 40_000,
  expect: {
    timeout: 10_000,
  },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: clientURL,
    launchOptions: chromiumExecutablePath ? { executablePath: chromiumExecutablePath } : undefined,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'codex-chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: [
    {
      command: `node e2e/title-provider.mjs ${titlePort}`,
      url: `http://127.0.0.1:${titlePort}/ready`,
      reuseExistingServer: false,
    },
    {
      command: [
        `PORT=${serverPort}`,
        ...(chromiumExecutablePath ? [`E2E_CHROMIUM_EXECUTABLE_PATH=${shellQuote(chromiumExecutablePath)}`] : []),
        'NODE_ENV=development',
        'DISABLE_LOCAL_MEDIA_STORAGE=false',
        `CLIENT_URL=${clientURL}`,
        `REDIS_URL=${shellQuote(redisUrl)}`,
        `QUEUE_REDIS_URL=${shellQuote(redisUrl)}`,
        'PERSISTENCE_STORE=postgres',
        `DATABASE_URL=${shellQuote(databaseUrl)}`,
        'E2E_TEST_MODE=true',
        'E2E_RESET_ON_START=true',
        'E2E_FAKE_AI=true',
        'E2E_FAKE_AI_CHUNK_DELAY_MS=1000',
        'CODE_AGENT_ENABLED=true',
        'CODE_AGENT_ROOM_CONTEXT_TOKEN_SECRET=e2e-personal-result-context-secret',
        'CODE_AGENT_ALLOWED_USER_IDS=',
        'CODE_AGENT_SANDBOX_PROVIDER=fake',
        'CODE_AGENT_RUNNER_CLIENT=fake',
        'CODE_AGENT_BACKEND=codex-app-server',
        'CODEX_CLI_BACKEND_ENABLED=true',
        'CODE_AGENT_MODE=plan',
        'CODE_AGENT_ALLOWED_RUN_MODES=plan,edit',
        'CODE_AGENT_FAKE_RUNNER_EVENT_DELAY_MS=1000',
        'CODEX_CONNECTIONS_ENABLED=true',
        'CODEX_AUTH_ENCRYPTION_KEY=e2e-codex-connection-secret',
        'CODEX_AUTH_LOGIN_TIMEOUT_MS=30000',
        'CODEX_DEVICE_CODE_TIMEOUT_MS=10000',
        'CODEX_CLI_BIN=./scripts/fake-codex-cli.mjs',
        'CODEX_DEVICE_AUTH_SCRIPT_BIN=./scripts/fake-script-bin.mjs',
        'ROOMTALK_FAKE_CODEX_LOGIN_PLAN=first-hold-then-success',
        `ROOMTALK_FAKE_CODEX_STATE_DIR=${fakeCodexStateDir}`,
        'AI_MODEL=deepseek-v4-pro',
        'OPENAI_API_KEY=e2e',
        'OPENROUTER_API_KEY=e2e',
        `OPENROUTER_BASE_URL=http://127.0.0.1:${titlePort}/v1`,
        'DEEPSEEK_API_KEY=e2e',
        'ANTHROPIC_API_KEY=e2e',
        'npm run start:e2e',
      ].join(' '),
      cwd: '../server',
      url: `${serverURL}/api/status`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: [
        `VITE_SOCKET_URL=${serverURL}`,
        `npm run dev -- --host 127.0.0.1 --port ${clientPort}`,
      ].join(' '),
      url: clientURL,
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
