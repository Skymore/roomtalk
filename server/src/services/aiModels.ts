import { AICost, AIModelOption, AIUsage, Message } from '../types';

export const DEFAULT_SYSTEM_MESSAGE = 'You are a helpful, creative, friendly assistant. Respond concisely and clearly.';
export const DEFAULT_AI_MODEL_ID = 'deepseek-v4-pro';
export const AI_ROLE_GENERATOR_MODEL_ID = 'google/gemini-3.8-flash';
export const PREMIUM_OUTPUT_PRICE_THRESHOLD = 10;

interface AIModelLogger {
  warn(message: string, meta?: unknown): void;
}

// Only advertise catalog endpoints with image input. An unknown endpoint is text-only by default.
const imageChatModels = new Set([
  'deepseek-flash', 'deepseek/deepseek-v4.1-flash',
  'xiaomi/mimo-v2.6-flash', 'xiaomi/mimo-v2.6-pro',
  'openai/gpt-6.1-sol', 'openai/gpt-6-sol', 'openai/gpt-6-luna', 'openai/gpt-6-luna-pro', 'openai/gpt-6-astra',
  'moonshotai/kimi-k3', 'minimax/minimax-m3', 'x-ai/grok-4.7',
  'google/gemini-3.8-flash', 'google/gemini-3.5-flash-lite',
  'qwen/qwen3.8-flash', 'qwen/qwen3.8-max-0902', 'z-ai/glm-5.3-flash', 'cohere/command-a-plus',
  'deepseek/deepseek-v4.1-flash-1214', 'nvidia/nemotron-3.5-super-vl:free', 'openai/gpt-6.3-astra',
  'openai/gpt-6.2-astra', 'openai/gpt-6.2-sol', 'openai/gpt-6.1-terra',
  'moonshotai/kimi-k3.1-pro', 'z-ai/glm-5.4', 'minimax/minimax-m4',
  'tencent/hy4.1-flash', 'tencent/hy4', 'google/gemini-helium',
  'google/gemini-4-neon', 'google/gemini-4-carbon', 'qwen/qwen4-max',
]);

export const supportsChatImages = (model: Pick<AIModelOption, 'apiModel' | 'provider'>) =>
  model.provider === 'anthropic' || imageChatModels.has(model.apiModel);

export const REQUESTED_AI_MODEL_CATALOG: AIModelOption[] = [
  {
    id: 'deepseek-v4-pro',
    apiModel: 'deepseek-v4-pro',
    provider: 'deepseek',
    label: 'DeepSeek V4 Pro',
    description: 'DeepSeek V4 Pro via official API; peak rates shown, off-peak rates are half',
    pricing: { currency: 'USD', inputPerMillion: 1.32, cachedInputPerMillion: 0.044, outputPerMillion: 3.96 },
  },
  {
    id: 'deepseek-v4.1-flash',
    apiModel: 'deepseek-flash',
    provider: 'deepseek',
    label: 'DeepSeek V4.1 Flash',
    description: 'DeepSeek V4.1 Flash via official API; peak rates shown, off-peak rates are half',
    pricing: { currency: 'USD', inputPerMillion: 0.3, cachedInputPerMillion: 0.006, outputPerMillion: 1.2 },
  },
  {
    id: 'deepseek/deepseek-v4.1-flash-1214',
    apiModel: 'deepseek/deepseek-v4.1-flash-1214',
    provider: 'openrouter',
    label: 'DeepSeek V4.1 Flash 1214 (OpenRouter)',
    description: 'DeepSeek V4.1 Flash 1214 via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 0.013, cachedInputPerMillion: 0.006, outputPerMillion: 0.21 },
  },
  {
    id: 'deepseek-v4.1-flash-openrouter',
    apiModel: 'deepseek/deepseek-v4.1-flash',
    provider: 'openrouter',
    label: 'DeepSeek V4.1 Flash (OpenRouter)',
    description: 'DeepSeek V4.1 Flash (OpenRouter) via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 0.13, cachedInputPerMillion: 0.002, outputPerMillion: 0.59 },
  },
  {
    id: 'nvidia/nemotron-3.5-lightning:free',
    apiModel: 'nvidia/nemotron-3.5-lightning:free',
    provider: 'openrouter',
    label: 'Nemotron 3.5 Lightning (Free)',
    description: 'Nemotron 3.5 Lightning (Free) via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 0, outputPerMillion: 0 },
  },
  {
    id: 'nvidia/nemotron-3.5-super-vl:free',
    apiModel: 'nvidia/nemotron-3.5-super-vl:free',
    provider: 'openrouter',
    label: 'Nemotron 3.5 Super VL (Free)',
    description: 'Nemotron 3.5 Super VL (Free) via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 0, outputPerMillion: 0 },
  },
  {
    id: 'mimo-v2.6-flash',
    apiModel: 'xiaomi/mimo-v2.6-flash',
    provider: 'openrouter',
    label: 'MiMo V2.6 Flash',
    description: 'MiMo V2.6 Flash via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 0.14, cachedInputPerMillion: 0.0028, outputPerMillion: 0.28 },
  },
  {
    id: 'gpt-6.3-astra',
    apiModel: 'openai/gpt-6.3-astra',
    provider: 'openrouter',
    label: 'GPT-6.3 Astra',
    description: 'GPT-6.3 Astra via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 8, cachedInputPerMillion: 0.4, outputPerMillion: 40 },
  },
  {
    id: 'gpt-6.2-astra',
    apiModel: 'openai/gpt-6.2-astra',
    provider: 'openrouter',
    label: 'GPT-6.2 Astra',
    description: 'GPT-6.2 Astra via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 8, cachedInputPerMillion: 0.4, outputPerMillion: 40 },
  },
  {
    id: 'gpt-6.2-sol',
    apiModel: 'openai/gpt-6.2-sol',
    provider: 'openrouter',
    label: 'GPT-6.2 Sol',
    description: 'GPT-6.2 Sol via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 2, cachedInputPerMillion: 0.1, outputPerMillion: 10 },
  },
  {
    id: 'gpt-6.1-terra',
    apiModel: 'openai/gpt-6.1-terra',
    provider: 'openrouter',
    label: 'GPT-6.1 Terra',
    description: 'GPT-6.1 Terra via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 1, cachedInputPerMillion: 0.05, outputPerMillion: 5 },
  },
  {
    id: 'gpt-6.1-sol',
    apiModel: 'openai/gpt-6.1-sol',
    provider: 'openrouter',
    label: 'GPT-6.1 Sol',
    description: 'GPT-6.1 Sol via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 2, cachedInputPerMillion: 0.1, outputPerMillion: 10 },
  },
  {
    id: 'gpt-6-sol',
    apiModel: 'openai/gpt-6-sol',
    provider: 'openrouter',
    label: 'GPT-6 Sol',
    description: 'GPT-6 Sol via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 2, cachedInputPerMillion: 0.2, outputPerMillion: 10 },
  },
  {
    id: 'gpt-6-luna',
    apiModel: 'openai/gpt-6-luna',
    provider: 'openrouter',
    label: 'GPT-6 Luna',
    description: 'GPT-6 Luna via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 0.1, cachedInputPerMillion: 0.01, outputPerMillion: 0.5 },
  },
  {
    id: 'gpt-6-luna-pro',
    apiModel: 'openai/gpt-6-luna-pro',
    provider: 'openrouter',
    label: 'GPT-6 Luna Pro',
    description: 'GPT-6 Luna Pro via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 0.1, cachedInputPerMillion: 0.01, outputPerMillion: 0.5 },
  },
  {
    id: 'claude-sonnet-5.6',
    apiModel: 'claude-sonnet-5-6',
    provider: 'anthropic',
    label: 'Claude Sonnet 5.6',
    description: 'Claude Sonnet 5.6 via official API',
    pricing: { currency: 'USD', inputPerMillion: 2, cachedInputPerMillion: 0.1, outputPerMillion: 10 },
  },
  {
    id: 'claude-opus-5.6',
    apiModel: 'claude-opus-5-6',
    provider: 'anthropic',
    label: 'Claude Opus 5.6',
    description: 'Claude Opus 5.6 via official API',
    pricing: { currency: 'USD', inputPerMillion: 4, cachedInputPerMillion: 0.2, outputPerMillion: 20 },
  },
  {
    id: 'claude-fable-5.2',
    apiModel: 'claude-fable-5-2',
    provider: 'anthropic',
    label: 'Claude Fable 5.2',
    description: 'Claude Fable 5.2 via official API',
    pricing: { currency: 'USD', inputPerMillion: 8, cachedInputPerMillion: 0.2, outputPerMillion: 40 },
  },
  {
    id: 'claude-haiku-5.5',
    apiModel: 'claude-haiku-5-5',
    provider: 'anthropic',
    label: 'Claude Haiku 5.5',
    description: 'Claude Haiku 5.5 via official API',
    pricing: { currency: 'USD', inputPerMillion: 0.1, cachedInputPerMillion: 0.01, outputPerMillion: 0.5 },
  },
  {
    id: 'claude-sonnet-5.5',
    apiModel: 'claude-sonnet-5-5',
    provider: 'anthropic',
    label: 'Claude Sonnet 5.5',
    description: 'Claude Sonnet 5.5 via official API',
    pricing: { currency: 'USD', inputPerMillion: 2, cachedInputPerMillion: 0.1, outputPerMillion: 10 },
  },
  {
    id: 'claude-opus-5.5',
    apiModel: 'claude-opus-5-5',
    provider: 'anthropic',
    label: 'Claude Opus 5.5',
    description: 'Claude Opus 5.5 via official API',
    pricing: { currency: 'USD', inputPerMillion: 4, cachedInputPerMillion: 0.2, outputPerMillion: 20 },
  },
  {
    id: 'kimi-k3.1-pro',
    apiModel: 'moonshotai/kimi-k3.1-pro',
    provider: 'openrouter',
    label: 'Kimi K3.1 Pro',
    description: 'Kimi K3.1 Pro via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 0.3, cachedInputPerMillion: 0.15, outputPerMillion: 8 },
  },
  {
    id: 'kimi-k3',
    apiModel: 'moonshotai/kimi-k3',
    provider: 'openrouter',
    label: 'Kimi K3',
    description: 'Moonshot Kimi K3 via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 0.192, cachedInputPerMillion: 0.182, outputPerMillion: 15.9 },
  },
  {
    id: 'glm-5.4',
    apiModel: 'z-ai/glm-5.4',
    provider: 'openrouter',
    label: 'GLM 5.4',
    description: 'GLM 5.4 via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 1.4, cachedInputPerMillion: 0.26, outputPerMillion: 4.4 },
  },
  {
    id: 'glm-5.3',
    apiModel: 'z-ai/glm-5.3',
    provider: 'openrouter',
    label: 'GLM 5.3',
    description: 'GLM 5.3 via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 0.45, cachedInputPerMillion: 0, outputPerMillion: 2 },
  },
  {
    id: 'minimax-m4',
    apiModel: 'minimax/minimax-m4',
    provider: 'openrouter',
    label: 'MiniMax M4',
    description: 'MiniMax M4 via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 0.8, cachedInputPerMillion: 0.05, outputPerMillion: 3.1 },
  },
  {
    id: 'minimax-m3',
    apiModel: 'minimax/minimax-m3',
    provider: 'openrouter',
    label: 'MiniMax M3',
    description: 'MiniMax M3 via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 0.3, cachedInputPerMillion: 0.06, outputPerMillion: 1.2 },
  },
  {
    id: 'x-ai/grok-4.7',
    apiModel: 'x-ai/grok-4.7',
    provider: 'openrouter',
    label: 'Grok 4.7',
    description: 'Grok 4.7 via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 2, cachedInputPerMillion: 0.5, outputPerMillion: 6 },
  },
  {
    id: 'tencent/hy4.1-flash',
    apiModel: 'tencent/hy4.1-flash',
    provider: 'openrouter',
    label: 'Tencent Hy4.1 Flash',
    description: 'Tencent Hy4.1 Flash via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 0.035, cachedInputPerMillion: 0.0015, outputPerMillion: 0.1405 },
  },
  {
    id: 'tencent/hy4',
    apiModel: 'tencent/hy4',
    provider: 'openrouter',
    label: 'Tencent Hy4',
    description: 'Tencent Hy4 via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 0.417, cachedInputPerMillion: 0.021, outputPerMillion: 1.2505 },
  },
  {
    id: 'google/gemini-helium',
    apiModel: 'google/gemini-helium',
    provider: 'openrouter',
    label: 'Gemini Helium',
    description: 'Gemini Helium via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 1.5, cachedInputPerMillion: 0.075, outputPerMillion: 7.5 },
  },
  {
    id: 'google/gemini-4-neon',
    apiModel: 'google/gemini-4-neon',
    provider: 'openrouter',
    label: 'Gemini 4 Neon',
    description: 'Gemini 4 Neon via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 3, cachedInputPerMillion: 0.15, outputPerMillion: 15 },
  },
  {
    id: 'google/gemini-4-carbon',
    apiModel: 'google/gemini-4-carbon',
    provider: 'openrouter',
    label: 'Gemini 4 Carbon',
    description: 'Gemini 4 Carbon via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 4, cachedInputPerMillion: 0.2, outputPerMillion: 20 },
  },
  {
    id: 'google/gemini-3.8-flash',
    apiModel: 'google/gemini-3.8-flash',
    provider: 'openrouter',
    label: 'Gemini 3.8 Flash',
    description: 'Gemini 3.8 Flash via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 0.825, cachedInputPerMillion: 0.0825, outputPerMillion: 4.125 },
  },
  {
    id: 'google/gemini-3.5-flash-lite',
    apiModel: 'google/gemini-3.5-flash-lite',
    provider: 'openrouter',
    label: 'Gemini 3.5 Flash-Lite',
    description: 'Google Gemini 3.5 Flash-Lite via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 0.3, cachedInputPerMillion: 0.03, outputPerMillion: 2.5 },
  },
  {
    id: 'qwen/qwen4-max',
    apiModel: 'qwen/qwen4-max',
    provider: 'openrouter',
    label: 'Qwen4 Max',
    description: 'Qwen4 Max via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 1.425, cachedInputPerMillion: 0.07125, outputPerMillion: 4.275 },
  },
  {
    id: 'qwen/qwen3.8-flash',
    apiModel: 'qwen/qwen3.8-flash',
    provider: 'openrouter',
    label: 'Qwen 3.8 Flash',
    description: 'Qwen 3.8 Flash via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 0.15, cachedInputPerMillion: 0.016, outputPerMillion: 0.47 },
  },
  {
    id: 'gpt-6-astra',
    apiModel: 'openai/gpt-6-astra',
    provider: 'openrouter',
    label: 'GPT-6 Astra',
    description: 'GPT-6 Astra via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 10, cachedInputPerMillion: 1, outputPerMillion: 50 },
  },
  {
    id: 'claude-fable-5.1',
    apiModel: 'claude-fable-5-1',
    provider: 'anthropic',
    label: 'Claude Fable 5.1',
    description: 'Claude Fable 5.1 via official API',
    pricing: { currency: 'USD', inputPerMillion: 10, cachedInputPerMillion: 0.25, outputPerMillion: 50 },
  },
  {
    id: 'mimo-v2.6-pro',
    apiModel: 'xiaomi/mimo-v2.6-pro',
    provider: 'openrouter',
    label: 'MiMo V2.6 Pro',
    description: 'MiMo V2.6 Pro via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 0.435, cachedInputPerMillion: 0.0036, outputPerMillion: 0.87 },
  },
  {
    id: 'glm-5.3-flash',
    apiModel: 'z-ai/glm-5.3-flash',
    provider: 'openrouter',
    label: 'GLM 5.3 Flash',
    description: 'GLM 5.3 Flash via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 0.075, cachedInputPerMillion: 0.015, outputPerMillion: 0.25 },
  },
  {
    id: 'qwen/qwen3.8-max-0902',
    apiModel: 'qwen/qwen3.8-max-0902',
    provider: 'openrouter',
    label: 'Qwen 3.8 Max',
    description: 'Qwen 3.8 Max via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 2, cachedInputPerMillion: 0.25, outputPerMillion: 6 },
  },
  {
    id: 'cohere/command-a-plus',
    apiModel: 'cohere/command-a-plus',
    provider: 'openrouter',
    label: 'Command A Plus',
    description: 'Command A Plus via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 0.3, cachedInputPerMillion: 0.15, outputPerMillion: 1.5 },
  },
];

export const LEGACY_AI_MODEL_CATALOG: AIModelOption[] = [
  {
    id: 'gpt-5',
    apiModel: 'openai/gpt-5',
    provider: 'openrouter',
    label: 'GPT-5',
    description: 'OpenAI GPT-5 routed through OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 1.25, cachedInputPerMillion: 0.125, outputPerMillion: 10 },
  },
  {
    id: 'gpt-5-mini',
    apiModel: 'openai/gpt-5-mini',
    provider: 'openrouter',
    label: 'GPT-5 mini',
    description: 'OpenAI GPT-5 mini routed through OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 0.25, cachedInputPerMillion: 0.025, outputPerMillion: 2 },
  },
  {
    id: 'gpt-5-nano',
    apiModel: 'openai/gpt-5-nano',
    provider: 'openrouter',
    label: 'GPT-5 nano',
    description: 'OpenAI GPT-5 nano routed through OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 0.05, cachedInputPerMillion: 0.005, outputPerMillion: 0.4 },
  },
  {
    id: 'deepseek-v4-flash-openrouter',
    apiModel: 'deepseek/deepseek-v4-flash',
    provider: 'openrouter',
    label: 'DeepSeek V4 Flash (OpenRouter, historical)',
    description: 'Historical OpenRouter pricing',
    pricing: { currency: 'USD', inputPerMillion: 0.098, cachedInputPerMillion: 0.02, outputPerMillion: 0.196 },
  },
  {
    id: 'mimo-v2.5',
    apiModel: 'xiaomi/mimo-v2.5',
    provider: 'openrouter',
    label: 'MiMo V2.5 (historical)',
    description: 'Historical OpenRouter pricing',
    pricing: { currency: 'USD', inputPerMillion: 0.105, outputPerMillion: 0.28 },
  },
  {
    id: 'claude-opus-4.8',
    apiModel: 'claude-opus-4-8',
    provider: 'anthropic',
    label: 'Claude Opus 4.8',
    description: 'Historical Anthropic model',
    pricing: { currency: 'USD', inputPerMillion: 5, cachedInputPerMillion: 0.50, outputPerMillion: 25 },
  },
  {
    id: 'kimi-k2.7-code',
    apiModel: 'moonshotai/kimi-k2.7-code',
    provider: 'openrouter',
    label: 'Kimi K2.7 Code',
    description: 'Historical OpenRouter model',
    pricing: { currency: 'USD', inputPerMillion: 0.74, cachedInputPerMillion: 0.15, outputPerMillion: 3.5 },
  },
  {
    id: 'glm-5.2',
    apiModel: 'z-ai/glm-5.2',
    provider: 'openrouter',
    label: 'GLM 5.2 (historical)',
    description: 'Historical OpenRouter pricing',
    pricing: { currency: 'USD', inputPerMillion: 0.93, cachedInputPerMillion: 0.18, outputPerMillion: 3 },
  },
  {
    id: 'x-ai/grok-4.3',
    apiModel: 'x-ai/grok-4.3',
    provider: 'openrouter',
    label: 'Grok 4.3',
    description: 'Historical OpenRouter model',
    pricing: { currency: 'USD', inputPerMillion: 1.25, cachedInputPerMillion: 0.2, outputPerMillion: 2.5 },
  },
  {
    id: 'tencent/hy3-preview',
    apiModel: 'tencent/hy3-preview',
    provider: 'openrouter',
    label: 'Tencent Hy3 Preview',
    description: 'Historical OpenRouter model',
    pricing: { currency: 'USD', inputPerMillion: 0.066, cachedInputPerMillion: 0.029, outputPerMillion: 0.26 },
  },
  {
    id: 'google/gemini-3.5-flash',
    apiModel: 'google/gemini-3.5-flash',
    provider: 'openrouter',
    label: 'Gemini 3.5 Flash',
    description: 'Historical OpenRouter model',
    pricing: { currency: 'USD', inputPerMillion: 1.5, cachedInputPerMillion: 0.15, outputPerMillion: 9 },
  },
  {
    id: '~google/gemini-pro-latest',
    apiModel: '~google/gemini-pro-latest',
    provider: 'openrouter',
    label: 'Gemini Pro Latest',
    description: 'Historical OpenRouter alias',
    pricing: { currency: 'USD', inputPerMillion: 2, cachedInputPerMillion: 0.2, outputPerMillion: 12 },
  },
  {
    id: 'deepseek-v4-flash',
    apiModel: 'deepseek-v4-flash',
    provider: 'deepseek',
    label: 'DeepSeek V4 Flash',
    description: 'DeepSeek V4 Flash via official API (with prompt caching)',
    pricing: { currency: 'USD', inputPerMillion: 0.14, cachedInputPerMillion: 0.0028, outputPerMillion: 0.28 },
  },
  {
    id: 'deepseek-v4-flash-openrouter',
    apiModel: 'deepseek/deepseek-v4-flash',
    provider: 'openrouter',
    label: 'DeepSeek V4 Flash (OpenRouter)',
    description: 'DeepSeek V4 Flash via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 0.14, cachedInputPerMillion: 0.028, outputPerMillion: 0.28 },
  },
  {
    id: 'mimo-v2.5',
    apiModel: 'xiaomi/mimo-v2.5',
    provider: 'openrouter',
    label: 'MiMo V2.5',
    description: 'Xiaomi MiMo V2.5 via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 0.14, cachedInputPerMillion: 0.0028, outputPerMillion: 0.28 },
  },
  {
    id: 'gpt-5.6-sol',
    apiModel: 'openai/gpt-5.6-sol',
    provider: 'openrouter',
    label: 'GPT-5.6 Sol',
    description: 'OpenAI flagship model via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 5, cachedInputPerMillion: 0.5, outputPerMillion: 30 },
  },
  {
    id: 'gpt-5.6-terra',
    apiModel: 'openai/gpt-5.6-terra',
    provider: 'openrouter',
    label: 'GPT-5.6 Terra',
    description: 'OpenAI balanced model via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 1, cachedInputPerMillion: 0.1, outputPerMillion: 6 },
  },
  {
    id: 'gpt-5.6-luna',
    apiModel: 'openai/gpt-5.6-luna',
    provider: 'openrouter',
    label: 'GPT-5.6 Luna',
    description: 'OpenAI high-throughput model via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 0.1, cachedInputPerMillion: 0.01, outputPerMillion: 0.6 },
  },
  {
    id: 'gpt-5.6-luna-pro',
    apiModel: 'openai/gpt-5.6-luna-pro',
    provider: 'openrouter',
    label: 'GPT-5.6 Luna Pro',
    description: 'OpenAI high-throughput pro model via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 0.1, cachedInputPerMillion: 0.01, outputPerMillion: 0.6 },
  },
  {
    id: 'claude-sonnet-5',
    apiModel: 'claude-sonnet-5',
    provider: 'anthropic',
    label: 'Claude Sonnet 5',
    description: 'Anthropic Claude Sonnet 5 via official API (with prompt caching)',
    pricing: { currency: 'USD', inputPerMillion: 2, cachedInputPerMillion: 0.20, outputPerMillion: 10 },
  },
  {
    id: 'claude-opus-5',
    apiModel: 'claude-opus-5',
    provider: 'anthropic',
    label: 'Claude Opus 5',
    description: 'Anthropic Claude Opus 5 via official API (with prompt caching)',
    pricing: { currency: 'USD', inputPerMillion: 5, cachedInputPerMillion: 0.50, outputPerMillion: 25 },
  },
  {
    id: 'glm-5.2',
    apiModel: 'z-ai/glm-5.2',
    provider: 'openrouter',
    label: 'GLM 5.2',
    description: 'Latest GLM model via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 1.232, cachedInputPerMillion: 0.2288, outputPerMillion: 3.872 },
  },
  {
    id: 'x-ai/grok-4.5',
    apiModel: 'x-ai/grok-4.5',
    provider: 'openrouter',
    label: 'Grok 4.5',
    description: 'xAI Grok 4.5 via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 2, cachedInputPerMillion: 0.3, outputPerMillion: 6 },
  },
  {
    id: 'google/gemini-3.6-flash',
    apiModel: 'google/gemini-3.6-flash',
    provider: 'openrouter',
    label: 'Gemini 3.6 Flash',
    description: 'Google Gemini 3.6 Flash via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 1.5, cachedInputPerMillion: 0.15, outputPerMillion: 7.5 },
  },
  {
    id: 'qwen/qwen3.7-plus',
    apiModel: 'qwen/qwen3.7-plus',
    provider: 'openrouter',
    label: 'Qwen 3.7 Plus',
    description: 'Alibaba Qwen 3.7 Plus via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 0.32, cachedInputPerMillion: 0.064, outputPerMillion: 1.28 },
  },
  {
    id: 'deepseek-v4-pro',
    apiModel: 'deepseek-v4-pro',
    provider: 'deepseek',
    label: 'DeepSeek V4 Pro',
    description: 'DeepSeek V4 Pro via official API (with prompt caching)',
    pricing: { currency: 'USD', inputPerMillion: 0.435, cachedInputPerMillion: 0.003625, outputPerMillion: 0.87 },
  },
  {
    id: 'cohere/north-mini-code:free',
    apiModel: 'cohere/north-mini-code:free',
    provider: 'openrouter',
    label: 'North Mini Code (Free)',
    description: 'Cohere North Mini Code free endpoint via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 0, outputPerMillion: 0 },
  },
  {
    id: 'poolside/laguna-s-2.1:free',
    apiModel: 'poolside/laguna-s-2.1:free',
    provider: 'openrouter',
    label: 'Laguna S 2.1 (Free)',
    description: 'Poolside Laguna S 2.1 free endpoint via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 0, outputPerMillion: 0 },
  },
  {
    id: 'kimi-k3',
    apiModel: 'moonshotai/kimi-k3',
    provider: 'openrouter',
    label: 'Kimi K3',
    description: 'Moonshot Kimi K3 via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 3, cachedInputPerMillion: 0.3, outputPerMillion: 15 },
  },
  {
    id: 'minimax-m3',
    apiModel: 'minimax/minimax-m3',
    provider: 'openrouter',
    label: 'MiniMax M3',
    description: 'Latest MiniMax model via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 0.3, cachedInputPerMillion: 0.06, outputPerMillion: 1.2 },
  },
  {
    id: 'tencent/hy3',
    apiModel: 'tencent/hy3',
    provider: 'openrouter',
    label: 'Tencent Hy3',
    description: 'Tencent Hy3 via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 0.132, cachedInputPerMillion: 0.033, outputPerMillion: 0.528 },
  },
  {
    id: 'google/gemini-3.5-flash-lite',
    apiModel: 'google/gemini-3.5-flash-lite',
    provider: 'openrouter',
    label: 'Gemini 3.5 Flash-Lite',
    description: 'Google Gemini 3.5 Flash-Lite via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 0.3, cachedInputPerMillion: 0.03, outputPerMillion: 2.5 },
  },
  {
    id: 'deepseek-v4.1-flash-openrouter',
    apiModel: 'deepseek/deepseek-v4.1-flash',
    provider: 'openrouter',
    label: 'DeepSeek V4.1 Flash (OpenRouter)',
    description: 'DeepSeek V4.1 Flash (OpenRouter) via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 0.008, cachedInputPerMillion: 0.008, outputPerMillion: 0.48 },
  },
  {
    id: 'claude-sonnet-5.5',
    apiModel: 'claude-sonnet-5-5',
    provider: 'anthropic',
    label: 'Claude Sonnet 5.5',
    description: 'Claude Sonnet 5.5 via official API',
    pricing: { currency: 'USD', inputPerMillion: 2, cachedInputPerMillion: 0.2, outputPerMillion: 10 },
  },
  {
    id: 'glm-5.3',
    apiModel: 'z-ai/glm-5.3',
    provider: 'openrouter',
    label: 'GLM 5.3',
    description: 'GLM 5.3 via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 1.4, cachedInputPerMillion: 0.14, outputPerMillion: 4.4 },
  },
  {
    id: 'google/gemini-3.8-flash',
    apiModel: 'google/gemini-3.8-flash',
    provider: 'openrouter',
    label: 'Gemini 3.8 Flash',
    description: 'Gemini 3.8 Flash via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 0.75, cachedInputPerMillion: 0.075, outputPerMillion: 3.75 },
  },
  {
    id: 'glm-5.3-flash',
    apiModel: 'z-ai/glm-5.3-flash',
    provider: 'openrouter',
    label: 'GLM 5.3 Flash',
    description: 'GLM 5.3 Flash via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 0.15, cachedInputPerMillion: 0.03, outputPerMillion: 0.5 },
  },
  {
    id: 'tencent/hy4-preview',
    apiModel: 'tencent/hy4-preview',
    provider: 'openrouter',
    label: 'Tencent Hy4 (Preview)',
    description: 'Tencent Hy4 (Preview) via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 0.834, cachedInputPerMillion: 0.042, outputPerMillion: 2.501 },
  },
];

const AI_MODEL_CATALOG = [...REQUESTED_AI_MODEL_CATALOG, ...LEGACY_AI_MODEL_CATALOG];

export const getHistoricalAIModelOptions = (): AIModelOption[] => [
  ...LEGACY_AI_MODEL_CATALOG,
  ...REQUESTED_AI_MODEL_CATALOG.filter(model => !LEGACY_AI_MODEL_CATALOG.some(legacy =>
    legacy.id === model.id && legacy.provider === model.provider
  )),
];

const normalizeModelLookupKey = (value: string) => value.trim().toLowerCase();

export const isPremiumAIModel = (model: Pick<AIModelOption, 'pricing'>): boolean => {
  // Unknown prices require confirmation because configured models can point to
  // expensive provider models outside the built-in catalog.
  if (!model.pricing || !Number.isFinite(model.pricing.outputPerMillion)) {
    return true;
  }

  return model.pricing.outputPerMillion > PREMIUM_OUTPUT_PRICE_THRESHOLD;
};

const createConfiguredOpenRouterModel = (model: string): AIModelOption => ({
  id: model,
  apiModel: model,
  provider: 'openrouter',
  label: model,
  description: 'Configured OpenRouter model',
});

const resolveCatalogModel = (model: string): AIModelOption | undefined => {
  const key = normalizeModelLookupKey(model);
  return AI_MODEL_CATALOG.find(option =>
    normalizeModelLookupKey(option.id) === key ||
    normalizeModelLookupKey(option.apiModel) === key
  );
};

const resolveAIModelOption = (model: string): AIModelOption => {
  return resolveCatalogModel(model) || createConfiguredOpenRouterModel(model);
};

const addUniqueModel = (models: AIModelOption[], model: AIModelOption) => {
  if (!models.some(existing => existing.id === model.id)) {
    models.push({ ...model });
  }
};

export const parseAIModelOptions = (defaultModelId: string): AIModelOption[] => {
  const models: AIModelOption[] = [];
  const defaultModel = resolveAIModelOption(defaultModelId);

  addUniqueModel(models, defaultModel);
  REQUESTED_AI_MODEL_CATALOG.forEach(model => addUniqueModel(models, model));

  return models.map(model => ({
    ...model,
    isPremium: isPremiumAIModel(model),
    isDefault: model.id === defaultModel.id,
  }));
};

export function createAIModelRegistry(options: {
  defaultModelId?: string;
  logger?: AIModelLogger;
} = {}) {
  const modelOptions = parseAIModelOptions(options.defaultModelId || DEFAULT_AI_MODEL_ID);
  const defaultModel = modelOptions.find(model => model.isDefault) || modelOptions[0];

  const normalizeAIModel = (requestedModel?: string): AIModelOption => {
    if (requestedModel) {
      const requested = normalizeModelLookupKey(requestedModel);
      const selectedModel = modelOptions.find(model =>
        normalizeModelLookupKey(model.id) === requested ||
        normalizeModelLookupKey(model.apiModel) === requested
      );

      if (selectedModel) {
        return selectedModel;
      }

      options.logger?.warn('Requested AI model is not allowed, using default model', {
        requestedModel,
        defaultModel: defaultModel.id,
      });
    }

    return defaultModel;
  };

  const getAIModelResponse = () => ({
    defaultModel: defaultModel.id,
    models: modelOptions.map(model => ({
      id: model.id,
      apiModel: model.apiModel,
      provider: model.provider,
      label: model.label,
      description: model.description,
      pricing: model.pricing,
      isPremium: model.isPremium,
      isDefault: model.isDefault,
      supportsImages: supportsChatImages(model),
    })),
  });

  return {
    defaultModel,
    modelOptions,
    normalizeAIModel,
    getAIModelResponse,
  };
}

function estimateTokenCount(text: string): number {
  if (!text.trim()) return 0;
  return Math.max(1, Math.ceil(text.length / 4));
}

function estimatePromptTokens(messages: Array<{ content: any }>): number {
  return messages.reduce((total, message) => {
    if (typeof message.content === 'string') {
      return total + estimateTokenCount(message.content);
    }

    if (Array.isArray(message.content)) {
      return total + message.content.reduce((itemTotal: number, item: any) => {
        if (item.type === 'text' && typeof item.text === 'string') {
          return itemTotal + estimateTokenCount(item.text);
        }

        if (item.type === 'image_url' || item.type === 'image') {
          return itemTotal + 1000;
        }

        return itemTotal;
      }, 0);
    }

    return total;
  }, 0);
}

export function normalizeUsage(apiUsage: any, messages: Array<{ content: any }>, outputContent: string): AIUsage {
  // Anthropic native format: { input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens }
  if (apiUsage && typeof apiUsage.input_tokens === 'number' && typeof apiUsage.output_tokens === 'number') {
    const cacheRead = apiUsage.cache_read_input_tokens || 0;
    const cacheCreated = apiUsage.cache_creation_input_tokens || 0;
    const promptTokens = apiUsage.input_tokens + cacheRead + cacheCreated;
    const completionTokens = apiUsage.output_tokens;
    const cacheHitRate = promptTokens > 0 && cacheRead > 0
      ? Math.min(cacheRead / promptTokens, 1)
      : undefined;

    return {
      promptTokens,
      completionTokens,
      totalTokens: promptTokens + completionTokens,
      cachedPromptTokens: cacheRead > 0 ? cacheRead : undefined,
      cacheHitRate,
      source: 'reported',
    };
  }

  // OpenAI / DeepSeek format:
  // OpenAI: { prompt_tokens, completion_tokens, prompt_tokens_details.cached_tokens }
  // DeepSeek: { prompt_tokens, completion_tokens, prompt_cache_hit_tokens, prompt_cache_miss_tokens }
  if (apiUsage && typeof apiUsage.prompt_tokens === 'number' && typeof apiUsage.completion_tokens === 'number') {
    const deepSeekCacheHitTokens = apiUsage.prompt_cache_hit_tokens;
    const openAICachedTokens = apiUsage.prompt_tokens_details?.cached_tokens;
    const cachedPromptTokens = typeof deepSeekCacheHitTokens === 'number'
      ? deepSeekCacheHitTokens
      : openAICachedTokens;
    const cacheHitRate = typeof cachedPromptTokens === 'number' && apiUsage.prompt_tokens > 0
      ? Math.min(Math.max(cachedPromptTokens / apiUsage.prompt_tokens, 0), 1)
      : undefined;

    return {
      promptTokens: apiUsage.prompt_tokens,
      completionTokens: apiUsage.completion_tokens,
      totalTokens: typeof apiUsage.total_tokens === 'number'
        ? apiUsage.total_tokens
        : apiUsage.prompt_tokens + apiUsage.completion_tokens,
      cachedPromptTokens: typeof cachedPromptTokens === 'number' ? cachedPromptTokens : undefined,
      cacheHitRate,
      source: 'reported',
    };
  }

  const promptTokens = estimatePromptTokens(messages);
  const completionTokens = estimateTokenCount(outputContent);

  return {
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
    source: 'estimated',
  };
}

export function calculateAICost(model: AIModelOption, usage: AIUsage, reportedCostUsd?: number): AICost | undefined {
  if (!model.pricing) {
    return undefined;
  }

  const cachedPromptTokens = Math.min(usage.cachedPromptTokens || 0, usage.promptTokens);
  const uncachedPromptTokens = Math.max(usage.promptTokens - cachedPromptTokens, 0);
  const cachedInputPerMillion = model.pricing.cachedInputPerMillion;
  const estimatedInputUsd =
    (uncachedPromptTokens / 1_000_000) * model.pricing.inputPerMillion +
    (cachedPromptTokens / 1_000_000) * (cachedInputPerMillion ?? model.pricing.inputPerMillion);
  const estimatedOutputUsd = (usage.completionTokens / 1_000_000) * model.pricing.outputPerMillion;
  const estimatedTotal = estimatedInputUsd + estimatedOutputUsd;
  const reportedTotal = typeof reportedCostUsd === 'number' && Number.isFinite(reportedCostUsd) && reportedCostUsd >= 0
    ? reportedCostUsd : undefined;
  const totalUsd = reportedTotal ?? estimatedTotal;
  // Compute the fraction first so a zero-output response cannot round input above the total.
  const inputUsd = reportedTotal === undefined ? estimatedInputUsd
    : estimatedTotal > 0 ? totalUsd * (estimatedInputUsd / estimatedTotal) : totalUsd;
  const outputUsd = reportedTotal === undefined ? estimatedOutputUsd : totalUsd - inputUsd;

  return {
    currency: model.pricing.currency,
    inputUsd,
    outputUsd,
    totalUsd,
    inputPerMillion: model.pricing.inputPerMillion,
    outputPerMillion: model.pricing.outputPerMillion,
    cachedInputPerMillion,
    estimated: usage.source === 'estimated',
  };
}

export function getMessageAIModel(model: AIModelOption): Message['aiModel'] {
  return {
    id: model.id,
    apiModel: model.apiModel,
    provider: model.provider,
    label: model.label,
    isPremium: model.isPremium,
  };
}
