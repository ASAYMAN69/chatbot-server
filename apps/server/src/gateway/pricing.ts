import type { EffectivePricing, PricingSettings } from '@chatbot/shared';
import { query } from '../db/pool.js';
import type { AuthenticatedApiKey } from './key-auth.js';

const DEFAULT_INPUT_COST_PER_TOKEN = 0.000003;
const DEFAULT_OUTPUT_COST_PER_TOKEN = 0.000015;
const PRICING_CACHE_TTL_MS = 30_000;

let cachedPricing: PricingSettings | null = null;
let cachedExpiresAt = 0;

function roundTo(value: number, decimals: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Number(value.toFixed(decimals));
}

function toIsoString(val: Date | string | null | undefined): string {
  if (!val) return new Date(0).toISOString();
  if (val instanceof Date) return val.toISOString();
  return new Date(val).toISOString();
}

interface PricingSettingsRow {
  default_input_cost_per_token: string | number;
  default_output_cost_per_token: string | number;
  updated_at: Date | string;
}

function mapPricingRow(row: PricingSettingsRow): PricingSettings {
  return {
    defaultInputCostPerToken: Number(row.default_input_cost_per_token),
    defaultOutputCostPerToken: Number(row.default_output_cost_per_token),
    updatedAt: toIsoString(row.updated_at),
  };
}

export function invalidatePricingCache(): void {
  cachedPricing = null;
  cachedExpiresAt = 0;
}

export async function getGlobalPricing(): Promise<PricingSettings> {
  const now = Date.now();
  if (cachedPricing && now < cachedExpiresAt) {
    return cachedPricing;
  }

  const res = await query<PricingSettingsRow>(
    `SELECT default_input_cost_per_token, default_output_cost_per_token, updated_at
     FROM pricing_settings
     WHERE id = 1
     LIMIT 1`,
  );
  const row = res.rows[0];
  const pricing: PricingSettings = row
    ? mapPricingRow(row)
    : {
        defaultInputCostPerToken: DEFAULT_INPUT_COST_PER_TOKEN,
        defaultOutputCostPerToken: DEFAULT_OUTPUT_COST_PER_TOKEN,
        updatedAt: new Date(0).toISOString(),
      };

  cachedPricing = pricing;
  cachedExpiresAt = now + PRICING_CACHE_TTL_MS;
  return pricing;
}

export async function updateGlobalPricing(input: {
  defaultInputCostPerToken: number;
  defaultOutputCostPerToken: number;
}): Promise<PricingSettings> {
  const res = await query<PricingSettingsRow>(
    `INSERT INTO pricing_settings (id, default_input_cost_per_token, default_output_cost_per_token, updated_at)
     VALUES (1, $1, $2, now())
     ON CONFLICT (id) DO UPDATE SET
       default_input_cost_per_token = EXCLUDED.default_input_cost_per_token,
       default_output_cost_per_token = EXCLUDED.default_output_cost_per_token,
       updated_at = now()
     RETURNING default_input_cost_per_token, default_output_cost_per_token, updated_at`,
    [input.defaultInputCostPerToken, input.defaultOutputCostPerToken],
  );

  invalidatePricingCache();

  const row = res.rows[0];
  if (!row) {
    throw new Error('Failed to persist global pricing settings');
  }
  const updated = mapPricingRow(row);
  cachedPricing = updated;
  cachedExpiresAt = Date.now() + PRICING_CACHE_TTL_MS;
  return updated;
}

export async function resolveEffectivePricing(
  apiKey: AuthenticatedApiKey,
): Promise<EffectivePricing> {
  const global = await getGlobalPricing();
  const hasCustomOverride =
    apiKey.inputCostPerToken !== null || apiKey.outputCostPerToken !== null;
  const inputCostPerToken = apiKey.inputCostPerToken ?? global.defaultInputCostPerToken;
  const outputCostPerToken = apiKey.outputCostPerToken ?? global.defaultOutputCostPerToken;

  return {
    inputCostPerToken,
    outputCostPerToken,
    inputCostPer1MTokens: roundTo(inputCostPerToken * 1_000_000, 4),
    outputCostPer1MTokens: roundTo(outputCostPerToken * 1_000_000, 4),
    source: hasCustomOverride ? 'custom' : 'global',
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
