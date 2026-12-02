import 'reflect-metadata';
import * as bcrypt from 'bcryptjs';
import { AppDataSource } from '../src/config/data-source';
import { AdminUser } from '../src/modules/admin-auth/entities/admin-user.entity';

/**
 * Bootstrap the FIRST platform-admin account (admin.vewport.com).
 *
 * There is no public admin sign-up — the initial admin is seeded here from
 * env, and every further admin is created from inside the console by an
 * existing admin. IDEMPOTENT: a no-op once ANY admin row exists, so it is safe
 * to run on every deploy.
 *
 *   ADMIN_BOOTSTRAP_EMAIL=fixture-account-2@example.invalid \
 *   ADMIN_BOOTSTRAP_PASSWORD='<≥12 chars>' \
 *   ADMIN_BOOTSTRAP_NAME='Platform Owner' \
 *   pnpm --filter @vewport/api seed:admin
 *
 * The seeded admin signs in with this password (behind the Cloudflare Zero
 * Trust email-OTP gate) and is immediately required to arm TOTP.
 */
const BCRYPT_ROUNDS = 12;

async function main(): Promise<void> {
  const email = (process.env.ADMIN_BOOTSTRAP_EMAIL ?? '').toLowerCase().trim();
  const password = process.env.ADMIN_BOOTSTRAP_PASSWORD ?? '';
  const displayName = (process.env.ADMIN_BOOTSTRAP_NAME ?? 'Platform Admin').trim();

  if (!email || !password) {
    // eslint-disable-next-line no-console
    console.error(
      'seed-admin: set ADMIN_BOOTSTRAP_EMAIL and ADMIN_BOOTSTRAP_PASSWORD to seed the first admin.',
    );
    process.exit(1);
    return;
  }
  if (password.length < 12) {
    // eslint-disable-next-line no-console
    console.error('seed-admin: ADMIN_BOOTSTRAP_PASSWORD must be at least 12 characters.');
    process.exit(1);
    return;
  }
  // In PRODUCTION, refuse a committed dev-default / placeholder password — it
  // must be operator-generated, never the docker-compose dev value. In dev we
  // allow the known dev password so local seeding/testing works.
  if (process.env.NODE_ENV === 'production') {
    const weakMarkers = ['change-in-production', 'dev-admin-password', 'your-super-secret'];
    const lowered = password.toLowerCase();
    if (weakMarkers.some((marker) => lowered.includes(marker))) {
      // eslint-disable-next-line no-console
      console.error(
        'seed-admin: ADMIN_BOOTSTRAP_PASSWORD looks like a committed placeholder/dev default — set a unique, operator-generated password before seeding in production.',
      );
      process.exit(1);
      return;
    }
  }

  await AppDataSource.initialize();
  try {
    const repo = AppDataSource.getRepository(AdminUser);
    const existing = await repo.count();
    if (existing > 0) {
      // eslint-disable-next-line no-console
      console.log(
        'seed-admin: ' + existing + ' admin account(s) already exist — no-op.',
      );
      return;
    }
    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    const created = await repo.save(
      repo.create({
        email,
        passwordHash,
        displayName,
        isActive: true,
        totpEnabled: false,
      }),
    );
    // eslint-disable-next-line no-console
    console.log(
      'seed-admin: created first platform admin ' +
        created.id +
        ' (' +
        email +
        '). Sign in and arm TOTP immediately.',
    );
  } finally {
    await AppDataSource.destroy();
  }
}

main().catch((err: unknown) => {
  // eslint-disable-next-line no-console
  console.error('seed-admin failed:', err);
  process.exit(1);
});
