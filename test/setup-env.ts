// Integration tests talk to a real PostgreSQL: the constraints, triggers,
// generated columns and views under test only exist in the database, so there
// is nothing meaningful to assert against a mock.
import 'dotenv/config';

if (!process.env.DATABASE_URL) {
  throw new Error(
    'DATABASE_URL is not set. Start the dev database with `npm run db:start` ' +
      'and apply migrations with `npm run db:deploy`.',
  );
}
