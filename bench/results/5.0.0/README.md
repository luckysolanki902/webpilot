# Webpilot comparison

2026-12-26T04:47:20.362Z · darwin arm64 · Node v22.17.0 · Google Chrome for Testing 161.0.8219.4

Commit a43901ea194b751b12aeb8554d98346514e7f8ba · 4 rounds

webpilot-cli 5.0.0 · @playwright/cli 0.1.27 · @playwright/mcp 0.0.88 · agent-browser 0.45.1

Timings and token counts cover successful trials. Pass counts include all attempts. Controls count just the matched lines. See [run metadata](meta.json) for lockfile hashes.

## [Navigation](navigation.json)

| Client | Passed | Median ms | p95 ms | Reply tokens | Control tokens | Calls |
|---|---:|---:|---:|---:|---:|---:|
| Webpilot | 16/16 | 866 | 2631 | 54 | 5 | 2 |
| Playwright MCP | 16/16 | 1381.5 | 3465 | 235 | 17.5 | 2 |
| Playwright CLI | 16/16 | 2085 | 3510 | 233 | 17.5 | 2 |
| Agent Browser | 16/16 | 1107.5 | 2671 | 1896 | 11 | 4 |

## [Forms](forms.json)

| Client | Passed | Median ms | p95 ms | Reply tokens | Control tokens | Calls |
|---|---:|---:|---:|---:|---:|---:|
| Webpilot | 8/8 | 754 | 1727 | 170.5 | 14.5 | 3 |
| Playwright MCP | 8/8 | 844.5 | 1458 | 265 | 32 | 3 |
| Playwright CLI | 8/8 | 3630 | 7899 | 282.5 | 32 | 4.5 |
| Agent Browser | 8/8 | 476.5 | 975 | 279.5 | 27 | 5.5 |
