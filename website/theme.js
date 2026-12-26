try {
  document.documentElement.dataset.theme =
    localStorage.getItem("wp-theme") ||
    (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
} catch {
  document.documentElement.dataset.theme = "light";
}
