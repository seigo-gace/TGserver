type DynamicModule = Record<string, any>;

const dynamicImport = new Function("specifier", "return import(specifier)") as (specifier: string) => Promise<DynamicModule>;

export interface MtprotoFileTransport {
  sendFile(chatId: string, topicId: number, filePath: string, fileName: string, fileSize: number): Promise<number>;
  downloadFile(chatId: string, messageId: number, outputPath: string): Promise<void>;
  deleteFile(chatId: string, messageId: number): Promise<void>;
}

export class TeleprotoFileTransport implements MtprotoFileTransport {
  private clientPromise?: Promise<any>;

  constructor(
    private readonly apiId: number,
    private readonly apiHash: string,
    private readonly session: string,
    private readonly moduleName = "teleproto",
  ) {}

  private async getClient(): Promise<any> {
    if (!this.apiId || !this.apiHash || !this.session) {
      throw new Error("MTPROTO_STORAGE_NOT_CONFIGURED");
    }
    if (!this.clientPromise) {
      this.clientPromise = (async () => {
        const lib = await dynamicImport(this.moduleName);
        const sessions = await dynamicImport(`${this.moduleName}/sessions`);
        const client = new lib.TelegramClient(
          new sessions.StringSession(this.session),
          this.apiId,
          this.apiHash,
          { connectionRetries: 5 },
        );
        await client.connect();
        if (!(await client.checkAuthorization())) {
          await client.disconnect().catch(() => undefined);
          throw new Error("MTPROTO_SESSION_NOT_AUTHORIZED");
        }
        return client;
      })().catch((error) => {
        this.clientPromise = undefined;
        throw error;
      });
    }
    return this.clientPromise;
  }

  async sendFile(chatId: string, topicId: number, filePath: string, fileName: string, fileSize: number): Promise<number> {
    const client = await this.getClient();
    const uploads = await dynamicImport(`${this.moduleName}/client/uploads`);
    const file = new uploads.CustomFile(fileName, fileSize, filePath);
    const message = await client.sendFile(chatId, {
      file,
      forceDocument: true,
      fileSize,
      topMsgId: topicId,
      silent: true,
    });
    const messageId = Number(message?.id);
    if (!Number.isSafeInteger(messageId) || messageId <= 0) throw new Error("MTPROTO_MESSAGE_ID_INVALID");
    return messageId;
  }

  async downloadFile(chatId: string, messageId: number, outputPath: string): Promise<void> {
    const client = await this.getClient();
    const messages = await client.getMessages(chatId, { ids: messageId });
    const message = messages?.[0];
    if (!message || Number(message.id) !== messageId) throw new Error("MTPROTO_MESSAGE_NOT_FOUND");
    await client.downloadMedia(message, outputPath);
  }

  async deleteFile(chatId: string, messageId: number): Promise<void> {
    const client = await this.getClient();
    await client.deleteMessages(chatId, [messageId], { revoke: true });
  }
}
