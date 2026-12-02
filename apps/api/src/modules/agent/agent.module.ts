import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SweepsModule } from '../../common/sweeps/sweeps.module';
import { StorageUsageModule } from '../../common/storage-usage/storage-usage.module';
import { LimitsModule } from '../../common/limits/limits.module';
import { ApiKeysModule } from '../api-keys/api-keys.module';
import { AuthModule } from '../auth/auth.module';
import { DesignsModule } from '../designs/designs.module';
import { MediaModule } from '../media/media.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { ScreensModule } from '../screens/screens.module';
import { AgentController } from './agent.controller';
import { AgentOperationsController } from './agent-operations.controller';
import { AgentOperationsService } from './agent-operations.service';
import { AgentOperation } from './entities/agent-operation.entity';
import { PublicationResourceRevision } from './entities/publication-resource-revision.entity';
import { PublicationRevisionsService } from './publication-revisions.service';
import { AgentDesignDraft } from './entities/agent-design-draft.entity';
import { AgentPublicationPlan } from './entities/agent-publication-plan.entity';
import { AgentPublicationPlansService } from './agent-publication-plans.service';
import { PublicationPlanContextService } from './publication-plan-context.service';
import { AgentPublicationPlansController } from './agent-publication-plans.controller';
import { AgentPublicationReviewsController } from './agent-publication-reviews.controller';
import { AgentPublicationDecision } from './entities/agent-publication-decision.entity';
import { AgentPublicationDecisionsService } from './agent-publication-decisions.service';
import { AgentPublicationCommit } from './entities/agent-publication-commit.entity';
import { AgentPublicationDelivery } from './entities/agent-publication-delivery.entity';
import { AgentPublicationExecutionsService } from './agent-publication-executions.service';
import { AgentPublicationDeliveryService } from './agent-publication-delivery.service';
import { CompositionsModule } from '../compositions/compositions.module';
import { AgentPublicationRestoresService } from './agent-publication-restores.service';
import { AgentRestorePlansController } from './agent-restore-plans.controller';
import { AgentRestoreReviewsController } from './agent-restore-reviews.controller';

/**
 * Agent content delegates to existing domain services. Operation metadata is
 * owned here to provide scoped durable identity/recovery before content work. Its
 * class-level DualAuthGuard is what lets an X-API-Key in (the per-resource
 * controllers' class-level JwtAuthGuard would 401 a key first). Guard deps come
 * from ApiKeysModule (DualAuthGuard + ApiKeyGuard) + AuthModule (JwtAuthGuard) +
 * OrganizationsModule (TenantGuard) + LimitsModule (LimitsGuard); ScopesGuard +
 * RolesGuard need only the global Reflector.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([AgentOperation, PublicationResourceRevision, AgentDesignDraft, AgentPublicationPlan, AgentPublicationDecision, AgentPublicationCommit, AgentPublicationDelivery]),
    SweepsModule,
    StorageUsageModule,
    ScreensModule,
    CompositionsModule,
    MediaModule,
    DesignsModule,
    LimitsModule,
    forwardRef(() => ApiKeysModule),
    forwardRef(() => AuthModule),
    forwardRef(() => OrganizationsModule),
  ],
  controllers: [AgentController, AgentOperationsController, AgentPublicationPlansController, AgentPublicationReviewsController, AgentRestorePlansController, AgentRestoreReviewsController],
  providers: [AgentOperationsService, PublicationRevisionsService, AgentPublicationPlansService, PublicationPlanContextService, AgentPublicationDecisionsService, AgentPublicationExecutionsService, AgentPublicationDeliveryService, AgentPublicationRestoresService],
  exports: [AgentOperationsService, PublicationRevisionsService],
})
export class AgentModule {}
