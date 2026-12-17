export interface FileSnapshot { path: string; content: string; hash: string }
export interface ChangeCommand { operationId: string; expectedRevision: string; files: readonly { path: string; content: string }[] }
export interface ChangeReceipt { operationId: string; revision: string; duplicate: boolean; outcome: 'succeeded' | 'partial'; written: string[]; error?: string }
export interface Workspace {
  listFiles(): Promise<{ revision: string; files: string[] }>;
  readFiles(paths: readonly string[]): Promise<FileSnapshot[]>;
  applyChanges(command: ChangeCommand): Promise<ChangeReceipt>;
  findOperation(operationId: string): Promise<ChangeReceipt | undefined>;
}
