/**
 * Step 2：FIFO 公平读写锁
 *
 * 调度规则：
 * - 连续的读请求（isConcurrencySafe: true）可并发执行；
 * - 写请求（isConcurrencySafe: false）必须等所有进行中的读/写完成后独占执行；
 * - 按 FIFO 排队：一旦队头有写请求在等，后续新来的读请求排在写请求之后，避免写饥饿。
 *
 * 与双工具代理的配合：
 * 锁下沉到「真实目标工具」执行时获取，call_tool 外层不加静态锁，从而彻底杜绝嵌套死锁。
 */

interface LockWaiter {
  type: "read" | "write";
  resolve: () => void;
}

export class FairRWLock {
  private activeReaders = 0;
  private writerActive = false;
  private queue: LockWaiter[] = [];

  private acquire(type: "read" | "write"): Promise<void> {
    return new Promise<void>((resolve) => {
      this.queue.push({ type, resolve });
      this.dispatch();
    });
  }

  private release(type: "read" | "write"): void {
    if (type === "read") {
      this.activeReaders--;
    } else {
      this.writerActive = false;
    }
    this.dispatch();
  }

  private dispatch(): void {
    while (this.queue.length > 0) {
      const head = this.queue[0];
      if (head.type === "read") {
        if (this.writerActive) break;
        this.queue.shift();
        this.activeReaders++;
        head.resolve();
      } else {
        if (this.writerActive || this.activeReaders > 0) break;
        this.queue.shift();
        this.writerActive = true;
        head.resolve();
        break; // 写锁独占，后续请求等本次写锁释放后再调度
      }
    }
  }

  /** 在共享锁（并发）下执行任务 */
  async withReadLock<T>(task: () => Promise<T>): Promise<T> {
    await this.acquire("read");
    try {
      return await task();
    } finally {
      this.release("read");
    }
  }

  /** 在独占锁（串行）下执行任务 */
  async withWriteLock<T>(task: () => Promise<T>): Promise<T> {
    await this.acquire("write");
    try {
      return await task();
    } finally {
      this.release("write");
    }
  }
}
