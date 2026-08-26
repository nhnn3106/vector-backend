import { Entity, PrimaryColumn, Column } from 'typeorm';

@Entity('zones')
export class Zone {
  @PrimaryColumn('varchar')
  id: string;

  @Column({ name: 'zone_name', type: 'varchar' })
  zoneName: string;

  @Column({ name: 'polygon_geometry', type: 'text', nullable: true })
  polygonGeometry: string | null;

  @Column({ type: 'varchar', default: 'ACTIVE' }) // ACTIVE, INACTIVE
  status: string;
}
