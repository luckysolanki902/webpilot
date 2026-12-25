# Webpilot comparison

2026-12-25T16:34:26.153Z · linux x64 · Node v22.24.0 · Google Chrome for Testing 160.0.8195.19

Commit 16139d506cc46de1d556fbd35768424b3d7e6683 · 4 rounds

webpilot-cli 2.2.1 · @playwright/cli 0.1.27 · @playwright/mcp 0.0.88 · agent-browser 0.45.1

Timings and token counts cover successful trials. Pass counts include all attempts. Controls count just the matched lines. See [run metadata](meta.json) for lockfile hashes.

## [Navigation](navigation.json)

| Client | Passed | Median ms | p95 ms | Reply tokens | Control tokens | Calls |
|---|---:|---:|---:|---:|---:|---:|
| Webpilot | 16/16 | 193.5 | 348 | 54 | 5 | 2 |
| Playwright MCP | 16/16 | 753.5 | 1338 | 235 | 17.5 | 2 |
| Playwright CLI | 16/16 | 1328 | 1854 | 233 | 17.5 | 2 |
| Agent Browser | 16/16 | 204.5 | 351 | 1896 | 11 | 4 |

## [Forms](forms.json)

| Client | Passed | Median ms | p95 ms | Reply tokens | Control tokens | Calls |
|---|---:|---:|---:|---:|---:|---:|
| Webpilot | 8/8 | 255.5 | 429 | 170.5 | 14.5 | 3 |
| Playwright MCP | 8/8 | 623 | 690 | 265 | 32 | 3 |
| Playwright CLI | 8/8 | 1919 | 2067 | 282.5 | 32 | 4.5 |
| Agent Browser | 8/8 | 207.5 | 242 | 279.5 | 27 | 5.5 |
