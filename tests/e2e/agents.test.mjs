import { it, expect } from "vitest";
import OpenAI from "openai";
import Anthropic from "@anthropic-ai/sdk";
import { createServer } from "node:http";
import { once } from "node:events";
import { browserTool, BrowserPool } from "../../src/sdk";
import { askOpenAI, askClaude } from "../../examples/agents.mjs";
it.each(["openai", "claude"])(
  "round trips a real browser result through the %s SDK with stubbed HTTP",
  async (provider) => {
    const srv = createServer((_, res) => {
      res.setHeader("content-type", "text/html");
      res.end("<h1>Blue orchid</h1>");
    });
    srv.listen(0, "127.0.0.1");
    await once(srv, "listening");
    const pool = new BrowserPool();
    let jobs = 0;
    const tool = browserTool({
      catalog: () =>
        pool.use(async (web) => {
          jobs++;
          await web.open("http://127.0.0.1:" + srv.address().port);
          return (await web.extract({ selector: "h1" })).text;
        }),
    });
    const open = provider === "openai";
    const requests = [];
    const fetch = async (_, opts) => {
      const body = JSON.parse(opts.body);
      requests.push(body);
      const first = requests.length === 1;
      return Response.json(
        open
          ? {
              id: "resp_1",
              object: "response",
              output: first
                ? [
                    {
                      type: "function_call",
                      name: "webpilot_read",
                      call_id: "call_1",
                      arguments: '{"page":"catalog"}',
                    },
                  ]
                : [
                    {
                      type: "message",
                      role: "assistant",
                      content: [
                        { type: "output_text", text: "Done", annotations: [] },
                      ],
                    },
                  ],
            }
          : {
              id: "msg_1",
              type: "message",
              role: "assistant",
              stop_reason: first ? "tool_use" : "end_turn",
              content: first
                ? [
                    {
                      type: "tool_use",
                      id: "call_1",
                      name: "webpilot_read",
                      input: { page: "catalog" },
                    },
                  ]
                : [{ type: "text", text: "Done" }],
            },
      );
    };
    try {
      const Provider = open ? OpenAI : Anthropic;
      const answer = await (open ? askOpenAI : askClaude)(
        new Provider({ apiKey: "fake-test", fetch, maxRetries: 0 }),
        "fixture",
        "Read",
        tool,
      );
      expect(jobs).toBe(1);
      expect(answer).toBe("Done");
      expect(requests).toHaveLength(2);
      const result = open
        ? requests[1].input.at(-1)
        : requests[1].messages.at(-1).content[0];
      expect(result.call_id ?? result.tool_use_id).toBe("call_1");
      expect(JSON.parse(result.output ?? result.content)).toMatchObject({
        ok: true,
        text: "Blue orchid",
      });
    } finally {
      await pool.close();
      srv.close();
    }
  },
);
