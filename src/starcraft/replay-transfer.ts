import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
/** Ladder replays are tens to hundreds of KB. */
const MAX_REPLAY_BYTES = 1024 * 1024;

export class ReplayTransferError extends Error {
  constructor(message: string, readonly retryable = false) { super(message); }
}

/** Buffer before sending any bytes to the save flow, so failed bodies can be retried. */
export async function transferReplay(
  address: string,
  md5: string | undefined,
  validateUrl: (value: string) => URL,
  sha256?: string,
): Promise<Response> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const signal = AbortSignal.timeout(45_000);
      let url = validateUrl(address);
      for (let redirects = 0; ; redirects++) {
        const response = await fetch(url, { signal, redirect: "manual" });
        if (response.status >= 300 && response.status < 400) {
          await response.body?.cancel();
          const location = response.headers.get("location");
          if (!location || redirects >= 3) throw new ReplayTransferError("Replay server returned an invalid redirect.");
          url = validateUrl(new URL(location, url).href);
          continue;
        }
        if (!response.ok) {
          await response.body?.cancel();
          throw new ReplayTransferError(
            response.status === 404
              ? "Replay upload is currently unavailable on the server (HTTP 404). Try again later."
              : `Replay download returned HTTP ${response.status} ${response.statusText}.`,
            [404, 408, 429, 500, 502, 503, 504].includes(response.status),
          );
        }
        if (Number(response.headers.get("content-length")) > MAX_REPLAY_BYTES) {
          await response.body?.cancel();
          throw new ReplayTransferError("Replay exceeds the 1 MiB download limit.");
        }
        if (!response.body) throw new ReplayTransferError("Replay download was empty.", true);
        const chunks: Uint8Array[] = [];
        let size = 0;
        const reader = response.body.getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > MAX_REPLAY_BYTES) throw new ReplayTransferError("Replay exceeds the 1 MiB download limit.");
            chunks.push(value);
          }
        } finally {
          await reader.cancel().catch(() => {});
          reader.releaseLock();
        }
        if (!size) throw new ReplayTransferError("Replay download was empty.", true);
        const declared = response.headers.get("content-length");
        if (!response.headers.get("content-encoding") && declared !== null && Number(declared) !== size) {
          throw new ReplayTransferError("Replay download was incomplete. The file was not saved.", true);
        }
        const bytes = Buffer.concat(chunks, size);
        if (md5 && /^[a-f0-9]{32}$/i.test(md5) && createHash("md5").update(bytes).digest("hex") !== md5.toLowerCase()) {
          throw new ReplayTransferError("Replay download failed its checksum check. The file was not saved.", true);
        }
        const digest = createHash("sha256").update(bytes).digest("hex");
        if (sha256 && /^[a-f0-9]{64}$/i.test(sha256) && digest !== sha256.toLowerCase()) {
          throw new ReplayTransferError("Replay download failed its checksum check. The file was not saved.", true);
        }
        // The fetch body is decoded; do not forward upstream compression/length headers.
        return new Response(bytes, { headers: {
          "content-type": "application/octet-stream",
          "content-length": String(size),
          "x-scr-replay-sha256": digest,
        } });
      }
    } catch (error) {
      const retryable = error instanceof ReplayTransferError ? error.retryable
        : error instanceof TypeError || error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name);
      if (!retryable || attempt === 1) throw error;
      console.warn("[sc:r] Retrying replay transfer after a temporary failure.");
      await delay(500);
    }
  }
  throw new Error("Unreachable replay transfer state");
}
