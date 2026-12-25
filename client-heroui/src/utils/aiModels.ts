export interface AIModelOption {
  id: string;
  apiModel?: string;
  provider?: 'openai' | 'openrouter' | 'deepseek' | 'anthropic';
  label: string;
  description?: string;
  pricing?: {
    currency: 'USD';
    inputPerMillion: number;
    outputPerMillion: number;
    cachedInputPerMillion?: number;
  };
  isPremium?: boolean;
  isDefault?: boolean;
  supportsImages?: boolean;
}

interface AIModelResponse {
  defaultModel: string;
  models: AIModelOption[];
}

const PREMIUM_OUTPUT_PRICE_THRESHOLD = 10;

export const FALLBACK_AI_MODELS: AIModelOption[] = [
  {
    id: 'deepseek-v4-pro',
    isDefault: true,
    apiModel: 'deepseek-v4-pro',
    supportsImages: false,
    provider: 'deepseek',
    label: 'DeepSeek V4 Pro',
    description: 'DeepSeek V4 Pro via official API; peak rates shown, off-peak rates are half',
    pricing: { currency: 'USD', inputPerMillion: 1.32, cachedInputPerMillion: 0.044, outputPerMillion: 3.96 },
  },
  {
    id: 'deepseek-v4.1-flash',
    apiModel: 'deepseek-flash',
    supportsImages: true,
    provider: 'deepseek',
    label: 'DeepSeek V4.1 Flash',
    description: 'DeepSeek V4.1 Flash via official API; peak rates shown, off-peak rates are half',
    pricing: { currency: 'USD', inputPerMillion: 0.3, cachedInputPerMillion: 0.006, outputPerMillion: 1.2 },
  },
  {
    id: 'nvidia/nemotron-3.5-super-vl:free',
    apiModel: 'nvidia/nemotron-3.5-super-vl:free',
    supportsImages: true,
    provider: 'openrouter',
    label: 'Nemotron 3.5 Super VL (Free)',
    description: 'Nemotron 3.5 Super VL (Free) via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 0, outputPerMillion: 0 },
  },
  {
    id: 'gpt-6-luna',
    apiModel: 'openai/gpt-6-luna',
    supportsImages: true,
    provider: 'openrouter',
    label: 'GPT-6 Luna',
    description: 'GPT-6 Luna via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 0.1, cachedInputPerMillion: 0.01, outputPerMillion: 0.5 },
  },
  {
    id: 'gpt-6.1-terra',
    apiModel: 'openai/gpt-6.1-terra',
    supportsImages: true,
    provider: 'openrouter',
    label: 'GPT-6.1 Terra',
    description: 'GPT-6.1 Terra via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 1, cachedInputPerMillion: 0.05, outputPerMillion: 5 },
  },
  {
    id: 'gpt-6.2-sol',
    apiModel: 'openai/gpt-6.2-sol',
    supportsImages: true,
    provider: 'openrouter',
    label: 'GPT-6.2 Sol',
    description: 'GPT-6.2 Sol via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 2, cachedInputPerMillion: 0.1, outputPerMillion: 10 },
  },
  {
    id: 'gpt-6.3-astra',
    apiModel: 'openai/gpt-6.3-astra',
    supportsImages: true,
    provider: 'openrouter',
    label: 'GPT-6.3 Astra',
    description: 'GPT-6.3 Astra via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 8, cachedInputPerMillion: 0.4, outputPerMillion: 40 },
  },
  {
    id: 'claude-haiku-5.5',
    apiModel: 'claude-haiku-5-5',
    supportsImages: true,
    provider: 'anthropic',
    label: 'Claude Haiku 5.5',
    description: 'Claude Haiku 5.5 via official API',
    pricing: { currency: 'USD', inputPerMillion: 0.1, cachedInputPerMillion: 0.01, outputPerMillion: 0.5 },
  },
  {
    id: 'claude-sonnet-5.6',
    apiModel: 'claude-sonnet-5-6',
    supportsImages: true,
    provider: 'anthropic',
    label: 'Claude Sonnet 5.6',
    description: 'Claude Sonnet 5.6 via official API',
    pricing: { currency: 'USD', inputPerMillion: 2, cachedInputPerMillion: 0.1, outputPerMillion: 10 },
  },
  {
    id: 'claude-opus-5.6',
    apiModel: 'claude-opus-5-6',
    supportsImages: true,
    provider: 'anthropic',
    label: 'Claude Opus 5.6',
    description: 'Claude Opus 5.6 via official API',
    pricing: { currency: 'USD', inputPerMillion: 4, cachedInputPerMillion: 0.2, outputPerMillion: 20 },
  },
  {
    id: 'claude-fable-5.2',
    apiModel: 'claude-fable-5-2',
    supportsImages: true,
    provider: 'anthropic',
    label: 'Claude Fable 5.2',
    description: 'Claude Fable 5.2 via official API',
    pricing: { currency: 'USD', inputPerMillion: 8, cachedInputPerMillion: 0.2, outputPerMillion: 40 },
  },
  {
    id: 'google/gemini-helium',
    apiModel: 'google/gemini-helium',
    supportsImages: true,
    provider: 'openrouter',
    label: 'Gemini Helium',
    description: 'Gemini Helium via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 1.5, cachedInputPerMillion: 0.075, outputPerMillion: 7.5 },
  },
  {
    id: 'google/gemini-4-carbon',
    apiModel: 'google/gemini-4-carbon',
    supportsImages: true,
    provider: 'openrouter',
    label: 'Gemini 4 Carbon',
    description: 'Gemini 4 Carbon via OpenRouter',
    pricing: { currency: 'USD', inputPerMillion: 4, cachedInputPerMillion: 0.2, outputPerMillion: 20 },
  },
];

export const FALLBACK_AI_MODEL = FALLBACK_AI_MODELS[0].id;

const getApiBaseUrl = () => {
  const socketUrl = import.meta.env.VITE_SOCKET_URL;

  if (!socketUrl || socketUrl === '/') {
    return '';
  }

  return socketUrl.replace(/\/$/, '');
};

export const resolveSelectedAIModel = (
  storedModel: string,
  defaultModel: string,
  models: AIModelOption[]
) => {
  return storedModel && models.some(model => model.id === storedModel)
    ? storedModel
    : defaultModel;
};

export const isPremiumAIModel = (model: Pick<AIModelOption, 'pricing' | 'isPremium'>) => {
  if (typeof model.isPremium === 'boolean') {
    return model.isPremium;
  }

  // Mirror the server rule while using fallback models before the API responds.
  if (!model.pricing || !Number.isFinite(model.pricing.outputPerMillion)) {
    return true;
  }

  return model.pricing.outputPerMillion > PREMIUM_OUTPUT_PRICE_THRESHOLD;
};

export const fetchAIModels = async (): Promise<AIModelResponse> => {
  const response = await fetch(`${getApiBaseUrl()}/api/ai-models`);

  if (!response.ok) {
    throw new Error(`Failed to load AI models: ${response.status}`);
  }

  const data = await response.json();

  if (!data?.defaultModel || !Array.isArray(data.models) || data.models.length === 0) {
    throw new Error('AI model response is invalid');
  }

  return data;
};

export const getProviderLabel = (provider?: string): string => {
  const labels: Record<string, string> = {
    anthropic: 'Anthropic',
    deepseek: 'DeepSeek',
    openai: 'OpenAI',
    openrouter: 'OpenRouter',
  };
  return labels[provider ?? ''] ?? provider ?? '';
};

const formatRate = (value: number) => {
  if (!Number.isFinite(value)) return '?';
  if (value >= 10) return value.toFixed(0);
  if (value >= 1) return value.toFixed(2).replace(/\.?0+$/, '');
  return value.toFixed(3).replace(/\.?0+$/, '');
};

export const formatModelPrice = (model: AIModelOption) => {
  if (!model.pricing) {
    return 'Price unavailable';
  }

  const cachedPrice = typeof model.pricing.cachedInputPerMillion === 'number'
    ? ` · $${formatRate(model.pricing.cachedInputPerMillion)}/M cached`
    : '';

  return `$${formatRate(model.pricing.inputPerMillion)}/M in${cachedPrice} · $${formatRate(model.pricing.outputPerMillion)}/M out`;
};

export const getAIModelAccessReason = (
  entitlement: { effectiveTier: string; creditBalanceUsd: number; creditUnlimited?: boolean } | null | undefined,
  model: { id: string; apiModel?: string; pricing?: { inputPerMillion: number } },
): string | undefined => {
  if (entitlement === undefined) return 'loading';
  if (entitlement?.creditUnlimited) return;
  if (!entitlement) return 'aiModelCreditsUnavailable';
  if (/(?:gpt-6(?:\.\d+)?-astra|claude-fable)/.test(`${model.id} ${model.apiModel || ''}`)
    && entitlement.effectiveTier !== 'pro' && entitlement.effectiveTier !== 'priority') return 'aiModelMembershipRequired';
  if (entitlement.creditBalanceUsd <= -5) return 'aiModelCreditLimitReached';
  if (entitlement.creditBalanceUsd <= 0
    && !(typeof model.pricing?.inputPerMillion === 'number' && model.pricing.inputPerMillion < 1)) {
    return 'aiModelCheapOnly';
  }
};
