import crypto from 'node:crypto';
import { ChatRequestSchema } from '@chatbot/shared';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import {
  anthropicError,
  checkModelAllowed,
  checkOriginAllowed,
  extractRawApiKey,
  resolveApiKey,
  type AuthenticatedApiKey,
} from '../gateway/key-auth.js';
import {
  loadConversationHistory,
  resolveOrCreateConversation,
  upsertEndUser,
} from '../gateway/logger.js';
import {
  buildGatewayCorsHeaders,
  proxyAnthropicMessages,
  proxyModelsList,
} from '../gateway/proxy.js';
import { checkRateLimitsAndQuotas } from '../gateway/rate-limit.js';

export interface GatewayRouteOptions {
  upstreamBaseUrl: string;
  upstreamApiKey: string;
  upstreamAnthropicVersion: string;
}

function getHeaderString(req: FastifyRequest, name: string): string | undefined {
  const val = req.headers[name];
  if (typeof val === 'string' && val.trim().length > 0) {
    return val.trim();
  }
  return undefined;
}

async function authenticateGatewayRequest(
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<AuthenticatedApiKey | null> {
  const rawKey = extractRawApiKey(req);
  const resolved = await resolveApiKey(rawKey);
  if (!resolved.ok) {
    reply.code(resolved.statusCode).send(anthropicError(resolved.errorType, resolved.message));
    return null;
  }

  const origin = getHeaderString(req, 'origin');
  if (!checkOriginAllowed(resolved.key, origin)) {
    reply
      .code(403)
      .send(
        anthropicError(
          'permission_error',
          'Origin is not allowed for this API key.',
        ),
      );
    return null;
  }

  return resolved.key;
}

async function enforceLimits(
  apiKey: AuthenticatedApiKey,
  reply: FastifyReply,
): Promise<boolean> {
  const limitResult = await checkRateLimitsAndQuotas(apiKey);
  if (!limitResult.allowed) {
    reply
      .code(429)
      .header('Retry-After', String(limitResult.retryAfterSec))
      .send(anthropicError('rate_limit_error', limitResult.message));
    return false;
  }
  return true;
}

export const gatewayRoutes: FastifyPluginAsync<GatewayRouteOptions> = async (app, opts) => {
  app.addHook('onRequest', async (req, reply) => {
    const origin = getHeaderString(req, 'origin');
    const cors = buildGatewayCorsHeaders(origin);
    for (const [k, v] of Object.entries(cors)) {
      reply.header(k, v);
    }
    if (req.method === 'OPTIONS') {
      return reply.code(204).send();
    }
  });

  app.get('/v1/models', async (req, reply) => {
    const apiKey = await authenticateGatewayRequest(req, reply);
    if (!apiKey) return;

    const allowed = await enforceLimits(apiKey, reply);
    if (!allowed) return;

    await proxyModelsList({
      req,
      reply,
      apiKey,
      upstreamBaseUrl: opts.upstreamBaseUrl,
      upstreamApiKey: opts.upstreamApiKey,
      upstreamAnthropicVersion: opts.upstreamAnthropicVersion,
    });
  });

  app.post('/v1/messages', async (req, reply) => {
    const apiKey = await authenticateGatewayRequest(req, reply);
    if (!apiKey) return;

    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return reply
        .code(400)
        .send(anthropicError('invalid_request_error', 'Request body must be a JSON object.'));
    }

    const body = { ...(req.body as Record<string, unknown>) };
    if (typeof body.model !== 'string' || body.model.trim().length === 0) {
      if (apiKey.defaultModel) {
        body.model = apiKey.defaultModel;
      } else {
        return reply
          .code(400)
          .send(anthropicError('invalid_request_error', 'Missing required field: model.'));
      }
    }

    if (!checkModelAllowed(apiKey, body.model as string)) {
      return reply
        .code(403)
        .send(
          anthropicError(
            'permission_error',
            `Model "${body.model}" is not allowed for this API key.`,
          ),
        );
    }

    const allowed = await enforceLimits(apiKey, reply);
    if (!allowed) return;

    const metadata =
      body.metadata && typeof body.metadata === 'object' && !Array.isArray(body.metadata)
        ? (body.metadata as Record<string, unknown>)
        : undefined;
    const metadataUserId =
      metadata && typeof metadata.user_id === 'string' && metadata.user_id.trim().length > 0
        ? metadata.user_id.trim()
        : undefined;

    const externalUserId = getHeaderString(req, 'x-user-id') ?? metadataUserId;
    const displayName = getHeaderString(req, 'x-user-name');
    const email = getHeaderString(req, 'x-user-email');
    const externalSessionId =
      getHeaderString(req, 'x-session-id') ?? getHeaderString(req, 'x-conversation-id');

    const endUserId = externalUserId
      ? await upsertEndUser(apiKey.id, {
          externalUserId,
          displayName,
          email,
        })
      : null;

    const firstUserText = (() => {
      if (!Array.isArray(body.messages)) return '';
      const first = body.messages.find(
        (m) => m && typeof m === 'object' && (m as Record<string, unknown>).role === 'user',
      ) as Record<string, unknown> | undefined;
      if (!first) return '';
      if (typeof first.content === 'string') return first.content;
      if (Array.isArray(first.content)) {
        const textBlock = first.content.find(
          (b) => b && typeof b === 'object' && typeof (b as Record<string, unknown>).text === 'string',
        ) as Record<string, unknown> | undefined;
        return typeof textBlock?.text === 'string' ? textBlock.text : '';
      }
      return '';
    })();

    const conversation = externalSessionId
      ? await resolveOrCreateConversation(apiKey.id, endUserId, externalSessionId, firstUserText)
      : null;

    await proxyAnthropicMessages({
      req,
      reply,
      apiKey,
      body,
      endpoint: '/v1/messages',
      upstreamBaseUrl: opts.upstreamBaseUrl,
      upstreamApiKey: opts.upstreamApiKey,
      upstreamAnthropicVersion: opts.upstreamAnthropicVersion,
      conversationId: conversation?.id ?? null,
      endUserId,
      originalPayloadForLog: req.body as Record<string, unknown>,
      corsOrigin: getHeaderString(req, 'origin'),
    });
  });

  app.post('/v1/chat', async (req, reply) => {
    const apiKey = await authenticateGatewayRequest(req, reply);
    if (!apiKey) return;

    const parsed = ChatRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      const msg = parsed.error.issues
        .map((i) => `${i.path.join('.') || 'body'}: ${i.message}`)
        .join('; ');
      return reply.code(400).send(anthropicError('invalid_request_error', msg));
    }

    const input = parsed.data;
    const model = input.model ?? apiKey.defaultModel ?? 'claude-sonnet-4-5';

    if (!checkModelAllowed(apiKey, model)) {
      return reply
        .code(403)
        .send(
          anthropicError(
            'permission_error',
            `Model "${model}" is not allowed for this API key.`,
          ),
        );
    }

    const allowed = await enforceLimits(apiKey, reply);
    if (!allowed) return;

    const externalUserId = input.user?.id ?? getHeaderString(req, 'x-user-id');
    const displayName = input.user?.name ?? getHeaderString(req, 'x-user-name');
    const email = input.user?.email ?? getHeaderString(req, 'x-user-email');

    const endUserId = externalUserId
      ? await upsertEndUser(apiKey.id, {
          externalUserId,
          displayName,
          email,
          metadata: input.user?.metadata,
        })
      : null;

    const requestedSessionId =
      input.conversation_id ??
      getHeaderString(req, 'x-session-id') ??
      getHeaderString(req, 'x-conversation-id') ??
      crypto.randomUUID();

    const conversation = await resolveOrCreateConversation(
      apiKey.id,
      endUserId,
      requestedSessionId,
      input.message,
    );

    const history = conversation ? await loadConversationHistory(conversation.id, 20) : [];
    const messages = [...history, { role: 'user' as const, content: input.message }];

    const anthropicPayload: Record<string, unknown> = {
      model,
      messages,
      max_tokens: input.max_tokens ?? 1024,
      stream: input.stream,
    };

    if (input.system !== undefined) {
      anthropicPayload.system = input.system;
    }

    const effectiveSessionId = conversation?.externalSessionId ?? requestedSessionId;

    await proxyAnthropicMessages({
      req,
      reply,
      apiKey,
      body: anthropicPayload,
      endpoint: '/v1/chat',
      upstreamBaseUrl: opts.upstreamBaseUrl,
      upstreamApiKey: opts.upstreamApiKey,
      upstreamAnthropicVersion: opts.upstreamAnthropicVersion,
      conversationId: conversation?.id ?? null,
      endUserId,
      originalPayloadForLog: anthropicPayload,
      corsOrigin: getHeaderString(req, 'origin'),
      onNonStreamResult: input.stream
        ? undefined
        : ({
            requestId,
            model: resolvedModel,
            replyText,
            inputTokens,
            outputTokens,
            totalCostUsd,
          }) => ({
            conversation_id: effectiveSessionId,
            request_id: requestId,
            model: resolvedModel,
            reply: replyText,
            usage: {
              input_tokens: inputTokens,
              output_tokens: outputTokens,
              cost_usd: totalCostUsd,
            },
          }),
    });
  });
};
