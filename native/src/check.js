(job) => {
  const { heading, title, controls } = globalThis.__wp;
  return (
    globalThis.__wp.bound() &&
    location.href === job.url &&
    heading.isConnected &&
    heading.innerText.trim() === title &&
    document.querySelector(job.selector) === heading &&
    controls.every(
      ({ el, form, type, parent }, i) =>
        el.isConnected &&
        el.type === type &&
        el.form === form &&
        el.parentNode === parent &&
        !el.matches(":disabled") &&
        !el.readOnly &&
        el.checkVisibility({ visibilityProperty: true }) &&
        el.value === job.fields[i][1] &&
        el.validity.valid &&
        el.getAttribute("aria-invalid") !== "true",
    )
  );
};
