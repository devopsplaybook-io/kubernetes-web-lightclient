import {
  IsRequestQueueFullError,
  RequestQueue,
  RequestQueueFullError,
  RequestQueueGetInstance,
  RequestQueueReconfigure,
} from "./RequestQueue";

describe("RequestQueue", () => {
  let queue: RequestQueue;

  beforeEach(() => {
    queue = new RequestQueue(2, 5000); // max 2 concurrent, 5s timeout
  });

  test("should execute a single request and return the result", async () => {
    const result = await queue.execute(
      null,
      () => Promise.resolve("hello"),
    );
    expect(result).toBe("hello");
  });

  test("should execute requests in order", async () => {
    const order: number[] = [];

    const p1 = queue.execute(null, async () => {
      order.push(1);
      return "a";
    });

    const p2 = queue.execute(null, async () => {
      order.push(2);
      return "b";
    });

    await Promise.all([p1, p2]);
    // With max 2 concurrency, both start immediately
    expect(order).toContain(1);
    expect(order).toContain(2);
  });

  test("should limit concurrency to maxConcurrency", async () => {
    const maxConcurrency = 2;
    queue.setMaxConcurrency(maxConcurrency);

    let concurrent = 0;
    let maxSeen = 0;

    const makeRequest = () =>
      queue.execute(null, async () => {
        concurrent++;
        maxSeen = Math.max(maxSeen, concurrent);
        await new Promise((resolve) => setTimeout(resolve, 100));
        concurrent--;
        return "done";
      });

    // Start 4 requests concurrently
    await Promise.all([makeRequest(), makeRequest(), makeRequest(), makeRequest()]);

    // Max concurrent should not exceed maxConcurrency
    expect(maxSeen).toBeLessThanOrEqual(maxConcurrency);
  });

  test("should deduplicate requests with the same key", async () => {
    let executionCount = 0;

    const makeRequest = () =>
      queue.execute("my-key", async () => {
        executionCount++;
        await new Promise((resolve) => setTimeout(resolve, 50));
        return "result";
      });

    // Start two requests with the same key simultaneously
    const [r1, r2] = await Promise.all([makeRequest(), makeRequest()]);

    expect(r1).toBe("result");
    expect(r2).toBe("result");
    // The function should only have been called once due to dedup
    expect(executionCount).toBe(1);
  });

  test("should not deduplicate requests without a key", async () => {
    let executionCount = 0;

    const makeRequest = () =>
      queue.execute(null, async () => {
        executionCount++;
        await new Promise((resolve) => setTimeout(resolve, 50));
        return "result";
      });

    await Promise.all([makeRequest(), makeRequest()]);

    // Without dedup key, both should execute
    expect(executionCount).toBe(2);
  });

  test("should reject request on timeout", async () => {
    const fastQueue = new RequestQueue(1, 50); // 50ms timeout

    await expect(
      fastQueue.execute(null, async () => {
        await new Promise((resolve) => setTimeout(resolve, 200));
        return "too late";
      }),
    ).rejects.toThrow("timed out");
  });

  test("should abort the commandGenerator on timeout", async () => {
    const fastQueue = new RequestQueue(1, 50); // 50ms timeout
    let aborted = false;

    await expect(
      fastQueue.execute(null, async (signal) => {
        return new Promise<string>((resolve, reject) => {
          signal.addEventListener("abort", () => {
            aborted = true;
            reject(new Error("cancelled"));
          });
          // Never resolve
          setTimeout(() => resolve("done"), 200);
        });
      }),
    ).rejects.toThrow();

    // Wait a bit for the abort to propagate
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(aborted).toBe(true);
  });

  test("releases the slot and dedupe key when a running request times out even if it never settles", async () => {
    const fastQueue = new RequestQueue(1, 20);
    let generatorCalls = 0;
    let resolveFirst!: (value: string) => void;

    const first = fastQueue.execute("stuck-key", () => {
      generatorCalls++;
      return new Promise<string>((resolve) => {
        resolveFirst = resolve;
      });
    });

    await expect(first).rejects.toThrow("Request timed out after 20ms");
    expect(fastQueue.getActiveCount()).toBe(0);

    let releaseSecond!: (value: string) => void;
    const second = fastQueue.execute("stuck-key", () => {
      generatorCalls++;
      return new Promise<string>((resolve) => {
        releaseSecond = resolve;
      });
    });

    expect(generatorCalls).toBe(2);
    expect(fastQueue.getActiveCount()).toBe(1);
    releaseSecond("fresh");
    await expect(second).resolves.toBe("fresh");
    await new Promise((resolve) => setImmediate(resolve));
    expect(fastQueue.getActiveCount()).toBe(0);

    // A late settlement of the timed-out command must not double-release.
    resolveFirst("late");
    await new Promise((resolve) => setImmediate(resolve));
    expect(fastQueue.getActiveCount()).toBe(0);
  });

  test("starts the next queued request when a running request times out", async () => {
    const fastQueue = new RequestQueue(1, 20);
    const first = fastQueue.execute(
      null,
      () => new Promise<string>(() => {}),
    );
    const second = fastQueue.execute(null, async () => "next", 5000);

    await expect(first).rejects.toThrow("Request timed out after 20ms");
    await expect(second).resolves.toBe("next");
  });

  test("should process queued items after active ones complete", async () => {
    queue.setMaxConcurrency(1); // Process one at a time
    const executionOrder: number[] = [];

    const p1 = queue.execute(null, async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      executionOrder.push(1);
      return "a";
    });

    const p2 = queue.execute(null, async () => {
      executionOrder.push(2);
      return "b";
    });

    await Promise.all([p1, p2]);

    // With concurrency 1, p2 should wait for p1
    expect(executionOrder).toEqual([1, 2]);
  });

  test("should report active and queued counts", () => {
    expect(queue.getActiveCount()).toBe(0);
    expect(queue.getQueuedCount()).toBe(0);
  });

  test("should reject with error when commandGenerator fails", async () => {
    await expect(
      queue.execute(null, () => Promise.reject(new Error("command failed"))),
    ).rejects.toThrow("command failed");
  });

  test("should allow changing max concurrency", () => {
    expect(queue.getMaxConcurrency()).toBe(2);
    queue.setMaxConcurrency(5);
    expect(queue.getMaxConcurrency()).toBe(5);
  });

  test("should deduplicate already active requests with same key", async () => {
    let executionCount = 0;

    const p1 = queue.execute("unique-key", async () => {
      executionCount++;
      await new Promise((resolve) => setTimeout(resolve, 100));
      return "first";
    });

    // Small delay to ensure first request becomes active
    await new Promise((resolve) => setTimeout(resolve, 10));

    const p2 = queue.execute("unique-key", async () => {
      executionCount++;
      return "second";
    });

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toBe("first");
    expect(r2).toBe("first"); // Should get the same result due to dedup
    expect(executionCount).toBe(1);
  });

  test("counts time spent waiting in the queue toward the timeout", async () => {
    const singleQueue = new RequestQueue(1, 5000, 20);
    let releaseActive!: (value: string) => void;
    const active = singleQueue.execute(
      null,
      () =>
        new Promise<string>((resolve) => {
          releaseActive = resolve;
        }),
    );

    let queuedRan = false;
    const queued = singleQueue.execute(
      null,
      async () => {
        queuedRan = true;
        return "queued";
      },
      30,
    );

    // The deadline started at enqueue: it expires while still waiting
    await expect(queued).rejects.toThrow("Request timed out after 30ms");
    expect(queuedRan).toBe(false);
    expect(singleQueue.getQueuedCount()).toBe(0);

    releaseActive("active");
    await expect(active).resolves.toBe("active");
  });

  test("rejects with RequestQueueFullError when the waiting queue is full", async () => {
    const cappedQueue = new RequestQueue(1, 5000, 1);
    let releaseActive!: (value: string) => void;
    const active = cappedQueue.execute(
      null,
      () =>
        new Promise<string>((resolve) => {
          releaseActive = resolve;
        }),
    );
    const queued = cappedQueue.execute(null, async () => "queued");

    const overflow = cappedQueue.execute(null, async () => "overflow");
    await expect(overflow).rejects.toBeInstanceOf(RequestQueueFullError);
    await expect(overflow).rejects.toMatchObject({
      code: "REQUEST_QUEUE_FULL",
      statusCode: 429,
    });
    expect(IsRequestQueueFullError(await overflow.catch((e) => e))).toBe(true);
    expect(cappedQueue.getQueuedCount()).toBe(1);

    releaseActive("active");
    await expect(active).resolves.toBe("active");
    await expect(queued).resolves.toBe("queued");
  });

  test("lets deduplicated joins through even when the queue is full", async () => {
    const cappedQueue = new RequestQueue(1, 5000, 1);
    let releaseActive!: (value: string) => void;
    const active = cappedQueue.execute(
      "active-key",
      () =>
        new Promise<string>((resolve) => {
          releaseActive = resolve;
        }),
    );
    const queued = cappedQueue.execute("queued-key", async () => "queued");

    const joinActive = cappedQueue.execute("active-key", async () => "nope");
    const joinQueued = cappedQueue.execute("queued-key", async () => "nope");
    expect(joinActive).toBe(active);
    expect(joinQueued).toBe(queued);

    releaseActive("active");
    await expect(active).resolves.toBe("active");
    await expect(queued).resolves.toBe("queued");
    await expect(joinActive).resolves.toBe("active");
    await expect(joinQueued).resolves.toBe("queued");
  });

  test("setDefaultTimeout applies to newly enqueued requests", async () => {
    queue.setDefaultTimeout(30);

    await expect(
      queue.execute(null, async () => {
        await new Promise((resolve) => setTimeout(resolve, 200));
        return "too late";
      }),
    ).rejects.toThrow("Request timed out after 30ms");
    expect(queue.getDefaultTimeout()).toBe(30);
  });

  test("setMaxQueueLength rejects new requests at the new cap", async () => {
    const cappedQueue = new RequestQueue(1, 5000, 20);
    let releaseActive!: (value: string) => void;
    const active = cappedQueue.execute(
      null,
      () =>
        new Promise<string>((resolve) => {
          releaseActive = resolve;
        }),
    );
    cappedQueue.setMaxQueueLength(0);

    await expect(cappedQueue.execute(null, async () => "overflow")).rejects.toBeInstanceOf(
      RequestQueueFullError,
    );
    expect(cappedQueue.getMaxQueueLength()).toBe(0);

    releaseActive("active");
    await expect(active).resolves.toBe("active");
  });

  test("RequestQueueReconfigure mutates the existing singleton and keeps it", async () => {
    const first = RequestQueueReconfigure(2, 5000, 20);
    expect(RequestQueueGetInstance()).toBe(first);

    const second = RequestQueueReconfigure(3, 7000, 10);
    expect(second).toBe(first);
    expect(first.getMaxConcurrency()).toBe(3);
    expect(first.getDefaultTimeout()).toBe(7000);
    expect(first.getMaxQueueLength()).toBe(10);
  });

  test("RequestQueueReconfigure creates the singleton when absent", () => {
    // The first call in this file may reuse an instance created by another
    // test; assert the returned singleton is the module one either way.
    const queueFromReconfigure = RequestQueueReconfigure(4, 9000, 5);
    expect(queueFromReconfigure).toBe(RequestQueueGetInstance());
    expect(queueFromReconfigure.getMaxConcurrency()).toBe(4);
    expect(queueFromReconfigure.getDefaultTimeout()).toBe(9000);
    expect(queueFromReconfigure.getMaxQueueLength()).toBe(5);
  });
});
