import { z } from 'zod';

const envSchema = z.object({
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  TEST_DATABASE_URL: z.string().min(1).optional(),
  SUPABASE_URL: z.string().url('SUPABASE_URL must be a valid URL').optional(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1).optional(),
  ADMIN_TOKEN: z.string().min(1, 'ADMIN_TOKEN is required'),
  DIALLER_CALLBACK_SECRET: z.string().min(1, 'DIALLER_CALLBACK_SECRET is required'),
});

export type AppEnv = z.infer<typeof envSchema>;

let cachedEnv: AppEnv | null = null;

/**
 * Validates and returns typed runtime environment variables.
 * Throws a clear error if any required variable is missing or invalid.
 */
export function getEnv(source: NodeJS.ProcessEnv = process.env): AppEnv {
  if (source === process.env && cachedEnv) {
    return cachedEnv;
  }

  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${issues}`);
  }

  if (source === process.env) {
    cachedEnv = parsed.data;
  }
  return parsed.data;
}

export function resetEnvCache(): void {
  cachedEnv = null;
}
