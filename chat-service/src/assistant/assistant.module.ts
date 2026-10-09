import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AssistantController } from './assistant.controller';
import { AssistantService } from './assistant.service';
import { GeminiClient } from './llm/gemini.client';
import { AssistantConversation, AssistantConversationSchema } from './schemas/assistant-conversation.schema';
import { AssistantAction, AssistantActionSchema } from './actions/assistant-action.schema';
import { AssistantActionsService } from './actions/assistant-actions.service';
import { AssistantFile, AssistantFileSchema } from './files/assistant-file.schema';
import { AssistantFilesService } from './files/assistant-files.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: AssistantConversation.name, schema: AssistantConversationSchema },
      { name: AssistantAction.name, schema: AssistantActionSchema },
      { name: AssistantFile.name, schema: AssistantFileSchema },
    ]),
  ],
  controllers: [AssistantController],
  providers: [AssistantService, GeminiClient, AssistantActionsService, AssistantFilesService],
})
export class AssistantModule {}
