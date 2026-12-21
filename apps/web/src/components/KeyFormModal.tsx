import { useEffect, useState } from 'react';
import { AlertCircle, ChevronDown, ChevronRight, Loader2, X } from 'lucide-react';
import type {
  ApiKeyCreateResponse,
  ApiKeyDetail,
  ApiKeyStatus,
  CreateApiKeyInput,
  UpdateApiKeyInput,
} from '@chatbot/shared';
import { api, ApiError } from '../api/client';
import { cn, formatPer1MTokens } from '../utils/format';
import { useToast } from './Toast';

interface KeyFormModalProps {
  mode: 'create' | 'edit';
  initialKey?: ApiKeyDetail | null;
  onClose: () => void;
  onCreated?: (res: ApiKeyCreateResponse) => void;
  onUpdated?: (key: ApiKeyDetail) => void;
}

function parseList(raw: string): string[] {
  return raw
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseOptionalInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isInteger(num) || num <= 0) return Number.NaN;
  return num;
}

function parseOptionalUnitCost(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0 || num > 1) return Number.NaN;
  return num;
}

function formatPlainUnitCost(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '';
  if (value === 0) return '0';
  return value.toFixed(12).replace(/\.?0+$/, '');
}

const RPM_PRESETS: Array<{ label: string; value: string }> = [
  { label: 'Unlimited', value: '' },
  { label: '30 / min', value: '30' },
  { label: '60 / min', value: '60' },
  { label: '120 / min', value: '120' },
];

const inputCls =
  'w-full rounded-md border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 placeholder-zinc-600 transition-colors focus:border-zinc-600 focus:outline-none';
const labelCls = 'mb-1.5 block text-[11px] font-medium text-zinc-300';

export function KeyFormModal({
  mode,
  initialKey,
  onClose,
  onCreated,
  onUpdated,
}: KeyFormModalProps) {
  const toast = useToast();

  // Essential fields
  const [name, setName] = useState(initialKey?.name ?? '');
  const [customerName, setCustomerName] = useState(initialKey?.customerName ?? '');
  const [rpmLimit, setRpmLimit] = useState(
    mode === 'create' ? '60' : (initialKey?.rpmLimit?.toString() ?? '')
  );
  const [status, setStatus] = useState<ApiKeyStatus>(initialKey?.status ?? 'live');

  // Advanced fields
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [dailyRequestLimit, setDailyRequestLimit] = useState(
    initialKey?.dailyRequestLimit?.toString() ?? ''
  );
  const [dailyTokenLimit, setDailyTokenLimit] = useState(
    initialKey?.dailyTokenLimit?.toString() ?? ''
  );
  const [monthlyTokenLimit, setMonthlyTokenLimit] = useState(
    initialKey?.monthlyTokenLimit?.toString() ?? ''
  );
  const [maxTokensPerRequest, setMaxTokensPerRequest] = useState(
    initialKey?.maxTokensPerRequest?.toString() ?? ''
  );
  const [inputCostPerToken, setInputCostPerToken] = useState(
    formatPlainUnitCost(initialKey?.inputCostPerToken)
  );
  const [outputCostPerToken, setOutputCostPerToken] = useState(
    formatPlainUnitCost(initialKey?.outputCostPerToken)
  );
  const [allowedModelsText, setAllowedModelsText] = useState(
    initialKey?.allowedModels?.join(', ') ?? ''
  );
  const [defaultModel, setDefaultModel] = useState(initialKey?.defaultModel ?? '');
  const [systemPrompt, setSystemPrompt] = useState(initialKey?.systemPrompt ?? '');
  const [enforceSystemPrompt, setEnforceSystemPrompt] = useState(
    initialKey?.enforceSystemPrompt ?? false
  );
  const [notes, setNotes] = useState(initialKey?.notes ?? '');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const configuredAdvancedCount = [
    dailyRequestLimit.trim(),
    dailyTokenLimit.trim(),
    monthlyTokenLimit.trim(),
    maxTokensPerRequest.trim(),
    inputCostPerToken.trim(),
    outputCostPerToken.trim(),
    allowedModelsText.trim(),
    defaultModel.trim(),
    systemPrompt.trim(),
    enforceSystemPrompt ? '1' : '',
    notes.trim(),
    mode === 'create' && status !== 'live' ? status : '',
  ].filter(Boolean).length;

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (!name.trim()) {
      setError('Key name is required.');
      return;
    }

    const parsedRpm = parseOptionalInt(rpmLimit);
    const parsedDailyReq = parseOptionalInt(dailyRequestLimit);
    const parsedDailyTok = parseOptionalInt(dailyTokenLimit);
    const parsedMonthlyTok = parseOptionalInt(monthlyTokenLimit);
    const parsedMaxTok = parseOptionalInt(maxTokensPerRequest);
    const parsedInputCost = parseOptionalUnitCost(inputCostPerToken);
    const parsedOutputCost = parseOptionalUnitCost(outputCostPerToken);

    const invalidLimit = [
      ['RPM Limit', parsedRpm],
      ['Daily Request Limit', parsedDailyReq],
      ['Daily Token Limit', parsedDailyTok],
      ['Monthly Token Limit', parsedMonthlyTok],
      ['Max Tokens per Request', parsedMaxTok],
    ].find(([, val]) => Number.isNaN(val));

    if (invalidLimit) {
      setError(`${invalidLimit[0]} must be a positive whole number or blank for unlimited.`);
      if (invalidLimit[0] !== 'RPM Limit') {
        setAdvancedOpen(true);
      }
      return;
    }

    if (Number.isNaN(parsedInputCost)) {
      setError('Input $/token must be between 0 and 1 or blank for global default.');
      setAdvancedOpen(true);
      return;
    }

    if (Number.isNaN(parsedOutputCost)) {
      setError('Output $/token must be between 0 and 1 or blank for global default.');
      setAdvancedOpen(true);
      return;
    }

    setSubmitting(true);
    try {
      if (mode === 'create') {
        const payload: CreateApiKeyInput = {
          name: name.trim(),
          customerName: customerName.trim(),
          status,
          rpmLimit: parsedRpm,
          dailyRequestLimit: parsedDailyReq,
          dailyTokenLimit: parsedDailyTok,
          monthlyTokenLimit: parsedMonthlyTok,
          maxTokensPerRequest: parsedMaxTok,
          inputCostPerToken: parsedInputCost,
          outputCostPerToken: parsedOutputCost,
          allowedModels: parseList(allowedModelsText),
          allowedOrigins: [],
          defaultModel: defaultModel.trim() || null,
          systemPrompt: systemPrompt.trim() ? systemPrompt : null,
          enforceSystemPrompt,
          notes: notes.trim(),
        };
        const res = await api.createKey(payload);
        toast.success(`Created API key "${res.key.name}"`);
        onCreated?.(res);
      } else if (initialKey) {
        const payload: UpdateApiKeyInput = {
          name: name.trim(),
          customerName: customerName.trim(),
          status,
          rpmLimit: parsedRpm,
          dailyRequestLimit: parsedDailyReq,
          dailyTokenLimit: parsedDailyTok,
          monthlyTokenLimit: parsedMonthlyTok,
          maxTokensPerRequest: parsedMaxTok,
          inputCostPerToken: parsedInputCost,
          outputCostPerToken: parsedOutputCost,
          allowedModels: parseList(allowedModelsText),
          allowedOrigins: initialKey.allowedOrigins ?? [],
          defaultModel: defaultModel.trim() || null,
          systemPrompt: systemPrompt.trim() ? systemPrompt : null,
          enforceSystemPrompt,
          notes: notes.trim(),
        };
        const res = await api.updateKey(initialKey.id, payload);
        toast.success(`Updated API key "${res.key.name}"`);
        onUpdated?.(res.key);
      }
      onClose();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Failed to save API key';
      setError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        className="animate-fade-in fixed inset-0 bg-black/70 backdrop-blur-[2px]"
        onClick={onClose}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={mode === 'create' ? 'Create API Key' : 'Edit API Key'}
        className={cn(
          'animate-scale-in relative z-10 flex max-h-[90vh] w-full flex-col overflow-hidden rounded-xl border border-zinc-800 bg-[#111114] shadow-2xl transition-[max-width] duration-200',
          advancedOpen ? 'max-w-2xl' : 'max-w-lg'
        )}
      >
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-4">
          <h2 className="text-sm font-semibold text-zinc-100">
            {mode === 'create' ? 'Create API Key' : `Edit API Key — ${initialKey?.name}`}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-md p-1.5 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
            {error && (
              <div className="flex items-start gap-2 rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                <span>{error}</span>
              </div>
            )}

            {/* Essentials */}
            <section className="space-y-3.5">
              <div>
                <label htmlFor="key-name" className={labelCls}>
                  Key Name <span className="text-rose-400">*</span>
                </label>
                <input
                  id="key-name"
                  type="text"
                  required
                  autoFocus
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Acme Support Bot"
                  className={inputCls}
                />
              </div>

              <div
                className={cn(
                  'grid grid-cols-1 gap-3',
                  mode === 'edit' ? 'sm:grid-cols-2' : 'sm:grid-cols-1'
                )}
              >
                <div>
                  <label htmlFor="customer-name" className={labelCls}>
                    Customer / Client{' '}
                    <span className="font-normal text-zinc-500">(optional)</span>
                  </label>
                  <input
                    id="customer-name"
                    type="text"
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    placeholder="Acme Corp"
                    className={inputCls}
                  />
                </div>

                {mode === 'edit' && (
                  <div>
                    <label htmlFor="key-status" className={labelCls}>
                      Status
                    </label>
                    <select
                      id="key-status"
                      value={status}
                      onChange={(e) => setStatus(e.target.value as ApiKeyStatus)}
                      className={inputCls}
                    >
                      <option value="live">Live</option>
                      <option value="paused">Paused</option>
                      <option value="revoked">Revoked</option>
                    </select>
                  </div>
                )}
              </div>

              <div>
                <label htmlFor="rpm-limit" className={labelCls}>
                  Rate Limit (requests / min)
                </label>
                <div className="flex flex-wrap items-center gap-1.5">
                  {RPM_PRESETS.map((preset) => {
                    const active = rpmLimit.trim() === preset.value;
                    return (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => setRpmLimit(preset.value)}
                        className={cn(
                          'rounded-md border px-2.5 py-1.5 text-[11px] font-medium transition-colors',
                          active
                            ? 'border-zinc-500 bg-zinc-800 text-zinc-100'
                            : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                        )}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                  <input
                    id="rpm-limit"
                    type="number"
                    min="1"
                    step="1"
                    value={rpmLimit}
                    onChange={(e) => setRpmLimit(e.target.value)}
                    placeholder="Custom"
                    aria-label="Custom RPM limit"
                    className="font-mono-num w-24 rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-[11px] text-zinc-100 placeholder-zinc-600 focus:border-zinc-600 focus:outline-none"
                  />
                </div>
              </div>
            </section>

            {/* Collapsible Advanced Settings */}
            <div className="rounded-lg border border-zinc-800/90 bg-zinc-950/40">
              <button
                type="button"
                onClick={() => setAdvancedOpen((open) => !open)}
                aria-expanded={advancedOpen}
                className="flex w-full items-center justify-between px-3.5 py-2.5 text-left transition-colors hover:bg-zinc-900/50"
              >
                <span className="flex items-center gap-2 text-xs font-medium text-zinc-300">
                  {advancedOpen ? (
                    <ChevronDown className="h-3.5 w-3.5 text-zinc-500" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 text-zinc-500" />
                  )}
                  Advanced settings
                </span>
                <span className="text-[10px] text-zinc-500">
                  {configuredAdvancedCount > 0 ? (
                    <span className="rounded-full border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-zinc-300">
                      {configuredAdvancedCount} configured
                    </span>
                  ) : (
                    'Optional'
                  )}
                </span>
              </button>

              {advancedOpen && (
                <div className="space-y-4 border-t border-zinc-800/80 px-3.5 py-4">
                  {/* Quotas & Token Caps */}
                  <section className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <h3 className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                        Quotas & Token Caps
                      </h3>
                      <span className="text-[10px] text-zinc-500">Blank = unlimited</span>
                    </div>
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                      <div>
                        <label htmlFor="daily-req-limit" className={labelCls}>
                          Daily Requests
                        </label>
                        <input
                          id="daily-req-limit"
                          type="number"
                          min="1"
                          step="1"
                          value={dailyRequestLimit}
                          onChange={(e) => setDailyRequestLimit(e.target.value)}
                          placeholder="5000"
                          className={`${inputCls} font-mono-num`}
                        />
                      </div>
                      <div>
                        <label htmlFor="daily-tok-limit" className={labelCls}>
                          Daily Tokens
                        </label>
                        <input
                          id="daily-tok-limit"
                          type="number"
                          min="1"
                          step="1"
                          value={dailyTokenLimit}
                          onChange={(e) => setDailyTokenLimit(e.target.value)}
                          placeholder="1000000"
                          className={`${inputCls} font-mono-num`}
                        />
                      </div>
                      <div>
                        <label htmlFor="monthly-tok-limit" className={labelCls}>
                          Monthly Tokens
                        </label>
                        <input
                          id="monthly-tok-limit"
                          type="number"
                          min="1"
                          step="1"
                          value={monthlyTokenLimit}
                          onChange={(e) => setMonthlyTokenLimit(e.target.value)}
                          placeholder="20000000"
                          className={`${inputCls} font-mono-num`}
                        />
                      </div>
                      <div>
                        <label htmlFor="max-tok-req" className={labelCls}>
                          Max Tok / Req
                        </label>
                        <input
                          id="max-tok-req"
                          type="number"
                          min="1"
                          step="1"
                          value={maxTokensPerRequest}
                          onChange={(e) => setMaxTokensPerRequest(e.target.value)}
                          placeholder="4096"
                          className={`${inputCls} font-mono-num`}
                        />
                      </div>
                    </div>
                  </section>

                  {/* Custom Token Pricing */}
                  <section className="space-y-2.5 border-t border-zinc-800/70 pt-3.5">
                    <div className="flex items-center justify-between">
                      <h3 className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                        Custom Token Pricing
                      </h3>
                      <span className="text-[10px] text-zinc-500">Blank = global default</span>
                    </div>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label htmlFor="input-cost-per-token" className={labelCls}>
                          Input $/token
                        </label>
                        <input
                          id="input-cost-per-token"
                          type="text"
                          inputMode="decimal"
                          value={inputCostPerToken}
                          onChange={(e) => setInputCostPerToken(e.target.value)}
                          placeholder="0.000003"
                          className={`${inputCls} font-mono-num`}
                        />
                        {(() => {
                          const parsed = parseOptionalUnitCost(inputCostPerToken);
                          if (parsed === null || Number.isNaN(parsed)) return null;
                          return (
                            <p className="font-mono-num mt-1 text-[10px] text-zinc-500">
                              = {formatPer1MTokens(parsed)}
                            </p>
                          );
                        })()}
                      </div>
                      <div>
                        <label htmlFor="output-cost-per-token" className={labelCls}>
                          Output $/token
                        </label>
                        <input
                          id="output-cost-per-token"
                          type="text"
                          inputMode="decimal"
                          value={outputCostPerToken}
                          onChange={(e) => setOutputCostPerToken(e.target.value)}
                          placeholder="0.000015"
                          className={`${inputCls} font-mono-num`}
                        />
                        {(() => {
                          const parsed = parseOptionalUnitCost(outputCostPerToken);
                          if (parsed === null || Number.isNaN(parsed)) return null;
                          return (
                            <p className="font-mono-num mt-1 text-[10px] text-zinc-500">
                              = {formatPer1MTokens(parsed)}
                            </p>
                          );
                        })()}
                      </div>
                    </div>
                  </section>

                  {/* Models */}
                  <section className="space-y-2.5 border-t border-zinc-800/70 pt-3.5">
                    <h3 className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                      Models
                    </h3>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label htmlFor="default-model" className={labelCls}>
                          Default Model
                        </label>
                        <input
                          id="default-model"
                          type="text"
                          value={defaultModel}
                          onChange={(e) => setDefaultModel(e.target.value)}
                          placeholder="claude-sonnet-4-5"
                          className={`${inputCls} font-mono`}
                        />
                      </div>
                      <div>
                        <label htmlFor="allowed-models" className={labelCls}>
                          Allowed Models
                        </label>
                        <textarea
                          id="allowed-models"
                          rows={2}
                          value={allowedModelsText}
                          onChange={(e) => setAllowedModelsText(e.target.value)}
                          placeholder="Comma or newline separated (blank = all)"
                          className={`${inputCls} font-mono resize-none`}
                        />
                      </div>
                    </div>
                  </section>

                  {/* System Prompt Policy */}
                  <section className="space-y-2.5 border-t border-zinc-800/70 pt-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                        System Prompt Policy
                      </h3>
                      <label className="inline-flex cursor-pointer items-center gap-2 text-[11px] text-zinc-300">
                        <input
                          type="checkbox"
                          checked={enforceSystemPrompt}
                          onChange={(e) => setEnforceSystemPrompt(e.target.checked)}
                          className="h-3.5 w-3.5 rounded border-zinc-700 bg-zinc-950 accent-zinc-100"
                        />
                        <span>Enforce prompt</span>
                      </label>
                    </div>
                    <textarea
                      id="system-prompt"
                      rows={3}
                      value={systemPrompt}
                      onChange={(e) => setSystemPrompt(e.target.value)}
                      placeholder="Optional server-side system prompt applied to requests using this key..."
                      className={`${inputCls} font-mono resize-y`}
                    />
                  </section>

                  {/* Initial status (create mode) & Notes */}
                  <section className="grid grid-cols-1 gap-3 border-t border-zinc-800/70 pt-3.5 sm:grid-cols-3">
                    {mode === 'create' && (
                      <div className="sm:col-span-1">
                        <label htmlFor="key-status-create" className={labelCls}>
                          Initial Status
                        </label>
                        <select
                          id="key-status-create"
                          value={status}
                          onChange={(e) => setStatus(e.target.value as ApiKeyStatus)}
                          className={inputCls}
                        >
                          <option value="live">Live (default)</option>
                          <option value="paused">Paused</option>
                          <option value="revoked">Revoked</option>
                        </select>
                      </div>
                    )}
                    <div className={mode === 'create' ? 'sm:col-span-2' : 'sm:col-span-3'}>
                      <label htmlFor="key-notes" className={labelCls}>
                        Internal Notes
                      </label>
                      <textarea
                        id="key-notes"
                        rows={2}
                        value={notes}
                        onChange={(e) => setNotes(e.target.value)}
                        placeholder="Notes..."
                        className={`${inputCls} resize-y`}
                      />
                    </div>
                  </section>
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-zinc-800 bg-zinc-950/60 px-5 py-3">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="rounded-md border border-zinc-800 bg-zinc-900 px-3.5 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 rounded-md bg-zinc-100 px-4 py-1.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-white disabled:opacity-60"
            >
              {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {mode === 'create' ? 'Create Key' : 'Save Changes'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
