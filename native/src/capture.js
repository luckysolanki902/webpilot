async ({ url, selector, expected }) => {
  // Reject data which would silently change if encoded as JSON.
  const valid = (v, seen = new Set(), depth = 0) => {
    if (depth > 30) return false;
    if (typeof v === "string") return v.isWellFormed();
    if (v === null || typeof v === "boolean") return true;
    if (typeof v === "number")
      return (
        Number.isFinite(v) &&
        !Object.is(v, -0) &&
        (!Number.isInteger(v) || Number.isSafeInteger(v))
      );
    if (typeof v !== "object" || seen.has(v)) return false;
    seen.add(v);
    const keys = Object.keys(v);
    if (Array.isArray(v)) {
      if (keys.length !== v.length || !keys.every((k, i) => String(i) === k))
        return false;
    } else if (Object.getPrototypeOf(v) !== Object.prototype) return false;
    return keys.every((k) => k.isWellFormed() && valid(v[k], seen, depth + 1));
  };
  const read = (req) =>
    new Promise((ok, fail) => {
      req.onsuccess = () => ok(req.result);
      req.onerror = req.onblocked = () => fail(Error());
    });
  const matches = () =>
    location.href === url &&
    document.querySelectorAll(selector).length === 1 &&
    document.querySelector(selector).innerText.trim() === expected;
  if (!matches() || localStorage.length > 512) return null;
  const local = Array.from({ length: localStorage.length }, (_, i) => {
    const key = localStorage.key(i);
    return [key, localStorage.getItem(key)];
  });
  const dbs = await indexedDB.databases();
  if (dbs.length > 8) return null;
  const databases = await Promise.all(
    dbs.map(async ({ name, version }) => {
      const request = indexedDB.open(name, version);
      request.onupgradeneeded = () => request.transaction.abort();
      const db = await read(request);
      try {
        const tables = Array.from(db.objectStoreNames);
        if (tables.length > 32) throw Error();
        if (!tables.length) return { name, version, stores: [] };
        const txn = db.transaction(tables, "readonly");
        const stores = await Promise.all(
          tables.map(async (name) => {
            const table = txn.objectStore(name);
            if (table.autoIncrement) throw Error();
            const indices = Array.from(table.indexNames, (key) => {
              const { name, keyPath, unique, multiEntry } = table.index(key);
              return { name, keyPath, unique, multiEntry };
            });
            const [keys, values] = await Promise.all([
              read(table.getAllKeys(undefined, 513)),
              read(table.getAll(undefined, 513)),
            ]);
            if (keys.length > 512 || keys.length !== values.length)
              throw Error();
            return {
              name,
              keyPath: table.keyPath,
              indices,
              rows: keys.map((key, i) => [key, values[i]]),
            };
          }),
        );
        return { name, version, stores };
      } finally {
        db.close();
      }
    }),
  );
  const result = { local, databases };
  return matches() && valid(result) && JSON.stringify(result).length <= 98304
    ? result
    : null;
};
