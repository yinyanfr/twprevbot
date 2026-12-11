// Child-process fixture: no real Bilibili or Telegram network access in tests.
const originalFetch = globalThis.fetch;
globalThis.fetch = async (
  input: string | URL | Request,
  init?: RequestInit,
) => {
  const url = input instanceof Request ? input.url : String(input);
  if (url.startsWith("https://api.bilibili.com/")) {
    return Response.json({ code: -404, message: "fixture unavailable" });
  }
  return await originalFetch(input, init);
};
