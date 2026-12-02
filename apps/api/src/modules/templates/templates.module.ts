import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { LimitsModule } from '../../common/limits/limits.module';
import { AuthModule } from '../auth/auth.module';
import { Design } from '../designs/entities/design.entity';
import { DesignsModule } from '../designs/designs.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { Template } from './entities/template.entity';
import { TemplatesController } from './templates.controller';
import { TemplatesService } from './templates.service';

@Module({
  imports: [
    // Register `Design` in addition to `Template` so the service can
    // verify the source design's tenant ownership when the designer
    // calls "Save as template..." (Session 6.2 Track A).
    TypeOrmModule.forFeature([Template, Design]),
    // Provides LimitsGuard's repository/service dependencies so the
    // create-design endpoint can enforce the designs quota.
    LimitsModule,
    forwardRef(() => AuthModule),
    forwardRef(() => OrganizationsModule),
    forwardRef(() => DesignsModule),
  ],
  controllers: [TemplatesController],
  providers: [TemplatesService],
  exports: [TemplatesService],
})
export class TemplatesModule {}
