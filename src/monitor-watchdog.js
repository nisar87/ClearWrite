export function createMonitorWatchdog(onTimeout, { timers = globalThis, timeoutMs = 15000, startMs = timeoutMs } = {}) {
  let timer;
  let stopped = false;
  let generation = 0;
  const arm = (wait) => {
    if (stopped) return;
    timers.clearTimeout(timer);
    const current = ++generation;
    timer = timers.setTimeout(() => {
      if (stopped || current !== generation) return;
      stopped = true;
      onTimeout();
    }, wait);
    timer?.unref?.();
  };
  const ping = () => arm(timeoutMs);
  // Starting can take long on a busy PC; restarting the reader then would only make it worse.
  arm(startMs);
  return { ping, stop() { stopped = true; timers.clearTimeout(timer); } };
}
