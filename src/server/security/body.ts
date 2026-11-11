// Reading a request body with a hard size cap. A declared Content-Length over the cap is refused before anything is read; otherwise the
// body is read chunk by chunk and abandoned the moment it passes the cap (a missing or lying Content-Length cannot make the server buffer
// more than `maxBytes`). The text is decoded as UTF-8 only once it is known to fit.

export type CappedBody = { ok: true; text: string } | { ok: false; reason: "too_large" | "unreadable" };

export async function readCappedText(request: Request, maxBytes: number): Promise<CappedBody> {
  const declared = request.headers.get("content-length");
  if (declared !== null && /^\d+$/.test(declared.trim()) && Number(declared) > maxBytes) return { ok: false, reason: "too_large" };
  if (!request.body) return { ok: true, text: "" };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return { ok: false, reason: "too_large" };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, reason: "unreadable" };
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(all) };
}
