import { configureJest } from './jest.shared.ts';
import { getTestDatabaseUrl } from './src/tests/helpers/testDatabase.ts';
import { loadTestEnvironment } from './src/tests/helpers/environment.ts';

loadTestEnvironment();
process.env.DATABASE_URL = getTestDatabaseUrl();
process.env.SKIP_ENV_VALIDATION = '1';
// Tests use the local upload directory and must never touch a configured Supabase bucket.
// Empty strings, not delete: Next's Jest env loader would restore deleted keys from .env.
process.env.SUPABASE_URL = '';
process.env.SUPABASE_SECRET_KEY = '';
// Keep schedules deterministic because skipped env validation also skips Zod defaults.
process.env.RECURRENCE_TIME = '00:00';

const integrationJestConfig = () =>
  configureJest({
    setupFilesAfterEnv: ['<rootDir>/src/tests/setup/integration.ts'],
    testEnvironment: 'node',
    testMatch: ['<rootDir>/src/tests/integration/**/*.{test,spec}.{ts,tsx}'],
    maxWorkers: 1,
  });

export default integrationJestConfig;
