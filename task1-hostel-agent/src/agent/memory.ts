import type OpenAI from "openai";

export class SessionMemory {
  private readonly messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [];

  constructor(systemPrompt: string) {
    this.messages.push({ role: "system", content: systemPrompt });
  }

  append(message: OpenAI.Chat.Completions.ChatCompletionMessageParam): void {
    this.messages.push(message);
  }

  snapshot(): OpenAI.Chat.Completions.ChatCompletionMessageParam[] {
    return [...this.messages];
  }
}
