import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { OrganizationsModule } from '../organizations/organizations.module';
import { ScreenGroupMember } from './entities/screen-group-member.entity';
import { ScreenGroup } from './entities/screen-group.entity';
import { ScreenGroupsController } from './screen-groups.controller';
import { ScreenGroupsService } from './screen-groups.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([ScreenGroup, ScreenGroupMember]),
    forwardRef(() => OrganizationsModule),
  ],
  controllers: [ScreenGroupsController],
  providers: [ScreenGroupsService],
  exports: [ScreenGroupsService, TypeOrmModule],
})
export class ScreenGroupsModule {}
