/** A 429 once `key` has used up `limiter`'s budget; null while it is within it. */
export async function limited(limiter: RateLimit, key: string): Promise<Response | null> {
  const { success } = await limiter.limit({ key });
  if (success) return null;
  return new Response(JSON.stringify({ error: "Too many requests. Try again in a minute." }), {
    status: 429,
    headers: { "Content-Type": "application/json", "Retry-After": "60" },
  });
}

/** The client's IP: Cloudflare always sets this header in production. */
export const clientIp = (request: Request) => request.headers.get("cf-connecting-ip") ?? "local";
