// Keep the frozen 3.0 comparator only for historical 3.1 measurements.
export function drivers(version) {
  if (/^3\.1\.\d+$/.test(version))
    return ["Webpilot 3.1", "Webpilot 3.0", "Playwright", "Puppeteer"];
  if (/^5\.0\.\d+$/.test(version))
    return ["Webpilot 5.0", "Playwright", "Puppeteer"];
  if (/^5\.2\.\d+$/.test(version))
    return ["Webpilot 5.2", "Playwright", "Puppeteer"];
  throw Error("Unsupported Webpilot comparison version");
}

// Balance driver position and preceding client over four legacy rounds
// or six current rounds. Both task and round are zero-based.
export function order(names, task, round) {
  const offsets =
    names.length === 4 ? [0, 1, 3, 2] : round % 6 < 3 ? [0, 1, 2] : [0, 2, 1];
  return offsets.map((i) => names[(task + round + i) % names.length]);
}
