// Jarvis Twin: chat on Ariana's own keys, synced to the private brain repo.
const LS = "jarvisTwin.v1";
const DEF = { key: "", base: "https://integrate.api.nvidia.com/v1", gh: "", repo: "ari-builds/jarvis-brain", theme: "auto" };
const BRAIN_REPO = "ari-builds/netclicks-brain";
const BRAIN_FILES = ["AGENTS.md", "PROJECTS.md", "TASKS.md", "PLAYBOOK.md", "REFERENCES.md", "LOG.md"];
let S = Object.assign({}, DEF, JSON.parse(localStorage.getItem(LS) || "{}"));
let threads = JSON.parse(localStorage.getItem(LS + ".threads") || "[]");
let cur = null, busy = false, brain = null, brainDocs = {};

const $ = (id) => document.getElementById(id);
const save = () => localStorage.setItem(LS, JSON.stringify(S));
const saveThreads = () => localStorage.setItem(LS + ".threads", JSON.stringify(threads.slice(0, 60)));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

/* ---------- theme: light 7am-5pm, dark otherwise, manual pick holds ---------- */
function applyTheme() {
  const h = new Date().getHours();
  const auto = h >= 7 && h < 17 ? "light" : "dark";
  const t = S.theme === "auto" ? auto : S.theme;
  document.documentElement.dataset.theme = t;
  $("themeBtn").textContent = "Theme: " + S.theme;
}
$("themeBtn").onclick = () => {
  S.theme = S.theme === "auto" ? "light" : S.theme === "light" ? "dark" : "auto";
  save(); applyTheme();
};
setInterval(applyTheme, 60000);

/* ---------- sidebar ---------- */
function renderThreads() {
  const nav = $("threads");
  nav.innerHTML = "";
  threads.forEach((t) => {
    const b = document.createElement("button");
    b.textContent = t.title || "Untitled";
    if (cur && cur.id === t.id) b.className = "on";
    b.onclick = () => openThread(t.id);
    nav.appendChild(b);
  });
}
$("newChat").onclick = () => {
  cur = { id: uid(), title: "New chat", msgs: [], at: Date.now() };
  threads.unshift(cur); saveThreads(); renderThreads(); renderMsgs();
  $("input").focus();
};
$("collapse").onclick = () => document.body.classList.add("collapsed");
$("expand").onclick = () => document.body.classList.remove("collapsed");

function openThread(id) {
  cur = threads.find((t) => t.id === id) || cur;
  renderThreads(); renderMsgs();
  if (innerWidth < 760) document.body.classList.add("collapsed");
}

/* ---------- messages ---------- */
function esc(s) { return s.replace(/&/g, "&amp;").replace(/</g, "&lt;"); }
function fmt(s) {
  let out = esc(s).replace(/```([\s\S]*?)```/g, (_, c) => "<pre>" + c.replace(/^\n/, "") + "</pre>");
  out = out.replace(/`([^`\n]+)`/g, "<code>$1</code>");
  out = out.replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>");
  return out;
}
function addMsg(role, text) {
  const wrap = document.createElement("div");
  wrap.className = "msg " + (role === "user" ? "me" : "ai");
  wrap.innerHTML =
    '<div class="who">' + (role === "user" ? "You" : "J") + "</div>" +
    '<div class="body"><div class="name">' + (role === "user" ? "You" : "Jarvis Twin") + "</div>" +
    '<div class="text"></div></div>';
  wrap.querySelector(".text").innerHTML = fmt(text || "");
  $("msgs").appendChild(wrap);
  scrollDown();
  return wrap.querySelector(".text");
}
function renderMsgs() {
  $("msgs").innerHTML = "";
  $("threadTitle").textContent = cur ? cur.title : "New chat";
  const empty = !cur || !cur.msgs.length;
  $("empty").style.display = empty ? "block" : "none";
  if (cur) cur.msgs.forEach((m) => addMsg(m.role, m.content));
  scrollDown();
}
function scrollDown() { const s = $("scroll"); s.scrollTop = s.scrollHeight; }

/* ---------- brain sync ---------- */
async function gh(path, opts = {}) {
  if (!S.gh || !S.repo) return null;
  const url = "https://api.github.com/repos/" + S.repo + "/contents/" + path;
  const h = { Authorization: "Bearer " + S.gh, Accept: "application/vnd.github+json" };
  const r = await fetch(url, Object.assign({ headers: h }, opts));
  if (r.status === 404) return null;
  if (!r.ok) throw new Error("brain " + r.status);
  return r.json();
}
async function pushFile(path, obj, msg) {
  if (!S.gh || !S.repo) return;
  const cur0 = await gh(path).catch(() => null);
  const body = { message: msg || "sync " + path, content: btoa(unescape(encodeURIComponent(JSON.stringify(obj, null, 1)))) };
  if (cur0 && cur0.sha) body.sha = cur0.sha;
  await gh(path, { method: "PUT", body: JSON.stringify(body) }).catch(() => null);
}
async function pullBrain() {
  if (!S.gh || !S.repo) { $("syncState").textContent = "local only"; return; }
  try {
    const st = await gh("state.json");
    if (st) brain = JSON.parse(decodeURIComponent(escape(atob(st.content))));
    $("syncState").textContent = brain ? "brain synced" : "brain empty";
  } catch (e) { $("syncState").textContent = "sync error"; }
}
function decodeB64(b64) {
  const bin = atob((b64 || "").replace(/\s/g, ""));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}
async function ghBrain(path) {
  if (!S.gh) return null;
  const url = "https://api.github.com/repos/" + BRAIN_REPO + "/contents/" + encodeURI(path);
  const h = { Authorization: "Bearer " + S.gh, Accept: "application/vnd.github+json" };
  const r = await fetch(url, { headers: h });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error("brain " + r.status);
  return r.json();
}
async function syncBrain() {
  if (!S.gh) { $("brainState").textContent = "Brain not connected"; return; }
  try {
    const res = await Promise.all(BRAIN_FILES.map((f) => ghBrain(f).catch(() => null)));
    const docs = {};
    BRAIN_FILES.forEach((f, i) => {
      const r = res[i];
      if (r && r.content) docs[f] = decodeB64(r.content).slice(0, 6000);
    });
    if (!Object.keys(docs).length) throw new Error("brain empty");
    brainDocs = docs;
    const t = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    $("brainState").textContent = "Brain synced " + t;
  } catch (e) {
    $("brainState").textContent = "Brain not connected";
  }
}
async function syncThread(t) {
  if (!t || !t.msgs.length) return;
  await pushFile("conversations/" + t.id + ".json", { id: t.id, title: t.title, at: t.at, msgs: t.msgs }, "chat " + t.title);
  $("syncState").textContent = "synced " + new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/* ---------- model ---------- */
function systemPrompt() {
  const facts = brain ? JSON.stringify(brain).slice(0, 4000) : "no brain file yet";
  const base = [
    "You are Jarvis Twin, Ariana's backup assistant. She is 15, runs NetClicks by Ari, and uses this when Base44 credits are out.",
    "Be brief and direct. No em dashes. No buzzwords. Never invent facts about her work.",
    "Known state of her world:",
    facts
  ].join("\n");
  const docs = BRAIN_FILES
    .filter((f) => brainDocs[f])
    .map((f) => "--- " + f + " ---\n" + brainDocs[f])
    .join("\n\n");
  return docs ? base + "\n\nBrain files (" + BRAIN_REPO + "):\n" + docs : base;
}
async function ask(history) {
  const res = await fetch(S.base.replace(/\/$/, "") + "/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + S.key },
    body: JSON.stringify({
      model: $("modelPick").value,
      messages: [{ role: "system", content: systemPrompt() }].concat(history),
      temperature: 0.4, stream: true
    })
  });
  if (!res.ok) throw new Error("model " + res.status + ": " + (await res.text()).slice(0, 160));
  return res.body.getReader();
}
function modelName() {
  const v = $("modelPick").value;
  return v.startsWith("nvidia/") ? v.slice(7) : v.split("/")[1];
}

/* ---------- send ---------- */
$("input").addEventListener("input", (e) => {
  e.target.style.height = "auto";
  e.target.style.height = Math.min(e.target.scrollHeight, 200) + "px";
});
$("input").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("composer").requestSubmit(); }
});
document.querySelectorAll(".chips button").forEach((b) => (b.onclick = () => {
  $("input").value = b.dataset.p; $("composer").requestSubmit();
}));

$("composer").onsubmit = async (e) => {
  e.preventDefault();
  const text = $("input").value.trim();
  if (!text || busy) return;
  if (!cur) $("newChat").click();
  if (!S.key) { $("openSettings").click(); return; }
  busy = true; $("send").disabled = true;
  $("input").value = ""; $("input").style.height = "auto";
  $("empty").style.display = "none";
  cur.msgs.push({ role: "user", content: text });
  if (cur.title === "New chat") cur.title = text.slice(0, 46);
  addMsg("user", text);
  $("threadTitle").textContent = cur.title;
  renderThreads(); saveThreads();

  const bubble = addMsg("assistant", "");
  bubble.innerHTML = '<span class="dots"><i></i><i></i><i></i></span>';
  let out = "", think = "";
  try {
    const reader = await ask(cur.msgs.slice(-20).map((m) => ({ role: m.role, content: m.content })));
    const dec = new TextDecoder();
    let buf = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop();
      for (const line of lines) {
        const s = line.trim();
        if (!s.startsWith("data:")) continue;
        const d = s.slice(5).trim();
        if (d === "[DONE]") continue;
        try {
          const j = JSON.parse(d);
          const dl = j.choices?.[0]?.delta || {};
          if (dl.content) { out += dl.content; }
          else if (dl.reasoning_content) { think += dl.reasoning_content; }
          const shown = out || (think ? "Thinking: " + think.slice(-220) : "");
          if (shown) { bubble.innerHTML = fmt(shown); scrollDown(); }
        } catch (_) {}
      }
    }
    if (!out && think) out = think;
    if (!out) out = "(no reply came back)";
    bubble.innerHTML = fmt(out);
  } catch (err) {
    out = "Could not reach the model. " + err.message;
    bubble.innerHTML = fmt(out);
  }
  cur.msgs.push({ role: "assistant", content: out });
  saveThreads(); syncThread(cur);
  busy = false; $("send").disabled = false; $("input").focus();
};

/* ---------- settings ---------- */
$("openSettings").onclick = () => {
  $("sKey").value = S.key; $("sBase").value = S.base; $("sGh").value = S.gh; $("sRepo").value = S.repo;
  $("settings").showModal();
};
$("saveSettings").onclick = () => {
  S.key = $("sKey").value.trim();
  S.base = $("sBase").value.trim() || DEF.base;
  S.gh = $("sGh").value.trim();
  S.repo = $("sRepo").value.trim() || DEF.repo;
  save(); pullBrain(); syncBrain();
};

/* ---------- boot ---------- */
(function boot() {
  applyTheme();
  if (innerWidth < 760) document.body.classList.add("collapsed");
  if (!threads.length) $("newChat").click(); else openThread(threads[0].id);
  pullBrain();
  syncBrain();
  setInterval(syncBrain, 10 * 60 * 1000);
  if (!S.key) setTimeout(() => $("openSettings").showModal(), 700);
})();
