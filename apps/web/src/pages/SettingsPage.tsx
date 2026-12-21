import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Check, Loader2, RefreshCw } from 'lucide-react';
import type { AdminSettingsResponse } from '@chatbot/shared';
import { api, ApiError } from '../api/client';
import { cn, formatDateTime, formatRelativeTime } from '../utils/format';
import { useToast } from '../components/Toast';

interface PricingPreset {
  label: string;
  inputPer1M: number;
  outputPer1M: number;
}

const PRICING_PRESETS: PricingPreset[] = [
  { label: 'Free ($0)', inputPer1M: 0, outputPer1M: 0 },
  { label: 'Haiku ($0.25 / $1.25)', inputPer1M: 0.25, outputPer1M: 1.25 },
  { label: 'Sonnet ($3 / $15)', inputPer1M: 3, outputPer1M: 15 },
];

function formatPlainDecimal(value: number, maxDecimals = 12): string {
  if (!Number.isFinite(value)) return '';
  if (value === 0) return '0';
  const fixed = value.toFixed(maxDecimals);
  return fixed.replace(/\.?0+$/, '');
}

function parseUnitCost(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0 || num > 1) return Number.NaN;
  return num;
}

function parsePer1MCost(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0 || num > 1_000_000) return Number.NaN;
  return num;
}

const inputCls =
  'font-mono-num w-full rounded-md border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 placeholder-zinc-600 transition-colors focus:border-zinc-600 focus:outline-none';
const labelCls = 'mb-1.5 block text-[11px] font-medium text-zinc-300';

export function SettingsPage() {
  const toast = useToast();
  const [settings, setSettings] = useState<AdminSettingsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [inputPer1M, setInputPer1M] = useState('0');
  const [inputPerToken, setInputPerToken] = useState('0');
  const [outputPer1M, setOutputPer1M] = useState('0');
  const [outputPerToken, setOutputPerToken] = useState('0');

  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const applyPricingToFields = useCallback((inPerTok: number, outPerTok: number) => {
    setInputPerToken(formatPlainDecimal(inPerTok));
    setInputPer1M(formatPlainDecimal(inPerTok * 1_000_000, 6));
    setOutputPerToken(formatPlainDecimal(outPerTok));
    setOutputPer1M(formatPlainDecimal(outPerTok * 1_000_000, 6));
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.getSettings();
      setSettings(data);
      applyPricingToFields(
        data.pricing.defaultInputCostPerToken,
        data.pricing.defaultOutputCostPerToken
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load settings');
    } finally {
      setLoading(false);
    }
  }, [applyPricingToFields]);

  useEffect(() => {
    void load();
  }, [load]);

  function handleInputPer1MChange(val: string) {
    setInputPer1M(val);
    setFormError(null);
    const parsed = parsePer1MCost(val);
    if (parsed !== null && !Number.isNaN(parsed)) {
      setInputPerToken(formatPlainDecimal(parsed / 1_000_000));
    }
  }

  function handleInputPerTokenChange(val: string) {
    setInputPerToken(val);
    setFormError(null);
    const parsed = parseUnitCost(val);
    if (parsed !== null && !Number.isNaN(parsed)) {
      setInputPer1M(formatPlainDecimal(parsed * 1_000_000, 6));
    }
  }

  function handleOutputPer1MChange(val: string) {
    setOutputPer1M(val);
    setFormError(null);
    const parsed = parsePer1MCost(val);
    if (parsed !== null && !Number.isNaN(parsed)) {
      setOutputPerToken(formatPlainDecimal(parsed / 1_000_000));
    }
  }

  function handleOutputPerTokenChange(val: string) {
    setOutputPerToken(val);
    setFormError(null);
    const parsed = parseUnitCost(val);
    if (parsed !== null && !Number.isNaN(parsed)) {
      setOutputPer1M(formatPlainDecimal(parsed * 1_000_000, 6));
    }
  }

  function applyPreset(preset: PricingPreset) {
    setFormError(null);
    setInputPer1M(formatPlainDecimal(preset.inputPer1M, 6));
    setInputPerToken(formatPlainDecimal(preset.inputPer1M / 1_000_000));
    setOutputPer1M(formatPlainDecimal(preset.outputPer1M, 6));
    setOutputPerToken(formatPlainDecimal(preset.outputPer1M / 1_000_000));
  }

  async function handleSavePricing(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);

    const inTok = parseUnitCost(inputPerToken);
    const outTok = parseUnitCost(outputPerToken);

    if (inTok === null || Number.isNaN(inTok)) {
      setFormError('Input price must be between $0 and $1 per token.');
      return;
    }
    if (outTok === null || Number.isNaN(outTok)) {
      setFormError('Output price must be between $0 and $1 per token.');
      return;
    }

    setSaving(true);
    try {
      const res = await api.updatePricing({
        defaultInputCostPerToken: inTok,
        defaultOutputCostPerToken: outTok,
      });
      setSettings((prev) => (prev ? { ...prev, pricing: res.pricing } : prev));
      applyPricingToFields(
        res.pricing.defaultInputCostPerToken,
        res.pricing.defaultOutputCostPerToken
      );
      toast.success('Default token pricing updated');
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Failed to update pricing';
      setFormError(msg);
      toast.error(msg);
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <div className="mx-auto max-w-[1040px] space-y-5 p-4 sm:p-6">
        <div className="console-panel h-60 animate-pulse rounded-xl" />
        <div className="console-panel h-56 animate-pulse rounded-xl" />
      </div>
    );
  }

  if (error || !settings) {
    return (
      <div className="mx-auto max-w-[1040px] p-4 sm:p-6">
        <div className="flex items-start justify-between gap-3 rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-200">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            <div>
              <p className="font-medium">Unable to load settings</p>
              <p className="mt-1 text-rose-300/80">{error ?? 'Unexpected empty response'}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 rounded-md border border-rose-500/40 bg-rose-500/20 px-3 py-1.5 text-xs font-medium text-rose-100 hover:bg-rose-500/30"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Retry
          </button>
        </div>
      </div>
    );
  }

  const { system, pricing } = settings;
  const parsedInTok = parseUnitCost(inputPerToken);
  const parsedOutTok = parseUnitCost(outputPerToken);

  return (
    <div className="mx-auto max-w-[1040px] space-y-5 p-4 sm:p-6">
      {/* Token Pricing Panel */}
      <form onSubmit={handleSavePricing} className="console-panel overflow-hidden rounded-xl">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800/90 px-5 py-3.5">
          <h2 className="text-xs font-semibold text-zinc-100">Token Pricing</h2>
          <span className="font-mono-num text-[11px] text-zinc-500">
            Updated {formatRelativeTime(pricing.updatedAt)}
          </span>
        </div>

        <div className="space-y-4 p-5">
          {formError && (
            <div className="flex items-start gap-2 rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
              <span>{formError}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-1.5">
            {PRICING_PRESETS.map((preset) => {
              const isMatch =
                parsedInTok !== null &&
                !Number.isNaN(parsedInTok) &&
                parsedOutTok !== null &&
                !Number.isNaN(parsedOutTok) &&
                Math.abs(parsedInTok * 1_000_000 - preset.inputPer1M) < 1e-6 &&
                Math.abs(parsedOutTok * 1_000_000 - preset.outputPer1M) < 1e-6;
              return (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => applyPreset(preset)}
                  className={cn(
                    'rounded-md border px-2.5 py-1.5 text-[11px] font-medium transition-colors',
                    isMatch
                      ? 'border-zinc-500 bg-zinc-800 text-zinc-100'
                      : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                  )}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-2.5 rounded-lg border border-zinc-800/80 bg-zinc-950/40 p-3.5">
              <div>
                <label htmlFor="pricing-input-1m" className={labelCls}>
                  Input (USD / 1M tokens)
                </label>
                <div className="relative">
                  <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-xs text-zinc-500">
                    $
                  </span>
                  <input
                    id="pricing-input-1m"
                    type="text"
                    inputMode="decimal"
                    value={inputPer1M}
                    onChange={(e) => handleInputPer1MChange(e.target.value)}
                    placeholder="0"
                    className={`${inputCls} pl-6`}
                  />
                </div>
              </div>
              <div>
                <label htmlFor="pricing-input-tok" className="mb-1 block text-[10px] text-zinc-500">
                  USD / token
                </label>
                <input
                  id="pricing-input-tok"
                  type="text"
                  inputMode="decimal"
                  value={inputPerToken}
                  onChange={(e) => handleInputPerTokenChange(e.target.value)}
                  placeholder="0"
                  className="font-mono-num w-full rounded-md border border-zinc-800/90 bg-zinc-950 px-2.5 py-1.5 text-[11px] text-zinc-300 placeholder-zinc-600 focus:border-zinc-600 focus:outline-none"
                />
              </div>
            </div>

            <div className="space-y-2.5 rounded-lg border border-zinc-800/80 bg-zinc-950/40 p-3.5">
              <div>
                <label htmlFor="pricing-output-1m" className={labelCls}>
                  Output (USD / 1M tokens)
                </label>
                <div className="relative">
                  <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-xs text-zinc-500">
                    $
                  </span>
                  <input
                    id="pricing-output-1m"
                    type="text"
                    inputMode="decimal"
                    value={outputPer1M}
                    onChange={(e) => handleOutputPer1MChange(e.target.value)}
                    placeholder="0"
                    className={`${inputCls} pl-6`}
                  />
                </div>
              </div>
              <div>
                <label
                  htmlFor="pricing-output-tok"
                  className="mb-1 block text-[10px] text-zinc-500"
                >
                  USD / token
                </label>
                <input
                  id="pricing-output-tok"
                  type="text"
                  inputMode="decimal"
                  value={outputPerToken}
                  onChange={(e) => handleOutputPerTokenChange(e.target.value)}
                  placeholder="0"
                  className="font-mono-num w-full rounded-md border border-zinc-800/90 bg-zinc-950 px-2.5 py-1.5 text-[11px] text-zinc-300 placeholder-zinc-600 focus:border-zinc-600 focus:outline-none"
                />
              </div>
            </div>
          </div>

          <div className="flex justify-end border-t border-zinc-800/70 pt-3.5">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-md bg-zinc-100 px-4 py-1.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-white disabled:opacity-60"
            >
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Check className="h-3.5 w-3.5" />
              )}
              Save Pricing
            </button>
          </div>
        </div>
      </form>

      {/* System Panel */}
      <div className="console-panel overflow-hidden rounded-xl">
        <div className="flex items-center justify-between border-b border-zinc-800/90 px-5 py-3.5">
          <h2 className="text-xs font-semibold text-zinc-100">System</h2>
        </div>

        <div className="grid grid-cols-1 gap-4 border-b border-zinc-800/70 px-5 py-4 sm:grid-cols-3">
          <div>
            <div className="text-[11px] text-zinc-500">App Version</div>
            <div className="font-mono-num mt-1 text-xs font-medium text-zinc-100">
              v{system.appVersion}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-zinc-500">DB Schema</div>
            <div className="font-mono-num mt-1 text-xs font-medium text-zinc-100">
              v{system.schemaVersion} / v{system.requiredSchemaVersion}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-zinc-500">Encryption</div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs font-medium text-zinc-100">
              <span className="font-mono">
                {system.encryptionKeyId} · {system.encryptionKeyFingerprintPrefix}…
              </span>
              <span
                className={cn(
                  'inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium',
                  system.encryptionVerified
                    ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-400'
                    : 'border-amber-500/25 bg-amber-500/10 text-amber-400'
                )}
              >
                <span
                  className={cn(
                    'h-1.5 w-1.5 rounded-full',
                    system.encryptionVerified ? 'bg-emerald-400' : 'bg-amber-400'
                  )}
                />
                {system.encryptionVerified ? 'Verified' : 'Unverified'}
              </span>
            </div>
          </div>
        </div>

        {system.migrations.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-zinc-800/80 bg-zinc-950/60 text-[10px] uppercase tracking-wider text-zinc-500">
                <tr>
                  <th className="px-5 py-2.5 font-medium">Migration</th>
                  <th className="px-3 py-2.5 font-medium">Schema</th>
                  <th className="px-3 py-2.5 font-medium">App</th>
                  <th className="px-5 py-2.5 text-right font-medium">Applied</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/60">
                {system.migrations.map((m) => (
                  <tr key={m.name} className="hover:bg-zinc-900/40">
                    <td className="font-mono px-5 py-2.5 text-zinc-200">{m.name}</td>
                    <td className="font-mono-num px-3 py-2.5 text-zinc-400">
                      {m.schemaVersion !== null ? `v${m.schemaVersion}` : '—'}
                    </td>
                    <td className="font-mono-num px-3 py-2.5 text-zinc-400">
                      {m.appVersion ? `v${m.appVersion}` : '—'}
                    </td>
                    <td className="font-mono-num px-5 py-2.5 text-right whitespace-nowrap text-[11px] text-zinc-400">
                      {formatDateTime(m.appliedAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
