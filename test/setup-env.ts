// Runs before the e2e suite. Point the app at the test database and give it a throwaway secret.
process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://postgres@127.0.0.1:5432/ledger_test';
process.env.JWT_SECRET = process.env.JWT_SECRET ?? 'test-only-secret-do-not-use-in-production';
process.env.JWT_EXPIRES_IN_SECONDS = '3600';
