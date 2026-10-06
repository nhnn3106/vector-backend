import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AssistantController } from './assistant.controller';
import { AssistantService } from './assistant.service';
import { GeminiClient } from './llm/gemini.client';
import { AssistantConversation, AssistantConversationSchema } from './schemas/assistant-conversation.schema';

@Module({
  imports: [
    MongooseModule.forFeature([{ name: AssistantConversation.name, schema: AssistantConversationSchema }]),
  ],
  controllers: [AssistantController],
  providers: [AssistantService, GeminiClient],
})
export class AssistantModule {}
