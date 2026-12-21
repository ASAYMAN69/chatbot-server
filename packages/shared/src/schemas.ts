import { z } from 'zod';

export const ApiKeyStatusSchema = z.enum(['live', 'paused', 'revoked']);

const nullablePositiveInt = z.number().int().positive().max(1_000_000_000).nullable().optional();
const nullableUnitCost = z.number().finite().min(0).max(1).nullable().optional();

const stringArraySchema = z
  .array(z.string().trim().min(1).max(200))
  .max(100)
  .default([]);

export const LoginSchema = z.object({
  username: z.string().trim().min(1).max(100),
  password: z.string().min(1).max(500),
});

export const UpdatePricingSchema = z.object({
  defaultInputCostPerToken: z.number().finite().min(0).max(1),
  defaultOutputCostPerToken: z.number().finite().min(0).max(1),
});

export const CreateApiKeySchema = z.object({
  name: z.string().trim().min(1).max(120),
  customerName: z.string().trim().max(120).optional().default(''),
  status: ApiKeyStatusSchema.optional().default('live'),
  rpmLimit: nullablePositiveInt,
  dailyRequestLimit: nullablePositiveInt,
  dailyTokenLimit: nullablePositiveInt,
  monthlyTokenLimit: nullablePositiveInt,
  maxTokensPerRequest: nullablePositiveInt,
  inputCostPerToken: nullableUnitCost,
  outputCostPerToken: nullableUnitCost,
  allowedModels: stringArraySchema.optional().default([]),
  allowedOrigins: stringArraySchema.optional().default([]),
  defaultModel: z.string().trim().max(120).nullable().optional(),
  systemPrompt: z.string().max(32_000).nullable().optional(),
  enforceSystemPrompt: z.boolean().optional().default(false),
  notes: z.string().max(4000).optional().default(''),
});

export const UpdateApiKeySchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  customerName: z.string().trim().max(120).optional(),
  status: ApiKeyStatusSchema.optional(),
  rpmLimit: nullablePositiveInt,
  dailyRequestLimit: nullablePositiveInt,
  dailyTokenLimit: nullablePositiveInt,
  monthlyTokenLimit: nullablePositiveInt,
  maxTokensPerRequest: nullablePositiveInt,
  inputCostPerToken: nullableUnitCost,
  outputCostPerToken: nullableUnitCost,
  allowedModels: z.array(z.string().trim().min(1).max(200)).max(100).optional(),
  allowedOrigins: z.array(z.string().trim().min(1).max(200)).max(100).optional(),
  defaultModel: z.string().trim().max(120).nullable().optional(),
  systemPrompt: z.string().max(32_000).nullable().optional(),
  enforceSystemPrompt: z.boolean().optional(),
  notes: z.string().max(4000).optional(),
});

export const ChatUserSchema = z.object({
  id: z.string().trim().min(1).max(200).optional(),
  name: z.string().trim().max(200).optional(),
  email: z.string().trim().email().max(254).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const ChatRequestSchema = z.object({
  message: z.string().min(1).max(100_000),
  conversation_id: z.string().trim().min(1).max(200).optional(),
  user: ChatUserSchema.optional(),
  model: z.string().trim().min(1).max(120).optional(),
  max_tokens: z.number().int().positive().max(200_000).optional(),
  stream: z.boolean().optional().default(false),
  system: z.string().max(32_000).optional(),
});

export const LogsQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  apiKeyId: z.string().uuid().optional(),
  endpoint: z.string().trim().max(64).optional(),
  statusGroup: z.enum(['all', '2xx', '4xx', '5xx']).optional().default('all'),
  model: z.string().trim().max(120).optional(),
  search: z.string().trim().max(200).optional(),
  dateFrom: z.string().datetime({ offset: true }).optional(),
  dateTo: z.string().datetime({ offset: true }).optional(),
});

export const ConversationsQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  apiKeyId: z.string().uuid().optional(),
  endUserId: z.string().uuid().optional(),
  search: z.string().trim().max(200).optional(),
});

export const UsersQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  apiKeyId: z.string().uuid().optional(),
  search: z.string().trim().max(200).optional(),
});

export const KeyUsageQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(365).default(30),
});

export const KeyUsageRequestsQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export type LoginInput = z.infer<typeof LoginSchema>;
export type UpdatePricingInput = z.infer<typeof UpdatePricingSchema>;
export type CreateApiKeyInput = z.infer<typeof CreateApiKeySchema>;
export type UpdateApiKeyInput = z.infer<typeof UpdateApiKeySchema>;
export type ChatRequestInput = z.infer<typeof ChatRequestSchema>;
export type LogsQueryInput = z.infer<typeof LogsQuerySchema>;
export type ConversationsQueryInput = z.infer<typeof ConversationsQuerySchema>;
export type UsersQueryInput = z.infer<typeof UsersQuerySchema>;
export type KeyUsageQueryInput = z.infer<typeof KeyUsageQuerySchema>;
export type KeyUsageRequestsQueryInput = z.infer<typeof KeyUsageRequestsQuerySchema>;
