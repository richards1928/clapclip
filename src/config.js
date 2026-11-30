/**
 * Configuration and Environment Validation Layer
 * 
 * Validates essential environment variables on startup.
 * Enforces security invariants without ever logging or leaking secret values.
 */

/**
 * Validates the runtime environment against application requirements.
 * 
 * Rules:
 * - ENCRYPTION_KEY is mandatory in all modes (required by AES-256-GCM token encryption in SQLite).
 * - GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are mandatory in production (NODE_ENV === 'production').
 *   In development, fallback to user-entered client credentials in UI modal is permitted.
 * - API_SECRET is optional (used for Bearer token authorization bypassing).
 * 
 * @param {Object} env - Environment variables object (defaults to process.env)
 * @returns {{ isValid: boolean, errors: string[], warnings: string[], summary: Object }}
 */
export function validateEnvironment(env = process.env) {
  const isProduction = env.NODE_ENV === 'production';
  const errors = [];
  const warnings = [];

  // 1. Validate ENCRYPTION_KEY (Mandatory everywhere)
  if (!env.ENCRYPTION_KEY) {
    errors.push('ENCRYPTION_KEY is required for AES-256 token encryption, but was not found in environment.');
  } else if (env.ENCRYPTION_KEY.trim().length < 16) {
    warnings.push('ENCRYPTION_KEY is shorter than 16 characters. A secure 32+ character key is recommended.');
  }

  // 2. Validate Google OAuth Credentials
  if (isProduction) {
    if (!env.GOOGLE_CLIENT_ID) {
      errors.push('GOOGLE_CLIENT_ID is required in production environment.');
    }
    if (!env.GOOGLE_CLIENT_SECRET) {
      errors.push('GOOGLE_CLIENT_SECRET is required in production environment.');
    }
    if (!env.APP_BASE_URL) {
      warnings.push('APP_BASE_URL is not set in production. OAuth login flow requires APP_BASE_URL (e.g. https://clapclip-lordwillprovide.vercel.app).');
    }
  } else {
    if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
      warnings.push('GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not configured in .env. Running in client-side OAuth credentials fallback mode.');
    }
  }

  // 3. Check for deprecated GOOGLE_REDIRECT_URI
  if (env.GOOGLE_REDIRECT_URI) {
    warnings.push('GOOGLE_REDIRECT_URI is deprecated and ignored. The OAuth redirect URI is derived strictly from APP_BASE_URL (${APP_BASE_URL}/api/callback). Please delete GOOGLE_REDIRECT_URI from your hosting dashboard / .env file.');
  }

  // Sanitized summary with no secrets exposed
  const summary = {
    GOOGLE_CLIENT_ID: env.GOOGLE_CLIENT_ID ? 'CONFIGURED' : 'NOT CONFIGURED',
    GOOGLE_CLIENT_SECRET: env.GOOGLE_CLIENT_SECRET ? 'CONFIGURED' : 'NOT CONFIGURED',
    ENCRYPTION_KEY: env.ENCRYPTION_KEY ? 'CONFIGURED' : 'NOT CONFIGURED',
    API_SECRET: env.API_SECRET ? 'CONFIGURED' : 'OPTIONAL (NOT SET)',
    YTDLP_COOKIES: env.YTDLP_COOKIES ? 'CONFIGURED' : 'OPTIONAL (NOT SET)',
    DATABASE_PATH: env.DATABASE_PATH || 'DEFAULT (clipper.db)',
    NODE_ENV: env.NODE_ENV || 'development',
    PORT: env.PORT || '5173'
  };

  return {
    isValid: errors.length === 0,
    errors,
    warnings,
    summary
  };
}

/**
 * Asserts environment validity on startup.
 * Throws clean, formatted error without dumping sensitive stack traces.
 */
export function assertValidEnvironment(env = process.env) {
  const result = validateEnvironment(env);

  if (result.warnings.length > 0) {
    result.warnings.forEach(w => console.warn(`[CONFIG WARNING] ${w}`));
  }

  if (!result.isValid) {
    console.error('\n===============================================================');
    console.error('[CONFIG VALIDATION ERROR] Missing Required Environment Variables:');
    result.errors.forEach(err => console.error(`  - ${err}`));
    console.error('Please configure the required variables in your .env file.');
    console.error('See .env.example for documentation on required configuration.');
    console.error('===============================================================\n');
    throw new Error(`Environment validation failed: ${result.errors.join('; ')}`);
  }

  return result;
}
