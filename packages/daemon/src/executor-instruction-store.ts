export type ExecutorInstructionRecord = {
  executorId: string;
  instruction: string;
  updatedAt: string;
};

export class ExecutorInstructionStore {
  private readonly records = new Map<string, ExecutorInstructionRecord>();

  get(executorId: string): ExecutorInstructionRecord | undefined {
    return this.records.get(executorId);
  }

  set(executorId: string, instruction: string, at: Date = new Date()): ExecutorInstructionRecord {
    const record: ExecutorInstructionRecord = {
      executorId,
      instruction,
      updatedAt: at.toISOString()
    };

    this.records.set(executorId, record);
    return record;
  }
}
