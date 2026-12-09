/** A 429 once `key` has used up `limiter`'s budget; null while it is within it. */
export async function limited(limiter: RateLimit, key: string): Promise<Response | null> {
  const { success } = await limiter.limit({ key });
  if (success) return null;
  return new Response(JSON.stringify({ error: "Too many requests. Try again in a minute." }), {
    status: 429,
    headers: { "Content-Type": "application/json", "Retry-After": "60" },
  });
}

/** Request bodies we accept; the largest legitimate one (a 100 KB description) is far below. */
export const MAX_BODY_BYTES = 1024 * 1024;

/** A 413 when the declared body is over `MAX_BODY_BYTES`; null otherwise. */
export function tooLarge(request: Request): Response | null {
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length <= MAX_BODY_BYTES) return null;
  return new Response(JSON.stringify({ error: "Request too large" }), {
    status: 413,
    headers: { "Content-Type": "application/json" },
  });
}

/** `request` with a body that fails once it passes `MAX_BODY_BYTES`, for bodies sent chunked. */
export function capBody(request: Request): Request {
  if (!request.body) return request;
  let seen = 0;
  const cap = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      seen += chunk.byteLength;
      if (seen > MAX_BODY_BYTES) controller.error(new Error("Request too large"));
      else controller.enqueue(chunk);
    },
  });
  return new Request(request, { method: request.method, body: request.body.pipeThrough(cap) });
}

/**
 * Who to rate-limit an unauthenticated request as. Cloudflare always sets the header in
 * production. An IPv6 host owns a whole /64, so key by that: per address, it could rotate freely.
 */
export function clientIp(request: Request): string {
  const ip = request.headers.get("cf-connecting-ip");
  if (!ip) return "local";
  if (!ip.includes(":")) return ip;
  // IPv4-mapped (`::ffff:203.0.113.7`) is one IPv4 client, not a /64 shared by all of them.
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1]!;
  return `${ipv6Prefix64(ip)}::/64`;
}

/** The first four groups of an IPv6 address, `::` expanded: `2001:db8::1` → `2001:db8:0:0`. */
function ipv6Prefix64(ip: string): string {
  const [head = "", tail] = ip.toLowerCase().split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups =
    tail === undefined
      ? left
      : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return groups
    .slice(0, 4)
    .map((g) => g.replace(/^0+(?=.)/, ""))
    .join(":");
}

/**
 * An exact in-memory budget: `capacity` calls at once, refilling at `perSecond`. For a Durable
 * Object, which is one instance, so its count is exact (the Workers binding is per location).
 */
export class TokenBucket {
  #tokens: number;
  #at: number;

  constructor(
    readonly capacity: number,
    readonly perSecond: number,
    now = Date.now(),
  ) {
    this.#tokens = capacity;
    this.#at = now;
  }

  /** Spends one token; false when there is none left. */
  take(now = Date.now()): boolean {
    this.#tokens = Math.min(
      this.capacity,
      this.#tokens + ((now - this.#at) / 1000) * this.perSecond,
    );
    this.#at = now;
    if (this.#tokens < 1) return false;
    this.#tokens -= 1;
    return true;
  }
}
