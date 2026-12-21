export type ApiKeyStatus = 'live' | 'paused' | 'revoked';

export interface AdminUser {
  id: string;
  username: string;
}

export interface PricingSettings {
  defaultInputCostPerToken: number;
  defaultOutputCostPerToken: number;
  updatedAt: string;
}

export interface MigrationRecord {
  name: string;
  schemaVersion: number | null;
  appVersion: string | null;
  appliedAt: string;
}

export interface SystemStatus {
  appVersion: string;
  schemaVersion: number;
  requiredSchemaVersion: number;
  encryptionKeyId: string;
  encryptionKeyFingerprintPrefix: string;
  encryptionVerified: boolean;
  migrations: MigrationRecord[];
}

export interface AdminSettingsResponse {
  pricing: PricingSettings;
  system: SystemStatus;
}

export interface ApiKeySummary {
  id: string;
  name: string;
  customerName: string;
  keyPrefix: string;
  status: ApiKeyStatus;
  rpmLimit: number | null;
  dailyRequestLimit: number | null;
  dailyTokenLimit: number | null;
  monthlyTokenLimit: number | null;
  maxTokensPerRequest: number | null;
  inputCostPerToken: number | null;
  outputCostPerToken: number | null;
  allowedModels: string[];
  allowedOrigins: string[];
  defaultModel: string | null;
  enforceSystemPrompt: boolean;
  totalRequests: number;
  totalTokens: number;
  totalCostUsd: number;
  requests24h: number;
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ApiKeyDetail extends ApiKeySummary {
  systemPrompt: string | null;
  notes: string;
}

export interface ApiKeyCreateResponse {
  key: ApiKeyDetail;
  secretKey: string;
}

export interface ApiRequestSummary {
  id: string;
  apiKeyId: string | null;
  apiKeyName: string;
  conversationId: string | null;
  endUserId: string | null;
  endUserExternalId: string | null;
  endpoint: string;
  model: string;
  stream: boolean;
  statusCode: number;
  errorMessage: string | null;
  inputTextPreview: string;
  outputTextPreview: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  inputCostPerToken: number;
  outputCostPerToken: number;
  inputCostUsd: number;
  outputCostUsd: number;
  totalCostUsd: number;
  latencyMs: number;
  clientIp: string;
  origin: string;
  createdAt: string;
}

export interface ApiRequestDetail extends ApiRequestSummary {
  requestPayload: Record<string, unknown>;
  responsePayload: Record<string, unknown>;
}

export interface ConversationSummary {
  id: string;
  apiKeyId: string;
  apiKeyName: string;
  endUserId: string | null;
  endUserExternalId: string | null;
  endUserName: string | null;
  externalSessionId: string | null;
  title: string;
  messageCount: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCostUsd: number;
  createdAt: string;
  updatedAt: string;
}

export interface ConversationDetail {
  conversation: ConversationSummary;
  requests: ApiRequestDetail[];
}

export interface EndUserSummary {
  id: string;
  apiKeyId: string;
  apiKeyName: string;
  externalUserId: string;
  displayName: string | null;
  email: string | null;
  metadata: Record<string, unknown>;
  conversationCount: number;
  requestCount: number;
  totalTokens: number;
  totalCostUsd: number;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface EndUserDetail {
  user: EndUserSummary;
  conversations: ConversationSummary[];
}

export interface DailySeriesPoint {
  date: string;
  requests: number;
  tokens: number;
  errors: number;
  costUsd: number;
}

export interface TopKeyStats {
  apiKeyId: string | null;
  name: string;
  customerName: string;
  status: ApiKeyStatus | 'deleted';
  requests: number;
  tokens: number;
  errors: number;
  costUsd: number;
}

export interface OverviewStats {
  kpis: {
    totalRequests: number;
    requests24h: number;
    totalInputTokens: number;
    totalOutputTokens: number;
    totalTokens: number;
    totalCostUsd: number;
    cost24hUsd: number;
    activeKeys: number;
    totalKeys: number;
    errorRate: number;
    avgLatencyMs: number;
    totalConversations: number;
    totalEndUsers: number;
  };
  dailySeries: DailySeriesPoint[];
  topKeys: TopKeyStats[];
  recentRequests: ApiRequestSummary[];
}

export interface EffectivePricing {
  inputCostPerToken: number;
  outputCostPerToken: number;
  inputCostPer1MTokens: number;
  outputCostPer1MTokens: number;
  source: 'global' | 'custom';
}

export interface KeyAccountInfo {
  key: {
    id: string;
    name: string;
    customerName: string;
    keyPrefix: string;
    status: ApiKeyStatus;
    defaultModel: string | null;
    allowedModels: string[];
    createdAt: string;
    lastUsedAt: string | null;
  };
  limits: {
    rpmLimit: number | null;
    dailyRequestLimit: number | null;
    dailyTokenLimit: number | null;
    monthlyTokenLimit: number | null;
    maxTokensPerRequest: number | null;
  };
  pricing: EffectivePricing;
  currentQuota: {
    requestsToday: number;
    tokensToday: number;
    costTodayUsd: number;
    tokensThisMonth: number;
    costThisMonthUsd: number;
    remainingDailyRequests: number | null;
    remainingDailyTokens: number | null;
    remainingMonthlyTokens: number | null;
  };
}

export interface KeyUsageDailyPoint {
  date: string;
  requests: number;
  errors: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  costUsd: number;
}

export interface KeyUsageByModel {
  model: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  costUsd: number;
}

export interface KeyUsageReport {
  periodDays: number;
  pricing: EffectivePricing;
  totals: {
    totalRequests: number;
    successfulRequests: number;
    errorRequests: number;
    totalInputTokens: number;
    totalOutputTokens: number;
    totalTokens: number;
    inputCostUsd: number;
    outputCostUsd: number;
    totalCostUsd: number;
    avgLatencyMs: number;
  };
  today: {
    requests: number;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    costUsd: number;
  };
  thisMonth: {
    requests: number;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    costUsd: number;
  };
  dailySeries: KeyUsageDailyPoint[];
  byModel: KeyUsageByModel[];
}

export interface KeyUsageRequestItem {
  id: string;
  model: string;
  statusCode: number;
  errorMessage: string | null;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  inputCostUsd: number;
  outputCostUsd: number;
  totalCostUsd: number;
  latencyMs: number;
  createdAt: string;
}

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}
