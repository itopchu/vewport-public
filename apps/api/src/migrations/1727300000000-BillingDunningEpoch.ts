import { TableColumn, type MigrationInterface, type QueryRunner } from 'typeorm';

/** Independent billing CAS, leaving publication revision write authority unchanged. */
export class BillingDunningEpoch1727300000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Billing compare-token installation requires a transaction');
    await runner.addColumn('organizations', new TableColumn({ name: 'billing_dunning_epoch', type: 'uuid',
      isNullable: false, default: 'gen_random_uuid()' }));
    await runner.query(`CREATE FUNCTION public.vewport_rotate_billing_dunning_epoch_v1()
      RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
      BEGIN
        IF TG_OP <> 'UPDATE' OR TG_TABLE_NAME <> 'organizations' THEN
          RAISE EXCEPTION 'Unsupported billing compare source' USING ERRCODE = '23514';
        END IF;
        IF ROW(NEW.stripe_customer_id, NEW.stripe_subscription_id, NEW.past_due_since,
               NEW.dunning_stage, NEW.plan, NEW.limits, NEW.billing_dunning_epoch)
           IS DISTINCT FROM
           ROW(OLD.stripe_customer_id, OLD.stripe_subscription_id, OLD.past_due_since,
               OLD.dunning_stage, OLD.plan, OLD.limits, OLD.billing_dunning_epoch) THEN
          -- Never restore a caller's old token, including a stale ORM snapshot.
          NEW.billing_dunning_epoch := gen_random_uuid();
        ELSE
          NEW.billing_dunning_epoch := OLD.billing_dunning_epoch;
        END IF;
        RETURN NEW;
      END $$`);
    await runner.query(`CREATE TRIGGER vewport_billing_dunning_epoch_update BEFORE UPDATE ON public.organizations
      FOR EACH ROW EXECUTE FUNCTION public.vewport_rotate_billing_dunning_epoch_v1()`);
  }

  async down(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Billing compare-token removal requires a transaction');
    await runner.query('LOCK TABLE public.organizations IN ACCESS EXCLUSIVE MODE');
    await runner.query('DROP TRIGGER vewport_billing_dunning_epoch_update ON public.organizations');
    await runner.query('DROP FUNCTION public.vewport_rotate_billing_dunning_epoch_v1()');
    await runner.dropColumn('organizations', 'billing_dunning_epoch');
  }
}
