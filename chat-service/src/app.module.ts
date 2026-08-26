import { Module } from '@nestjs/common';
import { ChatGateway } from './chat/chat.gateway';
import { ChatService } from './chat/chat.service';

@Module({
  imports: [], // Add MongooseModule here when ready
  controllers: [],
  providers: [ChatGateway, ChatService],
})
export class AppModule {}
