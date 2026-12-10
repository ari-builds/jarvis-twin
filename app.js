// Jarvis Twin: chat on the user's model key, synced to the private brain repo.
const LS = "jarvisTwin.v1";
const SESSION = LS + ".session";
const LOCAL_PROXY = "http://127.0.0.1:8788";
const DEF = { base: LOCAL_PROXY + "/v1", repo: "ari-builds/jarvis-brain", theme: "auto" };
const BRAIN_FILES = ["README.md", "AGENTS.md", "PROJECTS.md", "TASKS.md", "LOG.md"];
const MAX_DOC = 8000;
const MAX_DOCS = 40000;
let K = { key: "", gh: "" };
try { K = Object.assign(K, JSON.parse(sessionStorage.getItem(SESSION) || "{}")); } catch (_) {}
let old = {};
try { old = JSON.parse(localStorage.getItem(LS) || "{}"); } catch (_) {}
if (old.key || old.gh) {
  K.key = old.key || K.key;
  K.gh = old.gh || K.gh;
  delete old.key;
  delete old.gh;
  try {
    localStorage.setItem(LS, JSON.stringify(old));
    sessionStorage.setItem(SESSION, JSON.stringify(K));
  } catch (_) {}
}
let S = Object.assign({}, DEF, old);
let threads = [];
try { threads = JSON.parse(localStorage.getItem(LS + ".threads") || "[]"); } catch (_) {}
if (!Array.isArray(threads)) threads = [];
let cur = null, busy = false, brain = null, brainDocs = {};
let lastModelCall = 0;

const $ = (id) => document.getElementById(id);
const save = () => localStorage.setItem(LS, JSON.stringify(S));
const saveKeys = () => sessionStorage.setItem(SESSION, JSON.stringify(K));
const saveThreads = () => localStorage.setItem(LS + ".threads", JSON.stringify(threads.slice(0, 80)));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const clock = () => new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/* Theme: auto follows the device preference, manual choices are saved. */
function applyTheme() {
  const dark = matchMedia && matchMedia("(prefers-color-scheme: dark)").matches;
  document.documentElement.dataset.theme = S.theme === "auto" ? (dark ? "dark" : "light") : S.theme;
  document.documentElement.style.colorScheme = document.documentElement.dataset.theme;
  $("themeBtn").textContent = "Theme: " + S.theme;
}
$("themeBtn").onclick = () => {
  S.theme = S.theme === "auto" ? "light" : S.theme === "light" ? "dark" : "auto";
  save();
  applyTheme();
};
if (matchMedia) matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applyTheme);

/* Sidebar and local threads. */
function renderThreads() {
  const nav = $("threads");
  nav.innerHTML = "";
  threads.forEach((t) => {
    const b = document.createElement("button");
    b.textContent = t.title || "Untitled";
    b.title = t.title || "Untitled";
    if (cur && cur.id === t.id) b.className = "on";
    b.onclick = () => openThread(t.id);
    nav.appendChild(b);
  });
}
function newChat() {
  cur = { id: uid(), title: "New chat", msgs: [], at: Date.now() };
  threads.unshift(cur);
  saveThreads();
  renderThreads();
  renderMsgs();
  syncBrain();
  $("input").focus();
}
$("newChat").onclick = newChat;
$("collapse").onclick = () => document.body.classList.add("collapsed");
$("expand").onclick = () => document.body.classList.remove("collapsed");

function openThread(id) {
  cur = threads.find((t) => t.id === id) || cur;
  renderThreads();
  renderMsgs();
  if (innerWidth < 760) document.body.classList.add("collapsed");
}

/* Small safe markdown renderer. Code is escaped before any markup is added. */
function esc(s) { return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
function inlineMd(x) {
  const codes = [];
  x = x.replace(/`([^`\n]+)`/g, (_, c) => {
    codes.push("<code>" + c + "</code>");
    return "\u0001" + (codes.length - 1) + "\u0001";
  });
  x = x.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  x = x.replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>");
  x = x.replace(/\*([^*\n]+)\*/g, "<i>$1</i>");
  return x.replace(/\u0001(\d+)\u0001/g, (_, i) => codes[+i]);
}
function fmt(src) {
  const fences = [];
  let h = esc(src).replace(/```([A-Za-z0-9_+-]*)\n?([\s\S]*?)```/g, (_, lang, code) => {
    fences.push({ lang: lang || "code", code: code.replace(/\n$/, "") });
    return "\u0000" + (fences.length - 1) + "\u0000";
  });
  const out = [];
  let list = 0;
  const closeList = () => {
    if (list) out.push(list === 1 ? "</ul>" : "</ol>");
    list = 0;
  };
  h.split("\n").forEach((line) => {
    let m;
    if (/^\s*\u0000\d+\u0000\s*$/.test(line)) {
      closeList();
      out.push(line.trim());
    } else if ((m = line.match(/^\s*###\s+(.*)$/))) {
      closeList();
      out.push("<h3>" + inlineMd(m[1]) + "</h3>");
    } else if ((m = line.match(/^\s*##\s+(.*)$/))) {
      closeList();
      out.push("<h2>" + inlineMd(m[1]) + "</h2>");
    } else if ((m = line.match(/^\s*#\s+(.*)$/))) {
      closeList();
      out.push("<h1>" + inlineMd(m[1]) + "</h1>");
    } else if ((m = line.match(/^\s*[-*]\s+(.*)$/))) {
      if (list !== 1) { closeList(); out.push("<ul>"); list = 1; }
      out.push("<li>" + inlineMd(m[1]) + "</li>");
    } else if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) { /* numbered list */
      if (list !== 2) { closeList(); out.push("<ol>"); list = 2; }
      out.push("<li>" + inlineMd(m[1]) + "</li>");
    } else if ((m = line.match(/^\s*>\s?(.*)$/))) {
      closeList();
      out.push("<blockquote>" + inlineMd(m[1]) + "</blockquote>");
    } else if (line.trim()) {
      closeList();
      out.push("<p>" + inlineMd(line) + "</p>");
    } else {
      closeList();
    }
  });
  closeList();
  return out.join("").replace(/\u0000(\d+)\u0000/g, (_, i) => {
    const f = fences[+i];
    return '<div class="codeblock"><div class="codebar"><span>' + esc(f.lang) + '</span><button type="button" class="copy">Copy</button></div><pre><code>' + f.code + '</code></pre></div>';
  });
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
$("msgs").addEventListener("click", async (e) => {
  const b = e.target.closest(".copy");
  if (!b) return;
  const code = b.closest(".codeblock").querySelector("code");
  try {
    await navigator.clipboard.writeText(code.textContent);
    b.textContent = "Copied";
  } catch (_) {
    b.textContent = "Select code";
  }
  setTimeout(() => { b.textContent = "Copy"; }, 1400);
});

/* GitHub Contents API. The key is supplied by the user for this session only. */
function ghUrl(path) {
  const clean = path.split("/").map(encodeURIComponent).join("/");
  const base = K.gh ? "https://api.github.com" : LOCAL_PROXY + "/github";
  return base + "/repos/" + S.repo + "/contents/" + clean;
}
function encodeB64(s) {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 32768) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768));
  }
  return btoa(bin);
}
function decodeB64(b64) {
  const bin = atob((b64 || "").replace(/\s/g, ""));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}
async function gh(path, opts = {}) {
  if (!S.repo) return null;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 20000);
  const headers = { Accept: "application/vnd.github+json" };
  if (K.gh) headers.Authorization = "Bearer " + K.gh;
  try {
    const r = await fetch(ghUrl(path), Object.assign({ headers, signal: ctl.signal }, opts));
    if (r.status === 404) return null;
    if (!r.ok) {
      const err = new Error("github " + r.status);
      err.status = r.status;
      throw err;
    }
    return r.json();
  } finally {
    clearTimeout(timer);
  }
}
async function pushFile(path, obj, msg) {
  if (!S.repo) return false;
  const body = { message: msg || "sync " + path, content: encodeB64(JSON.stringify(obj, null, 1)) };
  for (let attempt = 0; attempt < 3; attempt++) {
    const current = await gh(path).catch(() => null);
    const payload = Object.assign({}, body);
    if (current && current.sha) payload.sha = current.sha;
    try {
      await gh(path, { method: "PUT", body: JSON.stringify(payload) });
      return true;
    } catch (e) {
      if (e.status !== 409 || attempt === 2) throw e;
      await sleep(1000 * (attempt + 1));
    }
  }
  return false;
}
async function pullBrain() {
  if (!S.repo) { $("syncState").textContent = "local only"; return; }
  try {
    const st = await gh("state.json");
    if (st && st.content) brain = JSON.parse(decodeB64(st.content));
    $("syncState").textContent = brain ? "brain synced" : "brain empty";
  } catch (_) {
    $("syncState").textContent = "sync error";
  }
}
async function syncBrain() {
  if (!S.repo) { $("brainState").textContent = "Brain not connected"; return; }
  try {
    const res = await Promise.all(BRAIN_FILES.map((f) => gh(f).catch(() => null)));
    const docs = {};
    let total = 0;
    BRAIN_FILES.forEach((f, i) => {
      const r = res[i];
      if (r && r.content && total < MAX_DOCS) {
        const text = decodeB64(r.content).slice(0, MAX_DOC);
        docs[f] = text;
        total += text.length;
      }
    });
    brainDocs = docs;
    $("brainState").textContent = Object.keys(docs).length ? "Brain synced " + clock() : "Brain docs not found";
  } catch (_) {
    $("brainState").textContent = "Brain not connected";
  }
}
function mergeThreads(remote, selectLatest = false) {
  const wasEmpty = !cur || !cur.msgs.length;
  const byId = new Map(threads.map((t) => [t.id, t]));
  remote.forEach((r) => {
    const oldThread = byId.get(r.id);
    if (!oldThread || r.msgs.length > oldThread.msgs.length ||
        (r.msgs.length === oldThread.msgs.length && (r.at || 0) > (oldThread.at || 0))) {
      byId.set(r.id, r);
    }
  });
  threads = Array.from(byId.values()).sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, 80);
  saveThreads();
  if (selectLatest && wasEmpty) cur = threads.find((t) => t.msgs.length) || threads[0] || null;
  else if (cur) cur = threads.find((t) => t.id === cur.id) || threads[0] || null;
  renderThreads();
  renderMsgs();
}
async function pullThreads(selectLatest = false) {
  if (!S.repo) return;
  try {
    const list = await gh("conversations");
    if (!Array.isArray(list)) { $("syncState").textContent = "no remote chats"; return; }
    const remote = [];
    await Promise.all(list.filter((f) => f.type === "file" && f.name.endsWith(".json")).slice(0, 80).map(async (f) => {
      const d = await gh("conversations/" + f.name).catch(() => null);
      if (!d || !d.content) return;
      try {
        const t = JSON.parse(decodeB64(d.content));
        if (t && t.id && Array.isArray(t.msgs)) remote.push(t);
      } catch (_) {}
    }));
    mergeThreads(remote, selectLatest);
    $("syncState").textContent = "synced " + clock();
  } catch (_) {
    $("syncState").textContent = "sync error";
  }
}
async function syncThread(t) {
  if (!t || !t.msgs.length) return;
  try {
    await pushFile("conversations/" + t.id + ".json", { id: t.id, title: t.title, at: t.at, msgs: t.msgs }, "chat " + t.title);
    $("syncState").textContent = "synced " + clock();
  } catch (_) {
    $("syncState").textContent = "save failed";
  }
}
$("syncBtn").onclick = async () => {
  $("syncState").textContent = "syncing";
  await Promise.all([pullBrain(), syncBrain(), pullThreads(true)]);
};

/* Model request with a three second gap and one backoff for a 429 response. */
function systemPrompt() {
  const facts = brain ? JSON.stringify(brain).slice(0, 4000) : "no brain state yet";
  const base = [
    "You are Jarvis Twin, Ariana's backup assistant for NetClicks by Ari.",
    "Use this when the Base44 assistant credits are out.",
    "Be brief and direct. No em dashes. No buzzwords. Never invent facts about her work.",
    "Known state of her world:",
    facts
  ].join("\n");
  const docs = BRAIN_FILES.filter((f) => brainDocs[f]).map((f) => "--- " + f + " ---\n" + brainDocs[f]).join("\n\n");
  return docs ? base + "\n\nBrain files (" + S.repo + "):\n" + docs : base;
}
async function ask(history) {
  const wait = Math.max(0, 3000 - (Date.now() - lastModelCall));
  await sleep(wait);
  lastModelCall = Date.now();
  const body = JSON.stringify({
    model: $("modelPick").value,
    messages: [{ role: "system", content: systemPrompt() }].concat(history),
    temperature: 0.4,
    stream: true,
    max_tokens: 1600
  });
  const opts = {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + K.key },
    body
  };
  let res = await fetch(S.base.replace(/\/$/, "") + "/chat/completions", opts);
  if (res.status === 429) {
    await sleep(10000);
    lastModelCall = Date.now();
    res = await fetch(S.base.replace(/\/$/, "") + "/chat/completions", opts);
  }
  if (!res.ok) throw new Error("model " + res.status + ": " + (await res.text()).slice(0, 160));
  if (!res.body) throw new Error("model returned no stream");
  return res.body.getReader();
}

/* Composer and streaming response. */
$("input").addEventListener("input", (e) => {
  e.target.style.height = "auto";
  e.target.style.height = Math.min(e.target.scrollHeight, 200) + "px";
});
$("input").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("composer").requestSubmit(); }
});
document.querySelectorAll(".chips button").forEach((b) => (b.onclick = () => {
  $("input").value = b.dataset.p;
  $("composer").requestSubmit();
}));
$("composer").onsubmit = async (e) => {
  e.preventDefault();
  const text = $("input").value.trim();
  if (!text || busy) return;
  if (!cur) newChat();
  if (!K.key && !S.base.startsWith(LOCAL_PROXY)) { $("openSettings").click(); return; }
  busy = true;
  $("send").disabled = true;
  $("input").value = "";
  $("input").style.height = "auto";
  $("empty").style.display = "none";
  cur.msgs.push({ role: "user", content: text });
  if (cur.title === "New chat") cur.title = text.slice(0, 46);
  cur.at = Date.now();
  addMsg("user", text);
  $("threadTitle").textContent = cur.title;
  renderThreads();
  saveThreads();
  await syncBrain();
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
          if (dl.content) out += dl.content;
          else if (dl.reasoning_content) think += dl.reasoning_content;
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
  cur.at = Date.now();
  saveThreads();
  await syncThread(cur);
  busy = false;
  $("send").disabled = false;
  $("input").focus();
};

/* Settings and boot. */
$("openSettings").onclick = () => {
  $("sKey").value = K.key;
  $("sBase").value = S.base;
  $("sGh").value = K.gh;
  $("sRepo").value = S.repo;
  $("settings").showModal();
};
$("saveSettings").onclick = () => {
  K.key = $("sKey").value.trim();
  K.gh = $("sGh").value.trim();
  S.base = $("sBase").value.trim() || DEF.base;
  S.repo = $("sRepo").value.trim() || DEF.repo;
  save();
  saveKeys();
  Promise.all([pullBrain(), syncBrain(), pullThreads(true)]);
};
(function boot() {
  applyTheme();
  if (innerWidth < 760) document.body.classList.add("collapsed");
  if (!threads.length) newChat(); else openThread(threads[0].id);
  pullBrain();
  syncBrain();
  pullThreads(true);
  setInterval(() => { syncBrain(); pullThreads(); }, 120000);
  if (!K.key && !S.base.startsWith(LOCAL_PROXY)) setTimeout(() => $("openSettings").showModal(), 700);
})();
