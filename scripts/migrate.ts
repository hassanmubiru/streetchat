import { resolve } from 'node:path';
import { StreetMigrationRunner } from 'streetjs';
import { loadConfig } from '../src/core/config.js';
import { createDatabase } from '../src/infra/db.js';

const MIGRATIONS_DIR = resolve(process.cwd(), 'migrations');

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const downIndex = args.indexOf('--down');
  const steps = downIndex >= 0 ? Number(args[downIndex + 1] ?? '1') || 1 : undefined;

  loadConfig();
  const db = createDatabase();
  await db.initialize();

  const runner = new StreetMigrationRunner(db.pool);
  if (steps !== undefined) {
    await runner.rollback(MIGRATIONS_DIR, steps);
  } else {
    await runner.run(MIGRATIONS_DIR);
  }

  await db.close();
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('[migrate] failed', err);
  process.exit(1);
});
