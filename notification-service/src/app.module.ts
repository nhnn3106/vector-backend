import { Module } from '@nestjs/common';
import { NotificationController } from './notification/notification.controller';
import { FirebaseService } from './firebase/firebase.service';

@Module({
  imports: [],
  controllers: [NotificationController],
  providers: [FirebaseService],
})
export class AppModule {}
