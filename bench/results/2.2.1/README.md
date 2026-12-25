# Webpilot comparison

2026-12-25T16:26:11.163Z · darwin arm64 · Node v22.17.0 · Google Chrome for Testing 160.0.8195.19

Commit c5ea57613bb40b09475f9245db66bf39cd114d0c · 4 rounds

webpilot-cli 2.2.1 · @playwright/cli 0.1.27 · @playwright/mcp 0.0.88 · agent-browser 0.45.1

Timings and token counts cover successful trials. Pass counts include all attempts. Controls count just the matched lines. See [run metadata](meta.json) for lockfile hashes.

## [Navigation](navigation.json)

| Client | Passed | Median ms | p95 ms | Reply tokens | Control tokens | Calls |
|---|---:|---:|---:|---:|---:|---:|
| Webpilot | 16/16 | 804 | 2171 | 54 | 5 | 2 |
| Playwright MCP | 16/16 | 1333.5 | 2969 | 235 | 17.5 | 2 |
| Playwright CLI | 16/16 | 1975 | 3620 | 233 | 17.5 | 2 |
| Agent Browser | 16/16 | 849.5 | 2663 | 1896 | 11 | 4 |

## [Forms](forms.json)

| Client | Passed | Median ms | p95 ms | Reply tokens | Control tokens | Calls |
|---|---:|---:|---:|---:|---:|---:|
| Webpilot | 8/8 | 473 | 1004 | 170.5 | 14.5 | 3 |
| Playwright MCP | 8/8 | 796.5 | 1382 | 265 | 32 | 3 |
| Playwright CLI | 8/8 | 2079.5 | 2838 | 282.5 | 32 | 4.5 |
| Agent Browser | 8/8 | 457 | 1156 | 279.5 | 27 | 5.5 |
