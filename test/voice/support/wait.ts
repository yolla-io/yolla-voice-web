/** Polls `condition` in real time (every 5 ms) until it holds; the engine's own timers run on the `TestClock`. */
export async function waitUntil(condition: () => boolean, message = 'condition not met', timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`test_timeout: ${message}`);
}

export const sleepReal = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
