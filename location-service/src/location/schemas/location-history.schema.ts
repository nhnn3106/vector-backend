import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

@Schema({ timestamps: true })
export class LocationHistory extends Document {
  @Prop({ required: true })
  driverId: string;

  @Prop({ type: { type: String, enum: ['Point'], default: 'Point' }, coordinates: { type: [Number], required: true } })
  location: {
    type: string;
    coordinates: number[]; // [longitude, latitude]
  };

  @Prop()
  timestamp: Date;
}

export const LocationHistorySchema = SchemaFactory.createForClass(LocationHistory);
// Index for geospatial queries if needed in Mongo
LocationHistorySchema.index({ location: '2dsphere' });
LocationHistorySchema.index({ driverId: 1, timestamp: -1 });
