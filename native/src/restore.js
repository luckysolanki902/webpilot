async ({ stub, snapshot }) => {
  if (
    location.href !== stub ||
    localStorage.length ||
    sessionStorage.length ||
    (await indexedDB.databases()).length
  )
    return false;
  for (const [key, value] of snapshot.local) localStorage.setItem(key, value);
  await Promise.all(
    snapshot.databases.map(
      (db) =>
        new Promise((resolve, reject) => {
          const request = indexedDB.open(db.name, db.version);
          request.onblocked = request.onerror = () => reject(Error());
          request.onupgradeneeded = () => {
            try {
              for (const store of db.stores) {
                const table = request.result.createObjectStore(store.name, {
                  keyPath: store.keyPath,
                });
                for (const spec of store.indices)
                  table.createIndex(spec.name, spec.keyPath, {
                    unique: spec.unique,
                    multiEntry: spec.multiEntry,
                  });
                for (const [key, value] of store.rows) {
                  if (store.keyPath === null) table.add(value, key);
                  else table.add(value);
                }
              }
            } catch {
              request.transaction.abort();
            }
          };
          request.onsuccess = () => {
            request.result.close();
            resolve();
          };
        }),
    ),
  );
  return location.href === stub;
};
