import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Extend the invoice fence to every field the current-subscription writer owns. */
export class SubscriptionBillingEpoch1727400000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await this.install(runner, ['stripe_customer_id', 'stripe_subscription_id', 'past_due_since', 'dunning_stage', 'plan', 'limits',
      'stripe_price_id', 'screen_addon_quantity', 'free_expires_at', 'content_purge_at', 'content_purged_at', 'createdAt', 'billing_dunning_epoch']);
  }

  async down(runner: QueryRunner): Promise<void> {
    await this.install(runner, ['stripe_customer_id', 'stripe_subscription_id', 'past_due_since', 'dunning_stage', 'plan', 'limits', 'billing_dunning_epoch']);
  }

  private async install(runner: QueryRunner, columns: readonly string[]): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Subscription compare-token update requires a transaction');
    await runner.query('LOCK TABLE public.organizations IN SHARE ROW EXCLUSIVE MODE');
    const tuple = (side: 'NEW' | 'OLD'): string => columns.map(column => side + '."' + column + '"').join(', ');
    await runner.query(`CREATE OR REPLACE FUNCTION public.vewport_rotate_billing_dunning_epoch_v1()
      RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
      BEGIN
        IF TG_OP <> 'UPDATE' OR TG_TABLE_NAME <> 'organizations' THEN
          RAISE EXCEPTION 'Unsupported billing compare source' USING ERRCODE = '23514';
        END IF;
        IF ROW(${tuple('NEW')}) IS DISTINCT FROM ROW(${tuple('OLD')}) THEN
          NEW.billing_dunning_epoch := gen_random_uuid();
        ELSE
          NEW.billing_dunning_epoch := OLD.billing_dunning_epoch;
        END IF;
        RETURN NEW;
      END $$`);
  }
}
