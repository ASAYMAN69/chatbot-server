import type {
  AdminSettingsResponse,
  AdminUser,
  ApiKeyCreateResponse,
  ApiKeyDetail,
  ApiKeySummary,
  ApiRequestDetail,
  ApiRequestSummary,
  ConversationDetail,
  ConversationSummary,
  CreateApiKeyInput,
  EndUserDetail,
  EndUserSummary,
  LoginInput,
  OverviewStats,
  PaginatedResponse,
  PricingSettings,
  UpdateApiKeyInput,
  UpdatePricingInput,
} from '@chatbot/shared';

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly details?: unknown;

  constructor(message: string, status: number, code?: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

interface RequestOptions extends Omit<RequestInit, 'body'> {
  body?: unknown;
  skipUnauthorizedHook?: boolean;
}

function buildQuery(params: Record<string, string | number | undefined | null>): string {
  const sp = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      sp.set(key, String(value));
    }
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : '';
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { body, headers, skipUnauthorizedHook, ...rest } = options;
  const initHeaders = new Headers(headers);
  if (body !== undefined && !initHeaders.has('Content-Type')) {
    initHeaders.set('Content-Type', 'application/json');
  }

  const response = await fetch(path, {
    ...rest,
    credentials: 'include',
    headers: initHeaders,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  let payload: unknown = null;
  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) {
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
  } else {
    const text = await response.text().catch(() => '');
    payload = text || null;
  }

  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    let code: string | undefined;
    if (payload && typeof payload === 'object') {
      const obj = payload as Record<string, unknown>;
      if (typeof obj.error === 'string') {
        message = obj.error;
      } else if (obj.error && typeof obj.error === 'object') {
        const errObj = obj.error as Record<string, unknown>;
        if (typeof errObj.message === 'string') message = errObj.message;
        if (typeof errObj.code === 'string') code = errObj.code;
        if (typeof errObj.type === 'string' && !code) code = errObj.type;
      } else if (typeof obj.message === 'string') {
        message = obj.message;
      }
      if (!code && typeof obj.code === 'string') code = obj.code;
    } else if (typeof payload === 'string' && payload.trim()) {
      message = payload.slice(0, 200);
    }

    if (response.status === 401 && !skipUnauthorizedHook && unauthorizedHandler) {
      unauthorizedHandler();
    }

    throw new ApiError(message, response.status, code, payload);
  }

  return payload as T;
}

export interface LogsFilterParams {
  page?: number;
  pageSize?: number;
  apiKeyId?: string;
  endpoint?: string;
  statusGroup?: 'all' | '2xx' | '4xx' | '5xx';
  model?: string;
  search?: string;
}

export interface ConversationsFilterParams {
  page?: number;
  pageSize?: number;
  apiKeyId?: string;
  endUserId?: string;
  search?: string;
}

export interface UsersFilterParams {
  page?: number;
  pageSize?: number;
  apiKeyId?: string;
  search?: string;
}

export const api = {
  login(input: LoginInput): Promise<{ admin: AdminUser }> {
    return request<{ admin: AdminUser }>('/api/admin/auth/login', {
      method: 'POST',
      body: input,
      skipUnauthorizedHook: true,
    });
  },

  logout(): Promise<{ ok: true }> {
    return request<{ ok: true }>('/api/admin/auth/logout', {
      method: 'POST',
      skipUnauthorizedHook: true,
    });
  },

  me(): Promise<{ admin: AdminUser }> {
    return request<{ admin: AdminUser }>('/api/admin/auth/me', {
      method: 'GET',
      skipUnauthorizedHook: true,
    });
  },

  overview(): Promise<OverviewStats> {
    return request<OverviewStats>('/api/admin/overview');
  },

  listKeys(): Promise<{ items: ApiKeySummary[] }> {
    return request<{ items: ApiKeySummary[] }>('/api/admin/keys');
  },

  createKey(input: CreateApiKeyInput): Promise<ApiKeyCreateResponse> {
    return request<ApiKeyCreateResponse>('/api/admin/keys', {
      method: 'POST',
      body: input,
    });
  },

  getKey(id: string): Promise<{ key: ApiKeyDetail }> {
    return request<{ key: ApiKeyDetail }>(`/api/admin/keys/${encodeURIComponent(id)}`);
  },

  revealKey(id: string): Promise<{ secretKey: string }> {
    return request<{ secretKey: string }>(`/api/admin/keys/${encodeURIComponent(id)}/reveal`, {
      method: 'POST',
    });
  },

  updateKey(id: string, input: UpdateApiKeyInput): Promise<{ key: ApiKeyDetail }> {
    return request<{ key: ApiKeyDetail }>(`/api/admin/keys/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: input,
    });
  },

  deleteKey(id: string): Promise<{ ok: true }> {
    return request<{ ok: true }>(`/api/admin/keys/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  listLogs(params: LogsFilterParams = {}): Promise<PaginatedResponse<ApiRequestSummary>> {
    const query = buildQuery({
      page: params.page,
      pageSize: params.pageSize,
      apiKeyId: params.apiKeyId,
      endpoint: params.endpoint,
      statusGroup: params.statusGroup,
      model: params.model,
      search: params.search,
    });
    return request<PaginatedResponse<ApiRequestSummary>>(`/api/admin/logs${query}`);
  },

  getLog(id: string): Promise<{ log: ApiRequestDetail }> {
    return request<{ log: ApiRequestDetail }>(`/api/admin/logs/${encodeURIComponent(id)}`);
  },

  listConversations(
    params: ConversationsFilterParams = {}
  ): Promise<PaginatedResponse<ConversationSummary>> {
    const query = buildQuery({
      page: params.page,
      pageSize: params.pageSize,
      apiKeyId: params.apiKeyId,
      endUserId: params.endUserId,
      search: params.search,
    });
    return request<PaginatedResponse<ConversationSummary>>(`/api/admin/conversations${query}`);
  },

  getConversation(id: string): Promise<ConversationDetail> {
    return request<ConversationDetail>(`/api/admin/conversations/${encodeURIComponent(id)}`);
  },

  listUsers(params: UsersFilterParams = {}): Promise<PaginatedResponse<EndUserSummary>> {
    const query = buildQuery({
      page: params.page,
      pageSize: params.pageSize,
      apiKeyId: params.apiKeyId,
      search: params.search,
    });
    return request<PaginatedResponse<EndUserSummary>>(`/api/admin/users${query}`);
  },

  getUser(id: string): Promise<EndUserDetail> {
    return request<EndUserDetail>(`/api/admin/users/${encodeURIComponent(id)}`);
  },

  getSettings(): Promise<AdminSettingsResponse> {
    return request<AdminSettingsResponse>('/api/admin/settings');
  },

  updatePricing(input: UpdatePricingInput): Promise<{ pricing: PricingSettings }> {
    return request<{ pricing: PricingSettings }>('/api/admin/settings/pricing', {
      method: 'PATCH',
      body: input,
    });
  },
};
