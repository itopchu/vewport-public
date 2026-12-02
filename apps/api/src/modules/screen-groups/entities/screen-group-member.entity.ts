import {
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';
import { ScreenGroup } from './screen-group.entity';

@Entity('screen_group_members')
@Index('IDX_screen_group_members_screen_id', ['screenId'])
export class ScreenGroupMember {
  @PrimaryColumn({ name: 'group_id', type: 'uuid' })
  groupId!: string;

  @PrimaryColumn({ name: 'screen_id', type: 'uuid' })
  screenId!: string;

  @ManyToOne(() => ScreenGroup, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'group_id' })
  group!: ScreenGroup;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
