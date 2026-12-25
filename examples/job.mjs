// Mount behind application authentication, CSRF protection and rate limiting.
// The server chooses every URL and command. Never proxy arbitrary user steps.
export async function lookup(signal) {
  const token = process.env.WEBPILOT_TOKEN;
  if (!token) throw Error("Set WEBPILOT_TOKEN");
  const response = await fetch("http://127.0.0.1:8787/v1/run", {
    method: "POST",
    redirect: "error",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer " + token,
    },
    body: JSON.stringify({
      steps: [
        { op: "navigate", url: "https://playwright.dev/", budget: 60 },
        { op: "extract", selector: "h1", limit: 1 },
      ],
    }),
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(35000)])
      : AbortSignal.timeout(35000),
  });
  if (!response.ok) throw Error("Workflow failed");
  const { results } = await response.json();
  return { heading: results[1].text };
}
