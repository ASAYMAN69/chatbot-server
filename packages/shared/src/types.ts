export type ApiKeyStatus = 'live' | 'paused' | 'revoked';

export interface AdminUser {
  id: string;
  username: string;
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
  allowedModels: string[];
  allowedOrigins: string[];
  defaultModel: string | null;
  enforceSystemPrompt: boolean;
  totalRequests: number;
  totalTokens: number;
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
}

export interface TopKeyStats {
  apiKeyId: string | null;
  name: string;
  customerName: string;
  status: ApiKeyStatus | 'deleted';
  requests: number;
  tokens: number;
  errors: number;
}

export interface OverviewStats {
  kpis: {
    totalRequests: number;
    requests24h: number;
    totalInputTokens: number;
    totalOutputTokens: number;
    totalTokens: number;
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

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}
