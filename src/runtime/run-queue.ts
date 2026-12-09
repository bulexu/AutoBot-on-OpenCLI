export class RunQueue {
  private active = 0;
  private waiting: (() => void)[] = [];

  private readonly limit: number;

  constructor(limit = 4) {
    this.limit = limit;
    if (!Number.isInteger(limit) || limit < 1) throw new Error('Invalid concurrency limit');
  }

  async run<T>(action: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) await new Promise<void>((resolve) => this.waiting.push(resolve));
    else this.active++;
    try {
      return await action();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }
}
