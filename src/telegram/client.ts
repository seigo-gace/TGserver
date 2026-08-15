import TelegramBot from "node-telegram-bot-api";
import { config } from "../config";

const bot = new TelegramBot(config.telegram.botToken, { polling: false });

export async function sendToTopic(
  chatId: string, topicId: number, text: string,
): Promise<number> {
  const msg = await bot.sendMessage(chatId, text, { message_thread_id: topicId });
  return msg.message_id;
}

export async function createUserStorageTopic(chatId: string, topicName: string): Promise<number> {
  const topic = await bot.createForumTopic(chatId, topicName);
  const topicId = Number(topic.message_thread_id);
  if (!Number.isSafeInteger(topicId) || topicId <= 0) throw new Error("USER_TOPIC_CREATE_INVALID");
  return topicId;
}
