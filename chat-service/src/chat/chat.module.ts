import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ChatMessage, ChatMessageSchema } from './schemas/chat-message.schema';
import { ChatGateway } from './chat.gateway';
import { ChatService } from './chat.service';
import { ChatController } from './chat.controller';
import { OrderParticipantsService } from './order-participants.service';
import { RabbitmqPublisherService } from './rabbitmq-publisher.service';
import { CallService } from './call.service';
import { IncidentParticipantsService } from './incident-participants.service';

@Module({
  imports: [MongooseModule.forFeature([{ name: ChatMessage.name, schema: ChatMessageSchema }])],
  controllers: [ChatController],
  providers: [ChatGateway, ChatService, OrderParticipantsService, IncidentParticipantsService, RabbitmqPublisherService, CallService],
})
export class ChatModule {}
