import { defineConfig, devices } from '@playwright/test';
import { requireSafeE2EDatabaseUrl, requireSafeE2ERedisUrl, shellQuote } from './playwright.e2e-env';

const clientPort = Number(process.env.E2E_CLIENT_PORT || 3311);
const serverPort = Number(process.env.E2E_SERVER_PORT || 3312);
const clientURL = `http://127.0.0.1:${clientPort}`;
const serverURL = `http://127.0.0.1:${serverPort}`;
const workerPort = serverPort + 1;
const databaseUrl = requireSafeE2EDatabaseUrl();
const redisUrl = requireSafeE2ERedisUrl();
const chromiumExecutablePath = process.env.E2E_CHROMIUM_EXECUTABLE_PATH;

export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  expect: {
    timeout: 8_000,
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
      name: 'chromium',
      // Match only the spec basename. This checkout commonly lives below a
      // `.codex/worktrees` directory; testing the full absolute path would
      // otherwise exclude every desktop spec as if it were a Codex spec.
      testIgnore: /(?:^|[\\/])[^\\/]*(?:mobile|postgres|codex|personal-agent)[^\\/]*\.spec\.ts$/,
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'mobile-chromium',
      testMatch: /.*mobile.*\.spec\.ts/,
      use: { ...devices['Pixel 7'] },
    },
  ],
  webServer: [
    {
      command: [
        `PORT=${serverPort}`,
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
        'CODE_AGENT_ALLOWED_USER_IDS=',
        'CODE_AGENT_SANDBOX_PROVIDER=fake',
        'CODE_AGENT_RUNNER_CLIENT=fake',
        'CODE_AGENT_MODE=plan',
        'CODE_AGENT_FAKE_RUNNER_EVENT_DELAY_MS=1000',
        'AI_MODEL=deepseek-v4-pro',
        'OPENAI_API_KEY=e2e',
        'OPENROUTER_API_KEY=e2e',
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
        `AI_WORKER_HEALTH_PORT=${workerPort}`,
        `REDIS_URL=${shellQuote(redisUrl)}`,
        `QUEUE_REDIS_URL=${shellQuote(redisUrl)}`,
        'PERSISTENCE_STORE=postgres',
        `DATABASE_URL=${shellQuote(databaseUrl)}`,
        'E2E_TEST_MODE=true',
        'E2E_FAKE_AI=true',
        'E2E_FAKE_AI_CHUNK_DELAY_MS=1000',
        'AI_MODEL=deepseek-v4-pro',
        'OPENAI_API_KEY=e2e',
        'OPENROUTER_API_KEY=e2e',
        'DEEPSEEK_API_KEY=e2e',
        'ANTHROPIC_API_KEY=e2e',
        'npm run start:e2e:ai-worker',
      ].join(' '),
      cwd: '../server',
      url: `http://127.0.0.1:${workerPort}/health`,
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
