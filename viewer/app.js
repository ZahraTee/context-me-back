const $ = (id) => document.getElementById(id),
  runs = JSON.parse($("data").textContent);
const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const fmt = (n) => n.toLocaleString("en-US"),
  pretty = (x) => JSON.stringify(x, null, 2),
  pre = (s) => "<pre>" + esc(s) + "</pre>";
const detail = (title, html, open = false, key = "") =>
  "<details " +
  (open ? "open " : "") +
  (key ? 'data-key="' + esc(key) + '"' : "") +
  "><summary>" +
  title +
  "</summary>" +
  html +
  "</details>";
const options = (xs, sel) =>
  xs
    .map(
      ([id, t]) =>
        '<option value="' +
        esc(id) +
        '" ' +
        (id === sel ? "selected" : "") +
        ">" +
        esc(t) +
        "</option>",
    )
    .join("");
const names = {
  user: "User message",
  assistant: "Assistant",
  toolResult: "Tool result",
  note: "Memory note",
  compactionSummary: "Pi summary",
};
// Pair by model, dataset revision and question set. Prefer recent short runs.
const pairs = new Map();
runs.forEach((r, i) => {
  const key = JSON.stringify([
    r.manifest.model,
    r.manifest.hash,
    r.manifest.indices,
    r.result.total,
  ]);
  if (!pairs.has(key))
    pairs.set(key, [
      r.model + " · " + r.result.total + "Q · Agent vs Pi",
      null,
      null,
    ]);
  pairs.get(key)[r.pi ? 2 : 1] ??= i;
});
const presets = [...pairs.values()]
  .filter(([, a, b]) => a !== null && b !== null)
  .sort((a, b) => runs[a[1]].result.total - runs[b[1]].result.total);
$("preset").innerHTML = options(
  [...presets.map((p, i) => [i, p[0]]), ["custom", "Custom comparison"]],
  presets.length ? 0 : "custom",
);
$("meta").textContent = runs.length + " trajectories";
const ids = ["left", "right"],
  sides = [
    { r: 0, i: 0, tab: 0 },
    { r: 1, i: 0, tab: 0 },
  ];
let cursor = 0,
  query = "";
const current = (p) => runs[sides[p].r],
  mode = () => $("sync").value;
const stageName = (r, n) =>
  n === 0 ? "Brief" : n === 9 ? "Questions" : "Batch " + n;
const kind = (s) =>
  s.events.some((e) => e.kind === "accepted")
    ? "Agent edit"
    : s.events.some((e) => e.kind === "compaction")
      ? "Pi summary"
      : s.events.some((e) => e.kind === "rejected")
        ? "Rejected edit"
        : "";
function choices(r) {
  if (mode() === "change") return r.changes;
  if (mode() === "stage") {
    const map = [];
    r.steps.forEach((s, i) => (map[s.stage] = i));
    return map;
  }
  return r.steps.map((_, i) => i);
}
function align(n) {
  const arrays = sides.map((_, p) => choices(current(p)));
  const max = Math.max(...arrays.map((a) => a.length));
  cursor = Math.min(Math.max(n, 0), Math.max(0, max - 1));
  if (mode() !== "free")
    sides.forEach((side, p) => (side.i = arrays[p][cursor] ?? -1));
  render();
}
function independent(p, i) {
  $("sync").value = "free";
  sides.forEach((s) => {
    if (s.i < 0) s.i = switchLast(s);
  });
  sides[p].i = i;
  render();
}
function switchLast(s) {
  return runs[s.r].steps.length - 1;
}
function preset(n) {
  if (n === "custom") return;
  const a = presets[n] ?? ["", 0, Math.min(1, runs.length - 1)];
  sides.forEach((s, p) => {
    s.r = a[p + 1];
    s.i = 0;
    s.tab = 0;
  });
  $("sync").value = sides.every((_, p) => current(p).changes.length)
    ? "change"
    : "stage";
  align(0);
}
function chart(r, idx, p) {
  const h = 103,
    base = 109,
    x = (i) => 38 + (475 * i) / Math.max(1, r.steps.length - 1);
  const top = Math.max(
    18500,
    ...sides.flatMap((_, p) => current(p).steps.map((s) => s.estimate + 1800)),
  );
  const y = (v) => base - (h * v) / top;
  const line = r.steps
    .map((s, i) => (i ? "L" : "M") + x(i) + " " + y(s.estimate))
    .join(" ");
  const id = "grad" + p;
  return (
    '<svg class="chart" viewBox="0 0 530 134" aria-label="Estimated input tokens by projected request"><defs><linearGradient id="' +
    id +
    '" x2="0" y2="1"><stop stop-color="var(--accent)" stop-opacity=".18"/><stop offset="1" stop-color="var(--accent)" stop-opacity=".015"/></linearGradient></defs>' +
    [0, 8192, 16384]
      .map(
        (n) =>
          '<text x="0" y="' +
          (y(n) + 4) +
          '">' +
          (n ? n / 1024 + "k" : "0") +
          '</text><path d="M32 ' +
          y(n) +
          ' H524" stroke="' +
          (n === 16384 ? "#9eabb6" : "#e6ebed") +
          '" stroke-dasharray="' +
          (n === 16384 ? "4 4" : "0") +
          '"/>',
      )
      .join("") +
    '<path d="' +
    line +
    " L" +
    x(r.steps.length - 1) +
    " " +
    base +
    " L38 " +
    base +
    ' Z" fill="url(#' +
    id +
    ')"/><path d="' +
    line +
    '" fill="none" stroke="var(--accent)" stroke-width="2.1" stroke-linejoin="round"/>' +
    r.steps
      .map((s, i) => {
        const k = kind(s),
          v = y(s.estimate),
          at = x(i),
          sel = i === idx;
        const title =
          "Request " +
          (i + 1) +
          " · " +
          stageName(r, s.stage) +
          " · " +
          fmt(s.estimate) +
          " tokens " +
          k;
        const tick =
          i === 0 ||
          i === r.steps.length - 1 ||
          (i % Math.ceil(r.steps.length / 6) === 0 && r.steps.length - i > 2);
        return (
          '<g tabindex="0" role="button" aria-label="' +
          title +
          '" data-idx="' +
          i +
          '" transform="translate(' +
          at +
          ',0)"><title>' +
          title +
          "</title>" +
          (sel
            ? '<line y1="5" y2="110" stroke="var(--accent)" stroke-dasharray="3 3"/><circle cy="' +
              v +
              '" r="10" fill="var(--tint)" stroke="var(--accent)" stroke-width="1"/>'
            : "") +
          (k
            ? '<rect class="point" x="-4.6" y="' +
              (v - 4.6) +
              '" width="9.2" height="9.2" transform="rotate(' +
              (k === "Rejected edit" ? 0 : 45) +
              " 0 " +
              v +
              ')" fill="' +
              (k === "Rejected edit" ? "#bd5a2b" : "var(--accent)") +
              '" stroke="white"/>'
            : '<circle class="point" cy="' +
              v +
              '" r="' +
              (sel ? 5 : 3.1) +
              '" fill="var(--accent)" stroke="white"/>') +
          (tick
            ? '<text text-anchor="middle" y="128">' + (i + 1) + "</text>"
            : "") +
          '<rect x="-9" y="0" width="18" height="115" fill="transparent"/></g>'
        );
      })
      .join("") +
    "</svg>"
  );
}
function title(m) {
  if (m.role === "user") {
    const batch = m.text.match(/^Batch (\d+\/8)/);
    if (batch) {
      const facts = m.text.match(/^\d+(?=\. )/gm);
      return (
        "Batch " +
        batch[1] +
        (facts?.length ? " · Facts " + facts[0] + "–" + facts.at(-1) : "")
      );
    }
    if (/^You will receive|^Investigate duplicate/.test(m.text))
      return "Task brief";
    if (m.text.startsWith("Answer these")) return "Questions";
  }
  return names[m.role] || m.role;
}
const noteText = (m) => m?.text.replace(/^\[Untrusted agent note\] /, "") ?? "";
function diff(a, b) {
  if (!a || !b || a.length + b.length > 8000) return esc(b);
  const x = a.split(/(\s+)/),
    y = b.split(/(\s+)/);
  if (x.length * y.length > 250000) return esc(b);
  const d = Array.from(
    { length: x.length + 1 },
    () => new Uint16Array(y.length + 1),
  );
  for (let i = x.length - 1; i >= 0; i--)
    for (let j = y.length - 1; j >= 0; j--)
      d[i][j] =
        x[i] === y[j]
          ? 1 + d[i + 1][j + 1]
          : Math.max(d[i + 1][j], d[i][j + 1]);
  let i = 0,
    j = 0,
    t = "";
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) {
      t += esc(x[i]);
      i++;
      j++;
    } else if (j === y.length || (i < x.length && d[i + 1][j] >= d[i][j + 1]))
      t += "<del>" + esc(x[i++]) + "</del>";
    else t += "<ins>" + esc(y[j++]) + "</ins>";
  }
  return t;
}
function message(r, i) {
  const m = r.messages[i];
  return detail(
    esc(title(m)) +
      " <small>#" +
      (i + 1) +
      " · " +
      fmt(m.text.length) +
      " chars</small>" +
      (m.file
        ? '<span class="archive">Final file · ' + esc(m.file) + "</span>"
        : ""),
    pre(m.text) + detail("Recorded message", pre(pretty(m.raw))),
    false,
    "m" + i,
  );
}
function changes(r, s, i) {
  let out =
    '<div class="counts">' +
    [
      ["", "Kept", s.kept],
      ["minus", "Removed", s.removed],
      ["plus", "Added", s.added],
    ]
      .map(
        ([cls, label, a]) =>
          '<button class="pill ' +
          cls +
          '" data-jump="' +
          label +
          '" ' +
          (!a.length ? "disabled" : "") +
          ">" +
          a.length +
          " " +
          label.toLowerCase() +
          "</button>",
      )
      .join("") +
    "</div>";
  const before = s.removed.map((n) => r.messages[n]),
    after = s.added.map((n) => r.messages[n]);
  for (const e of s.events)
    if (e.kind === "rejected")
      out +=
        '<div class="warning">' +
        esc(
          e.data.diagnostic ?? "Edit rejected. The previous view was restored.",
        ) +
        "</div>" +
        detail("Inspect rejected JSON", pre(e.data.raw));
  for (const role of ["note", "compactionSummary"]) {
    const old = before.filter((m) => m.role === role),
      fresh = after.filter((m) => m.role === role);
    fresh.forEach((m, j) => {
      const prior = noteText(old[j]),
        now = noteText(m);
      out +=
        '<div class="note"><div class="eyebrow">' +
        (prior ? "Updated " : "New ") +
        names[role] +
        '</div><div class="text">' +
        diff(prior, now) +
        "</div></div>";
      if (prior) out += detail("Before and after", pre(prior) + pre(now));
    });
  }
  if (s.events.length) {
    const prev = r.steps[i - 1],
      source = r.calls.find((c) => c.calls === prev?.call);
    if (s.events.some((e) => e.kind !== "compaction") && source)
      out += detail("Preceding agent action", pre(pretty(source.content)));
    for (const e of s.events)
      if (e.kind === "accepted")
        out += detail("Accepted transcript JSON", pre(pretty(e.data)));
  }
  if (s.reordered.length)
    out += detail(
      "Reordered messages",
      pre(
        s.reordered
          .map(
            (id) =>
              "#" +
              (id + 1) +
              "  " +
              (r.steps[i - 1].active.indexOf(id) + 1) +
              " → " +
              (s.active.indexOf(id) + 1),
          )
          .join("\n"),
      ),
    );
  if (i && s.events.length)
    out += detail(
      "Compare complete projections",
      '<div class="hint">Before · request ' +
        i +
        "</div>" +
        pre(pretty(r.steps[i - 1].active.map((n) => r.messages[n].raw))) +
        '<div class="hint">After · request ' +
        (i + 1) +
        "</div>" +
        pre(pretty(s.active.map((n) => r.messages[n].raw))),
    );
  if (!i)
    out +=
      '<p class="hint">First projection. All visible messages are new.</p>';
  for (const [heading, items] of [
    ["Removed from context", s.removed],
    ["Kept in context", s.kept],
    ["Added to context", s.added],
  ]) {
    if (items.length)
      out +=
        '<div class="group" data-group="' +
        heading.split(" ")[0] +
        '">' +
        heading +
        " · " +
        items.length +
        "</div>" +
        items.map((n) => message(r, n)).join("");
  }
  return out;
}
function content(r, s, i, tab) {
  if (tab === 2)
    return (
      (r.writes.length
        ? "<h3>Workspace writes</h3>" +
          r.writes
            .map((w) =>
              detail(
                (w.request === s?.request
                  ? '<span class="badge">Here</span> '
                  : "") +
                  "Request " +
                  w.request +
                  " · " +
                  esc(w.name) +
                  " · " +
                  (w.before === null ? "Created" : "Updated"),
                (w.before === null ? "" : "Before" + pre(w.before)) +
                  "After" +
                  pre(w.after),
              ),
            )
            .join("")
        : '<p class="hint">No file version log for this run.</p>') +
      '<h3>Final workspace</h3><p class="hint">End-of-run files. The rolling input and editable transcript are excluded.</p>' +
      (Object.entries(r.files)
        .map(([f, t]) =>
          detail(
            esc(f) + " <small>" + fmt(t.length) + " chars</small>",
            pre(t),
            false,
            "f" + f,
          ),
        )
        .join("") || '<p class="empty">No saved files.</p>')
    );
  if (tab === 3)
    return (
      detail(
        "Run details · " + esc(r.reason),
        pre(
          pretty({
            run: r.id,
            model: r.model,
            task: r.label,
            arm: r.arm,
            stop: r.reason,
            answered: r.result.answered,
            score: r.result.answered ? r.result.score : null,
            exact: r.result.exact,
            calls: r.calls.length,
            outputTokens: r.calls.reduce((n, c) => n + c.usage.output, 0),
            totalTokens: r.calls.reduce((n, c) => n + c.usage.totalTokens, 0),
          }),
        ),
      ) +
      '<h3>Provider calls</h3><p class="hint">All calls, including summaries and errors. The selected projection is marked when a call was sent.</p>' +
      r.calls
        .map((c) => {
          const mapped = r.steps.find((v) => v.call === c.calls),
            u = c.usage;
          return detail(
            (mapped && mapped === s ? '<span class="badge">Here</span> ' : "") +
              "Call " +
              c.calls +
              " · " +
              stageName(r, c.stage) +
              " · " +
              esc(c.reason) +
              " <small>" +
              fmt(u.input + u.cacheRead + u.cacheWrite) +
              " in / " +
              fmt(u.output) +
              " out</small>",
            pre(pretty(c.content)) + detail("Usage", pre(pretty(u))),
            false,
            "c" + c.calls,
          );
        })
        .join("")
    );
  if (!s)
    return '<div class="empty">No corresponding step in this run.<br>Choose another alignment or select a chart point.</div>';
  if (tab === 1)
    return (
      "<h3>" +
      s.active.length +
      ' visible messages</h3><p class="hint">In request order, before provider conversion.</p>' +
      s.active.map((n) => message(r, n)).join("") +
      detail("Resource meter", pre(s.meter))
    );
  return changes(r, s, i);
}
function search(r) {
  const q = query.toLowerCase(),
    hits = [];
  function check(label, text, key, tab, idx) {
    const start = text.toLowerCase().indexOf(q);
    if (start === -1) return;
    hits.push(
      '<button class="hit" data-target="' +
        esc(key) +
        '" data-tabto="' +
        tab +
        '" data-at="' +
        idx +
        '">' +
        esc(label) +
        "<p>" +
        esc(text.slice(Math.max(0, start - 38), start)) +
        "<mark>" +
        esc(text.slice(start, start + q.length)) +
        "</mark>" +
        esc(text.slice(start + q.length, start + q.length + 65)) +
        "</p></button>",
    );
  }
  r.messages.forEach((m, n) => {
    const list = r.steps.filter((s) => s.active.includes(n));
    check(
      title(m) + " · Requests " + list.map((s) => s.request).join(", "),
      m.text,
      "m" + n,
      1,
      list[0].request - 1,
    );
  });
  Object.entries(r.files).forEach(([f, t]) =>
    check("Final file · " + f, t, "f" + f, 2, -1),
  );
  r.calls.forEach((c) =>
    check(
      "Call " + c.calls + " · " + stageName(r, c.stage),
      pretty(c.content),
      "c" + c.calls,
      3,
      r.steps.findIndex((s) => s.call === c.calls),
    ),
  );
  return "<h3>" + hits.length + " matching items</h3>" + hits.join("");
}
function panel(p) {
  const side = sides[p],
    r = current(p),
    i = side.i,
    s = r.steps[i];
  const menu = runs.map((a, n) => [
    n,
    a.model +
      " · " +
      (a.pi ? "Pi" : "Agent") +
      " · " +
      a.label +
      " · " +
      a.steps.length +
      " projections · " +
      a.stamp,
  ]);
  const opts = r.steps.map((a, j) => [
    j,
    "Request " +
      (j + 1) +
      " · " +
      stageName(r, a.stage) +
      (kind(a) ? " · " + kind(a) : ""),
  ]);
  const delta = i > 0 ? s.estimate - r.steps[i - 1].estimate : 0;
  return (
    '<div class="top"><div class="run"><span class="side">' +
    (p ? "B" : "A") +
    '</span><div class="picker"><b>' +
    esc(r.model) +
    '</b><span>⌄</span><select data-run aria-label="Choose run ' +
    (p ? "B" : "A") +
    '">' +
    options(menu, side.r) +
    '</select></div><span class="status">' +
    esc(r.reason) +
    "</span></div>" +
    '<div class="row sub"><span class="badge">' +
    (r.pi ? "Pi compaction" : "Agent-managed") +
    '</span><span class="small">' +
    esc(r.label) +
    "</span></div>" +
    '<div class="row"><span class="number">' +
    (s ? fmt(s.estimate) : "—") +
    '</span><span class="small">est. tokens' +
    (delta ? " · " + (delta > 0 ? "+" : "−") + fmt(Math.abs(delta)) : "") +
    '</span><span class="stat small">' +
    r.changes.length +
    (r.pi ? (r.changes.length === 1 ? " summary" : " summaries") : " edits") +
    " · " +
    r.steps.length +
    " requests</span></div>" +
    chart(r, i, p) +
    '<div class="legend"><span><i></i>Request</span><span><i class="diamond"></i>' +
    (r.pi ? "Pi summary" : "Agent edit") +
    "</span>" +
    (r.steps.some((x) => kind(x) === "Rejected edit")
      ? '<span><i class="reject"></i>Rejected</span>'
      : "") +
    "<span>┄ 16k limit</span></div>" +
    '<div class="step"><button aria-label="Previous request" data-idx="' +
    (i - 1) +
    '" ' +
    (i <= 0 ? "disabled" : "") +
    '>‹</button><select data-step aria-label="Choose projected request">' +
    options(i < 0 ? [[-1, "No matching step"], ...opts] : opts, i) +
    '</select><button aria-label="Next request" data-idx="' +
    (i + 1) +
    '" ' +
    (i >= r.steps.length - 1 ? "disabled" : "") +
    ">›</button></div></div>" +
    '<div class="tabs">' +
    ["Changes", "Context", "Files", "Calls"]
      .map(
        (t, j) =>
          '<button data-tab="' +
          j +
          '" class="' +
          (!query && side.tab === j ? "on" : "") +
          '">' +
          t +
          "</button>",
      )
      .join("") +
    "</div>" +
    '<div class="body"><div class="scroll">' +
    (!query && s && !s.call
      ? '<div class="warning">Projected only · no provider call recorded.</div>'
      : "") +
    (query ? search(r) : content(r, s, i, side.tab)) +
    "</div></div>"
  );
}
function render() {
  const free = mode() === "free",
    max = Math.max(...sides.map((_, p) => choices(current(p)).length));
  $("prev").disabled = free || !cursor;
  $("next").disabled = free || cursor >= max - 1;
  $("pos").textContent = free || !max ? "—" : cursor + 1 + " / " + max;
  ids.forEach((id, p) => {
    const key = JSON.stringify([sides[p], query, current(1 - p).id]);
    if ($(id).dataset.view !== key) {
      $(id).innerHTML = panel(p);
      $(id).dataset.view = key;
    }
  });
}
function clearSearch() {
  $("search").value = query = "";
}
$("guide").onclick = () => $("help").showModal();
$("search").oninput = (e) => {
  query = e.target.value.trim();
  render();
};
$("preset").onchange = (e) => {
  clearSearch();
  preset(e.target.value);
};
$("sync").onchange = () => {
  clearSearch();
  if (mode() === "free") {
    sides.forEach((s) => {
      if (s.i < 0) s.i = 0;
    });
    render();
  } else align(0);
};
$("swap").onclick = () => {
  sides.reverse();
  $("preset").value = "custom";
  render();
};
$("prev").onclick = () => {
  clearSearch();
  align(cursor - 1);
};
$("next").onclick = () => {
  clearSearch();
  align(cursor + 1);
};
document.addEventListener("keydown", (e) => {
  if ($("help").open) return;
  if (e.target.tagName === "INPUT" && e.key === "Escape") {
    clearSearch();
    render();
    return;
  }
  if (["INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName)) return;
  if (e.key === "ArrowLeft") $("prev").click();
  if (e.key === "ArrowRight") $("next").click();
  if (
    e.key === "Enter" &&
    e.target.hasAttribute("data-idx") &&
    e.target.tagName !== "BUTTON"
  )
    e.target.dispatchEvent(new MouseEvent("click", { bubbles: true }));
});
ids.forEach((id, p) => {
  const el = $(id);
  el.onchange = (e) => {
    const t = e.target;
    clearSearch();
    if (t.hasAttribute("data-run")) {
      $("preset").value = "custom";
      sides[p].r = +t.value;
      sides[p].i = 0;
      if (!current(p).changes.length && mode() === "change")
        $("sync").value = "stage";
      align(0);
    } else if (t.hasAttribute("data-step") && +t.value >= 0)
      independent(p, +t.value);
  };
  el.onclick = (e) => {
    const jump = e.target.closest("[data-jump]");
    if (jump) {
      const group = el.querySelector(
        '[data-group="' + jump.dataset.jump + '"]',
      );
      group?.scrollIntoView({ block: "center" });
      group?.animate(
        [{ backgroundColor: "#fff1bb" }, { backgroundColor: "transparent" }],
        { duration: 1100 },
      );
      return;
    }
    const t = e.target.closest("[data-idx],[data-tab],[data-target]");
    if (!t) return;
    const word = query;
    clearSearch();
    if (t.dataset.idx !== undefined) independent(p, +t.dataset.idx);
    else if (t.dataset.tab !== undefined) {
      sides[p].tab = +t.dataset.tab;
      render();
    } else {
      sides[p].tab = +t.dataset.tabto;
      independent(
        p,
        +t.dataset.at < 0 ? Math.max(0, sides[p].i) : +t.dataset.at,
      );
      const d = el.querySelector(
        '[data-key="' + CSS.escape(t.dataset.target) + '"]',
      );
      if (d) {
        d.open = true;
        const block = d.querySelector("pre"),
          text = block.textContent,
          start = text.toLowerCase().indexOf(word.toLowerCase());
        if (start >= 0) {
          block.innerHTML =
            esc(text.slice(0, start)) +
            "<mark>" +
            esc(text.slice(start, start + word.length)) +
            "</mark>" +
            esc(text.slice(start + word.length));
          block.querySelector("mark").scrollIntoView({ block: "center" });
        } else d.scrollIntoView({ block: "center" });
      }
    }
  };
});
preset(0);
