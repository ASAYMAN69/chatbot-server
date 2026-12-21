import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Clock,
  DollarSign,
  KeyRound,
  MessageSquare,
  RefreshCw,
  Users,
  Zap,
} from 'lucide-react';
import type { DailySeriesPoint, OverviewStats } from '@chatbot/shared';
import { api, ApiError } from '../api/client';
import {
  cn,
  formatCompact,
  formatLatency,
  formatNumber,
  formatPercent,
  formatRelativeTime,
  formatShortDate,
  formatUsd,
} from '../utils/format';
import { HttpStatusPill, KeyStatusBadge } from '../components/StatusBadge';

interface OverviewPageProps {
  onOpenLog: (logId: string) => void;
  onNavigateLogs: (apiKeyId?: string) => void;
  onNavigateKeys: () => void;
  onNavigateConversations: () => void;
  onNavigateUsers: () => void;
}

type ChartMetric = 'requests' | 'tokens' | 'spend';

function SevenDayChart({ data }: { data: DailySeriesPoint[] }) {
  const [metric, setMetric] = useState<ChartMetric>('requests');
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const values = data.map((d) =>
    metric === 'requests' ? d.requests : metric === 'tokens' ? d.tokens : d.costUsd
  );
  const rawMax = Math.max(...values, 0);
  const maxVal =
    metric === 'spend'
      ? rawMax === 0
        ? 1
        : rawMax * 1.15
      : rawMax === 0
        ? 10
        : Math.ceil(rawMax * 1.15);

  const width = 680;
  const height = 210;
  const padTop = 18;
  const padBottom = 30;
  const padLeft = metric === 'spend' ? 62 : 52;
  const padRight = 16;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const gridTicks = [0, 0.25, 0.5, 0.75, 1];
  const slotW = data.length > 0 ? plotW / data.length : plotW;
  const barW = Math.min(44, Math.max(18, slotW * 0.52));

  const hovered = hoveredIdx !== null ? data[hoveredIdx] : null;

  return (
    <div className="console-panel rounded-xl p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xs font-semibold text-zinc-100">7-Day Traffic</h2>
        <div className="inline-flex rounded-md border border-zinc-800 bg-zinc-950 p-0.5">
          {(['requests', 'tokens', 'spend'] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setMetric(m)}
              className={cn(
                'rounded px-2.5 py-1 text-[11px] font-medium capitalize transition-colors',
                metric === m
                  ? 'bg-zinc-800 text-zinc-100'
                  : 'text-zinc-500 hover:text-zinc-300'
              )}
            >
              {m}
            </button>
          ))}
        </div>
      </div>

      <div className="relative">
        {hovered && hoveredIdx !== null && (
          <div
            className="pointer-events-none absolute top-0 z-10 min-w-[148px] -translate-x-1/2 rounded-md border border-zinc-700 bg-zinc-950/95 px-2.5 py-2 text-[11px] shadow-xl backdrop-blur-sm"
            style={{
              left: `${Math.min(82, Math.max(18, ((padLeft + hoveredIdx * slotW + slotW / 2) / width) * 100))}%`,
            }}
          >
            <div className="font-mono mb-1 text-[10px] text-zinc-400">
              {formatShortDate(hovered.date)} ({hovered.date})
            </div>
            <div className="flex items-center justify-between gap-4">
              <span className="text-zinc-400">Requests</span>
              <span className="font-mono-num text-zinc-100">{formatNumber(hovered.requests)}</span>
            </div>
            <div className="flex items-center justify-between gap-4">
              <span className="text-zinc-400">Tokens</span>
              <span className="font-mono-num text-zinc-100">{formatNumber(hovered.tokens)}</span>
            </div>
            <div className="flex items-center justify-between gap-4">
              <span className="text-zinc-400">Spend</span>
              <span className="font-mono-num text-zinc-100">{formatUsd(hovered.costUsd)}</span>
            </div>
            <div className="flex items-center justify-between gap-4">
              <span className="text-zinc-400">Errors</span>
              <span
                className={cn(
                  'font-mono-num',
                  hovered.errors > 0 ? 'text-rose-400' : 'text-zinc-400'
                )}
              >
                {formatNumber(hovered.errors)}
              </span>
            </div>
          </div>
        )}

        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="h-52 w-full overflow-visible"
          role="img"
          aria-label={`7-day ${metric} bar chart`}
          onMouseLeave={() => setHoveredIdx(null)}
        >
          {gridTicks.map((t) => {
            const y = padTop + plotH * (1 - t);
            const labelVal = maxVal * t;
            return (
              <g key={t}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={width - padRight}
                  y2={y}
                  stroke={t === 0 ? '#3f3f46' : '#27272a'}
                  strokeDasharray={t === 0 ? undefined : '2 3'}
                  strokeWidth={1}
                />
                <text
                  x={padLeft - 8}
                  y={y + 3.5}
                  textAnchor="end"
                  className="fill-zinc-500 font-mono text-[10px]"
                >
                  {metric === 'spend' ? formatUsd(labelVal) : formatCompact(Math.round(labelVal))}
                </text>
              </g>
            );
          })}

          {data.map((point, idx) => {
            const val =
              metric === 'requests'
                ? point.requests
                : metric === 'tokens'
                  ? point.tokens
                  : point.costUsd;
            const barH = Math.max(val > 0 ? 3 : 0, (val / maxVal) * plotH);
            const errH =
              metric === 'requests' && point.errors > 0
                ? Math.min(barH, Math.max(2, (point.errors / maxVal) * plotH))
                : 0;
            const cx = padLeft + idx * slotW + slotW / 2;
            const x = cx - barW / 2;
            const y = padTop + plotH - barH;
            const isHovered = hoveredIdx === idx;

            return (
              <g
                key={point.date}
                className="cursor-pointer"
                onMouseEnter={() => setHoveredIdx(idx)}
              >
                <rect
                  x={padLeft + idx * slotW}
                  y={padTop}
                  width={slotW}
                  height={plotH + padBottom}
                  fill="transparent"
                />
                {isHovered && (
                  <rect
                    x={padLeft + idx * slotW + 2}
                    y={padTop}
                    width={slotW - 4}
                    height={plotH}
                    rx={4}
                    fill="rgba(255,255,255,0.03)"
                  />
                )}
                {barH > 0 ? (
                  <>
                    <rect
                      x={x}
                      y={y}
                      width={barW}
                      height={barH}
                      rx={3}
                      className={cn(
                        'transition-all duration-150',
                        metric === 'requests'
                          ? isHovered
                            ? 'fill-emerald-400'
                            : 'fill-emerald-500/75'
                          : metric === 'spend'
                            ? isHovered
                              ? 'fill-amber-300'
                              : 'fill-amber-400/80'
                            : isHovered
                              ? 'fill-zinc-200'
                              : 'fill-zinc-400/80'
                      )}
                    />
                    {errH > 0 && (
                      <rect
                        x={x}
                        y={padTop + plotH - errH}
                        width={barW}
                        height={errH}
                        rx={2}
                        className="fill-rose-500/90"
                      />
                    )}
                  </>
                ) : (
                  <rect
                    x={x}
                    y={padTop + plotH - 2}
                    width={barW}
                    height={2}
                    rx={1}
                    className="fill-zinc-800"
                  />
                )}
                <text
                  x={cx}
                  y={height - 10}
                  textAnchor="middle"
                  className={cn(
                    'font-mono text-[10px] transition-colors',
                    isHovered ? 'fill-zinc-200' : 'fill-zinc-500'
                  )}
                >
                  {formatShortDate(point.date)}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}

export function OverviewPage({
  onOpenLog,
  onNavigateLogs,
  onNavigateKeys,
  onNavigateConversations,
  onNavigateUsers,
}: OverviewPageProps) {
  const [stats, setStats] = useState<OverviewStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const data = await api.overview();
      setStats(data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load overview metrics');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load(false);
  }, [load]);

  if (loading) {
    return (
      <div className="mx-auto max-w-[1440px] space-y-5 p-4 sm:p-6">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
          {Array.from({ length: 7 }).map((_, i) => (
            <div key={i} className="console-panel h-24 animate-pulse rounded-xl" />
          ))}
        </div>
        <div className="console-panel h-72 animate-pulse rounded-xl" />
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-5">
          <div className="console-panel h-64 animate-pulse rounded-xl xl:col-span-2" />
          <div className="console-panel h-64 animate-pulse rounded-xl xl:col-span-3" />
        </div>
      </div>
    );
  }

  if (error || !stats) {
    return (
      <div className="mx-auto max-w-[1440px] p-4 sm:p-6">
        <div className="flex items-start justify-between gap-3 rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-200">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            <div>
              <p className="font-medium">Unable to load overview</p>
              <p className="mt-1 text-rose-300/80">{error ?? 'Unexpected empty response'}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void load(false)}
            className="rounded-md border border-rose-500/40 bg-rose-500/20 px-3 py-1.5 text-xs font-medium text-rose-100 hover:bg-rose-500/30"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  const { kpis } = stats;

  return (
    <div className="mx-auto max-w-[1440px] space-y-5 p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-4 text-[11px] text-zinc-400">
          <button
            type="button"
            onClick={onNavigateConversations}
            className="inline-flex items-center gap-1.5 transition-colors hover:text-zinc-200"
          >
            <MessageSquare className="h-3.5 w-3.5 text-zinc-500" />
            <span className="font-mono-num text-zinc-200">
              {formatNumber(kpis.totalConversations)}
            </span>
            <span>conversations</span>
          </button>
          <button
            type="button"
            onClick={onNavigateUsers}
            className="inline-flex items-center gap-1.5 transition-colors hover:text-zinc-200"
          >
            <Users className="h-3.5 w-3.5 text-zinc-500" />
            <span className="font-mono-num text-zinc-200">
              {formatNumber(kpis.totalEndUsers)}
            </span>
            <span>end users</span>
          </button>
        </div>
        <button
          type="button"
          onClick={() => void load(true)}
          disabled={refreshing}
          className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-[11px] font-medium text-zinc-300 transition-colors hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-50"
        >
          <RefreshCw className={cn('h-3 w-3', refreshing && 'animate-spin')} />
          Refresh
        </button>
      </div>

      {/* KPI Grid */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
        <div className="console-panel rounded-xl p-4">
          <div className="text-[11px] text-zinc-400">Total Requests</div>
          <div className="font-mono-num mt-2 text-2xl font-semibold tracking-tight text-zinc-100">
            {formatCompact(kpis.totalRequests)}
          </div>
        </div>

        <div className="console-panel rounded-xl p-4">
          <div className="flex items-center justify-between text-[11px] text-zinc-400">
            <span>24h Requests</span>
            <Zap className="h-3 w-3 text-emerald-400" />
          </div>
          <div className="font-mono-num mt-2 text-2xl font-semibold tracking-tight text-zinc-100">
            {formatCompact(kpis.requests24h)}
          </div>
        </div>

        <div className="console-panel rounded-xl p-4">
          <div className="text-[11px] text-zinc-400">Total Tokens</div>
          <div className="font-mono-num mt-2 text-2xl font-semibold tracking-tight text-zinc-100">
            {formatCompact(kpis.totalTokens)}
          </div>
          <div className="font-mono-num mt-1 truncate text-[10px] text-zinc-500">
            {formatCompact(kpis.totalInputTokens)} in · {formatCompact(kpis.totalOutputTokens)} out
          </div>
        </div>

        <div className="console-panel rounded-xl p-4">
          <div className="flex items-center justify-between text-[11px] text-zinc-400">
            <span>Total Spend</span>
            <DollarSign className="h-3 w-3 text-amber-400" />
          </div>
          <div className="font-mono-num mt-2 text-2xl font-semibold tracking-tight text-zinc-100">
            {formatUsd(kpis.totalCostUsd)}
          </div>
          <div className="font-mono-num mt-1 truncate text-[10px] text-zinc-500">
            {formatUsd(kpis.cost24hUsd)} 24h
          </div>
        </div>

        <div className="console-panel rounded-xl p-4">
          <div className="flex items-center justify-between text-[11px] text-zinc-400">
            <span>Active Keys</span>
            <KeyRound className="h-3 w-3 text-zinc-500" />
          </div>
          <div className="font-mono-num mt-2 text-2xl font-semibold tracking-tight text-emerald-400">
            {formatNumber(kpis.activeKeys)}
          </div>
          <div className="font-mono-num mt-1 text-[10px] text-zinc-500">
            of {formatNumber(kpis.totalKeys)} total
          </div>
        </div>

        <div className="console-panel rounded-xl p-4">
          <div className="text-[11px] text-zinc-400">Error Rate</div>
          <div
            className={cn(
              'font-mono-num mt-2 text-2xl font-semibold tracking-tight',
              kpis.errorRate > 0.05 ? 'text-rose-400' : kpis.errorRate > 0 ? 'text-amber-400' : 'text-zinc-100'
            )}
          >
            {formatPercent(kpis.errorRate)}
          </div>
        </div>

        <div className="console-panel rounded-xl p-4">
          <div className="flex items-center justify-between text-[11px] text-zinc-400">
            <span>Avg Latency</span>
            <Clock className="h-3 w-3 text-zinc-500" />
          </div>
          <div className="font-mono-num mt-2 text-2xl font-semibold tracking-tight text-zinc-100">
            {formatLatency(kpis.avgLatencyMs)}
          </div>
        </div>
      </div>

      {/* Chart */}
      <SevenDayChart data={stats.dailySeries} />

      {/* Bottom split: Top Keys + Recent Calls */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-5">
        <div className="console-panel flex flex-col overflow-hidden rounded-xl xl:col-span-2">
          <div className="flex items-center justify-between border-b border-zinc-800/90 px-4 py-3">
            <h2 className="text-xs font-semibold text-zinc-100">Top API Keys</h2>
            <button
              type="button"
              onClick={onNavigateKeys}
              className="inline-flex items-center gap-1 text-[11px] text-zinc-400 transition-colors hover:text-zinc-100"
            >
              Manage
              <ArrowRight className="h-3 w-3" />
            </button>
          </div>
          {stats.topKeys.length === 0 ? (
            <div className="flex flex-1 items-center justify-center p-8 text-xs text-zinc-500">
              No API key traffic yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-zinc-800/70 bg-zinc-950/40 text-[10px] uppercase tracking-wider text-zinc-500">
                  <tr>
                    <th className="px-4 py-2 font-medium">Key</th>
                    <th className="px-3 py-2 font-medium">Status</th>
                    <th className="px-3 py-2 text-right font-medium">Req</th>
                    <th className="px-3 py-2 text-right font-medium">Tokens</th>
                    <th className="px-4 py-2 text-right font-medium">Spend</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/60">
                  {stats.topKeys.map((item, i) => (
                    <tr
                      key={item.apiKeyId ?? `deleted-${i}`}
                      onClick={() =>
                        item.apiKeyId ? onNavigateLogs(item.apiKeyId) : onNavigateKeys()
                      }
                      className="cursor-pointer transition-colors hover:bg-zinc-900/60"
                    >
                      <td className="px-4 py-2.5">
                        <div className="max-w-[170px] truncate font-medium text-zinc-200">
                          {item.name}
                        </div>
                        {item.customerName && (
                          <div className="max-w-[170px] truncate text-[10px] text-zinc-500">
                            {item.customerName}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <KeyStatusBadge status={item.status} />
                      </td>
                      <td className="font-mono-num px-3 py-2.5 text-right text-zinc-300">
                        <div>{formatCompact(item.requests)}</div>
                        {item.errors > 0 && (
                          <div className="text-[10px] text-rose-400">
                            {formatNumber(item.errors)} err
                          </div>
                        )}
                      </td>
                      <td className="font-mono-num px-3 py-2.5 text-right text-zinc-400">
                        {formatCompact(item.tokens)}
                      </td>
                      <td className="font-mono-num px-4 py-2.5 text-right whitespace-nowrap text-zinc-200">
                        {formatUsd(item.costUsd)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="console-panel flex flex-col overflow-hidden rounded-xl xl:col-span-3">
          <div className="flex items-center justify-between border-b border-zinc-800/90 px-4 py-3">
            <h2 className="text-xs font-semibold text-zinc-100">Recent Requests</h2>
            <button
              type="button"
              onClick={() => onNavigateLogs()}
              className="inline-flex items-center gap-1 text-[11px] text-zinc-400 transition-colors hover:text-zinc-100"
            >
              View all logs
              <ArrowRight className="h-3 w-3" />
            </button>
          </div>
          {stats.recentRequests.length === 0 ? (
            <div className="flex flex-1 items-center justify-center p-8 text-xs text-zinc-500">
              No gateway requests logged yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-zinc-800/70 bg-zinc-950/40 text-[10px] uppercase tracking-wider text-zinc-500">
                  <tr>
                    <th className="px-4 py-2 font-medium">Status</th>
                    <th className="px-3 py-2 font-medium">Key / Model</th>
                    <th className="px-3 py-2 text-right font-medium">Tokens</th>
                    <th className="px-3 py-2 text-right font-medium">Latency</th>
                    <th className="px-4 py-2 text-right font-medium">When</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/60">
                  {stats.recentRequests.map((req) => (
                    <tr
                      key={req.id}
                      onClick={() => onOpenLog(req.id)}
                      className="cursor-pointer transition-colors hover:bg-zinc-900/60"
                    >
                      <td className="px-4 py-2.5">
                        <HttpStatusPill code={req.statusCode} />
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="max-w-[180px] truncate text-zinc-200">
                          {req.apiKeyName || 'Unknown'}
                        </div>
                        <div className="font-mono max-w-[180px] truncate text-[10px] text-zinc-500">
                          {req.model || '—'}
                        </div>
                      </td>
                      <td className="font-mono-num px-3 py-2.5 text-right text-zinc-300">
                        {formatNumber(req.totalTokens)}
                      </td>
                      <td className="font-mono-num px-3 py-2.5 text-right text-zinc-400">
                        {formatLatency(req.latencyMs)}
                      </td>
                      <td className="font-mono-num px-4 py-2.5 text-right whitespace-nowrap text-[11px] text-zinc-500">
                        {formatRelativeTime(req.createdAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
