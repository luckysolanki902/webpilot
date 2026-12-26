import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";

export type ResourceBudget = {
  /** Measured high-water deltas per additional live browser job. */
  bytesPerSlot: number;
  tasksPerSlot: number;
  reserveBytes: number;
  reserveTasks: number;
  slotsPerCpu: number;
};
export type Resources = { memoryFree: number; tasksFree: number; cpus: number };
/** Returns the total desired width including active leases. Zero stops admission. */
export function capacityFor(
  resources: Resources,
  budget: ResourceBudget,
  active = 0,
) {
  const { memoryFree, tasksFree, cpus } = resources;
  const {
    bytesPerSlot,
    tasksPerSlot,
    reserveBytes,
    reserveTasks,
    slotsPerCpu,
  } = budget;
  if (
    ![memoryFree, tasksFree].every(
      (n) => (Number.isFinite(n) && n >= 0) || n === Infinity,
    ) ||
    ![cpus, slotsPerCpu].every((n) => Number.isFinite(n) && n > 0) ||
    ![bytesPerSlot, tasksPerSlot].every(
      (n) => Number.isSafeInteger(n) && n >= 1,
    ) ||
    ![reserveBytes, reserveTasks, active].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    )
  )
    throw Error("Invalid resource budget");
  return Math.max(
    0,
    Math.min(
      Math.floor(cpus * slotsPerCpu),
      active + Math.floor((memoryFree - reserveBytes) / bytesPerSlot),
      active + Math.floor((tasksFree - reserveTasks) / tasksPerSlot),
    ),
  );
}
/** Read the container root of an isolated Linux cgroup v2 mount. A missing
 * controller is an error, never an excuse to start work without a budget. */
export function containerResources(root = "/sys/fs/cgroup"): Resources {
  function read(file: string) {
    return readFileSync(root + "/" + file, "utf8").trim();
  }
  function integer(raw: string) {
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)))
      throw Error("Invalid container controller");
    return Number(raw);
  }
  function free(key: string) {
    const raw = read(key + ".max"),
      used = integer(read(key + ".current"));
    const max = raw === "max" ? Infinity : integer(raw);
    if (!Number.isSafeInteger(used) || used < 0 || !(max >= 0))
      throw Error("Invalid container controller");
    return Math.max(0, max - used);
  }
  const [quota, period, extra] = read("cpu.max").split(/\s+/);
  if (extra !== undefined || !period || integer(period) === 0)
    throw Error("Invalid CPU controller");
  const cpus = Math.min(
    availableParallelism(),
    quota === "max" ? Infinity : integer(quota) / integer(period),
  );
  if (!(cpus > 0)) throw Error("Invalid CPU controller");
  return { cpus, memoryFree: free("memory"), tasksFree: free("pids") };
}
