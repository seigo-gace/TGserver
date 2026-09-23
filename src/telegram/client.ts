import TelegramBot from "node-telegram-bot-api";
import type { Stream } from "stream";
import { config } from "../config";

const bot = new TelegramBot(config.telegram.botToken, { polling: false });

export type TelegramStoredDocument = {
  messageId: number;
  fileId: string;
};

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

export async function sendStorageDocument(
  chatId: string,
  topicId: number,
  document: string | Buffer | Stream,
  fileName: string,
): Promise<TelegramStoredDocument> {
  const msg = await bot.sendDocument(
    chatId,
    document,
    { message_thread_id: topicId },
    { filename: fileName, contentType: "application/octet-stream" },
  );
  const messageId = Number(msg.message_id);
  const fileId = msg.document?.file_id?.trim() ?? "";
  if (!Number.isSafeInteger(messageId) || messageId <= 0 || !fileId) {
    throw new Error("STORAGE_DOCUMENT_REF_INVALID");
  }
  return { messageId, fileId };
}

export function getStorageFileStream(fileId: string): NodeJS.ReadableStream {
  if (!fileId.trim()) throw new Error("TELEGRAM_FILE_ID_REQUIRED");
  return bot.getFileStream(fileId.trim());
}

export async function deleteStorageMessage(chatId: string, messageId: number): Promise<void> {
  try {
    await bot.deleteMessage(chatId, messageId);
  } catch (error) {
    const candidate = error as {
      response?: { body?: { error_code?: number; description?: string } };
    };
    const code = candidate.response?.body?.error_code;
    const description = candidate.response?.body?.description ?? "";
    if (code === 400 && /message to delete not found/i.test(description)) return;
    throw error;
  }
}
