import { signal } from "nsh";

export interface VerificationTask {
  id: number;
  imageUrl: string;
  resolve: (code: string) => void;
  reject: (error: Error) => void;
}

let nextId = 1;
const tasks = signal<VerificationTask[]>([]);

export function pendingVerificationTasks(): VerificationTask[] {
  return tasks();
}

export function requestVerificationCode(imageUrl: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    tasks.set([...tasks(), { id, imageUrl, resolve, reject }]);
  });
}

export function finishVerificationTask(id: number, code: string): void {
  const current = tasks();
  const task = current.find((item) => item.id === id);
  if (!task) return;
  tasks.set(current.filter((item) => item.id !== id));
  task.resolve(code);
}

export function cancelVerificationTask(id: number, message: string): void {
  const current = tasks();
  const task = current.find((item) => item.id === id);
  if (!task) return;
  tasks.set(current.filter((item) => item.id !== id));
  task.reject(new Error(message));
}
