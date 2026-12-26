# Webpilot comparison

2026-12-26T04:48:43.329Z · linux x64 · Node v22.24.0 · Google Chrome for Testing 160.0.8195.19

Commit a43901ea194b751b12aeb8554d98346514e7f8ba · 4 rounds

webpilot-cli 5.0.0 · @playwright/cli 0.1.27 · @playwright/mcp 0.0.88 · agent-browser 0.45.1

Timings and token counts cover successful trials. Pass counts include all attempts. Controls count just the matched lines. See [run metadata](meta.json) for lockfile hashes.

## [Navigation](navigation.json)

| Client | Passed | Median ms | p95 ms | Reply tokens | Control tokens | Calls |
|---|---:|---:|---:|---:|---:|---:|
| Webpilot | 16/16 | 187.5 | 391 | 54 | 5 | 2 |
| Playwright MCP | 16/16 | 755 | 1397 | 235 | 17.5 | 2 |
| Playwright CLI | 16/16 | 1344.5 | 1889 | 215.5 | 17.5 | 2 |
| Agent Browser | 16/16 | 205 | 324 | 1896 | 11 | 4 |

## [Forms](forms.json)

| Client | Passed | Median ms | p95 ms | Reply tokens | Control tokens | Calls |
|---|---:|---:|---:|---:|---:|---:|
| Webpilot | 8/8 | 257.5 | 373 | 170.5 | 14.5 | 3 |
| Playwright MCP | 8/8 | 627.5 | 668 | 265 | 32 | 3 |
| Playwright CLI | 8/8 | 1997 | 2147 | 282.5 | 32 | 4.5 |
| Agent Browser | 8/8 | 201.5 | 241 | 279.5 | 27 | 5.5 |
