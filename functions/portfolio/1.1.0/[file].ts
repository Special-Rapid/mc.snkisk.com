const images = new Map<string, [string, number, string, string]>([
  ["/portfolio/1.1.0/a24f6e6fad9fa1b0660757fd222f65aa1e50405fc8325ea0d143d39020ebaac5.webp", [
    "https://images.snkisk.com/snkisk.com/images/a24f6e6fad9fa1b0660757fd222f65aa1e50405fc8325ea0d143d39020ebaac5.webp",
    411122, "image/webp", "a24f6e6fad9fa1b0660757fd222f65aa1e50405fc8325ea0d143d39020ebaac5",
  ]],
]);

export async function galleryImage(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  const image = images.get(url.pathname);
  if (!image || url.origin !== "https://mc.snkisk.com" || !["GET", "HEAD"].includes(request.method)) return null;
  const [source, size, type, digest] = image;
  const unavailable = () => new Response(null, { status: 502, headers: { "Cache-Control": "no-store" } });
  try {
    const upstream = await fetch(source, { redirect: "manual", signal: AbortSignal.timeout(5000) });
    if (upstream.status !== 200 || upstream.headers.get("content-type") !== type ||
        upstream.headers.get("content-length") !== String(size)) {
      await upstream.body?.cancel();
      return unavailable();
    }
    if (!upstream.body) return unavailable();
    const reader = upstream.body.getReader();
    const bytes = new Uint8Array(size);
    let offset = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value.byteLength > size - offset) {
          await reader.cancel();
          return unavailable();
        }
        bytes.set(value, offset);
        offset += value.byteLength;
      }
    } finally {
      reader.releaseLock();
    }
    if (offset !== size) return unavailable();
    const hash = await crypto.subtle.digest("SHA-256", bytes);
    if (Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("") !== digest) return unavailable();
    return new Response(request.method === "HEAD" ? null : bytes, { headers: {
      "Content-Type": type,
      "Content-Length": String(size),
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "public, max-age=3600",
    } });
  } catch {
    return unavailable();
  }
}

export async function onRequest({ request }: { request: Request }) {
  return await galleryImage(request) ?? new Response(null, { status: 404 });
}
