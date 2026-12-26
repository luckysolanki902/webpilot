async (job) => {
  // A restored app can render its account marker after IndexedDB resolves.
  if (!document.querySelector(job.selector)) {
    await new Promise((resolve) => {
      const observer = new MutationObserver(() => {
        if (document.querySelector(job.selector)) done();
      });
      const timer = setTimeout(done, Math.min(1000, job.timeoutMs));
      function done() {
        clearTimeout(timer);
        observer.disconnect();
        resolve();
      }
      observer.observe(document, {
        subtree: true,
        childList: true,
        attributes: true,
      });
    });
  }
  if (location.href !== job.url) return null;
  const nodes = document.querySelectorAll(job.selector);
  if (nodes.length !== 1) return null;
  const title = nodes[0].innerText?.trim();
  if (
    !title ||
    title.length > 262144 ||
    (job.expected !== null && title !== job.expected)
  )
    return null;
  const controls = job.fields.map(([name]) => {
    const list = document.getElementsByName(name);
    if (list.length !== 1) return null;
    const el = list[0];
    if (!(
      el instanceof HTMLTextAreaElement ||
      (el instanceof HTMLInputElement &&
        ["email", "text", "tel", "url", "search"].includes(el.type))
    ))
      return null;
    if (
      el.closest("[inert],[aria-disabled=true],[aria-readonly=true]") ||
      el.matches(":disabled") ||
      el.readOnly ||
      !el.checkVisibility({ visibilityProperty: true })
    )
      return null;
    return { el, form: el.form, type: el.type, parent: el.parentNode };
  });
  if (controls.some((x) => !x || x.form !== controls[0].form)) return null;
  const keys = [
    "id",
    "data-id",
    "data-key",
    "data-row-id",
    "data-row-key",
    "aria-label",
  ];
  const lineage = controls.map(({ el }) => {
    const chain = [];
    for (let n = el; n; n = n.parentElement)
      chain.push({ node: n, values: keys.map((k) => n.getAttribute(k)) });
    return chain;
  });
  const bound = () =>
    lineage.every((chain, i) => {
      const matches = document.getElementsByName(job.fields[i][0]);
      if (matches.length !== 1 || controls[i].el !== matches[0]) return false;
      let n = matches[0];
      for (const { node, values } of chain) {
        if (
          n !== node ||
          !keys.every((k, j) => node.getAttribute(k) === values[j])
        )
          return false;
        n = node.parentElement;
      }
      return n === null;
    });
  globalThis.__wp = { title, controls, heading: nodes[0], bound };
  return title;
};
