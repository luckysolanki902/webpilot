import type OpenAI from "openai";
import type Anthropic from "@anthropic-ai/sdk";
import { browserTool, Webpilot } from "webpilot-cli";
const tool = browserTool({ docs: async () => "example" });
export const openai: OpenAI.Responses.FunctionTool = tool.openai;
export const claude: Anthropic.Tool = tool.anthropic;
export async function read(app: Webpilot) {
  await app.open("https://example.com/");
  await app.fill({ Name: "Pilot", Agree: true });
  await app.click("Save", { expect: "Saved" });
  return app.extract({ format: "text", selector: "main" });
}
