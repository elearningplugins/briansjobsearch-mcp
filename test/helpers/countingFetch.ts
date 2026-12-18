/** Preload for child-process tests: every fetch prints a marker to stderr and answers 404 shortly after, so a sweep keeps moving and no request ever leaves the machine. */
globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) => {
  process.stderr.write("BJS-FETCH\n");
  return new Promise<Response>((resolve, reject) => {
    const signal = init?.signal;
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(() => resolve(new Response("", { status: 404 })), 20);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}) as typeof fetch;
