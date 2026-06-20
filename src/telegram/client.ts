import TelegramBot from "node-telegram-bot-api";
import { config } from "../config";

export const bot = new TelegramBot(config.telegram.botToken, { polling: false });

export async function sendToTopic(
  chatId: string, topicId: number, text: string,
): Promise<number> {
  const msg = await bot.sendMessage(chatId, text, { message_thread_id: topicId });
  return msg.message_id;
}
