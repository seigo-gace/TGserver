export type TopicProvisionAttemptState =
  | "REQUESTED"
  | "NOT_COMMITTED"
  | "CREATED"
  | "ACTIVATED"
  | "AMBIGUOUS";

export type TopicProvisionAttempt = {
  attemptId: string;
  topicGenerationId: string;
  routeId: string;
  groupId: string;
  reservationKey: string;
  providerId: string;
  botSlotId: string;
  chatId: string;
  topicName: string;
  state: TopicProvisionAttemptState;
  attemptCount: number;
  messageThreadId?: number;
  lastErrorCode?: string;
  createdAt: string;
  updatedAt: string;
};

export type TopicProvisionStartResult = {
  createAllowed: boolean;
  attempt: TopicProvisionAttempt;
};

export type BeginTopicProvisionInput = {
  topicGenerationId: string;
  routeId: string;
  groupId: string;
  reservationKey: string;
  topicName: string;
  attemptId?: string;
};

export interface TopicProvisioningJournal {
  begin(input: BeginTopicProvisionInput): Promise<TopicProvisionStartResult>;
  retryNotCommitted(attemptId: string): Promise<TopicProvisionStartResult>;
  recordCreated(attemptId: string, messageThreadId: number): Promise<TopicProvisionAttempt>;
  markNotCommitted(attemptId: string, errorCode: string): Promise<TopicProvisionAttempt>;
  markAmbiguous(
    attemptId: string,
    errorCode: string,
    messageThreadId?: number,
  ): Promise<TopicProvisionAttempt>;
  markActivated(attemptId: string): Promise<TopicProvisionAttempt>;
  listReconciliationCandidates(limit: number): Promise<TopicProvisionAttempt[]>;
}
