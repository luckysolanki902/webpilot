const $ = (s) => document.querySelector(s);
const all = (s) => Array.from(document.querySelectorAll(s));
function save(k, v) {
  try {
    localStorage.setItem(k, v);
  } catch {}
}
$(".theme").onclick = () => {
  const root = document.documentElement;
  root.dataset.theme = root.dataset.theme === "dark" ? "light" : "dark";
  save("wp-theme", root.dataset.theme);
};
function menu(on) {
  $(".hamburger").setAttribute("aria-expanded", String(on));
  document.body.classList.toggle("menu", on);
}
$(".hamburger").onclick = () => menu(!document.body.classList.contains("menu"));
$("main").addEventListener("click", () => menu(false));
$("nav").addEventListener("click", () => menu(false));
for (const btn of all(".copy")) {
  btn.onclick = async () => {
    const source = btn.closest("figure").querySelector("code");
    try {
      await navigator.clipboard.writeText(source.textContent);
      btn.querySelector("span").textContent = "Copied";
    } catch {
      const r = document.createRange();
      r.selectNodeContents(source);
      getSelection().removeAllRanges();
      getSelection().addRange(r);
      btn.querySelector("span").textContent = "Select & copy";
    }
    setTimeout(() => (btn.querySelector("span").textContent = "Copy"), 1800);
  };
}
const examples = all(".example");
function select(index) {
  examples.forEach((el, n) => {
    const tabs = el.querySelectorAll('[role="tab"]');
    const panels = el.querySelectorAll('[role="tabpanel"]');
    tabs.forEach((button, i) => {
      button.id = "tab-" + n + "-" + i;
      button.tabIndex = i === index ? 0 : -1;
      button.setAttribute("aria-selected", i === index);
      const panel = panels[i];
      panel.hidden = i !== index;
      panel.id = "panel-" + n + "-" + i;
      panel.setAttribute("aria-labelledby", button.id);
      button.setAttribute("aria-controls", panel.id);
      button.onclick = () => {
        const before = button.getBoundingClientRect().top;
        select(i);
        window.scrollBy(0, button.getBoundingClientRect().top - before);
        save("wp-stack", i);
      };
      button.onkeydown = (e) => {
        if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(e.key)) return;
        e.preventDefault();
        const next =
          e.key === "Home"
            ? 0
            : e.key === "End"
              ? tabs.length - 1
              : (i + (e.key === "ArrowLeft" ? -1 : 1) + tabs.length) %
                tabs.length;
        tabs[next].click();
        tabs[next].focus();
      };
    });
  });
}
let initial = 0;
try {
  initial = Number(localStorage.getItem("wp-stack"));
} catch {}
select(Number.isInteger(initial) && initial >= 0 && initial < 4 ? initial : 0);
const search = $(".search"),
  dialog = $("dialog"),
  input = $("dialog input"),
  results = $(".results");
if (!/mac/i.test(navigator.platform)) $("kbd").textContent = "Ctrl K";
let items,
  idx = -1;
function render() {
  const q = input.value.trim().toLowerCase(),
    terms = q.split(/\s+/);
  results.replaceChildren();
  idx = -1;
  const ranked = items
    .map((item) => {
      const title = item.label.toLowerCase();
      const haystack = (title + " " + item.group + " " + item.body)
        .toLowerCase()
        .replaceAll("_", " ");
      const score =
        title === q
          ? 5
          : title.startsWith(q)
            ? 4
            : title.includes(q)
              ? 3
              : terms.every((t) => haystack.includes(t.replaceAll("_", " ")))
                ? 1
                : 0;
      return { ...item, score };
    })
    .filter((r) => r.score)
    .sort((a, b) => b.score - a.score)
    .slice(0, 12);
  for (const hit of ranked) {
    const link = document.createElement("a"),
      group = document.createElement("small");
    link.href = hit.url;
    group.textContent = hit.group;
    link.append(group, hit.label);
    link.onclick = () => dialog.close();
    results.append(link);
  }
  if (!ranked.length)
    results.textContent = "No matches. Try “upload”, “sessions” or “MCP”.";
}
search.onclick = async () => {
  menu(false);
  dialog.showModal();
  input.value = "";
  input.focus();
  try {
    items ??= await fetch("/search.json").then((r) => r.json());
    render();
  } catch {
    results.textContent =
      "Search unavailable. Browse the guides in the sidebar.";
  }
};
input.oninput = () => items && render();
input.onkeydown = (e) => {
  const links = results.querySelectorAll("a");
  if (!links.length) return;
  if (e.key === "Enter") {
    e.preventDefault();
    links[Math.max(idx, 0)].click();
  }
  if (!["ArrowDown", "ArrowUp"].includes(e.key)) return;
  e.preventDefault();
  idx =
    idx < 0
      ? e.key === "ArrowDown"
        ? 0
        : links.length - 1
      : (idx + (e.key === "ArrowDown" ? 1 : -1) + links.length) % links.length;
  links.forEach((a, i) => a.classList.toggle("selected", i === idx));
  links[idx].scrollIntoView({ block: "nearest" });
};
dialog.querySelector("button").onclick = () => dialog.close();
dialog.onclick = (e) => {
  if (e.target === dialog) dialog.close();
};
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") menu(false);
  if (
    (e.key.toLowerCase() === "k" && (e.ctrlKey || e.metaKey)) ||
    (e.key === "/" && !dialog.open)
  ) {
    e.preventDefault();
    if (!dialog.open) search.click();
  }
});
const entries = all("aside a[href^='#']").map((a) => [
  a,
  document.getElementById(a.hash.slice(1)),
]);
const sync = () => {
  const current =
    entries
      .filter(([, h]) => h && h.getBoundingClientRect().top < 140)
      .at(-1) ?? entries[0];
  for (const pair of entries)
    pair[0].classList.toggle("here", pair === current);
};
window.addEventListener("scroll", sync, { passive: true });
sync();
const active = $("nav [aria-current]");
if (active && active.offsetTop > $("nav").clientHeight - 60)
  $("nav").scrollTop = active.offsetTop - 180;
const practice = $(".practice");
if (practice) {
  const city = $(".practice input"),
    notes = $(".practice textarea"),
    status = $(".practice #receipt");
  const changed = () => (status.textContent = "Draft changed");
  city.oninput = notes.oninput = changed;
  $("#preview").onclick = () => {
    const place = city.value.trim();
    status.textContent = place
      ? "Draft ready for " +
        place +
        (notes.value.trim() ? " · " + notes.value.trim() : "")
      : "Enter a destination";
  };
  $("#reset").onclick = () => {
    city.value = notes.value = "";
    status.textContent = "No draft yet";
    city.focus();
  };
}

const workload = $("#workload");
if (workload) {
  const update = () => {
    for (const chart of all("[data-trial]"))
      chart.hidden = chart.dataset.trial !== workload.value;
  };
  workload.addEventListener("change", update);
  update();
}
