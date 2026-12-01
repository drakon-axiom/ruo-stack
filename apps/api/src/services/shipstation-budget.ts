// A shared in-process budget leaves headroom for rates/labels; the inventory worker
// is additionally protected by a database ownership lock across processes.
let nextRequest = 0;
export async function providerPace() {
  const now = Date.now();
  const at = Math.max(now, nextRequest);
  nextRequest = at + 1000;
  if (at > now) await new Promise((resolve) => setTimeout(resolve, at - now));
}
