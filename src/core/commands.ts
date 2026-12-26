import { controlShapes } from "./controls.js";
import { fileShapes } from "./files.js";
import { networkShapes } from "./network.js";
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
const duration = z.number().int().positive().max(60000).optional();
const pos = z.strictObject({
  x: z.number().min(0).max(16384),
  y: z.number().min(0).max(16384),
});
const field = z.strictObject({
  elementId: ref.optional(),
  label: text.optional(),
  fieldName: z
    .string()
    .regex(/^[a-zA-Z0-9_.:-]{1,128}$/)
    .optional(),
  value: z.union([z.string().max(4096), z.boolean()]),
  kind: z.enum(["text", "select", "checkbox"]).optional(),
});
export const shapes = {
  observe: {
    after: ref.optional(),
    focus: text.optional(),
    budget: view.budget,
    waitMs: z.number().int().min(0).max(30000).optional(),
    visual: z.boolean().optional(),
    surface: text.optional(),
  },
  execute: {
    goal: text,
    fields: z
      .record(
        text,
        z.union([
          z.string().max(4096),
          z.boolean(),
          z.strictObject({ select: text }),
        ]),
      )
      .refine((v) => Object.keys(v).length > 0 && Object.keys(v).length <= 32),
    submit: z.literal(false).optional(),
    timeout: duration,
    until: z.array(text).max(32).optional(),
  },
  fill_form: {
    fast: z.boolean().optional(),
    groups: z
      .array(
        z.strictObject({
          verifyOnly: z.boolean().optional(),
          fields: z.array(field).min(1).max(32),
          until: z.array(text).max(32).optional(),
        }),
      )
      .min(1)
      .max(32),
    timeout: duration,
    stableMs: z.number().int().min(0).max(3000).optional(),
  },
  parallel_read: {
    tasks: z
      .array(z.strictObject({ url: text, contains: text }))
      .min(1)
      .max(12),
    concurrency: z.number().int().min(1).max(4).optional(),
    timeout: duration,
    budget: z.number().int().min(16).max(500).optional(),
    firstMatch: z.boolean().optional(),
  },
  gesture: {
    surface: text,
    paths: z
      .array(z.strictObject({ from: pos, to: pos }))
      .min(1)
      .max(5),
    device: z.enum(["mouse", "touch"]).optional(),
    expect: z.union([
      text,
      z.strictObject({
        pixels: z
          .array(
            z.strictObject({
              x: z.number().int().nonnegative(),
              y: z.number().int().nonnegative(),
              rgba: z.tuple([
                z.number().int().min(0).max(255),
                z.number().int().min(0).max(255),
                z.number().int().min(0).max(255),
                z.number().int().min(0).max(255),
              ]),
            }),
          )
          .min(1)
          .max(32),
      }),
    ]),
    timeout: duration,
  },
  drag: {
    moves: z
      .array(z.strictObject({ from: ref, to: ref, expect: text }))
      .min(1)
      .max(12),
    timeout: duration,
  },
  site_tools: {},
  site_call: {
    origin: text,
    tool: text,
    input: z.record(z.string(), z.unknown()),
    expect: text,
    timeout: duration,
  },
  navigate: { url: text, snapshot: z.boolean().optional(), ...view, ...check },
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
  ...fileShapes,
  ...networkShapes,
  ...controlShapes,
};
export type Op = keyof typeof shapes;
type Commands = {
  [K in Op]: keyof (typeof shapes)[K] extends never
    ? { op: K }
    : { op: K } & z.infer<z.ZodObject<(typeof shapes)[K]>>;
};
export type Step = Commands[Op];
const schemas = new Map<Op, z.ZodType>();
export function validate(raw: unknown): Step {
  const op = (raw as { op?: Op })?.op;
  if (!op || !Object.hasOwn(shapes, op)) throw Error("Unknown operation");
  if (typeof op !== "string") throw Error("Unknown operation");
  let schema = schemas.get(op);
  if (!schema) {
    schema = z.strictObject({ op: z.literal(op), ...shapes[op] });
    schemas.set(op, schema);
  }
  const step = schema.parse(raw) as Step;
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
  if ("budget" in step && step.budget && "full" in step && step.full)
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
    step.op !== "fill_form" &&
    "stableMs" in step &&
    step.stableMs !== undefined &&
    (!step.expect || step.stableMs >= (step.timeout ?? 60000))
  )
    throw Error("Stability requires a condition and time before the deadline");
  if (
    step.op === "execute" &&
    step.timeout !== undefined &&
    step.timeout <= 100
  )
    throw Error("Insufficient validation time");
  if (step.op === "fill_form") {
    if (step.groups.some((g, i) => g.verifyOnly && i !== 0))
      throw Error("Only a verified prefix can be skipped");
    const fields = step.groups.flatMap((g) => g.fields);
    const keys = fields.map(
      (f) =>
        f.elementId ?? (f.label ? "label:" + f.label : "name:" + f.fieldName),
    );
    if (
      fields.length > 32 ||
      new Set(keys).size !== fields.length ||
      fields.some(
        (f) =>
          [f.label, f.elementId, f.fieldName].filter(Boolean).length !== 1 ||
          (f.kind === "checkbox") !== (typeof f.value === "boolean"),
      )
    )
      throw Error("Invalid or duplicate field");
    if ((step.stableMs ?? 100) >= (step.timeout ?? 60000))
      throw Error("Insufficient validation time");
  }
  if (step.op === "parallel_read") for (const t of step.tasks) urlFor(t.url);
  if (step.op === "gesture" && step.paths.length > 1 && step.device !== "touch")
    throw Error("Choose touch for multiple pointers");
  if (step.op === "drag" && step.moves.some((m) => m.from === m.to))
    throw Error("Conflicting drag");
  if (
    step.op === "site_call" &&
    new URL(urlFor(step.origin)).origin !== step.origin
  )
    throw Error("Exact origin required");
  // Record values have unknown schemas. Own the nested payload before enqueue.
  if (step.op === "site_call") step.input = structuredClone(step.input);
  if (
    step.op === "observe" &&
    ((step.surface && !step.visual) ||
      (step.visual && step.focus) ||
      (!step.after && step.waitMs))
  )
    throw Error("Invalid observation mode");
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
    if (
      [
        "close",
        "eval",
        "screenshot",
        "observe",
        "pointer",
        "keyboard",
        "video",
        "trace",
      ].includes(s.op) ||
      Object.hasOwn(fileShapes, s.op) ||
      Object.hasOwn(networkShapes, s.op)
    )
      throw Error("Unsupported batch operation");
    if (s.op === "navigate" || (s.op === "newtab" && s.url)) urlFor(s.url!);
    if (["click", "press"].includes(s.op) && !("expect" in s && s.expect))
      throw Error("Batched click and press require an expectation");
  }
  return steps;
}
