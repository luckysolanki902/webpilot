({ url, selector, expected, fields }) => {
  const matches = document.querySelectorAll(selector);
  return (
    location.href === url &&
    matches.length === 1 &&
    matches[0].innerText.trim() === (expected ?? globalThis.__wp.title) &&
    fields.every(([key, value]) => {
      const nodes = document.getElementsByName(key);
      return (
        nodes.length === 1 &&
        nodes[0].value === value &&
        nodes[0].validity.valid &&
        nodes[0].getAttribute("aria-invalid") !== "true"
      );
    })
  );
};
