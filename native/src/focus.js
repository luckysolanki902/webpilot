({ job, index }) => {
  const { heading, title, controls } = globalThis.__wp;
  const el = controls[index].el;
  const intact = () =>
    globalThis.__wp.bound() &&
    location.href === job.url &&
    heading.isConnected &&
    heading.innerText.trim() === title &&
    document.querySelectorAll(job.selector).length === 1 &&
    document.querySelector(job.selector) === heading &&
    controls.every(({ el, form, type, parent }, i) => {
      const list = document.getElementsByName(job.fields[i][0]);
      return (
        list.length === 1 &&
        list[0] === el &&
        el.form === form &&
        el.type === type &&
        el.parentNode === parent &&
        !el.matches(":disabled") &&
        !el.readOnly &&
        el.checkVisibility({ visibilityProperty: true }) &&
        !el.closest("[inert],[aria-disabled=true],[aria-readonly=true]") &&
        (i >= index || el.value === job.fields[i][1])
      );
    });
  if (!intact()) return false;
  el.focus();
  el.select();
  return document.activeElement === el && intact();
};
