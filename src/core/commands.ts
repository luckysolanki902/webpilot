import { z } from "zod";
export const text = z.string().min(1).max(4096);
const ref = z.number().int().positive().safe();
const expectation = z.union([
  text,
  z.strictObject({ heading: text }),
  z.strictObject({ url: text }),
  z.strictObject({ field: ref, value: z.string() }),
  z.strictObject({ checked: ref, is: z.boolean() }),
  z.strictObject({ role: text, count: z.number().int().nonnegative() }),
  z.strictObject({ download: z.literal(true) }),
]);
export type Expect = z.infer<typeof expectation>;
export const view = {
  focus: text.optional(),
  budget: z.number().int().min(16).max(32000).optional(),
  full: z.boolean().optional(),
  diff: z.boolean().optional(),
  rank: z.boolean().optional(),
};
const check = {
  stableMs: z.number().int().min(0).max(30000).optional(),
  expect: expectation.optional(),
  timeout: z.number().int().min(1).max(60000).optional(),
};
const target = {
  recover: z.boolean().optional(),
  elementId: ref.optional(),
  name: text.optional(),
  role: text.optional(),
};
const action = { ...target, ...check };
export const shapes = {
  navigate: { url: text, ...view, ...check },
  snapshot: view,
  click: action,
  hover: action,
  check: action,
  type: {
    ...action,
    text: z.string().max(65536),
    clearFirst: z.boolean().optional(),
  },
  select: { ...action, value: text },
  press: { key: text, ...check },
  wait: { ...check, expect: expectation },
  scroll: {
    direction: z.enum(["up", "down", "top", "bottom"]),
    amount: z.number().positive().max(100).optional(),
  },
  back: check,
  forward: check,
  refresh: check,
  extract: {
    type: z.enum(["text", "links", "tables", "forms", "meta"]).optional(),
    selector: text.optional(),
    limit: z.number().int().positive().max(1000).optional(),
    ...view,
  },
  tabs: {},
  tab: { index: z.number().int().nonnegative() },
  closetab: {},
  newtab: { url: text.optional() },
  screenshot: { fullPage: z.boolean().optional() },
  stats: {},
  history: {},
  source: {},
  eval: { expression: text },
  close: {},
};
export type Op = keyof typeof shapes;
type Commands = {
  [K in Op]: { op: K } & z.infer<z.ZodObject<(typeof shapes)[K]>>;
};
export type Step = Commands[Op];
export function validate(raw: unknown): Step {
  const op = (raw as { op?: Op })?.op;
  if (!op || !Object.hasOwn(shapes, op)) throw Error("Unknown operation");
  const step = z
    .strictObject({ op: z.literal(op), ...shapes[op] })
    .parse(raw) as Step;
  if (
    "elementId" in shapes[op] &&
    !(("elementId" in step && step.elementId) || ("name" in step && step.name))
  )
    throw Error("Specify @id or exact name");
  if ("elementId" in step && step.elementId && "name" in step && step.name)
    throw Error("Choose one target");
  if ("role" in step && step.role && !("name" in step && step.name))
    throw Error("Role needs a name");
  if ("recover" in step && step.recover && (!step.elementId || !step.expect))
    throw Error("Recovery needs a ref and an expectation");
  if ("budget" in step && step.budget && step.full)
    throw Error("Choose full or a budget");
  if ("rank" in step && step.rank && (!step.focus || op === "extract"))
    throw Error("Rank needs a focused view");
  if (
    "expect" in step &&
    step.expect &&
    typeof step.expect === "object" &&
    "url" in step.expect
  )
    urlFor(step.expect.url);
  if (
    "stableMs" in step &&
    step.stableMs !== undefined &&
    (!step.expect || step.stableMs >= (step.timeout ?? 60000))
  )
    throw Error("Stability requires a condition and time before the deadline");
  return step;
}
export function urlFor(raw: string) {
  let u = raw.trim();
  if (/^:\d+/.test(u)) u = "localhost" + u;
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?([/?#]|$)/i.test(u))
    u = "http://" + u;
  if (!/^[a-z][\w+.-]*:/i.test(u)) u = "https://" + u;
  const url = new URL(u);
  if (
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw Error("Use HTTP(S) without credentials");
  return url.href;
}
export function batch(input: unknown) {
  const steps = z.array(z.unknown()).min(1).max(32).parse(input).map(validate);
  for (const s of steps) {
    if (["close", "eval", "screenshot"].includes(s.op))
      throw Error("Unsupported batch operation");
    if (s.op === "navigate" || (s.op === "newtab" && s.url)) urlFor(s.url!);
    if (["click", "press"].includes(s.op) && !("expect" in s && s.expect))
      throw Error("Batched click and press require an expectation");
  }
  return steps;
}
