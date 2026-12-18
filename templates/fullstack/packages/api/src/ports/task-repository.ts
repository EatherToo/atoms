import type { Change, Task } from "@app/contracts";
export interface TaskRepository {
  health(): Promise<void>;
  list(): Promise<Task[]>;
  add(task: Task): Promise<Task>;
  update(id: string, patch: Change): Promise<Task | null>;
  remove(id: string): Promise<boolean>;
}
