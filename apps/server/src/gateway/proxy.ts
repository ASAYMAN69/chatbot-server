import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AuthenticatedApiKey } from './key-auth.js';
import { anthropicError } from './key-auth.js';
import {
  extractInputPreview,
  extractOutputPreview,
  recordApiRequest,
  truncatePreview,
} from './logger.js';
import { calculateTokenCosts, resolveEffectivePricing } from './pricing.js';

export function buildGatewayCorsHeaders(origin: string | undefined): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': origin && origin.length > 0 ? origin : '*',
    'Access-Control-Allow-Headers':
      'Content-Type, Authorization, x-api-key, anthropic-version, anthropic-beta, x-session-id, x-conversation-id, x-user-id, x-user-name, x-user-email',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function applySystemPrompt(
  existingSystem: unknown,
  keySystemPrompt: string | null,
  enforce: boolean,
): unknown {
  const prompt = keySystemPrompt?.trim();
  if (!prompt) {
    return existingSystem;
  }

  if (!existingSystem) {
    return prompt;
  }

  if (!enforce) {
    return existingSystem;
  }

  if (typeof existingSystem === 'string') {
    const trimmedExisting = existingSystem.trim();
    return trimmedExisting ? `${prompt}\n\n${trimmedExisting}` : prompt;
  }

  if (Array.isArray(existingSystem)) {
    return [{ type: 'text', text: prompt }, ...existingSystem];
  }

  return prompt;
}

export interface ProxyAnthropicParams {
  req: FastifyRequest;
  reply: FastifyReply;
  apiKey: AuthenticatedApiKey;
  body: Record<string, unknown>;
  endpoint: string;
  upstreamBaseUrl: string;
  upstreamApiKey: string;
  upstreamAnthropicVersion: string;
  conversationId: string | null;
  endUserId: string | null;
  originalPayloadForLog?: Record<string, unknown>;
  corsOrigin?: string;
  onNonStreamResult?: (result: {
    statusCode: number;
    data: Record<string, unknown>;
    requestId: string | null;
    model: string;
    inputTokens: number;
    outputTokens: number;
    totalCostUsd: number;
    replyText: string;
  }) => unknown;
}

function extractAssistantText(payload: Record<string, unknown>): string {
  const content = payload.content;
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const block of content) {
      if (block && typeof block === 'object') {
        const record = block as Record<string, unknown>;
        if (record.type === 'text' && typeof record.text === 'string') {
          parts.push(record.text);
        }
      }
    }
    return parts.join('');
  }
  return '';
}

function extractUsageTokens(payload: Record<string, unknown>): {
  inputTokens: number;
  outputTokens: number;
} {
  const usage = payload.usage;
  if (!usage || typeof usage !== 'object') {
    return { inputTokens: 0, outputTokens: 0 };
  }
  const rec = usage as Record<string, unknown>;
  return {
    inputTokens: typeof rec.input_tokens === 'number' ? rec.input_tokens : 0,
    outputTokens: typeof rec.output_tokens === 'number' ? rec.output_tokens : 0,
  };
}

function roundCost(value: number): number {
  return Number.isFinite(value) ? Number(value.toFixed(8)) : 0;
}

async function computeRequestCosts(
  apiKey: AuthenticatedApiKey,
  inputTokens: number,
  outputTokens: number,
): Promise<{
  inputCostPerToken: number;
  outputCostPerToken: number;
  inputCostUsd: number;
  outputCostUsd: number;
  totalCostUsd: number;
}> {
  try {
    const pricing = await resolveEffectivePricing(apiKey);
    const costs = calculateTokenCosts(
      inputTokens,
      outputTokens,
      pricing.inputCostPerToken,
      pricing.outputCostPerToken,
    );
    return {
      inputCostPerToken: pricing.inputCostPerToken,
      outputCostPerToken: pricing.outputCostPerToken,
      inputCostUsd: roundCost(costs.inputCostUsd),
      outputCostUsd: roundCost(costs.outputCostUsd),
      totalCostUsd: roundCost(costs.totalCostUsd),
    };
  } catch (err) {
    console.warn(
      '[gateway:proxy] Failed to resolve pricing for request:',
      err instanceof Error ? err.message : err,
    );
    return {
      inputCostPerToken: 0,
      outputCostPerToken: 0,
      inputCostUsd: 0,
      outputCostUsd: 0,
      totalCostUsd: 0,
    };
  }
}

export async function proxyAnthropicMessages(params: ProxyAnthropicParams): Promise<void> {
  const startMs = Date.now();
  const {
    req,
    reply,
    apiKey,
    endpoint,
    upstreamBaseUrl,
    upstreamApiKey,
    upstreamAnthropicVersion,
    conversationId,
    endUserId,
    corsOrigin,
  } = params;

  const clientIp = req.ip ?? '';
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
  const outboundBody: Record<string, unknown> = { ...params.body };

  // Apply system prompt policy
  const mergedSystem = applySystemPrompt(
    outboundBody.system,
    apiKey.systemPrompt,
    apiKey.enforceSystemPrompt,
  );
  if (mergedSystem !== undefined) {
    outboundBody.system = mergedSystem;
  }

  // Cap max_tokens
  if (typeof outboundBody.max_tokens === 'number') {
    if (apiKey.maxTokensPerRequest !== null && outboundBody.max_tokens > apiKey.maxTokensPerRequest) {
      outboundBody.max_tokens = apiKey.maxTokensPerRequest;
    }
  } else if (outboundBody.max_tokens === undefined) {
    outboundBody.max_tokens =
      apiKey.maxTokensPerRequest !== null ? Math.min(1024, apiKey.maxTokensPerRequest) : 1024;
  }

  const requestedModel = typeof outboundBody.model === 'string' ? outboundBody.model : '';
  const isStreamRequested = outboundBody.stream === true;
  const payloadForLog = params.originalPayloadForLog ?? outboundBody;
  const inputPreview = extractInputPreview(payloadForLog);

  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'x-api-key': upstreamApiKey,
    'anthropic-version':
      typeof req.headers['anthropic-version'] === 'string' &&
      req.headers['anthropic-version'].trim().length > 0
        ? req.headers['anthropic-version'].trim()
        : upstreamAnthropicVersion,
  };

  const betaHeader = req.headers['anthropic-beta'];
  if (typeof betaHeader === 'string' && betaHeader.trim().length > 0) {
    headers['anthropic-beta'] = betaHeader.trim();
  }

  const upstreamUrl = `${upstreamBaseUrl.replace(/\/+$/, '')}/v1/messages`;
  const abortController = new AbortController();
  let responseFinished = false;
  const handleDisconnect = () => {
    if (!responseFinished && !reply.raw.writableEnded) {
      abortController.abort();
    }
  };
  reply.raw.on('close', handleDisconnect);

  let upstreamRes: Response;
  try {
    upstreamRes = await fetch(upstreamUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(outboundBody),
      signal: abortController.signal,
    });
  } catch (err) {
    responseFinished = true;
    reply.raw.off('close', handleDisconnect);
    const latencyMs = Date.now() - startMs;
    const errMsg = err instanceof Error ? err.message : 'Upstream connection failed';
    const errorBody = anthropicError('api_error', `Upstream request failed: ${errMsg}`);
    await recordApiRequest({
      apiKeyId: apiKey.id,
      apiKeyNameSnapshot: apiKey.name,
      conversationId,
      endUserId,
      endpoint,
      model: requestedModel,
      stream: isStreamRequested,
      statusCode: 502,
      errorMessage: errMsg,
      requestPayload: payloadForLog,
      responsePayload: errorBody as unknown as Record<string, unknown>,
      inputTextPreview: inputPreview,
      outputTextPreview: truncatePreview(errMsg),
      inputTokens: 0,
      outputTokens: 0,
      latencyMs,
      clientIp,
      origin,
    });
    if (!reply.sent) {
      reply.code(502).send(errorBody);
    }
    return;
  }

  const contentType = upstreamRes.headers.get('content-type') ?? '';
  const shouldStream = isStreamRequested && upstreamRes.ok && contentType.includes('text/event-stream');

  if (!shouldStream) {
    responseFinished = true;
    reply.raw.off('close', handleDisconnect);
    const rawText = await upstreamRes.text();
    const latencyMs = Date.now() - startMs;
    let parsedJson: Record<string, unknown> | null = null;
    try {
      const candidate = JSON.parse(rawText) as unknown;
      if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
        parsedJson = candidate as Record<string, unknown>;
      }
    } catch {
      parsedJson = null;
    }

    const responseForLog: Record<string, unknown> = parsedJson ?? { raw: rawText.slice(0, 10_000) };
    const { inputTokens, outputTokens } = parsedJson
      ? extractUsageTokens(parsedJson)
      : { inputTokens: 0, outputTokens: 0 };
    const resolvedModel =
      parsedJson && typeof parsedJson.model === 'string' ? parsedJson.model : requestedModel;
    const outputPreview = parsedJson
      ? extractOutputPreview(parsedJson)
      : truncatePreview(rawText);
    const errorMessage = !upstreamRes.ok
      ? outputPreview || `Upstream returned HTTP ${upstreamRes.status}`
      : null;

    const costs = await computeRequestCosts(apiKey, inputTokens, outputTokens);

    const requestId = await recordApiRequest({
      apiKeyId: apiKey.id,
      apiKeyNameSnapshot: apiKey.name,
      conversationId,
      endUserId,
      endpoint,
      model: resolvedModel,
      stream: isStreamRequested,
      statusCode: upstreamRes.status,
      errorMessage,
      requestPayload: payloadForLog,
      responsePayload: responseForLog,
      inputTextPreview: inputPreview,
      outputTextPreview: outputPreview,
      inputTokens,
      outputTokens,
      inputCostPerToken: costs.inputCostPerToken,
      outputCostPerToken: costs.outputCostPerToken,
      inputCostUsd: costs.inputCostUsd,
      outputCostUsd: costs.outputCostUsd,
      totalCostUsd: costs.totalCostUsd,
      latencyMs,
      clientIp,
      origin,
    });

    if (params.onNonStreamResult && parsedJson && upstreamRes.ok) {
      const transformed = params.onNonStreamResult({
        statusCode: upstreamRes.status,
        data: parsedJson,
        requestId,
        model: resolvedModel,
        inputTokens,
        outputTokens,
        totalCostUsd: costs.totalCostUsd,
        replyText: extractAssistantText(parsedJson),
      });
      reply.code(upstreamRes.status).send(transformed);
      return;
    }

    if (parsedJson) {
      reply.code(upstreamRes.status).send(parsedJson);
    } else {
      reply
        .code(upstreamRes.status)
        .header('content-type', contentType || 'text/plain; charset=utf-8')
        .send(rawText);
    }
    return;
  }

  // Streaming SSE path
  const corsHeaders = buildGatewayCorsHeaders(corsOrigin);
  reply.hijack();
  reply.raw.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
    ...corsHeaders,
  });

  let clientClosed = false;
  const onClose = () => {
    if (!responseFinished && !reply.raw.writableEnded) {
      clientClosed = true;
      abortController.abort();
    }
  };
  reply.raw.off('close', handleDisconnect);
  reply.raw.on('close', onClose);

  const MAX_SSE_BUFFER_CHARS = 256 * 1024;
  const MAX_ASSEMBLED_TEXT_CHARS = 256 * 1024;

  let messageId = '';
  let resolvedModel = requestedModel;
  let inputTokens = 0;
  let outputTokens = 0;
  let stopReason: string | null = null;
  let streamErrorMessage: string | null = null;
  let assembledText = '';
  let textTruncated = false;
  let sseBuffer = '';
  const decoder = new TextDecoder();

  const processSseEvent = (rawEvent: string) => {
    const lines = rawEvent.split(/\r?\n/);
    let dataLines: string[] = [];
    for (const line of lines) {
      if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) {
      return;
    }
    const dataStr = dataLines.join('\n').trim();
    if (!dataStr || dataStr === '[DONE]') {
      return;
    }
    let eventData: Record<string, unknown>;
    try {
      const parsed = JSON.parse(dataStr) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return;
      }
      eventData = parsed as Record<string, unknown>;
    } catch {
      return;
    }

    const eventType = eventData.type;
    if (eventType === 'message_start' && eventData.message && typeof eventData.message === 'object') {
      const msg = eventData.message as Record<string, unknown>;
      if (typeof msg.id === 'string') {
        messageId = msg.id;
      }
      if (typeof msg.model === 'string') {
        resolvedModel = msg.model;
      }
      if (msg.usage && typeof msg.usage === 'object') {
        const usage = msg.usage as Record<string, unknown>;
        if (typeof usage.input_tokens === 'number') {
          inputTokens = usage.input_tokens;
        }
        if (typeof usage.output_tokens === 'number') {
          outputTokens = usage.output_tokens;
        }
      }
    } else if (
      eventType === 'content_block_delta' &&
      eventData.delta &&
      typeof eventData.delta === 'object'
    ) {
      const delta = eventData.delta as Record<string, unknown>;
      if (delta.type === 'text_delta' && typeof delta.text === 'string' && !textTruncated) {
        const remaining = MAX_ASSEMBLED_TEXT_CHARS - assembledText.length;
        if (remaining <= 0) {
          textTruncated = true;
        } else if (delta.text.length <= remaining) {
          assembledText += delta.text;
        } else {
          assembledText += delta.text.slice(0, remaining);
          textTruncated = true;
        }
      }
    } else if (eventType === 'message_delta') {
      if (eventData.delta && typeof eventData.delta === 'object') {
        const delta = eventData.delta as Record<string, unknown>;
        if (typeof delta.stop_reason === 'string') {
          stopReason = delta.stop_reason;
        }
      }
      if (eventData.usage && typeof eventData.usage === 'object') {
        const usage = eventData.usage as Record<string, unknown>;
        if (typeof usage.output_tokens === 'number') {
          outputTokens = usage.output_tokens;
        }
      }
    } else if (eventType === 'error' && eventData.error && typeof eventData.error === 'object') {
      const err = eventData.error as Record<string, unknown>;
      if (typeof err.message === 'string') {
        streamErrorMessage = err.message;
      }
    }
  };

  try {
    const reader = upstreamRes.body?.getReader();
    if (!reader) {
      throw new Error('Upstream response body is empty');
    }

    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value && value.byteLength > 0) {
        if (!clientClosed && !reply.raw.destroyed) {
          reply.raw.write(value);
        }
        sseBuffer += decoder.decode(value, { stream: true });
        const events = sseBuffer.split(/\r?\n\r?\n/);
        sseBuffer = events.pop() ?? '';
        for (const ev of events) {
          processSseEvent(ev);
        }
        if (sseBuffer.length > MAX_SSE_BUFFER_CHARS) {
          const lastNewline = sseBuffer.lastIndexOf('\n');
          sseBuffer =
            lastNewline >= 0
              ? sseBuffer.slice(lastNewline + 1)
              : sseBuffer.slice(-MAX_SSE_BUFFER_CHARS);
        }
      }
    }

    sseBuffer += decoder.decode();
    if (sseBuffer.trim().length > 0) {
      processSseEvent(sseBuffer);
    }
  } catch (err) {
    if (!clientClosed) {
      streamErrorMessage = err instanceof Error ? err.message : 'Stream interrupted';
      if (!reply.raw.destroyed) {
        const errPayload = JSON.stringify(anthropicError('api_error', streamErrorMessage));
        reply.raw.write(`event: error\ndata: ${errPayload}\n\n`);
      }
    }
  } finally {
    responseFinished = true;
    reply.raw.off('close', handleDisconnect);
    reply.raw.off('close', onClose);
    if (!reply.raw.destroyed && !reply.raw.writableEnded) {
      reply.raw.end();
    }

    const latencyMs = Date.now() - startMs;
    const reconstructedPayload: Record<string, unknown> = {
      id: messageId || undefined,
      type: 'message',
      role: 'assistant',
      model: resolvedModel,
      content: assembledText ? [{ type: 'text', text: assembledText }] : [],
      stop_reason: stopReason,
      usage: {
        input_tokens: inputTokens,
        output_tokens: outputTokens,
      },
      ...(textTruncated ? { _truncated: true } : {}),
      ...(streamErrorMessage ? { error: { type: 'api_error', message: streamErrorMessage } } : {}),
    };

    const costs = await computeRequestCosts(apiKey, inputTokens, outputTokens);

    await recordApiRequest({
      apiKeyId: apiKey.id,
      apiKeyNameSnapshot: apiKey.name,
      conversationId,
      endUserId,
      endpoint,
      model: resolvedModel,
      stream: true,
      statusCode: streamErrorMessage ? 500 : 200,
      errorMessage: streamErrorMessage,
      requestPayload: payloadForLog,
      responsePayload: reconstructedPayload,
      inputTextPreview: inputPreview,
      outputTextPreview: truncatePreview(assembledText || streamErrorMessage || ''),
      inputTokens,
      outputTokens,
      inputCostPerToken: costs.inputCostPerToken,
      outputCostPerToken: costs.outputCostPerToken,
      inputCostUsd: costs.inputCostUsd,
      outputCostUsd: costs.outputCostUsd,
      totalCostUsd: costs.totalCostUsd,
      latencyMs,
      clientIp,
      origin,
    });
  }
}

export interface ProxyModelsParams {
  req: FastifyRequest;
  reply: FastifyReply;
  apiKey: AuthenticatedApiKey;
  upstreamBaseUrl: string;
  upstreamApiKey: string;
  upstreamAnthropicVersion: string;
}

export async function proxyModelsList(params: ProxyModelsParams): Promise<void> {
  const startMs = Date.now();
  const { req, reply, apiKey, upstreamBaseUrl, upstreamApiKey, upstreamAnthropicVersion } = params;
  const clientIp = req.ip ?? '';
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';

  const headers: Record<string, string> = {
    'x-api-key': upstreamApiKey,
    'anthropic-version':
      typeof req.headers['anthropic-version'] === 'string' &&
      req.headers['anthropic-version'].trim().length > 0
        ? req.headers['anthropic-version'].trim()
        : upstreamAnthropicVersion,
  };

  let upstreamRes: Response;
  try {
    upstreamRes = await fetch(`${upstreamBaseUrl.replace(/\/+$/, '')}/v1/models`, {
      method: 'GET',
      headers,
    });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Upstream connection failed';
    const body = anthropicError('api_error', `Upstream request failed: ${errMsg}`);
    await recordApiRequest({
      apiKeyId: apiKey.id,
      apiKeyNameSnapshot: apiKey.name,
      conversationId: null,
      endUserId: null,
      endpoint: '/v1/models',
      model: '',
      stream: false,
      statusCode: 502,
      errorMessage: errMsg,
      requestPayload: {},
      responsePayload: body as unknown as Record<string, unknown>,
      inputTextPreview: 'GET /v1/models',
      outputTextPreview: truncatePreview(errMsg),
      inputTokens: 0,
      outputTokens: 0,
      latencyMs: Date.now() - startMs,
      clientIp,
      origin,
    });
    reply.code(502).send(body);
    return;
  }

  const rawText = await upstreamRes.text();
  let parsed: Record<string, unknown> | null = null;
  try {
    const candidate = JSON.parse(rawText) as unknown;
    if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
      parsed = candidate as Record<string, unknown>;
    }
  } catch {
    parsed = null;
  }

  let responseBody: Record<string, unknown> = parsed ?? { raw: rawText.slice(0, 10_000) };

  if (upstreamRes.ok && parsed && Array.isArray(parsed.data) && apiKey.allowedModels.length > 0) {
    const allowedSet = new Set(apiKey.allowedModels.map((m) => m.trim()));
    const filtered = parsed.data.filter((item) => {
      if (!item || typeof item !== 'object') return false;
      const id = (item as Record<string, unknown>).id;
      return typeof id === 'string' && allowedSet.has(id);
    });
    responseBody = {
      ...parsed,
      data: filtered,
      first_id:
        filtered.length > 0 && filtered[0] && typeof filtered[0] === 'object'
          ? (filtered[0] as Record<string, unknown>).id
          : null,
      last_id:
        filtered.length > 0 && filtered[filtered.length - 1] && typeof filtered[filtered.length - 1] === 'object'
          ? (filtered[filtered.length - 1] as Record<string, unknown>).id
          : null,
    };
  }

  await recordApiRequest({
    apiKeyId: apiKey.id,
    apiKeyNameSnapshot: apiKey.name,
    conversationId: null,
    endUserId: null,
    endpoint: '/v1/models',
    model: '',
    stream: false,
    statusCode: upstreamRes.status,
    errorMessage: upstreamRes.ok ? null : extractOutputPreview(responseBody),
    requestPayload: {},
    responsePayload: responseBody,
    inputTextPreview: 'GET /v1/models',
    outputTextPreview: upstreamRes.ok
      ? Array.isArray(responseBody.data)
        ? `${responseBody.data.length} model(s)`
        : 'ok'
      : extractOutputPreview(responseBody),
    inputTokens: 0,
    outputTokens: 0,
    latencyMs: Date.now() - startMs,
    clientIp,
    origin,
  });

  if (parsed) {
    reply.code(upstreamRes.status).send(responseBody);
  } else {
    reply.code(upstreamRes.status).send(rawText);
  }
}
