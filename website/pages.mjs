export const groups = [
  [
    "Get started",
    [
      ["", "Quickstart", "rocket", "website/content/start.md"],
      ["examples", "Examples", "blocks", "website/content/examples.md"],
      [
        "practice",
        "Practice form",
        "mouse-pointer-click",
        "website/content/practice.md",
      ],
      ["mcp", "AI agents & MCP", "bot", "website/content/mcp.md"],
      [
        "troubleshooting",
        "Troubleshooting",
        "life-buoy",
        "website/content/troubleshooting.md",
      ],
    ],
  ],
  [
    "Reference",
    [
      ["api", "API reference", "braces", "website/content/api.md"],
      ["operations", "Operation catalog", "list-tree", "src/core/commands.ts"],
      ["cli", "Command line", "terminal", "docs/guide.md"],
      ["node", "Node.js SDK", "box", "docs/apps.md"],
      ["python", "Python client", "file-code", "python/README.md"],
      ["rust", "Rust worker", "cpu", "docs/native5.md"],
    ],
  ],
  [
    "Browser guides",
    [
      [
        "browsers",
        "Browsers & devices",
        "monitor-smartphone",
        "docs/browser52.md",
      ],
      ["forms", "Forms & gestures", "form-input", "docs/multitasking.md"],
      ["files", "Files & dialogs", "file-up", "docs/files.md"],
      ["network", "Network & console", "network", "docs/network.md"],
      ["recordings", "Video & traces", "video", "docs/recording52.md"],
      ["live", "Live sessions", "activity", "docs/live.md"],
    ],
  ],
  [
    "Production",
    [
      ["backend", "Queues & profiles", "layers", "docs/backend.md"],
      ["deployment", "Tenant isolation", "shield-check", "deploy/README.md"],
      ["benchmarks", "Benchmarks", "gauge", "docs/benchmarks.md"],
      [
        "performance",
        "Latency breakdown",
        "timer",
        "website/content/performance.md",
      ],
      ["security", "Security", "lock-keyhole", "SECURITY.md"],
    ],
  ],
];
export const pages = groups.flatMap(([group, rows]) =>
  rows.map(([id, title, icon, source]) => ({
    id,
    title,
    icon,
    source,
    group,
    url: id ? "/" + id + "/" : "/",
  })),
);
export const origin = "https://webpilot.luckysolanki.com";
export const repo = "https://github.com/luckysolanki902/webpilot";
