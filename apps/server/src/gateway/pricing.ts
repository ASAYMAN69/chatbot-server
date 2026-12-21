import type { EffectivePricing } from '@chatbot/shared';
import type { AuthenticatedApiKey } from './key-auth.js';

function roundTo(value: number, decimals: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Number(value.toFixed(decimals));
}

export function resolveEffectivePricing(apiKey: AuthenticatedApiKey): EffectivePricing {
  const inputCostPerToken = apiKey.inputCostPerToken;
  const outputCostPerToken = apiKey.outputCostPerToken;

  return {
    inputCostPerToken,
    outputCostPerToken,
    inputCostPer1MTokens: roundTo(inputCostPerToken * 1_000_000, 4),
    outputCostPer1MTokens: roundTo(outputCostPerToken * 1_000_000, 4),
    source: 'key',
  };
}

export interface TokenCostBreakdown {
  inputCostUsd: number;
  outputCostUsd: number;
  totalCostUsd: number;
}

export function calculateTokenCosts(
  inputTokens: number,
  outputTokens: number,
  inputCostPerToken: number,
  outputCostPerToken: number,
): TokenCostBreakdown {
  const safeInputTokens = Math.max(0, Math.trunc(inputTokens));
  const safeOutputTokens = Math.max(0, Math.trunc(outputTokens));
  const inputCostUsd = roundTo(safeInputTokens * inputCostPerToken, 8);
  const outputCostUsd = roundTo(safeOutputTokens * outputCostPerToken, 8);
  const totalCostUsd = roundTo(inputCostUsd + outputCostUsd, 8);

  return {
    inputCostUsd,
    outputCostUsd,
    totalCostUsd,
  };
}
