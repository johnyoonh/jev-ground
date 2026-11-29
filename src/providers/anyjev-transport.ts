/** Bounded, abortable loopback transport shared by Tacit and Decider. */
export class InvalidAnyJevResponseError extends Error {
  readonly code = "ANYJEV_RESPONSE_INVALID";
  constructor(message: string) { super(message); this.name = "InvalidAnyJevResponseError"; }
}
export class AnyJevTransportError extends Error {
  constructor(readonly code: "ANYJEV_CANCELLED" | "ANYJEV_TIMEOUT" | "ANYJEV_TRANSPORT" | "ANYJEV_HTTP", status?: number) {
    super(code === "ANYJEV_HTTP" ? "AnyJev gateway HTTP " + status : code);
    this.name = "AnyJevTransportError";
  }
}
function cancel(body: ReadableStream<Uint8Array> | ReadableStreamDefaultReader<Uint8Array> | null | undefined) {
  // Do not await cancellation of a stalled upstream stream.
  try { void body?.cancel().catch(() => undefined); } catch { /* best effort */ }
}
function untilAbort<T>(pending: Promise<T>, signal: AbortSignal, error: () => Error): Promise<T> {
  return new Promise((resolve, reject) => {
    const cleanup = () => signal.removeEventListener("abort", abort);
    const abort = () => { cleanup(); reject(error()); };
    signal.addEventListener("abort", abort, { once: true });
    pending.then(value => { cleanup(); resolve(value); }, reason => { cleanup(); reject(reason); });
    if (signal.aborted) abort();
  });
}
export async function postAnyJevJson(endpoint: string, body: string, fetchImpl: typeof fetch,
  timeoutMs: number, caller?: AbortSignal): Promise<unknown> {
  const controller = new AbortController();
  let timedOut = false;
  const abort = () => controller.abort();
  const failure = () => new AnyJevTransportError(timedOut ? "ANYJEV_TIMEOUT" : "ANYJEV_CANCELLED");
  caller?.addEventListener("abort", abort, { once: true });
  if (caller?.aborted) abort();
  const timer = setTimeout(() => { timedOut = true; abort(); }, timeoutMs);
  const signal = controller.signal;
  try {
    if (signal.aborted) throw failure();
    const pending = fetchImpl(endpoint, {
      method: "POST", redirect: "error", headers: { "Content-Type": "application/json" }, body, signal,
    }).then(response => {
      if (signal.aborted) cancel(response.body);
      return response;
    });
    const response = await untilAbort(pending, signal, failure);
    if (!response.ok) {
      cancel(response.body);
      throw new AnyJevTransportError("ANYJEV_HTTP", response.status);
    }
    const reader = response.body?.getReader();
    if (!reader) throw new InvalidAnyJevResponseError("Missing decision response body");
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let bytes = 0, text = "", complete = false;
    try {
      while (true) {
        const { done, value } = await untilAbort(reader.read(), signal, failure);
        if (done) { complete = true; break; }
        bytes += value.byteLength;
        if (bytes > 65_536) throw new InvalidAnyJevResponseError("Decision response exceeds limit");
        try { text += decoder.decode(value, { stream: true }); }
        catch { throw new InvalidAnyJevResponseError("Malformed decision UTF-8"); }
      }
      try { return JSON.parse(text + decoder.decode()); }
      catch { throw new InvalidAnyJevResponseError("Malformed decision JSON"); }
    } finally {
      if (!complete) cancel(reader);
      reader.releaseLock();
    }
  } catch (error) {
    if (signal.aborted) throw failure();
    if (error instanceof InvalidAnyJevResponseError || error instanceof AnyJevTransportError) throw error;
    // Upstream exception messages may contain request content or credentials.
    throw new AnyJevTransportError("ANYJEV_TRANSPORT");
  } finally {
    clearTimeout(timer);
    caller?.removeEventListener("abort", abort);
  }
}
