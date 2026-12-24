import { createClient } from "https://esm.run/@supabase/supabase-js@2";

const SUPABASE_URL = "https://mftdqmdnkzpttyoiehqj.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_DTosIGRbW2TOBrButJxndQ_N_Typi0a";
const GUEST = new URLSearchParams(location.search).get("guest") === "1";
const GUEST_WORDS_KEY = "hippo-guest-words";
const GUEST_COLNAMES_KEY = "hippo-guest-colnames";
let lists = [];
let folders = []; const openFolders = new Set();
let currentList = null;
const GUEST_LISTS_KEY = "hippo-guest-lists";
const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

let wordStats = {};
try { wordStats = JSON.parse(localStorage.getItem("hippo-word-stats") || "{}"); } catch (e) {}
async function statsUid() {
  const { data } = await supabase.auth.getSession();
  return data.session && data.session.user ? data.session.user.id : null;
}
async function loadWordStats() {
  if (GUEST) return;
  const uid = await statsUid();
  if (!uid) return;
  const { data, error } = await supabase.from("word_stats").select("word_id, right, wrong").eq("user_id", uid);
  if (error) { console.error(error); return; }
  const merged = {};
  (data || []).forEach((r) => { merged[r.word_id] = { right: r.right || 0, wrong: r.wrong || 0 }; });
  wordStats = merged;
  try { localStorage.setItem("hippo-word-stats", JSON.stringify(wordStats)); } catch (e) {}
}
function bumpStat(id, key) {
  if (!id) return;
  if (!wordStats[id]) wordStats[id] = { wrong: 0, right: 0 };
  wordStats[id][key]++;
  try { localStorage.setItem("hippo-word-stats", JSON.stringify(wordStats)); } catch (e) {}
  if (!GUEST) {
    (async () => {
      const uid = await statsUid();
      if (!uid) return;
      const s = wordStats[id];
      const { error } = await supabase.from("word_stats").upsert(
        { user_id: uid, word_id: id, right: s.right, wrong: s.wrong },
        { onConflict: "user_id,word_id" }
      );
      if (error) console.error("stat save failed", error);
    })();
  }
}

(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);

  let words = [];
  let lastRowIdx = -1;
  let dragIdx = -1;
  let dragOvType = null, dragOvId = null;
  let quizOpts = { caseSensitive: false, fuzzy: false, help: "normal", feedback: "brief", punct: true };
  let activeQuiz = null;
  let editMode = null;
  let saveTimer = null;
  const saveTimers = {};
  const dirtyWords = new Set();
  function saveStatus(msg, ok) {
    const el = $("saveStatus");
    el.textContent = msg;
    el.style.color = ok ? "#43d17c" : "";
    el.classList.remove("hidden");
    clearTimeout(saveTimer);
    if (ok) saveTimer = setTimeout(() => el.classList.add("hidden"), 2000);
  }
  function saveWordRow(w) {
    if (GUEST) { save(); saveStatus("✅ Saved", true); return; }
    supabase.from("words").update({ lang1: w.a, lang2: w.b, hidden: !!w.hidden }).eq("id", w.id).then(({ error }) => { if (error) console.error("word save failed", error); dirtyWords.delete(w.id); saveStatus("✅ Saved", true); });
  }

  // ---------- Auth ----------
  function authMsg(text, ok) {
    const el = $("authMsg");
    el.textContent = text;
    el.classList.toggle("ok", !!ok);
  }

  const pass2Field = $("authPass2");

  async function handleAuth(mode) {
    const email = $("authEmail").value.trim();
    const pass = $("authPass").value;
    if (!email.includes("@")) return authMsg("Enter a valid email address");
    if (pass.length < 6) return authMsg("Password: at least 6 characters");
    if (mode === "register") {
      if (pass !== pass2Field.value) return authMsg("Passwords do not match");
      const { data, error } = await supabase.auth.signUp({ email, password: pass });
      if (error) return authMsg(error.message);
      if (!data.session) {
        await showModal({
          title: "Check your inbox",
          text: "A confirmation e-mail has been sent to " + email + ". Click the link in it to activate your account, then log in.",
          okText: "OK"
        });
        return;
      }
      authMsg("Account created — you are logged in! 🦛", true);
    } else {
      const { error } = await supabase.auth.signInWithPassword({ email, password: pass });
      if (error) {
        if (error.message.toLowerCase().includes("invalid login credentials")) {
          const { data: exists } = await supabase.rpc("email_exists", { p_email: email });
          if (exists) return authMsg("Wrong password");
          return authMsg("No account with this email yet — use Create account");
        }
        return authMsg(error.message);
      }
    }
  }

  $("btnLogin").addEventListener("click", () => {
    pass2Field.classList.add("hidden");
    handleAuth("login");
  });
  $("btnRegister").addEventListener("click", () => {
    pass2Field.classList.remove("hidden");
    pass2Field.focus();
    handleAuth("register");
  });
  $("btnLogout").addEventListener("click", async () => {
    if (GUEST) { location.href = location.pathname; return; }
    await supabase.auth.signOut();
  });
  const btnLogoutBottom = $("btnLogoutBottom");
  if (btnLogoutBottom) btnLogoutBottom.addEventListener("click", async () => {
    if (GUEST) { location.href = location.pathname; return; }
    await supabase.auth.signOut();
  });
  
  // ---------- Data (Supabase) ----------
  function save() {
    if (GUEST) {
      let all = [];
      try { all = JSON.parse(localStorage.getItem(GUEST_WORDS_KEY) || "[]"); } catch (e) {}
      all = all.filter((w) => !currentList || w.listId !== currentList.id);
      localStorage.setItem(GUEST_WORDS_KEY, JSON.stringify(all.concat(words)));
      return;
    }
  }
  async function flushList() {
    if (!currentList) return;
    if (GUEST) { save(); return; }
    const dirty = words.filter((w) => dirtyWords.has(w.id));
    if (!dirty.length) { saveStatus("✅ Saved", true); return; }
    saveStatus("⏳ Saving…");
    for (let i = 0; i < dirty.length; i += 100) {
      await Promise.all(dirty.slice(i, i + 100).map((w) =>
        supabase.from("words").update({ lang1: w.a, lang2: w.b, hidden: !!w.hidden }).eq("id", w.id).then(() => dirtyWords.delete(w.id))
      ));
    }
    saveStatus("✅ Saved", true);
  }
  
  async function loadWords() {
    if (GUEST) {
      let raw = null;
      try { raw = localStorage.getItem(GUEST_WORDS_KEY); } catch (e) {}
      words = (raw ? JSON.parse(raw) : [])
        .filter((w) => !currentList || w.listId === currentList.id)
        .map((w, i) => ({ id: w.id || "g" + i, listId: w.listId, a: w.a || "", b: w.b || "", hidden: !!w.hidden }));
      return;
    }
    let all = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supabase
        .from("words")
        .select("id, lang1, lang2, hidden")
        .eq("list_id", currentList.id)
        .order("created_at", { ascending: true })
        .range(from, from + 999);
      if (error) { console.error(error); break; }
      all = all.concat(data || []);
      if (!data || data.length < 1000) break;
    }
    words = all.map((r) => ({ id: r.id, a: r.lang1, b: r.lang2, hidden: !!r.hidden }));
  }

  function loadColNames() {
    if (currentList) {
      $("col1name").value = currentList.col1 || "Language 1";
      $("col2name").value = currentList.col2 || "Language 2";
    }
    updateHeaders();
  }
  async function saveColNames() {
    if (!currentList) return;
    currentList.col1 = $("col1name").value;
    currentList.col2 = $("col2name").value;
    if (GUEST) { saveListsGuest(); return; }
    await supabase.from("lists").update({ col1: currentList.col1, col2: currentList.col2 }).eq("id", currentList.id);
  }

  function updateHeaders() {
    const c1 = $("col1name").value || "Language 1";
    const c2 = $("col2name").value || "Language 2";
    $("col1name").placeholder = c1;
    $("col2name").placeholder = c2;
    document.querySelectorAll("#mcDirection option, #typeDirection option, #flashDirection option, #puzzleDirection option").forEach((o) => {
      if (o.value === "1to2") o.textContent = c1 + " → " + c2;
      else if (o.value === "2to1") o.textContent = c2 + " → " + c1;
    });
  }

  function showModal({ title, text, inputPlaceholder, okText, extraButton, hideCancel, prefill }) {
    return new Promise((resolve) => {
      const ov = $("modalOverlay");
      $("modalTitle").textContent = title;
      $("modalText").textContent = text || "";
      const inp = $("modalInput");
      if (inputPlaceholder) { inp.classList.remove("hidden"); inp.value = prefill || ""; inp.placeholder = inputPlaceholder; }
      else { inp.classList.add("hidden"); }
      $("modalMsg").textContent = "";
      $("modalCancel").classList.toggle("hidden", !!hideCancel);
      $("modalOk").textContent = okText || "OK";
      let extra = null;
      if (extraButton) {
        document.querySelectorAll(".modal-extra").forEach((b) => b.remove());
        extra = document.createElement("button");
        extra.className = "btn secondary modal-extra";
        extra.textContent = extraButton.label;
        extra.onclick = () => done(extraButton.value);
        $("modalOk").after(extra);
      }
      ov.classList.remove("hidden");
      const done = (val) => { if (extra) extra.remove(); ov.classList.add("hidden"); resolve(val); };
      $("modalOk").onclick = () => {
        if (inputPlaceholder && !inp.value.trim()) { $("modalMsg").textContent = "Please enter a name"; return; }
        done(inputPlaceholder ? inp.value.trim() : true);
      };
      $("modalCancel").onclick = () => done(null);
      ov.onclick = (e) => { if (e.target === ov) done(null); };
      if (inputPlaceholder) inp.focus(); else $("modalOk").focus();
    });
  }
  
  // ---------- Tabs ----------
  function activateTab(name) {
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === name));
    document.querySelectorAll(".panel").forEach((p) => p.classList.remove("active"));
    const panel = $("panel-" + name);
    if (panel) panel.classList.add("active");
    updateNewlistTab();
    const tb = document.querySelector(".tabs");
    if (tb) tb.classList.toggle("in-list", !!currentList && ["list", "flash", "quiz-mc", "quiz-type", "puzzle"].includes(name));
    const hd = document.querySelector(".hippo-header");
    if (hd) hd.classList.toggle("in-list", !!currentList && ["list", "flash", "quiz-mc", "quiz-type", "puzzle"].includes(name));
    const ex = document.querySelector('.tab[data-tab="exam"]');
    if (ex) ex.classList.toggle("hidden", !!currentList);
    try { localStorage.setItem("hippo-tab", name); } catch (e) {}
    updateQuizSavedIndicator();
  }

  document.querySelectorAll(".tab").forEach((tab) => {
    tab.addEventListener("click", async () => {
      if (!tab.dataset.tab) return;
      if (tab.dataset.tab === "newlist") { newList(); return; }
      if (tab.dataset.tab === "exam") { openExam(); return; }
      const fromList = document.querySelector(".tab.active") && 
        document.querySelector(".tab.active").dataset.tab === "list";
      if (fromList && currentList) await flushList();
      if (["quiz-mc", "quiz-type", "flash", "puzzle"].includes(tab.dataset.tab) && currentList && !getPairs("1to2").length) {
        showModal({ title: "🦛 The pool is empty!", text: "Add words first!", okText: "OK" });
        return;
      }
      const cur = currentQuizMode();
      if (cur) {
        if (!(await confirmLeaveQuiz(cur))) return;
        if (tab.dataset.tab === "list") { activateTab("list"); renderList(); return; }
        if (["quiz-mc", "quiz-type", "flash"].includes(tab.dataset.tab)) { activateTab(tab.dataset.tab); return; }
      }
      if (currentPuzzleActive()) {
        if (!(await confirmLeavePuzzle())) return;
        if (tab.dataset.tab === "list") { activateTab("list"); renderList(); return; }
        if (["quiz-mc", "quiz-type", "flash", "puzzle"].includes(tab.dataset.tab)) { activateTab(tab.dataset.tab); return; }
      }
      if (tab.dataset.tab === "overview") { 
        currentList = null; try { 
          localStorage.removeItem("hippo-list"); 
        } catch (e) {} renderOverview(); activateTab("overview"); return; 
      }
      activateTab(tab.dataset.tab);
      if (tab.dataset.tab === "puzzle") {
        const r = await maybeResumePuzzle();
        if (r === "resumed") return;
        resetPuzzleUI();
      }
      const modeMap = { "quiz-mc": "mc", "quiz-type": "ty", "flash": "fl" };
      const m = modeMap[tab.dataset.tab];
      if (m) {
        if (currentList) await flushList();
        updateQuizMaxes();
        await maybeResumeQuiz(m);
        if (!currentQuizMode()) resetQuizUI(m);
      }
    });
  });

  $("backToOverview").addEventListener("click", async () => {
    if (currentList) await flushList();
    if (currentQuizMode() && !(await confirmLeaveQuiz(currentQuizMode()))) return;
    try { localStorage.removeItem("hippo-list"); } catch (e) {}
    currentList = null;
    renderOverview(); activateTab("overview");
  });
  
  async function loadLists() {
    if (GUEST) {
      try { lists = JSON.parse(localStorage.getItem(GUEST_LISTS_KEY)) || []; } catch (e) { lists = []; }
      try { folders = JSON.parse(localStorage.getItem("hippo-guest-folders")) || []; } catch (e) { folders = []; }
      if (!lists.length) {
        lists = [{ id: "g1", name: "My list", col1: "Language 1", col2: "Language 2" }];
        localStorage.setItem(GUEST_LISTS_KEY, JSON.stringify(lists));
      }
      return;
    }
    const { data, error } = await supabase
      .from("lists").select("id, name, col1, col2, folder").order("created_at", { ascending: true });
    if (error) { console.error(error); return; }
    lists = data || [];
    const { data: fdata } = await supabase.from("folders").select("id, name").order("ord", { ascending: true });
    folders = (fdata && fdata.length ? fdata : [...new Set(lists.map((l) => l.folder).filter(Boolean))].map((name) => ({ id: name, name })))
      .map((f) => ({ id: f.id, name: f.name }));
    const known = new Set(folders.map((f) => f.id));
    lists.forEach((l) => { if (l.folder && !known.has(l.folder)) folders.push({ id: l.folder, name: l.folder }); });
    if (!GUEST) {
      const uid = await myUid();
      for (let k = 0; k < folders.length; k++) {
        await supabase.from("folders").upsert({ id: folders[k].id, name: folders[k].name, ord: k, user_id: uid }, { onConflict: "id" });
      }
    }
  }

  function saveFoldersGuest() { localStorage.setItem("hippo-guest-folders", JSON.stringify(folders)); }
  async function myUid() {
    const { data } = await supabase.auth.getSession();
    return data.session && data.session.user ? data.session.user.id : null;
  }
  async function newFolder() {
    const name = await showModal({ title: "📁 Create folder", inputPlaceholder: "New folder", okText: "Create" });
    if (!name || !name.trim()) return;
    const f = { id: "f" + Date.now(), name: name.trim() };
    folders.unshift(f);
    if (GUEST) saveFoldersGuest();
    else await supabase.from("folders").insert({ id: f.id, name: f.name, ord: Date.now(), user_id: await myUid() });
    renderOverview();
  }
  $("newFolderBtn").addEventListener("click", newFolder);

  async function addListsToFolder(f) {
    if (!lists.length) { await showModal({ title: "📁 " + f.name, text: "Er zijn nog geen lijsten.", okText: "OK" }); return; }
    const ov = $("modalOverlay");
    $("modalTitle").textContent = "📁 Manage lists in " + f.name;
    $("modalInput").classList.add("hidden");
    $("modalMsg").textContent = "";
    $("modalCancel").classList.remove("hidden");
    $("modalOk").textContent = "Save";
    document.querySelectorAll(".modal-checks").forEach((d) => d.remove());
    const wrap = document.createElement("div");
    wrap.className = "modal-checks";
    wrap.style.cssText = "text-align:left; max-height:220px; overflow:auto; margin-bottom:10px;";
    lists.forEach((l) => {
      const lab = document.createElement("label");
      lab.className = "opt-pill";
      lab.style.cssText = "display:inline-flex; margin-bottom:6px;";
      lab.innerHTML = '<input type="checkbox" value="' + l.id + '"' + (l.folder === f.id ? " checked" : "") + ' style="display:none"> ' + l.name;
      wrap.appendChild(lab);
    });
    $("modalMsg").after(wrap);
    ov.classList.remove("hidden");
    const picked = await new Promise((resolve) => {
      const done = (val) => { wrap.remove(); ov.classList.add("hidden"); resolve(val); };
      $("modalOk").onclick = () => done([...wrap.querySelectorAll("input")].map((c) => ({ id: c.value, on: c.checked })));
      $("modalCancel").onclick = () => done(null);
      ov.onclick = (e) => { if (e.target === ov) done(null); };
    });
    if (!picked) return;
    for (const { id, on } of picked) {
      const l = lists.find((x) => x.id === id);
      if (!l) continue;
      const newFolder = on ? f.id : (l.folder === f.id ? null : l.folder);
      if (newFolder !== l.folder) {
        l.folder = newFolder;
        if (!GUEST) await supabase.from("lists").update({ folder: newFolder }).eq("id", l.id);
      }
    }
    if (GUEST) saveListsGuest();
    renderOverview();
  }
  
  async function pickFolder(l) {
    const names = folders.map((f) => f.name);
    const label = names.length ? names.map((n, i) => (i + 1) + ") " + n).join(", ") : "(no folders)";
    const ans = await showModal({ title: "📁 Change order “" + l.name + "” to folder", text: "Choose: " + label + ". Empty = take from folder.", inputPlaceholder: "Title or number", okText: "Change order" });
    if (ans === null || ans === true || !String(ans).trim()) return;
    const q = String(ans).trim().toLowerCase();
    const f = folders.find((fo, i) => fo.name.toLowerCase() === q || String(i + 1) === q);
    l.folder = f ? f.id : null;
    if (GUEST) saveListsGuest();
    else await supabase.from("lists").update({ folder: l.folder }).eq("id", l.id);
    renderOverview();
  }
  
  function saveListsGuest() {
    localStorage.setItem(GUEST_LISTS_KEY, JSON.stringify(lists));
  }

  function renderOverview() {
    const box = $("listsOverview");
    box.innerHTML = "";
    if (!lists.length && !folders.length) {
      box.innerHTML = '<p class="empty">The pool is empty — start with ➕ New list! 🦛</p>';
      setQuizTabs(!!currentList);
      return;
    }
    const addListRow = (l) => {
      const row = document.createElement("div");
      row.className = "list-item" + (l.folder ? " in-folder" : "");
      const nameBtn = document.createElement("button");
      nameBtn.className = "list-name";
      nameBtn.textContent = "📋 " + l.name;
      nameBtn.addEventListener("click", () => openList(l.id));
      const del = document.createElement("button");
      del.className = "btn danger ov-del";
      del.textContent = "✕";
      del.addEventListener("click", async () => {
        const ok = await showModal({ title: "🗑️ Delete list", text: "Delete list “" + l.name + "” and all its words?", okText: "Delete" });
        if (!ok) return;
        if (GUEST) {
          const w = (JSON.parse(localStorage.getItem(GUEST_WORDS_KEY) || "[]")).filter((x) => x.listId !== l.id);
          localStorage.setItem(GUEST_WORDS_KEY, JSON.stringify(w));
          lists = lists.filter((x) => x.id !== l.id);
          saveListsGuest();
        } else {
          supabase.from("words").delete().eq("list_id", l.id).then(() =>
            supabase.from("lists").delete().eq("id", l.id).then(() => {
              lists = lists.filter((x) => x.id !== l.id);
              renderOverview();
            })
          );
        }
        if (currentList && currentList.id === l.id) currentList = null;
        if (GUEST) renderOverview();
      });
      const edit = document.createElement("button");
      edit.className = "btn secondary ov-edit";
      edit.textContent = "✏️";
      edit.addEventListener("click", async () => {
        const name = await showModal({ title: "Rename list", inputPlaceholder: "New name", prefill: l.name, okText: "Save"});
        if (!name || !name.trim()) return;
        l.name = name.trim();
        if (GUEST) saveListsGuest();
        else await supabase.from("lists").update({ name: l.name }).eq("id", l.id);
        renderOverview();
      });
      row.appendChild(nameBtn); row.appendChild(edit); row.appendChild(del);
      const exp = document.createElement("button");
      exp.className = "btn secondary ov-export";
      exp.textContent = "📤";
      exp.title = "Export this list";
      exp.addEventListener("click", async (e) => { e.stopPropagation(); await exportList(l); });
      row.appendChild(exp);
      const ord = document.createElement("span");
      ord.className = "row-order";
      ord.textContent = "☰";
      row.insertBefore(ord, row.firstChild);
      row.draggable = $("panel-overview").classList.contains("show-ov-order");
      row.addEventListener("dragstart", (e) => { dragOvType = "list"; dragOvId = l.id; e.dataTransfer.effectAllowed = "move"; });
      row.addEventListener("dragover", (e) => e.preventDefault());
      row.addEventListener("drop", async (e) => {
        e.preventDefault();
        if (dragOvType !== "list" || dragOvId === l.id) return;
        const from = lists.findIndex((x) => x.id === dragOvId);
        const [m] = lists.splice(from, 1);
        lists.splice(lists.indexOf(l), 0, m);
        if (GUEST) saveListsGuest();
        else for (let k = 0; k < lists.length; k++) await supabase.from("lists").update({ created_at: new Date(1700000000000 + k * 1000).toISOString() }).eq("id", lists[k].id);
        renderOverview();
      });
      box.appendChild(row);
    };
    folders.forEach((f) => {
      const row = document.createElement("div");
      row.className = "list-item folder-item";
      const nameBtn = document.createElement("button");
      nameBtn.className = "list-name";
      nameBtn.textContent = "📁 " + f.name;
      if (openFolders.has(f.id)) row.classList.add("folder-open");
      nameBtn.addEventListener("click", () => { openFolders.has(f.id) ? openFolders.delete(f.id) : openFolders.add(f.id); renderOverview(); });
      row.appendChild(nameBtn);
            const fedit = document.createElement("button");
      fedit.className = "btn secondary ov-edit";
      fedit.textContent = "✏️";
      fedit.addEventListener("click", async (e) => {
        e.stopPropagation();
        const name = await showModal({ title: "✏️ Rename folder", inputPlaceholder: "New title", prefill: f.name, okText: "Save"});
        if (!name || !name.trim()) return;
        f.name = name.trim();
        if (GUEST) { saveListsGuest(); saveFoldersGuest(); }
        else await supabase.from("folders").update({ name: f.name }).eq("id", f.id);
        renderOverview();
      });
            const fdel = document.createElement("button");
      fdel.className = "btn danger ov-del";
      fdel.textContent = "✕";
      fdel.addEventListener("click", async (e) => {
        e.stopPropagation();
        const ok = await showModal({ title: "🗑️ Delete folder", text: "Delete folder “" + f.name + "”? The lists inside remain.", okText: "Delete" });
        if (!ok) return;
        for (const l of lists) {
          if (l.folder === f.id) {
            l.folder = null;
            if (!GUEST) await supabase.from("lists").update({ folder: null }).eq("id", l.id);
          }
        }
        folders = folders.filter((x) => x.id !== f.id);
        if (!GUEST) await supabase.from("folders").delete().eq("id", f.id);
        if (GUEST) { saveListsGuest(); saveFoldersGuest(); }
        renderOverview();
      });
      row.appendChild(fedit);
      row.appendChild(fdel);
      const sA = document.createElement("button");
      sA.className = "btn secondary row-order-btn";
      sA.textContent = "A-Z";
      sA.addEventListener("click", (e) => { e.stopPropagation(); sortFolderLists(f, "a"); });
      const sZ = document.createElement("button");
      sZ.className = "btn secondary row-order-btn";
      sZ.textContent = "Z-A";
      sZ.addEventListener("click", (e) => { e.stopPropagation(); sortFolderLists(f, "z"); });
      row.appendChild(sA); row.appendChild(sZ);
      const addBtn = document.createElement("button");
      addBtn.className = "btn secondary";
      addBtn.textContent = "Manage lists";
      addBtn.addEventListener("click", (e) => { e.stopPropagation(); addListsToFolder(f); });
      row.appendChild(addBtn);
            const ford = document.createElement("span");
      ford.className = "row-order";
      ford.textContent = "☰";
      row.insertBefore(ford, row.firstChild);
      row.draggable = $("panel-overview").classList.contains("show-ov-order");
      row.addEventListener("dragstart", (e) => { dragOvType = "folder"; dragOvId = f.id; e.dataTransfer.effectAllowed = "move"; });
      row.addEventListener("dragover", (e) => e.preventDefault());
      row.addEventListener("drop", async (e) => {
        e.preventDefault();
        if (dragOvType !== "folder" || dragOvId === f.id) return;
        const from = folders.findIndex((x) => x.id === dragOvId);
        const [m] = folders.splice(from, 1);
        folders.splice(folders.indexOf(f), 0, m);
        if (GUEST) saveFoldersGuest();
        else for (let k = 0; k < folders.length; k++) {
          const { error } = await supabase.from("folders").upsert({ id: folders[k].id, name: folders[k].name, ord: k, user_id: await myUid() }, { onConflict: "id" });
          if (error) console.error("folder ord save failed", folders[k].id, error);
        }
        renderOverview();
      });
      box.appendChild(row);
      if (openFolders.has(f.id)) lists.filter((l) => l.folder === f.id).forEach(addListRow);
    });
    lists.filter((l) => !l.folder).forEach(addListRow);
    setQuizTabs(!!currentList);
  }

  async function newList(folderId) {
    const name = await showModal({ title: "➕ New list", text: "Name of the new list:", inputPlaceholder: "New list", okText: "Create" });
    if (!name) return;
    if (GUEST) {
      const l = { id: "g" + Date.now(), name: name.trim(), col1: "Language 1", col2: "Language 2", folder: folderId || null };
      lists.push(l);
      saveListsGuest();
      renderOverview();
      openList(l.id);
      return;
    }
    const { data, error } = await supabase
      .from("lists").insert({ name: name.trim(), folder: folderId || null }).select("id, name, col1, col2").single();
    if (error) { console.error(error); return; }
    lists.push(data);
    renderOverview();
    openList(data.id);
  }

  async function openList(id) {
    currentList = lists.find((l) => l.id === id) || null;
    try { localStorage.setItem("hippo-list", id); } catch (e) {}
    if (!currentList) return;
    $("col1name").value = currentList.col1 || "Language 1";
    $("col2name").value = currentList.col2 || "Language 2";
    updateHeaders();
    $("listTitle").textContent = currentList.name;
    await loadWords();
    if (!words.length) {
      if (GUEST) {
        words.push({ id: "g" + Date.now(), listId: currentList.id, a: "", b: "" });
        save();
      } else {
        const { data, error } = await supabase
          .from("words")
          .insert({ lang1: "", lang2: "", list_id: currentList.id })
          .select("id").single();
        if (!error && data) words.push({ id: data.id, listId: currentList.id, a: "", b: "" });
      }
    }
    renderList();
    $("panel-list").classList.remove("show-del");
    updateDelBtn();
    $("panel-list").classList.remove("show-order"); updateOrderBtn();
    $("panel-list").classList.remove("show-hide"); updateHideBtn();
    $("panel-list").classList.remove("show-stats"); updateStatsBtn();
    updateQuizMaxes();
    updateImgBtn();
    activateTab("list");
    setQuizTabs(true);
  }

  function updateImgBtn() {
    const on = currentList && currentList.imgMode;
    $("imgModeBtn").textContent = on ? "🖼️ Image ✅" : "🖼️ Image";
    $("imgModeBtn").style.color = on ? "#43d17c" : "";
    $("autoImgBtn").classList.toggle("hidden", !on);
    $("typeDirection").disabled = !!on;
    if (on) $("typeDirection").value = "1to2";
  }
  $("imgModeBtn").addEventListener("click", () => {
    if (!currentList) return;
    currentList.imgMode = !currentList.imgMode;
    if (GUEST) saveListsGuest();
    updateImgBtn();
    renderList();
  });
  $("autoImgBtn").addEventListener("click", async () => {
    if (!currentList) return;
    if (!currentList.imgMode) {
      currentList.imgMode = true;
      if (GUEST) saveListsGuest();
      updateImgBtn();
    }
    const todo = words.map((w, i) => ({ w, i })).filter((x) => x.w.b.trim());
    if (!todo.length) {
      await showModal({ title: "🤖 Automatic images", text: "No words without an image yet.", okText: "OK" });
      return;
    }
    const btn = $("autoImgBtn");
    btn.disabled = true;
    btn.textContent = "🤖 Adding images…";
    let found = 0;
    for (const { w, i } of todo) {
      const q = encodeURIComponent(w.b.trim().split(" ")[0]);
      let url = "https://picsum.photos/seed/" + q + "/400/300";
      try {
        const res = await fetch("https://api.openverse.org/v1/images/?q=" + q + "&per_page=5");
        if (res.ok) {
          const data = await res.json();
          const pick = (data.results || []).map((r) => r.url).find((u) => u && u.startsWith("http"));
          if (pick) url = pick;
        }
      } catch (e) {}
      words[i].a = url;
      found++;
      if (GUEST) save();
      else await supabase.from("words").update({ lang1: url }).eq("id", w.id);
    }
    renderList();
    btn.disabled = false;
    btn.textContent = "🤖 Automatic images";
    await showModal({ title: "🤖 Automatic images", text: found + " images added!", okText: "OK" });
  });
  
  function setQuizTabs(show) {
    document.querySelectorAll('.tab[data-tab="quiz-mc"], .tab[data-tab="quiz-type"], .tab[data-tab="flash"], .tab[data-tab="puzzle"]')
      .forEach((t) => t.classList.toggle("hidden", !show));
  }
  
  // ---------- List ----------
  function renderList() {
    const body = $("listBody");
    body.innerHTML = "";
    words.forEach((w, i) => {
      const tr = document.createElement("tr");
      if (w.hidden) tr.classList.add("row-hidden");
      const td1 = document.createElement("td");
      const td2 = document.createElement("td");
      const tdDel = document.createElement("td");
      if (currentList.imgMode) {
        const td1img = document.createElement("img");
        td1img.style.cssText = "max-width:80px;max-height:60px;border-radius:8px;vertical-align:middle;";
        if (w.a) td1img.src = w.a;
        const file = document.createElement("input");
        file.type = "file"; file.accept = "image/*"; file.className = "hidden";
        file.addEventListener("change", () => {
          const f = file.files[0]; if (!f) return;
          const r = new FileReader();
          r.onload = async () => {
            words[i].a = r.result;
            if (GUEST) save();
            else await supabase.from("words").update({ lang1: r.result }).eq("id", w.id);
            renderList();
          };
          r.readAsDataURL(f);
        });
        const up = document.createElement("button");
        up.className = "btn secondary"; up.textContent = w.a ? "🖼️" : "＋🖼️";
        up.addEventListener("click", () => file.click());
        td1.appendChild(td1img); td1.appendChild(up); td1.appendChild(file);
      }
      const in1 = currentList.imgMode ? null : document.createElement("input");
      const in2 = document.createElement("input");
      if (in1) { in1.type = "text"; in1.value = w.a; in1.placeholder = "Enter here, press tab to move next"; }
      in2.type = "text"; in2.value = w.b; in2.placeholder = "Enter here, press tab to add row";
      const tabGo = (e) => {
        if (e.key === "Tab" && i === words.length - 1) {
          e.preventDefault();
          $("addRow").click();
        }
      };
      if (in1) {
        in1.addEventListener("input", () => {
          saveStatus("⏳ Saving…");
          words[i].a = in1.value;
          updateListTitle();
          dirtyWords.add(w.id);
          clearTimeout(saveTimers[w.id]);
          saveTimers[w.id] = setTimeout(() => saveWordRow(w), 600);
        });
        in1.addEventListener("focus", () => { lastRowIdx = i; });
      }
      in2.addEventListener("input", () => {
        saveStatus("⏳ Saving…");
        words[i].b = in2.value;
        updateListTitle();
        dirtyWords.add(w.id);
        clearTimeout(saveTimers[w.id]);
        saveTimers[w.id] = setTimeout(() => saveWordRow(w), 600);
      });
      in2.addEventListener("focus", () => { lastRowIdx = i; });
      in2.addEventListener("keydown", tabGo);
      const del = document.createElement("button");
      del.className = "btn danger row-del";
      del.textContent = "✕";
      del.addEventListener("click", async () => {
        if (GUEST) { words.splice(i, 1); save(); renderList(); return; }
        await supabase.from("words").delete().eq("id", w.id);
        words.splice(i, 1);
        renderList();
      });
      if (in1) td1.appendChild(in1); td2.appendChild(in2); tdDel.appendChild(del);
      const ord = document.createElement("span");
      ord.className = "row-order";
      ord.textContent = "☰";
      const eye = document.createElement("span");
      eye.className = "row-eye" + (w.hidden ? " closed" : "");
      eye.textContent = w.hidden ? "🙈" : "👁️";
      eye.addEventListener("click", async () => {
        w.hidden = !w.hidden;
        if (GUEST) save();
        else await supabase.from("words").update({ hidden: w.hidden }).eq("id", w.id);
        renderList();
      });
      const st = wordStats[w.id] || { wrong: 0, right: 0 };
      const stEl = document.createElement("span");
      stEl.className = "row-stats";
      stEl.textContent = "✘ " + st.wrong + " ✔ " + st.right;
      tdDel.insertBefore(ord, del);
      tdDel.insertBefore(eye, ord);
      tdDel.insertBefore(stEl, eye);
      const diff = st.wrong - st.right;
      if ($("panel-list").classList.contains("show-stats")) {
        if (diff > 0) tr.style.background = "rgba(255,123,123," + (0.12 + 0.28 * Math.min(1, diff / 10)).toFixed(2) + ")";
        else if (diff < 0) tr.style.background = "rgba(126,231,135," + (0.12 + 0.28 * Math.min(1, -diff / 10)).toFixed(2) + ")";
        else if (st.wrong > 0) tr.style.background = "rgba(244,201,93,0.28)";
      } else tr.style.background = "";
      tr.draggable = $("panel-list").classList.contains("show-order");
      tr.addEventListener("dragstart", (e) => { dragIdx = i; e.dataTransfer.effectAllowed = "move"; });
      tr.addEventListener("dragover", (e) => e.preventDefault());
      tr.addEventListener("drop", async (e) => {
        e.preventDefault();
        if (dragIdx < 0 || dragIdx === i) return;
        const [moved] = words.splice(dragIdx, 1);
        words.splice(i, 0, moved);
        if (GUEST) save();
        else for (let k = 0; k < words.length; k++) {
          await supabase.from("words").update({ created_at: new Date(1700000000000 + k * 1000).toISOString() }).eq("id", words[k].id);
        }
        renderList();
      });
      tr.appendChild(td1); tr.appendChild(td2); tr.appendChild(tdDel);
      body.appendChild(tr);
    });
    $("emptyMsg").style.display = words.length ? "none" : "block";
    updateListTitle();
    updateStatsFilterRows();
  }
  function updateListTitle() {
    if (currentList) $("listTitle").textContent = currentList.name + " (" + words.filter((w) => w.a.trim() || w.b.trim()).length + ")";
  }

  function updateHideBtn() {
    const on = $("panel-list").classList.contains("show-hide");
    const b = $("hideBtn");
    b.textContent = on ? "👁️ Hide ✅" : "👁️ Hide";
    b.style.color = on ? "#43d17c" : "";
  }
  $("hideBtn").addEventListener("click", () => {
    $("panel-list").classList.toggle("show-hide");
    updateHideBtn();
    renderList();
  });

  function updateStatsBtn() {
    const on = $("panel-list").classList.contains("show-stats");
    const b = $("statsBtn");
    b.textContent = on ? "📊 Stats ✅" : "📊 Stats";
    b.style.color = on ? "#43d17c" : "";
  }
  $("statsBtn").addEventListener("click", () => {
    $("panel-list").classList.toggle("show-stats");
    updateStatsBtn();
    renderList();
  });

  async function sortByScore(bestFirst) {
    const key = (w) => {
      const s = wordStats[w.id];
      if (!s || !(s.wrong + s.right)) return null;
      return s.wrong - s.right;
    };
    words.sort((a, b) => {
      const ka = key(a), kb = key(b);
      if (ka === null && kb === null) return 0;
      if (ka === null) return 1;
      if (kb === null) return -1;
      return bestFirst ? ka - kb : kb - ka;
    });
    if (GUEST) save();
    else for (let k = 0; k < words.length; k++) await supabase.from("words").update({ created_at: new Date(1700000000000 + k * 1000).toISOString() }).eq("id", words[k].id);
    renderList();
  }
  $("sortWorst").addEventListener("click", () => sortByScore(false));
  $("sortBest").addEventListener("click", () => sortByScore(true));
  function updateOvOrderBtn() {
    const on = $("panel-overview").classList.contains("show-ov-order");
    const b = $("ovOrderBtn");
    b.textContent = on ? "☰ Order ✅" : "☰ Order";
    b.style.color = on ? "#43d17c" : "";
  }
  $("ovOrderBtn").addEventListener("click", () => { $("panel-overview").classList.toggle("show-ov-order"); updateOvOrderBtn(); renderOverview(); });
  function updateOvExportBtn() {
    const on = $("panel-overview").classList.contains("show-ov-export");
    const b = $("ovExportBtn");
    b.textContent = on ? "📤 Export ✅" : "📤 Export";
    b.style.color = on ? "#43d17c" : "";
  }
  $("ovExportBtn").addEventListener("click", () => { $("panel-overview").classList.toggle("show-ov-export"); updateOvExportBtn(); renderOverview(); });
  async function exportList(l) {
    if (!l) return;
    let rows = [];
    if (GUEST) {
      let all = [];
      try { all = JSON.parse(localStorage.getItem(GUEST_WORDS_KEY) || "[]"); } catch (e) {}
      rows = all.filter((w) => w.listId === l.id).map((w) => [w.a, w.b]);
    } else {
      let all = [];
      for (let from = 0; ; from += 1000) {
        const { data, error } = await supabase.from("words").select("lang1, lang2").eq("list_id", l.id).order("created_at", { ascending: true }).range(from, from + 999);
        if (error) { console.error(error); break; }
        all = all.concat(data || []);
        if (!data || data.length < 1000) break;
      }
      rows = all.map((r) => [r.lang1, r.lang2]);
    }
    if (!rows.length) { await showModal({ title: "📤 Export", text: "List “" + l.name + "” has no words yet.", okText: "OK" }); return; }
    try {
      const mod = await import("https://esm.sh/xlsx@0.18.5");
      const XLSX = mod.default || mod.XLSX || mod;
      const ws = XLSX.utils.aoa_to_sheet(rows);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Words");
      XLSX.writeFile(wb, (l.name || "list").replace(/[\\/:*?"<>|]/g, "_") + ".xlsx");
    } catch (err) {
      console.error(err);
      await showModal({ title: "📤 Export failed", text: "Could not create the file.", okText: "OK" });
    }
  }
  $("addRow").addEventListener("click", async () => {
    if (GUEST) {
      words.push({ id: "g" + Date.now(), listId: currentList.id, a: "", b: "" });
      save(); renderList();
      const inputs = $("listBody").querySelectorAll("tr:last-child input");
      if (inputs[0]) inputs[0].focus();
      return;
    }
    const { data, error } = await supabase
      .from("words")
      .insert({ lang1: "", lang2: "", list_id: currentList.id })
      .select("id, lang1, lang2")
      .single();
    if (error) { console.error(error); return; }
    words.push({ id: data.id, a: data.lang1, b: data.lang2 });
    renderList();
    const inputs = $("listBody").querySelectorAll("tr:last-child input");
    if (inputs[0]) inputs[0].focus();
  });
  $("addRowBottom").addEventListener("click", () => $("addRow").click());
  $("saveListBtn").addEventListener("click", () => flushList());
  $("clearList").addEventListener("click", async () => {
    const ok = await showModal({ title: "🧹 Clear list", text: "Remove all words from this list?", okText: "Clear" }); 
    if (words.length && ok) {
      if (GUEST) {
        const all = JSON.parse(localStorage.getItem(GUEST_WORDS_KEY) || "[]");
        localStorage.setItem(GUEST_WORDS_KEY, JSON.stringify(all.filter((w) => w.listId !== currentList.id)));
        words = [];
        renderList();
        return;
      }
      await supabase.from("words").delete().eq("list_id", currentList.id);
      words = [];
      renderList();
    }
  });
  $("col1name").addEventListener("input", () => { saveColNames(); updateHeaders(); });
  $("col2name").addEventListener("input", () => { saveColNames(); updateHeaders(); });

  // ---------- Quiz helpers ----------
  function refreshContinueBtn() {
    const b = $("continueQuizBtn");
    if (!b) return;
    const tab = document.querySelector(".tab.active");
    const onOverview = !!(tab && tab.dataset.tab === "overview");
    if (!onOverview || activeQuiz || currentQuizMode() || currentPuzzleActive()) { b.classList.add("hidden"); return; }
    b.classList.toggle("hidden", !localStorage.getItem("hippo-last-quiz"));
  }
  async function continueLastQuiz() {
    let lq = null;
    try { lq = JSON.parse(localStorage.getItem("hippo-last-quiz") || "null"); } catch (e) {}
    if (!lq || !lq.listId || !lists.find((l) => l.id === lq.listId)) {
      await showModal({ title: "Resume", text: "No unfinished quiz on this device.", okText: "OK" });
      return;
    }
    await openList(lq.listId);
    if (lq.mode === "pz") { await maybeResumePuzzle(); return; }
    const saved = await loadSavedQuiz();
    if (!saved || !saved.state || saved.mode !== lq.mode || !((saved.state.queue || []).length > saved.state.idx)) {
      await showModal({ title: "Resume", text: "No unfinished quiz on this device.", okText: "OK" });
      return;
    }
    resyncSavedQuiz(saved.state);
    activeQuiz = saved.mode;
    if (saved.mode === "mc") mc = saved.state;
    else if (saved.mode === "ty") ty = saved.state;
    else fl = saved.state;
    quizOpts = saved.opts || quizOpts;
    activateTab(saved.mode === "mc" ? "quiz-mc" : saved.mode === "ty" ? "quiz-type" : "flash");
    if (saved.mode === "mc") mcNext();
    else if (saved.mode === "ty") typeNext();
    else flashShow();
    setQuizChrome(saved.mode === "mc" ? "panel-quiz-mc" : saved.mode === "ty" ? "panel-quiz-type" : "panel-flash", false);
    setQuizTabs(true);
  }
  $("continueQuizBtn").addEventListener("click", continueLastQuiz);
  
  function gradeFeedback(grade) {
    if (grade < 5.5) return "Keep going — don't give up! 💪";
    if (grade < 7.5) return "Splashing great! You are on the right path! 🌱";
    if (grade < 9.5) return "Awesome! One more? Practice makes perfect 🌟";
    return "You nailed it! 🦛👑";
  }
  async function confirmLeaveQuiz(mode) {
    if (!mode) return true;
    const res = await showModal({
      title: "Leave quiz?",
      text: "Are you sure you want to leave?",
      okText: "End Quiz",
      extraButton: { label: "Leave but save", value: "save" }
    });
    if (res === "save") { activeQuiz = null; saveQuiz(mode); resetQuizUI(mode); return true; }
    if (res === true) { clearSavedQuiz(); activeQuiz = null; resetQuizUI(mode); return true; }
    return false;
  }
  function resetQuizUI(mode) {
    if (mode === "mc") {
      mc = { queue: [], total: 0, idx: 0, score: 0, locked: false };
      $("mcChoices").innerHTML = ""; $("mcFeedback").textContent = ""; $("mcPrompt").textContent = "";
      setQuizChrome("panel-quiz-mc", true);
    }
    if (mode === "ty") {
      ty = { queue: [], total: 0, idx: 0, score: 0 };
      $("typeInput").classList.add("hidden"); $("typeContinue").classList.add("hidden"); const ta0 = $("typeOkAnyway"); if (ta0) ta0.classList.add("hidden"); $("typeFeedback").textContent = ""; $("typePrompt").textContent = ""; $("typeHint").textContent = "";
      setQuizChrome("panel-quiz-type", true);
    }
    if (mode === "fl") {
      fl = { queue: [], idx: 0, marks: {} };
      $("flashFront").textContent = "🦛"; $("flashBack").textContent = "…";
      $("panel-flash").querySelector(".flash-nav").classList.add("hidden");
      setQuizChrome("panel-flash", true);
    }
    $("mcScore").textContent = "Score: 0/0"; $("mcCount").textContent = ""; $("mcProgress").style.width = "0%";
    $("typeScore").textContent = "Score: 0/0"; $("typeCount").textContent = ""; $("typeProgress").style.width = "0%";
    $("flashCount").textContent = "Card 0/0";
    editMode = null;
    freezeQuizPanel(mode, false);
    updateNewlistTab();
    updateStatsFilterRows();
  }
  function setQuizChrome(panelId, show) {
    const p = $(panelId);
    p.querySelector(".quiz-controls").classList.toggle("hidden", !show);
    const o = p.querySelector(".quiz-options");
    if (o) o.classList.toggle("hidden", !show);
  }
  function currentQuizMode() {
    const t = document.querySelector(".tab.active");
    if (!t) return null;
    const tab = t.dataset.tab;
    if (tab === "quiz-mc" && mc.queue.length > mc.idx) return "mc";
    if (tab === "quiz-type" && ty.queue.length > ty.idx) return "ty";
    if (tab === "flash" && fl.queue.length > fl.idx) return "fl";
    return null;
  }
  function currentPuzzleActive() {
    const t = document.querySelector(".tab.active");
    return !!(t && t.dataset.tab === "puzzle" && pz.words.length);
  }
  function updateNewlistTab() {
    const t = document.querySelector('.tab[data-tab="newlist"]');
    const tab = document.querySelector(".tab.active");
    const cur = currentQuizMode();
    const inListView = !!currentList && tab && ["list", "flash", "quiz-mc", "quiz-type", "puzzle"].includes(tab.dataset.tab);
    if (t) t.classList.toggle("hidden", !!cur || inListView);
    const tb = document.querySelector(".tabs");
    const pp = $("panel-puzzle");
    const pzTop = pp && pp.querySelector(".quiz-controls");
    const pzRunning = !!(tab && tab.dataset.tab === "puzzle" && pzTop && pzTop.classList.contains("hidden"));
    if (tb) { tb.classList.toggle("quiz-only", !!cur || pzRunning); tb.classList.toggle("editing", !!editMode); }
    const eb = $("quizEditBtn");
    if (eb) {
      if (!cur && editMode) { editMode = null; eb.classList.remove("editing"); eb.textContent = "✏️ Correct error"; }
      eb.classList.toggle("hidden", !cur);
    }
    const ecb = $("quizEditCancelBtn");
    if (ecb) ecb.classList.toggle("hidden", !(cur && editMode));
  }
  const QUIZ_SAVE_KEY = "hippo-quiz-save";
  function quizSaveKey() { return QUIZ_SAVE_KEY + "-" + (currentList ? currentList.id : "none"); }
  async function saveQuiz(mode) {
    if (!mode) return;
    const st = mode === "mc" ? mc : mode === "ty" ? ty : fl;
    if (!st || !st.queue || !st.queue.length) return;
    localStorage.setItem(quizSaveKey(), JSON.stringify({ mode, state: st, opts: quizOpts, listId: currentList ? currentList.id : null }));
    if (!GUEST && currentList) {
      const uid = await myUid();
      if (uid) {
        const { error } = await supabase.from("quiz_saves")
          .upsert({ user_id: uid, list_id: currentList.id, mode, state: st, opts: quizOpts }, { onConflict: "user_id,list_id" });
        if (error) console.error("quiz save failed", error);
      }
    }
    updateQuizSavedIndicator();
    try { localStorage.setItem("hippo-last-quiz", JSON.stringify({ listId: currentList ? currentList.id : null, mode })); } catch (e) {}
  }
  async function loadSavedQuiz() {
    if (GUEST || !currentList) {
      try { return JSON.parse(localStorage.getItem(quizSaveKey())); } catch (e) { return null; }
    }
    const uid = await myUid();
    if (uid) {
      const { data, error } = await supabase.from("quiz_saves")
        .select("mode, state, opts, list_id").eq("user_id", uid).eq("list_id", currentList.id).maybeSingle();
      if (error) console.error(error);
      else if (data) return { mode: data.mode, state: data.state, opts: data.opts, listId: data.list_id };
    }
    try { return JSON.parse(localStorage.getItem(quizSaveKey())); } catch (e) { return null; }
  }
  function resyncSavedQuiz(state) {
    if (!state || !Array.isArray(state.queue)) return;
    const idx0 = state.idx || 0;
    const byId = new Map(words.map((w) => [w.id, w]));
    const newQueue = [];
    let removedBeforeIdx = 0;
    const seenIds = new Set();
    state.queue.forEach((item, i) => {
      if (!item) return;
      if (!item.id) { newQueue.push(item); return; }
      const w = byId.get(item.id);
      if (!w || w.hidden || !String(w.a).trim() || !String(w.b).trim()) {
        if (i < idx0) removedBeforeIdx++;
        return;
      }
      item.prompt = item.ps === "b" ? w.b : w.a;
      item.answer = item.as === "a" ? w.a : w.b;
      item.exLines = [...new Set(exOfStr(w.a).concat(exOfStr(w.b)))];
      newQueue.push(item);
      seenIds.add(item.id);
    });
    const first = newQueue.find((x) => x && x.id);
    const dir2 = first ? first.ps === "b" : false;
    const img = !!(currentList && currentList.imgMode);
    words.forEach((w) => {
      if (seenIds.has(w.id)) return;
      if (w.hidden || !String(w.a).trim() || !String(w.b).trim()) return;
      const exLines = [...new Set(exOfStr(w.a).concat(exOfStr(w.b)))];
      if (dir2) newQueue.push({ id: w.id, ps: "b", as: "a", prompt: w.b, answer: w.a, answerImg: img, exLines });
      else newQueue.push({ id: w.id, ps: "a", as: "b", prompt: w.a, answer: w.b, answerImg: false, exLines });
    });
    state.queue = newQueue;
    state.idx = Math.max(0, Math.min(idx0 - removedBeforeIdx, newQueue.length));
    if (typeof state.total === "number") state.total = newQueue.length;
  }
  async function maybeResumeQuiz(mode) {
    const saved = await loadSavedQuiz();
    if (!saved || !saved.state) return null;
    if (saved.listId && currentList && saved.listId !== currentList.id) return null;
    if (mode && saved.mode !== mode) return null;
    if (currentQuizMode()) return null;
    resyncSavedQuiz(saved.state);
    if (!((saved.state.queue || []).length > saved.state.idx)) { clearSavedQuiz(); updateQuizSavedIndicator(); return null; }
    const res = await showModal({
      title: "🦛 Unfinished quiz",
      text: "This list has a saved quiz. Resume it or start fresh?",
      okText: "Resume",
      extraButton: { label: "Discard", value: "discard" }
    });
    if (res === true || res === "save") {
      activeQuiz = saved.mode;
      if (saved.mode === "mc") mc = saved.state; else if (saved.mode === "ty") ty = saved.state; else fl = saved.state;
      quizOpts = saved.opts || quizOpts;
      if (saved.mode === "mc") { activateTab("quiz-mc"); mcNext(); }
      else if (saved.mode === "ty") { activateTab("quiz-type"); typeNext(); }
      else { activateTab("flash"); flashShow(); }
      setQuizChrome(saved.mode === "mc" ? "panel-quiz-mc" : saved.mode === "ty" ? "panel-quiz-type" : "panel-flash", false);
      setQuizTabs(true);
      updateQuizSavedIndicator();
      return "resumed";
    }
    if (res === "discard") { clearSavedQuiz(); updateQuizSavedIndicator(); return "discarded"; }
    updateQuizSavedIndicator();
    return "cancel";
  }
  async function clearSavedQuiz() {
    localStorage.removeItem(quizSaveKey());
    if (!GUEST && currentList) {
      const uid = await myUid();
      if (uid) {
        const { error } = await supabase.from("quiz_saves").delete().eq("user_id", uid).eq("list_id", currentList.id);
        if (error) console.error(error);
      }
    }
    updateQuizSavedIndicator();
    try {
      const lq = JSON.parse(localStorage.getItem("hippo-last-quiz") || "null");
      if (lq && currentList && lq.listId === currentList.id) localStorage.removeItem("hippo-last-quiz");
    } catch (e) {}
  }
  async function updateQuizSavedIndicator() {
    const tabs = {
      mc: document.querySelector('.tab[data-tab="quiz-mc"]'),
      ty: document.querySelector('.tab[data-tab="quiz-type"]'),
      fl: document.querySelector('.tab[data-tab="flash"]'),
      pz: document.querySelector('.tab[data-tab="puzzle"]')
    };
    if (activeQuiz) { Object.values(tabs).forEach((t) => { if (t) t.classList.remove("has-saved"); }); return; }
    const saved = await loadSavedQuiz();
    const has = !!(saved && saved.state && (saved.mode === "pz" ? (saved.state.words || []).length > 0 : (saved.state.queue || []).length > saved.state.idx));
    const key = has && saved.mode ? saved.mode : null;
    Object.entries(tabs).forEach(([m, t]) => { if (t) t.classList.toggle("has-saved", key === m); });
  refreshContinueBtn();
  }
  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }
  function normalize(s) {
    s = s.trim().toLowerCase().replace(/[\u2010-\u2015\u2212]/g, "-").replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
    if (quizOpts.punct === false) s = s.replace(/[.,!?;:"'«»“”‘’…—–-]/g, "");
    return s;
  }
  function esc(s) { return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
  function normalizeMap(s) {
    const raw = String(s);
    let text = "";
    const map = [];
    let i = 0, pendingSpace = false;
    const punctRe = /[.,!?;:\"'\u00ab\u00bb\u201c\u201d\u2018\u2019\u2026\u2014\u2013-]/;
    while (i < raw.length) {
      let ch = raw[i];
      if (/[\\u2010-\\u2015\\u2212]/.test(ch)) ch = "-";
      if (ch === "(") {
        const close = raw.indexOf(")", i);
        if (close >= 0) { pendingSpace = true; i = close + 1; continue; }
      }
      if (/\s/.test(ch)) { pendingSpace = true; i++; continue; }
      if (quizOpts.punct === false && punctRe.test(ch)) { i++; continue; }
      if (pendingSpace) { if (text.length) { text += " "; map.push(-1); } pendingSpace = false; }
      text += quizOpts.caseSensitive ? ch : ch.toLowerCase();
      map.push(i);
      i++;
    }
    return { text, map };
  }
  function diffHighlight(given, target) {
    const raw = String(target);
    let cmpT, map;
    if (quizOpts.caseSensitive) {
      const start = raw.length - raw.trimStart().length;
      cmpT = raw.trim();
      map = cmpT.split("").map((_, i) => start + i);
    } else {
      const r = normalizeMap(raw);
      cmpT = r.text; map = r.map;
    }
    let p = 0;
    while (p < given.length && p < cmpT.length && given[p] === cmpT[p]) p++;
    let s = 0;
    while (s < given.length - p && s < cmpT.length - p && given[given.length - 1 - s] === cmpT[cmpT.length - 1 - s]) s++;
    const marks = new Map();
    for (let j = 0; j < cmpT.length; j++) {
      if (map[j] < 0) continue;
      if (j < p || j >= cmpT.length - s) marks.set(map[j], "ok");
      else marks.set(map[j], "err");
    }
    let html = "";
    for (let r = 0; r < raw.length; r++) {
      const mk = marks.get(r);
      const ch = esc(raw[r]);
      if (mk === "ok") html += '<span class="ok">' + ch + "</span>";
      else if (mk === "err") html += '<span class="err">' + ch + "</span>";
      else html += ch;
    }
    return html;
  }
  function stripEx(s) { return String(s).replace(/\(\s*EX:[^)]*\)/gi, " "); }
  function acceptedAnswers(answer) {
    return stripEx(answer).split(";")
      .map((s) => (quizOpts.caseSensitive ? s.trim() : normalize(s)))
      .filter(Boolean);
  }
  function levenshtein(a, b) {
    const m = a.length, n = b.length;
    const d = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
    for (let j = 1; j <= n; j++) d[0][j] = j;
    for (let i = 1; i <= m; i++)
      for (let j = 1; j <= n; j++)
        d[i][j] = Math.min(d[i-1][j] + 1, d[i][j-1] + 1, d[i-1][j-1] + (a[i-1] === b[j-1] ? 0 : 1));
    return d[m][n];
  }
  function shuffleLetters(text) {
    return text.split(" ").map((word) => {
      const arr = word.split("");
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
      const s = arr.join("");
      return (s === word && word.length > 1) ? shuffleLetters(word) : s;
    }).join(" ");
  }
  function getPairs(direction) {
    const exOf = (s) => {
      const m = String(s || "").match(/\(\s*EX:([^)]*)\)/i);
      return m ? m[1].split(";").map((x) => x.trim()).filter(Boolean) : [];
    };
    return words
      .filter((w) => w.a.trim() && w.b.trim() && !w.hidden)
      .map((w) => {
        const img = !!(currentList && currentList.imgMode);
        const exLines = [...new Set(exOf(w.a).concat(exOf(w.b)))];
        if (direction === "both") {
          return Math.random() < 0.5
            ? { id: w.id, ps: "a", as: "b", prompt: w.a, answer: w.b, answerImg: false, exLines }
            : { id: w.id, ps: "b", as: "a", prompt: w.b, answer: w.a, answerImg: img, exLines };
        }
        return direction === "2to1"
          ? { id: w.id, ps: "b", as: "a", prompt: w.b, answer: w.a, answerImg: img, exLines }
          : { id: w.id, ps: "a", as: "b", prompt: w.a, answer: w.b, answerImg: false, exLines };
      });
  }
  function exOfStr(s) {
    const m = String(s || "").match(/\(\s*EX:([^)]*)\)/i);
    return m ? m[1].split(";").map((x) => x.trim()).filter(Boolean) : [];
  }
  function saveEditedWord(item, np, na) {
    item.prompt = np; item.answer = na;
    const w = words.find((x) => x.id === item.id);
    if (!w) return;
    if (item.ps === "a") w.a = np; else w.b = np;
    if (item.as === "a") w.a = na; else w.b = na;
    item.exLines = [...new Set(exOfStr(w.a).concat(exOfStr(w.b)))];
    if (GUEST) save(); else saveWordRow(w);
  }
  function makeEditInput(id, value) {
    const inp = document.createElement("input");
    inp.type = "text"; inp.id = id; inp.className = "answer-input edit-input"; inp.value = value;
    return inp;
  }
  function renderQuizEditUI(mode) {
    if (mode === "ty") {
      const item = ty.shown || ty.queue[ty.idx];
      if (!item) return;
      const p = $("typePrompt"); p.innerHTML = ""; p.style.fontSize = "";
      p.appendChild(makeEditInput("editPrompt", String(item.prompt)));
      const fb = $("typeFeedback");
      if (fb.classList.contains("bad")) { fb.innerHTML = ""; fb.appendChild(makeEditInput("editAnswer", String(item.answer))); }
    } else if (mode === "mc") {
      const item = mc.shown || mc.queue[mc.idx];
      if (!item) return;
      const p = $("mcPrompt"); p.innerHTML = ""; p.style.fontSize = "";
      p.appendChild(makeEditInput("editPrompt", String(item.prompt)));
      const fb = $("mcFeedback");
      if (fb.classList.contains("bad")) { fb.innerHTML = ""; fb.appendChild(makeEditInput("editAnswer", String(item.answer))); }
    } else if (mode === "fl") {
      const item = fl.shown || fl.queue[fl.idx];
      if (!item) return;
      const front = $("flashFront"); front.innerHTML = "";
      front.appendChild(makeEditInput("editPrompt", String(item.prompt)));
      if ($("flashCard").classList.contains("flipped")) {
        const back = $("flashBack"); back.innerHTML = "";
        back.appendChild(makeEditInput("editAnswer", String(item.answer)));
      }
    }
  }
  function freezeQuizPanel(mode, on) {
    const panelId = mode === "mc" ? "panel-quiz-mc" : mode === "ty" ? "panel-quiz-type" : mode === "fl" ? "panel-flash" : null;
    const p = panelId ? $(panelId) : null;
    if (!p) return;
    p.querySelectorAll("button, input, select").forEach((el) => { el.disabled = on; });
    if (on) p.querySelectorAll(".edit-input").forEach((el) => { el.disabled = false; });
  }
  function restoreTypeAfterEdit(saved) {
    const item = ty.shown || ty.queue[ty.idx];
    editMode = null;
    const btn = $("quizEditBtn");
    if (btn) { btn.classList.remove("editing"); btn.textContent = "✏️ Correct error"; }
    const cb = $("quizEditCancelBtn"); if (cb) cb.classList.add("hidden");
    freezeQuizPanel("ty", false);
    if (item) {
      const p = $("typePrompt");
      const exm = String(item.prompt).match(/\(\s*EX:([^)]*)\)/i);
      let ptext = String(item.prompt);
      if (exm) ptext = (ptext.slice(0, exm.index) + ptext.slice(exm.index + exm[0].length)).replace(/\s+/g, " ").trim();
      if (currentList && currentList.imgMode) p.innerHTML = '<img src="' + item.prompt + '" style="max-width:220px;max-height:170px;border-radius:12px;">';
      else { p.innerHTML = ""; p.textContent = ptext; }
      const fb = $("typeFeedback");
      const wasWrong = !!(item.missed || ty.awaitContinue);
      if (saved && wasWrong) {
        fb.textContent = "✘ Wrong";
        fb.classList.add("bad"); fb.classList.remove("good");
      } else if (!saved && wasWrong) {
        const target = stripEx(item.answer).split(";")[0].trim();
        const given = $("typeInput").value;
        fb.innerHTML = "✘ Almost! It was: " + diffHighlight(quizOpts.caseSensitive ? given.trim() : normalize(given), target);
        fb.classList.add("bad"); fb.classList.remove("good");
      } else {
        fb.innerHTML = "";
        fb.className = "feedback";
      }
    }
    ty.locked = false;
    updateNewlistTab();
  }
  function quizEditToggle() {
    const cur = currentQuizMode();
    const btn = $("quizEditBtn");
    if (!cur || !btn) return;
    if (editMode === cur) {
      const item = cur === "mc" ? mc.shown : cur === "ty" ? ty.shown : fl.shown;
      if (item) {
        const pe = $("editPrompt"), ae = $("editAnswer");
        saveEditedWord(item, pe ? pe.value : item.prompt, ae ? ae.value : item.answer);
      }
      if (cur === "ty") { restoreTypeAfterEdit(true); return; }
      editMode = null;
      btn.classList.remove("editing");
      btn.textContent = "✏️ Correct error";
      const cb0 = $("quizEditCancelBtn"); if (cb0) cb0.classList.add("hidden");
      freezeQuizPanel(cur, false);
      if (cur === "mc") { mc.locked = false; mcNext(); }
      else flashShow();
      updateNewlistTab();
      return;
    }
    editMode = cur;
    if (cur === "mc") mc.locked = true;
    if (cur === "ty") ty.locked = true;
    btn.classList.add("editing");
    btn.textContent = "✅ Save & continue";
    const cb = $("quizEditCancelBtn"); if (cb) cb.classList.remove("hidden");
    renderQuizEditUI(cur);
    freezeQuizPanel(cur, true);
    updateNewlistTab();
  }
  $("quizEditBtn").addEventListener("click", quizEditToggle);
  const quizEditCancelBtn = $("quizEditCancelBtn");
  if (quizEditCancelBtn) quizEditCancelBtn.addEventListener("click", () => {
    if (editMode !== "ty") return;
    restoreTypeAfterEdit(false);
  });
  function statColor(id) {
    const s = wordStats[id] || { wrong: 0, right: 0 };
    const d = s.wrong - s.right;
    if (d < 0) return "green";
    if (d === 0 && s.wrong > 0) return "yellow";
    if (d > 0) return "red";
    return null;
  }
  function listHasStats() {
    return words.some((w) => { const s = wordStats[w.id]; return !!(s && (s.wrong + s.right) > 0); });
  }
  function filterPoolByStats(pool, prefix) {
    const g = $(prefix + "NoGreen"), y = $(prefix + "NoYellow");
    const noGreen = g && g.checked, noYellow = y && y.checked;
    if (!noGreen && !noYellow) return pool;
    return pool.filter((p) => {
      const c = statColor(p.id);
      if (noGreen && c === "green") return false;
      if (noYellow && c === "yellow") return false;
      return true;
    });
  }
  function updateStatsFilterRows() {
    const has = !!currentList && listHasStats();
    document.querySelectorAll(".stats-filter-row").forEach((r) => r.classList.toggle("hidden", !has));
  }
  function updateQuizMaxes() {
    if (!currentList) return;
    try {
      $("mcMax").value = filterPoolByStats(getPairs($("mcDirection").value), "mc").length;
      $("typeMax").value = filterPoolByStats(getPairs(currentList.imgMode ? "1to2" : $("typeDirection").value), "ty").length;
      $("flashMax").value = filterPoolByStats(getPairs($("flashDirection").value), "fl").length;
    } catch (e) {}
  }
  document.querySelectorAll(".stats-filter-row input").forEach((cb) => cb.addEventListener("change", updateQuizMaxes));
  ["mcDirection", "typeDirection", "flashDirection"].forEach((id) => {
    const el = $(id);
    if (el) el.addEventListener("change", updateQuizMaxes);
  });
  function updateScore(progressEl, scoreEl, countEl, total, done, score) {
    scoreEl.textContent = "Score: " + score + "/" + done;
    countEl.textContent = done + "/" + total;
    progressEl.style.width = total ? (done / total * 100) + "%" : "0%";
  }

  // ---------- Multiple choice (ongewijzigd) ----------
  let mc = { queue: [], idx: 0, score: 0, locked: false, shown: null };
  async function mcStart() {
    if (!currentList) { $("mcPrompt").textContent = "🦛 Open a list first (🗂️ My lists)"; return; }
    const dir = $("mcDirection").value;
    let pool = filterPoolByStats(getPairs(dir), "mc");
    if (!pool.length) { 
      showModal({ title: "🦛 The pool is empty!", text: "Add words first!", okText: "OK" }); activateTab("list"); return; 
    }
    const r = await maybeResumeQuiz("mc");
    if (r === "resumed" || r === "cancel") return;
    if ($("mcShuffle").checked) pool = shuffle(pool);
    const max = parseInt($("mcMax").value, 10) || pool.length;
    pool = pool.slice(0, Math.min(max, pool.length));
    mc = { queue: pool, total: pool.length, idx: 0, score: 0, locked: false };
    setQuizChrome("panel-quiz-mc", false);
    activeQuiz = "mc";
    updateNewlistTab();
    clearSavedQuiz();
    mcNext();
  }
  function mcNext() {
    if (editMode || !mc.queue.length) return;
    $("mcFeedback").textContent = "";
    $("mcFeedback").className = "feedback";
    if (mc.idx >= mc.queue.length) {
      const pct = mc.total ? Math.round(mc.score / mc.total * 100) : 0;
      const grade = Math.max(1, Math.min(10, Math.round((1 + 9 * (mc.score / mc.total)) * 10) / 10));
      $("mcPrompt").style.fontSize = "4.5rem";
      $("mcPrompt").textContent = grade.toFixed(1);
      $("mcHint").textContent = "Score " + mc.score + "/" + mc.total + " — " + gradeFeedback(grade);
      clearSavedQuiz();
      activeQuiz = null;
      updateNewlistTab();
      $("mcChoices").innerHTML = "";
      setQuizChrome("panel-quiz-mc", true);
      updateScore($("mcProgress"), $("mcScore"), $("mcCount"), mc.total, mc.total, mc.score);
      return;
    }
    mc.locked = false;
    const item = mc.queue[mc.idx];
    mc.shown = item;
    if (typeof item.prompt === "string" && (item.prompt.startsWith("data:image") || item.prompt.startsWith("http")))
      $("mcPrompt").innerHTML = 
        '<img src="' + item.prompt + '" style="max-width:220px;max-height:170px;border-radius:12px;">';
    else $("mcPrompt").textContent = item.prompt;
    $("mcPrompt").style.fontSize = "";
    $("mcHint").textContent = "Pick the correct translation";
    saveQuiz("mc");
    const wrong = shuffle(mc.queue.filter((x) => x.answer !== item.answer)).slice(0, 3).map((x) => x.answer);
    const options = shuffle([item.answer, ...wrong]);
    const box = $("mcChoices");
    box.innerHTML = "";
    options.forEach((opt) => {
      const btn = document.createElement("button");
      btn.className = "choice";
      btn.dataset.opt = opt;
      if (item.answerImg) btn.innerHTML = 
        '<img src="' + opt + '" style="max-width:130px;max-height:95px;border-radius:10px;">';
      else btn.textContent = opt;
      btn.addEventListener("click", () => {
        if (mc.locked) return;
        mc.locked = true;
        if (normalize(opt) === normalize(item.answer)) {
          btn.classList.add("correct");
          if (!item.missed) mc.score++;
          bumpStat(item.id, "right");
          $("mcFeedback").textContent = "✔ Correct!";
          $("mcFeedback").classList.add("good");
        } else {
          btn.classList.add("wrong");
          item.missed = true;
          bumpStat(item.id, "wrong");
          const back = 2 + Math.floor(Math.random() * 3); // 2, 3 of 4
          mc.queue.splice(Math.min(mc.idx + back, mc.queue.length), 0, item);
          $("mcFeedback").textContent = "✘ Oops! It was: " + item.answer;
          $("mcFeedback").classList.add("bad");
          box.querySelectorAll(".choice").forEach((b) => {
            if (normalize(b.dataset.opt) === normalize(item.answer)) b.classList.add("correct");
          });
        }
        updateScore($("mcProgress"), $("mcScore"), $("mcCount"), mc.queue.length, mc.idx + 1, mc.score);
        mc.idx++;
        setTimeout(mcNext, 1200);
      });
      box.appendChild(btn);
    });
    updateScore($("mcProgress"), $("mcScore"), $("mcCount"), mc.queue.length, mc.idx, mc.score);
  }
  $("mcStart").addEventListener("click", mcStart);

  // ---------- Typing ----------
  let ty = { queue: [], idx: 0, score: 0, shown: null };
  async function typeStart() {
    if (!currentList) { $("typePrompt").textContent = "🦛 Open a list first (🗂️ My lists)"; return; }
    quizOpts.caseSensitive = $("typeCase").checked;
    quizOpts.help = document.querySelector('input[name="typeHelp"]:checked').value;
    quizOpts.fuzzy = $("typeFuzzy").checked;
    quizOpts.punct = $("typePunct").checked;
    quizOpts.feedback = document.querySelector('input[name="typeFeedback"]:checked').value;
    const dir = currentList.imgMode ? "1to2" : $("typeDirection").value;
    let pool = filterPoolByStats(getPairs(dir), "ty");
    if (!pool.length) {
      showModal({ title: "🦛 The pool is empty!", text: "Add words first!", okText: "OK" }); activateTab("list"); return; 
    }
    const r = await maybeResumeQuiz("ty");
    if (r === "resumed" || r === "cancel") return;
    if ($("typeShuffle").checked) pool = shuffle(pool);
    const max = parseInt($("typeMax").value, 10) || pool.length;
    pool = pool.slice(0, Math.min(max, pool.length));
    ty = { queue: pool, total: pool.length, idx: 0, score: 0 };
    setQuizChrome("panel-quiz-type", false);
    activeQuiz = "ty";
    updateNewlistTab();
    clearSavedQuiz();
    typeNext();
  }
  function typeAdvance(immediate) {
    ty.locked = true;
    ty.idx++;
    updateScore($("typeProgress"), $("typeScore"), $("typeCount"), ty.queue.length, ty.idx, ty.score);
    saveQuiz("ty");
    if (immediate) typeNext();
    else setTimeout(typeNext, 1200);
  }
  function typeNext() {
    if (editMode || !ty.queue.length) return;
    $("typeFeedback").textContent = "";
    $("typeFeedback").className = "feedback";
    $("typeContinue").classList.add("hidden"); const ta1 = $("typeOkAnyway"); if (ta1) ta1.classList.add("hidden"); ty.awaitContinue = false;
    ty.locked = false;
    if (ty.idx >= ty.queue.length) {
      const pct = ty.total ? Math.round(ty.score / ty.total * 100) : 0;
      const grade = Math.max(1, Math.min(10, Math.round((1 + 9 * (ty.score / ty.total)) * 10) / 10));
      $("typePrompt").style.fontSize = "4.5rem";
      $("typePrompt").textContent = grade.toFixed(1);
      $("typeHint").textContent = "Score " + ty.score + "/" + ty.total + " — " + gradeFeedback(grade);
      clearSavedQuiz();
      activeQuiz = null;
      updateNewlistTab();
      $("typeInput").classList.add("hidden");
      setQuizChrome("panel-quiz-type", true);
      updateScore($("typeProgress"), $("typeScore"), $("typeCount"), ty.total, ty.total, ty.score);
      return;
    }
    $("typeInput").classList.remove("hidden");
    const item = ty.queue[ty.idx];
    ty.shown = item;
    $("typeInput").value = quizOpts.help === "hint" && item.answer ? (stripEx(item.answer).trim()[0] || "") : "";
    $("typePrompt").style.fontSize = "";
    const exm = String(item.prompt).match(/\(\s*EX:([^)]*)\)/i);
    let ptext = String(item.prompt);
    if (exm) ptext = (ptext.slice(0, exm.index) + ptext.slice(exm.index + exm[0].length)).replace(/\s+/g, " ").trim();
    if (!item.exLines) item.exLines = exm ? exm[1].split(";").map((s) => s.trim()).filter(Boolean) : [];
    if (currentList.imgMode) $("typePrompt").innerHTML = '<img src="' + item.prompt + '" style="max-width:220px;max-height:170px;border-radius:12px;">';
    else $("typePrompt").textContent = ptext;
    $("typeHint").textContent = quizOpts.help === "scrambled" && item.answer ? "" + shuffleLetters(item.answer) : "";
    updateScore($("typeProgress"), $("typeScore"), $("typeCount"), ty.queue.length, ty.idx, ty.score);
    $("typeInput").focus();
    saveQuiz("ty");
  }
  function showTypeEx(item) {
    const old = $("typePrompt").querySelector(".type-ex");
    if (old) old.remove();
    if (!item || !item.exLines || !item.exLines.length) return;
    const ex = document.createElement("div");
    ex.className = "type-ex";
    item.exLines.forEach((line) => {
      const d = document.createElement("div");
      d.textContent = line;
      ex.appendChild(d);
    });
    $("typePrompt").appendChild(ex);
  }
  function typeCheck() {
    if (editMode) return;
    if (ty.awaitContinue) {
      ty.awaitContinue = false;
      $("typeContinue").classList.add("hidden");
      typeAdvance(true);
      return;
    }
    if (ty.locked) return;
    const item = ty.queue[ty.idx];
    if (!item) return;
    const given = $("typeInput").value;
    if (!given.trim()) return;
    const givenN = quizOpts.caseSensitive ? given.trim() : normalize(given);
    const ok = acceptedAnswers(item.answer).includes(givenN)
      || (quizOpts.fuzzy && acceptedAnswers(item.answer).some((a) => levenshtein(givenN, a) <= 1));
    showTypeEx(item);
    if (ok) {
      if (!item.missed) ty.score++;
      bumpStat(item.id, "right");
      $("typeFeedback").textContent = "✔ Correct!";
      $("typeFeedback").classList.add("good");
      $("typeFeedback").classList.remove("bad");
      typeAdvance();
    } else {
      item.missed = true;
      bumpStat(item.id, "wrong");
      const back = 2 + Math.floor(Math.random() * 3);
      ty.queue.splice(Math.min(ty.idx + back, ty.queue.length), 0, item);
      $("typeFeedback").classList.add("bad");
      $("typeFeedback").classList.remove("good");
      if (quizOpts.feedback === "never") {
        $("typeFeedback").textContent = "✘ Wrong";
      } else {
        const target = stripEx(item.answer).split(";")[0].trim();
        $("typeFeedback").innerHTML = "✘ Almost! It was: " + diffHighlight(givenN, target);
      }
      if (quizOpts.feedback === "click") {
        ty.awaitContinue = true;
        $("typeContinue").classList.remove("hidden");
        const ta = $("typeOkAnyway"); if (ta) ta.classList.remove("hidden");
        return;
      }
      typeAdvance();
    }
  }
  $("typeInput").addEventListener("keydown", (e) => { if (e.key === "Enter") typeCheck(); });
  $("typeStart").addEventListener("click", typeStart);
  $("typeContinue").addEventListener("click", typeCheck);
  const typeOkAnyway = $("typeOkAnyway");
  if (typeOkAnyway) typeOkAnyway.addEventListener("click", () => {
    if (!ty.awaitContinue) return;
    ty.awaitContinue = false;
    typeOkAnyway.classList.add("hidden");
    $("typeContinue").classList.add("hidden");
    const item = ty.queue[ty.idx];
    if (item) {
      const re = ty.queue.indexOf(item, ty.idx + 1);
      if (re >= 0) ty.queue.splice(re, 1);
      ty.score++;
      bumpStat(item.id, "right");
    }
    $("typeFeedback").textContent = "✔ Correct!";
    $("typeFeedback").classList.add("good");
    $("typeFeedback").classList.remove("bad");
    typeAdvance(true);
  });
  
  function updateOvBtns() {
    const e = $("panel-overview").classList.contains("show-ov-edit");
    const d = $("panel-overview").classList.contains("show-ov-del");
    const eb = $("ovEditBtn"), db = $("ovDelBtn");
    eb.textContent = e ? "✏️ Edit title ✅" : "✏️ Edit title";
    eb.style.color = e ? "#43d17c" : "";
    db.textContent = d ? "🗑️ Delete ✅" : "🗑️ Delete";
    db.style.color = d ? "#43d17c" : "";
  }
  $("ovEditBtn").addEventListener("click", () => { $("panel-overview").classList.toggle("show-ov-edit"); updateOvBtns(); });
  $("ovDelBtn").addEventListener("click", () => { $("panel-overview").classList.toggle("show-ov-del"); updateOvBtns(); });

  // ---------- Flashcards ----------
  let fl = { queue: [], idx: 0, marks: {}, shown: null };
  async function flashStart() {
    if (!currentList) { $("flashFront").textContent = "🦛 Open a list first (🗂️ My lists)"; return; }
    let pool = filterPoolByStats(getPairs($("flashDirection").value), "fl");
    if (!pool.length) { 
      showModal({ title: "🦛 The pool is empty!", text: "Add words first!", okText: "OK" }); activateTab("list"); return; 
    }
    const r = await maybeResumeQuiz("fl");
    if (r === "resumed" || r === "cancel") return;
    if ($("flashShuffle").checked) pool = shuffle(pool);
    const max = parseInt($("flashMax").value, 10) || pool.length;
    pool = pool.slice(0, Math.min(max, pool.length));
    fl = { queue: pool, idx: 0, marks: {} };
    setQuizChrome("panel-flash", false);
    activeQuiz = "fl";
    updateNewlistTab();
    clearSavedQuiz();
    $("panel-flash").querySelector(".flash-nav").classList.remove("hidden");
    flashShow();
  }
  function flashShow() {
    $("flashCard").classList.remove("flipped");
    setTimeout(() => {
    if (editMode === "fl" || !fl.queue.length) return;
    const item = fl.queue[fl.idx];
    fl.shown = item;
    const p = item ? item.prompt : "🦛";
    const a = item ? item.answer : "…";
    if (typeof p === "string" && (p.startsWith("data:image") || p.startsWith("http"))) $("flashFront").innerHTML = 
      '<img src="' + p + '" style="max-height:180px;border-radius:12px;">';
    else $("flashFront").textContent = p;
    if (typeof a === "string" && (a.startsWith("data:image") || a.startsWith("http"))) $("flashBack").innerHTML = 
      '<img src="' + a + '" style="max-height:180px;border-radius:12px;">';
    else $("flashBack").textContent = a;
    const vals = Object.values(fl.marks);
    const good = vals.filter((v) => v === "good").length;
    const bad = vals.filter((v) => v === "bad").length;
    $("flashCount").textContent = "Card " + (fl.idx + 1) + "/" + fl.queue.length
      + (fl.marks[fl.idx] === "good" ? " ✔" : fl.marks[fl.idx] === "bad" ? " ✘" : "")
      + (vals.length ? " — ✔" + good + " ✘" + bad : "");
  saveQuiz("fl");
  }, 250);
  }
  $("flashGood").addEventListener("click", () => { 
    if (editMode) return; 
    fl.marks[fl.idx] = "good"; saveQuiz("fl"); flashShow(); bumpStat(fl.queue[fl.idx].id, "right");
  });
  $("flashBad").addEventListener("click", () => { 
    if (editMode) return; 
    fl.marks[fl.idx] = "bad"; saveQuiz("fl"); flashShow(); bumpStat(fl.queue[fl.idx].id, "wrong");
  });
  $("flashDone").addEventListener("click", async () => {
    if (editMode) return;
    const vals = Object.values(fl.marks);
    const good = vals.filter((v) => v === "good").length;
    const total = vals.length;
    const grade = total ? Math.max(1, Math.min(10, Math.round((1 + 9 * (good / total)) * 10) / 10)) : 0;
    clearSavedQuiz(); activeQuiz = null;
    await showModal({ title: "🏁 Flashcards done", text: "Score: " + good + "/" + total + (total ? " — grade " + grade.toFixed(1) + " — " + gradeFeedback(grade) : " (no cards marked)"), okText: "OK" });
    resetQuizUI("fl");
  });
  $("flashCard").addEventListener("click", () => $("flashCard").classList.toggle("flipped"));
  $("flashNext").addEventListener("click", () => {
    if (editMode) return;
    if (fl.queue.length) { fl.idx = (fl.idx + 1) % fl.queue.length; flashShow(); }
  });
  $("flashPrev").addEventListener("click", () => {
    if (editMode) return;
    if (fl.queue.length) { fl.idx = (fl.idx - 1 + fl.queue.length) % fl.queue.length; flashShow(); }
  });
  $("flashStart").addEventListener("click", flashStart);
  document.addEventListener("keydown", (e) => {
    const t = document.querySelector(".tab.active");
    if (!t || t.dataset.tab !== "flash" || !fl.queue.length || editMode) return;
    if (e.key === "ArrowRight") { fl.idx = (fl.idx + 1) % fl.queue.length; flashShow(); }
    if (e.key === "ArrowLeft") { fl.idx = (fl.idx - 1 + fl.queue.length) % fl.queue.length; flashShow(); }
  });

  // ---------- Go back ----------
  async function backToList() {
    if (currentList) await flushList();
    const cur = currentQuizMode();
    if (cur && !(await confirmLeaveQuiz(cur))) return;
    if (currentPuzzleActive() && !(await confirmLeavePuzzle())) return;
    if (currentList) { renderList(); activateTab("list"); }
  }
  $("mcBack").addEventListener("click", backToList);
  $("typeBack").addEventListener("click", backToList);
  $("flashBackBtn").addEventListener("click", backToList);
  
  // ---------- Importeren/Exporteren ----------
  $("importBtn").addEventListener("click", () => $("importFile").click());
  $("exportBtn").addEventListener("click", async () => {
    if (!currentList) {
      await showModal({ title: "📤 Export", text: "Open a list first (🗂️ My lists)", okText: "OK" });
      return;
    }
    await flushList();
    const rows = words.map((w) => [w.a, w.b]);
    try {
      const mod = await import("https://esm.sh/xlsx@0.18.5");
      const XLSX = mod.default || mod.XLSX || mod;
      const ws = XLSX.utils.aoa_to_sheet(rows);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Words");
      XLSX.writeFile(wb, (currentList.name || "list").replace(/[\\/:*?"<>|]/g, "_") + ".xlsx");
    } catch (err) {
      console.error(err);
      await showModal({ title: "📤 Export failed", text: "Could not create the file.", okText: "OK" });
    }
  });

  $("importFile").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    if (!currentList) {
      await showModal({ title: "📥 Import", text: "Open a list first (🗂️ My lists)", okText: "OK" });
      return;
    }
    let rows = [];
    try {
      if (file.name.toLowerCase().endsWith(".csv")) {
        const text = await file.text();
        rows = text.split(/\r?\n/).map((l) => l.split(/[;,\t]/));
      } else {
        const mod = await import("https://esm.sh/xlsx@0.18.5");
        const XLSX = mod.default || mod.XLSX || mod;
        const wb = XLSX.read(await file.arrayBuffer());
        rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 });
      }
    } catch (err) {
      console.error(err);
      await showModal({ title: "📥 Import failed", text: "Could not read that file. Use .csv or .xlsx with columns A and B.", okText: "OK" });
      return;
    }
    const clean = rows
      .map((r) => [String(r[0] ?? "").trim(), String(r[1] ?? "").trim()])
      .filter((r) => r[0] || r[1]);
    if (!clean.length) {
      await showModal({ title: "📥 Import", text: "No words found in columns A and B.", okText: "OK" });
      return;
    }
    if (GUEST) {
      const all = JSON.parse(localStorage.getItem(GUEST_WORDS_KEY) || "[]");
      const emptyIdx = all.findIndex((w) => w.listId === currentList.id && !w.a.trim() && !w.b.trim());
      clean.forEach((r, i) => {
        if (i === 0 && emptyIdx >= 0) { all[emptyIdx].a = r[0]; all[emptyIdx].b = r[1]; }
        else all.push({ id: "g" + Date.now() + "_" + i, listId: currentList.id, a: r[0], b: r[1] });
      });
      localStorage.setItem(GUEST_WORDS_KEY, JSON.stringify(all));
    } else {
      const rows = clean.map((r) => ({ lang1: r[0], lang2: r[1], list_id: currentList.id }));
      const emptyRow = words.find((w) => !w.a.trim() && !w.b.trim());
      if (emptyRow && rows.length) {
        await supabase.from("words").update({ lang1: rows[0].lang1, lang2: rows[0].lang2 }).eq("id", emptyRow.id);
        rows.shift();
      }
      for (let i = 0; i < rows.length; i += 500) {
        const { error } = await supabase.from("words").insert(rows.slice(i, i + 500));
        if (error) { console.error(error); }
      }
    }
    await loadWords();
    renderList();
    activateTab("list");
    await showModal({
      title: "📥 Import done", text: clean.length + " words added to “" + currentList.name + "”!", okText: "OK" });
  });

  let tipMode = null;
  function showTip(mode) {
    const note = $("tipNote");
    if (tipMode === mode) { tipMode = null; note.classList.add("hidden"); note.textContent = ""; return; }
    tipMode = mode;
    note.innerHTML = mode === "semi"
      ? 'Use <b>;</b> for multiple accepted answers, for example: hey; hi.'
      : mode === "ex"
        ? 'Use <b>(EX: ...)</b> to add clarification afterwards, for example: come (EX: I will come to your house.). The example shows in typing quiz after your answer. Everything between the <b>(parentheses)</b> will not be part of the answer.'
        : 'Anything in <b>(parentheses)</b> will be ignored.';
    note.classList.remove("hidden");
  }
  $("tipSemi").addEventListener("click", () => showTip("semi"));
  $("tipParen").addEventListener("click", () => showTip("paren"));
  $("tipEx").addEventListener("click", () => showTip("ex"));
  function updateDelBtn() {
    const on = $("panel-list").classList.contains("show-del");
    const desk = window.matchMedia("(min-width: 561px)").matches;
    $("clearList").classList.toggle("hidden", !on);
    const b = $("toggleDelBtn");
    b.textContent = on ? "🗑️ Delete ✅" : "🗑️ Delete";
    b.style.color = on ? "#43d17c" : "";
  }
  $("toggleDelBtn").addEventListener("click", () => {
    $("panel-list").classList.toggle("show-del");
    updateDelBtn();
  });
    function updateOrderBtn() {
    const on = $("panel-list").classList.contains("show-order");
    const b = $("orderBtn");
    b.textContent = on ? "☰ Order ✅" : "☰ Order";
    b.style.color = on ? "#43d17c" : "";
  }
  $("orderBtn").addEventListener("click", () => {
    $("panel-list").classList.toggle("show-order");
    updateOrderBtn();
    renderList();
  });
  async function sortWords(col) {
    words.sort((x, y) => String(x[col]).localeCompare(String(y[col]), "nl"));
    if (GUEST) save();
    else for (let k = 0; k < words.length; k++) {
      await supabase.from("words").update({ created_at: new Date(1700000000000 + k * 1000).toISOString() }).eq("id", words[k].id);
    }
    renderList();
  }
  $("sortA").addEventListener("click", () => sortWords("a"));
  $("sortB").addEventListener("click", () => sortWords("b"));
  async function sortFolderLists(f, dir) {
    const inFolder = lists.filter((l) => l.folder === f.id);
    inFolder.sort((x, y) => dir === "a" ? x.name.localeCompare(y.name, "nl") : y.name.localeCompare(x.name, "nl"));
    let j = 0;
    lists = lists.map((l) => l.folder === f.id ? inFolder[j++] : l);
    if (GUEST) saveListsGuest();
    else for (let k = 0; k < lists.length; k++) await supabase.from("lists").update({ created_at: new Date(1700000000000 + k * 1000).toISOString() }).eq("id", lists[k].id);
    renderOverview();
  }

  // ---------- Puzzle (crossword) ----------
  let pz = { words: [], grid: null, w: 0, h: 0, ox: 0, oy: 0, cellInput: new Map(), type: "cw", sol: -1, showing: false, prevLetters: null };
  let pzSaveTimer = null;
  let pzZoom = 1;
  function pzEligible(answer) {
    let s = stripEx(String(answer || ""));
    if (s.indexOf("(") >= 0) return null;
    s = s.replace(/[^\p{L}\s]/gu, " ").replace(/\s+/g, " ").trim();
    const parts = s.split(" ").filter(Boolean);
    if (!parts.length || parts.length > 2) return null;
    return parts.join(" ").toUpperCase();
  }
  function pzTryBuild(items, firstDir) {
    const grid = new Map();
    const key = (x, y) => x + "," + y;
    const placed = [];
    let minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
    const lettersOf = (word) => word.replace(/ /g, "").split("");
    function canPlace(word, x, y, dir) {
      const letters = lettersOf(word);
      let crossings = 0;
      for (let i = 0; i < letters.length; i++) {
        const c = letters[i];
        const cx = x + (dir === "H" ? i : 0), cy = y + (dir === "V" ? i : 0);
        const cur = grid.get(key(cx, cy));
        if (cur !== undefined) { if (cur !== c) return -1; crossings++; }
      }
      const bx = x - (dir === "H" ? 1 : 0), by = y - (dir === "V" ? 1 : 0);
      const ex = x + (dir === "H" ? letters.length : 0), ey = y + (dir === "V" ? letters.length : 0);
      if (grid.get(key(bx, by)) !== undefined || grid.get(key(ex, ey)) !== undefined) return -1;
      for (let i = 0; i < letters.length; i++) {
        const cx = x + (dir === "H" ? i : 0), cy = y + (dir === "V" ? i : 0);
        if (grid.get(key(cx, cy)) !== undefined) continue;
        const n1 = grid.get(key(cx + (dir === "H" ? 0 : 1), cy + (dir === "H" ? 1 : 0)));
        const n2 = grid.get(key(cx - (dir === "H" ? 0 : 1), cy - (dir === "H" ? 1 : 0)));
        if (n1 !== undefined || n2 !== undefined) return -1;
      }
      return crossings;
    }
    function place(item, x, y, dir) {
      const letters = lettersOf(item.answer);
      const cells = [];
      for (let i = 0; i < letters.length; i++) {
        const cx = x + (dir === "H" ? i : 0), cy = y + (dir === "V" ? i : 0);
        cells.push([cx, cy]);
        grid.set(key(cx, cy), letters[i]);
        minX = Math.min(minX, cx); minY = Math.min(minY, cy);
        maxX = Math.max(maxX, cx); maxY = Math.max(maxY, cy);
      }
      placed.push({ id: item.id, ps: item.ps, clue: item.clue, answer: item.answer, gapAt: item.answer.indexOf(" "), x, y, dir, cells });
    }
    if (!items.length) return null;
    place(items[0], 0, 0, firstDir === "V" ? "V" : "H");
    const todo = items.slice(1);
    for (let pass = 0; pass < 4 && todo.length; pass++) {
      for (let i = todo.length - 1; i >= 0; i--) {
        const w = todo[i].answer;
        const wl = lettersOf(w);
        const options = [];
        for (const p of placed) {
          for (const [cx, cy] of p.cells) {
            const letter = grid.get(key(cx, cy));
            if (!letter) continue;
            for (let li = 0; li < wl.length; li++) {
              if (wl[li] !== letter) continue;
              const dir = p.dir === "H" ? "V" : "H";
              const sx = cx - (dir === "H" ? li : 0), sy = cy - (dir === "V" ? li : 0);
              const cr = canPlace(w, sx, sy, dir);
              if (cr <= 0) continue;
              let nMinX = minX, nMinY = minY, nMaxX = maxX, nMaxY = maxY;
              for (let k = 0; k < wl.length; k++) {
                const px = sx + (dir === "H" ? k : 0), py = sy + (dir === "V" ? k : 0);
                nMinX = Math.min(nMinX, px); nMinY = Math.min(nMinY, py);
                nMaxX = Math.max(nMaxX, px); nMaxY = Math.max(nMaxY, py);
              }
              const nw = nMaxX - nMinX + 1, nh = nMaxY - nMinY + 1;
              options.push({ sx, sy, dir, cr, area: nw * nh, maxDim: Math.max(nw, nh) });
            }
          }
        }
        if (options.length) {
          options.sort((a, b) => (b.cr - a.cr) || (a.area - b.area) || (a.maxDim - b.maxDim));
          const o = options[0];
          place(todo[i], o.sx, o.sy, o.dir);
          todo.splice(i, 1);
        }
      }
    }
    return { grid, placed };
  }
  function pzBBox(grid) {
    let minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
    grid.forEach((v, k) => {
      const p = k.split(",").map(Number);
      minX = Math.min(minX, p[0]); minY = Math.min(minY, p[1]);
      maxX = Math.max(maxX, p[0]); maxY = Math.max(maxY, p[1]);
    });
    return { w: maxX - minX + 1, h: maxY - minY + 1 };
  }
  function pzBetter(a, b) {
    if (!b) return true;
    if (a.placed.length !== b.placed.length) return a.placed.length > b.placed.length;
    const ba = pzBBox(a.grid), bb = pzBBox(b.grid);
    const aMax = Math.max(ba.w, ba.h), bMax = Math.max(bb.w, bb.h);
    if (aMax !== bMax) return aMax < bMax;
    const aLand = ba.w > ba.h ? 1 : 0, bLand = bb.w > bb.h ? 1 : 0;
    if (aLand !== bLand) return aLand < bLand;
    return ba.w * ba.h < bb.w * bb.h;
  }
  function pzBuild(items) {
    let best = null;
    for (let a = 0; a < 120; a++) {
      const res = pzTryBuild(shuffle(items.slice()), a % 2 === 0 ? "H" : "V");
      if (res && pzBetter(res, best)) best = res;
      if (best && best.placed.length === items.length) {
        const b = pzBBox(best.grid);
        if (Math.max(b.w, b.h) <= 10) break;
      }
    }
    return best;
  }
  function pzBuildFi(pool) {
    const items = pool.map((p) => ({ id: p.id, ps: p.ps, clue: p.clue, answer: p.answer, letters: String(p.answer).replace(/ /g, "").split("") }));
    if (!items.length) return null;
    let best = null;
    for (const sol of items) {
      const sl = sol.letters;
      {
        const cands = sl.map((ch) => {
          const list = [];
          for (const it of items) {
            if (it.id === sol.id) continue;
            for (let pos = 0; pos < it.letters.length; pos++) {
              if (it.letters[pos] === ch) list.push({ it, pos });
            }
          }
          return list;
        });
        if (cands.some((cl) => !cl.length)) continue;
        const order = cands.map((cl, i) => i).sort((a, b) => cands[a].length - cands[b].length);
        const used = new Set([sol.id]);
        const picks = new Array(sl.length);
        let ok = true;
        for (const i of order) {
          const avail = cands[i].filter((c2) => !used.has(c2.it.id));
          if (!avail.length) { ok = false; break; }
          let bc = avail[0];
          for (const c2 of avail) {
            const d = Math.abs(c2.pos - (c2.it.letters.length - 1) / 2);
            const bd = Math.abs(bc.pos - (bc.it.letters.length - 1) / 2);
            if (d < bd) bc = c2;
          }
          used.add(bc.it.id); picks[i] = bc;
        }
        if (!ok || !picks.length) continue;
        const starts = picks.map((p) => -p.pos);
        const minS = Math.min.apply(null, starts);
        const maxE = Math.max.apply(null, picks.map((p, i) => starts[i] + p.it.letters.length - 1));
        const w = maxE - minS + 1;
        if (!best || picks.length > best.picks.length || (picks.length === best.picks.length && w < best.w)) {
          best = { picks, starts, w };
        }
      }
    }
    if (!best) {
      const grid = new Map();
      const placed = [];
      items.forEach((it, i) => {
        const cells = [];
        grid.set("0," + i, " ");
        it.letters.forEach((ch, x) => { cells.push([x + 1, i]); grid.set((x + 1) + "," + i, ch); });
        placed.push({ id: it.id, ps: it.ps, clue: it.clue, answer: it.answer, gapAt: it.answer.indexOf(" "), x: 1, y: i, dir: "H", cells });
      });
      return { grid, placed, sol: -1 };
    }
    const grid = new Map();
    const placed = [];
    best.picks.forEach((p, i) => {
      const sx = best.starts[i];
      const cells = [];
      grid.set((sx - 1) + "," + i, " ");
      p.it.letters.forEach((ch, k) => { cells.push([sx + k, i]); grid.set((sx + k) + "," + i, ch); });
      placed.push({ id: p.it.id, ps: p.it.ps, clue: p.it.clue, answer: p.it.answer, gapAt: p.it.answer.indexOf(" "), x: sx, y: i, dir: "H", cells });
    });
    return { grid, placed, sol: 0 };
  }
  async function puzzleStart() {
    if (!currentList) {
      await showModal({ title: "🧩 Puzzle", text: "Open a list first (🗂️ My lists)", okText: "OK" });
      return;
    }
    const r0 = await maybeResumePuzzle();
    if (r0 === "resumed" || r0 === "cancel") return;
    const dir = $("puzzleDirection").value;
    let pool = filterPoolByStats(getPairs(dir), "pz")
      .map((p) => ({ id: p.id, ps: p.ps, clue: p.prompt, answer: pzEligible(p.answer) }))
      .filter((p) => p.answer);
    if (!pool.length) {
      showModal({ title: "🧩 Puzzle", text: "No suitable words in this direction (max 2 words, letters only, no parentheses).", okText: "OK" });
      return;
    }
    pool = shuffle(pool);
    pool = pool.slice(0, Math.min(30, pool.length));
    const pzType = $("pzTypeFi") && $("pzTypeFi").checked ? "fi" : "cw";
    pz.type = pzType;
    pz.sol = -1;
    const built = pzType === "fi" ? pzBuildFi(pool) : pzBuild(pool);
    if (!built || !built.placed.length) {
      showModal({ title: "🧩 Puzzle", text: pzType === "fi" ? "Could not build a filippine from these words (need a column that spells a word from this list)." : "Could not build a crossword from these words.", okText: "OK" });
      return;
    }
    pz.words = built.placed;
    pz.grid = built.grid;
    if (pzType === "fi") pz.sol = built.sol;
    let minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
    built.grid.forEach((v, k) => {
      const parts = k.split(",").map(Number);
      minX = Math.min(minX, parts[0]); minY = Math.min(minY, parts[1]);
      maxX = Math.max(maxX, parts[0]); maxY = Math.max(maxY, parts[1]);
    });
    pz.w = maxX - minX + 1; pz.h = maxY - minY + 1;
    pz.ox = -minX; pz.oy = -minY;
    pz.showing = false; pz.prevLetters = null; pzSetShowLabel();
    pzRender();
    const pp = $("panel-puzzle");
    const pzWrap = pp.querySelector(".puzzle-wrap");
    if (pzWrap) pzWrap.classList.remove("hidden");
    const pzTop = pp.querySelector(".quiz-controls");
    const pzOpts = pp.querySelector(".quiz-options");
    const pzBottom = pp.querySelector("#puzzleCheck") && pp.querySelector("#puzzleCheck").closest(".quiz-controls");
    if (pzTop) pzTop.classList.add("hidden");
    if (pzOpts) pzOpts.classList.add("hidden");
    if (pzBottom) pzBottom.classList.remove("hidden");
    $("puzzleCount").textContent = built.placed.length + " words";
    pzZoom = pzFitZoom(); pzApplyZoom();
    updateNewlistTab();
  }
  function pzRender() {
    const starts = new Map();
    const sorted = pz.words.slice().sort((a, b) => (a.y + pz.oy) - (b.y + pz.oy) || (a.x + pz.ox) - (b.x + pz.ox));
    let num = 0;
    const numbered = new Set();
    sorted.forEach((wd) => {
      const k = (wd.x + pz.ox) + "," + (wd.y + pz.oy);
      if (!numbered.has(k)) { num++; starts.set(k, num); numbered.add(k); }
      wd.num = starts.get(k);
    });
    const grid = $("puzzleGrid");
    grid.innerHTML = "";
    grid.style.removeProperty("--pz-cell");
    pz.baseCell = parseFloat(getComputedStyle(grid).getPropertyValue("--pz-cell")) || 34;
    pz.dir = "H";
    pzZoom = 1;
    grid.style.gridTemplateColumns = "repeat(" + pz.w + ", var(--pz-cell, 34px))";
    const pzWrapEl = grid.closest(".puzzle-wrap");
    if (pzWrapEl) { pzWrapEl.classList.remove("fi"); pzWrapEl.classList.remove("pz-ovf"); }
    pz.cellInput = new Map();
    pz.cellWords = new Map();
    pz.words.forEach((wd) => {
      wd.cells.forEach(([cx, cy], i) => {
        const ck = cx + "," + cy;
        if (!pz.cellWords.has(ck)) pz.cellWords.set(ck, []);
        pz.cellWords.get(ck).push({ wd, i });
      });
    });
    let fiNums = null;
    if (pz.type === "fi") {
      fiNums = new Map();
      const groups = new Map();
      let total = 0;
      for (let y2 = 0; y2 < pz.h; y2++) {
        for (let x2 = 0; x2 < pz.w; x2++) {
          if (x2 - pz.ox === pz.sol) continue;
          const v2 = pz.grid.get((x2 - pz.ox) + "," + (y2 - pz.oy));
          if (!v2 || v2 === " ") continue;
          groups.set(v2, (groups.get(v2) || 0) + 1);
          total++;
        }
      }
      const target = Math.round(total * 0.75);
      const eligible = shuffle([...groups.entries()].filter(([, c]) => c >= 2));
      let assigned = 0, fn = 0;
      for (const [letter] of eligible) {
        if (assigned >= target) break;
        fn++;
        fiNums.set(letter, fn);
        assigned += groups.get(letter);
      }
    }
    const fiCellNum = (x, y) => {
      if (!fiNums || (x - pz.ox) === pz.sol) return null;
      return fiNums.get(pz.grid.get((x - pz.ox) + "," + (y - pz.oy))) || null;
    };
    const rowNumCells = new Map();
    if (pz.type === "fi") pz.words.forEach((wd) => { rowNumCells.set((wd.x - 1) + "," + wd.y, wd.num); });
    const gaps = new Map();
    pz.words.forEach((wd) => {
      if (wd.gapAt >= 0) {
        gaps.set((wd.x + (wd.dir === "H" ? wd.gapAt : 0)) + "," + (wd.y + (wd.dir === "V" ? wd.gapAt : 0)), wd.dir);
      }
    });
    const inputs = [];
    for (let y = 0; y < pz.h; y++) {
      for (let x = 0; x < pz.w; x++) {
        const v = pz.grid.get((x - pz.ox) + "," + (y - pz.oy));
        const cell = document.createElement("div");
        cell.className = "pz-cell-wrap";
        if (v && v !== " ") {
          const inp = document.createElement("input");
          inp.maxLength = 1; inp.className = "pz-cell"; inp.autocomplete = "off";
          const g = gaps.get((x - pz.ox) + "," + (y - pz.oy));
          if (g === "H") inp.classList.add("pz-gap-h");
          else if (g === "V") inp.classList.add("pz-gap-v");
          if (pz.type === "fi" && (x - pz.ox) === pz.sol) inp.classList.add("pz-sol");
          inp.addEventListener("focus", () => {
            const es = pz.cellWords.get((x - pz.ox) + "," + (y - pz.oy)) || [];
            if (es.length) {
              const dirs = es.map((en) => en.wd.dir);
              pz.dir = dirs.includes(pz.dir) ? pz.dir : dirs[0];
            }
          });
          inp.addEventListener("keydown", (e) => {
            if (e.key === "Backspace") {
              const es = pz.cellWords.get((x - pz.ox) + "," + (y - pz.oy)) || [];
              const en = es.find((e2) => e2.wd.dir === pz.dir) || es[0];
              if (!en) return;
              e.preventDefault();
              const had = !!inp.value;
              const ck = (x - pz.ox) + "," + (y - pz.oy);
              if (had) pzSetEmpty(inp, ck);
              if (en.i > 0) {
                const pc = en.wd.cells[en.i - 1];
                const p = pz.cellInput.get(pc[0] + "," + pc[1]);
                if (p) {
                  if (!had) pzSetEmpty(p, pc[0] + "," + pc[1]);
                  p.focus();
                }
              }
              return;
            }
            const mv = { ArrowLeft: [-1, 0, "H"], ArrowRight: [1, 0, "H"], ArrowUp: [0, -1, "V"], ArrowDown: [0, 1, "V"] }[e.key];
            if (!mv) return;
            e.preventDefault();
            const t = pz.cellInput.get((x + mv[0] - pz.ox) + "," + (y + mv[1] - pz.oy));
            if (t) { pz.dir = mv[2]; t.focus(); }
          });
          inp.addEventListener("input", () => {
            inp.value = inp.value.replace(/[^\p{L}]/gu, "").toUpperCase().slice(0, 1);
            inp.classList.remove("correct", "wrong");
            pzMarkFilled(inp);
            if (pz.showing && pz.prevLetters) pz.prevLetters.set((x - pz.ox) + "," + (y - pz.oy), inp.value);
            clearTimeout(pzSaveTimer);
            pzSaveTimer = setTimeout(() => { savePuzzle(); }, 800);
            pzUpdateClues();
            const es = pz.cellWords.get((x - pz.ox) + "," + (y - pz.oy)) || [];
            const en = es.find((e2) => e2.wd.dir === pz.dir) || es[0];
            let target = null;
            if (en) {
              const wd = en.wd, i = en.i;
              for (let j = i + 1; j < wd.cells.length && !target; j++) {
                const inp2 = pz.cellInput.get(wd.cells[j][0] + "," + wd.cells[j][1]);
                if (inp2 && !inp2.value) target = inp2;
              }
              for (let j = 0; j < i && !target; j++) {
                const inp2 = pz.cellInput.get(wd.cells[j][0] + "," + wd.cells[j][1]);
                if (inp2 && !inp2.value) target = inp2;
              }
              if (!target) {
                const others = [...pz.words].sort((a, b) => a.num - b.num).filter((w2) => w2.num !== wd.num);
                for (const w2 of others) {
                  for (const cc of w2.cells) {
                    const inp2 = pz.cellInput.get(cc[0] + "," + cc[1]);
                    if (inp2 && !inp2.value) { target = inp2; break; }
                  }
                  if (target) break;
                }
              }
            }
            if (!target) target = inputs.find((i2) => !i2.value);
            if (target && target !== inp) target.focus();
          });
          const n = pz.type === "fi" ? fiCellNum(x, y) : starts.get(x + "," + y);
          if (n) { const sp = document.createElement("span"); sp.className = "pz-num"; sp.textContent = n; cell.appendChild(sp); }
          cell.appendChild(inp);
          pz.cellInput.set((x - pz.ox) + "," + (y - pz.oy), inp);
          inputs.push(inp);
        } else {
          cell.classList.add("pz-block");
          const rn = pz.type === "fi" ? rowNumCells.get((x - pz.ox) + "," + (y - pz.oy)) : null;
          if (rn) { cell.classList.add("pz-rownum"); cell.textContent = rn; }
        }
        grid.appendChild(cell);
      }
    }
    const ca = $("puzzleCluesA"), cd = $("puzzleCluesD");
    ca.innerHTML = ""; cd.innerHTML = "";
    const caDiv = ca && ca.closest("div"), cdDiv = cd && cd.closest("div");
    if (pz.type === "fi") {
      if (caDiv) { const h = caDiv.querySelector("h3"); if (h) h.textContent = "Description"; }
      if (cdDiv) cdDiv.style.display = "none";
    } else {
      if (caDiv) { const h = caDiv.querySelector("h3"); if (h) h.textContent = "Across"; }
      if (cdDiv) cdDiv.style.display = "";
    }
    [...pz.words].sort((a, b) => a.num - b.num).forEach((wd) => {
      const li = document.createElement("li");
      li.textContent = wd.num + ". " + wd.clue;
      wd.li = li;
      li.addEventListener("click", () => {
        pz.dir = wd.dir;
        const first = wd.cells.map(([cx, cy]) => pz.cellInput.get(cx + "," + cy)).find(Boolean);
        if (first) first.focus();
      });
      (wd.dir === "H" ? ca : cd).appendChild(li);
    });
    $("puzzleFeedback").textContent = "";
    pzUpdateClues();
    pzUpdateLayout();
  }
  function pzUpdateLayout() {
    const grid = $("puzzleGrid");
    const wrap = grid && grid.closest(".puzzle-wrap");
    if (!wrap) return;
    let ovf = false;
    if (pz.type === "fi" && pz.words.length && pz.w > 0) {
      const cell = parseFloat(grid.style.getPropertyValue("--pz-cell")) || pz.baseCell || 34;
      const gridW = pz.w * cell + Math.max(0, pz.w - 1) * 2;
      const panelW = wrap.parentElement ? wrap.parentElement.clientWidth : 0;
      ovf = panelW > 0 && gridW > panelW - 200;
    }
    wrap.classList.toggle("fi", pz.type === "fi" && !ovf);
    wrap.classList.toggle("pz-ovf", ovf);
  }
  function pzSetShowLabel() {
    const b = $("puzzleShow");
    if (b) b.textContent = pz.showing ? "🙈 Hide answers" : "👁 Show answers";
  }
  function pzMarkFilled(inp) {
    const wEl = inp.closest(".pz-cell-wrap");
    if (wEl) wEl.classList.toggle("filled", !!inp.value);
  }
  function pzSetEmpty(inp, key) {
    inp.value = "";
    inp.classList.remove("correct", "wrong");
    if (pz.showing && pz.prevLetters && key) pz.prevLetters.set(key, "");
    pzMarkFilled(inp);
    pzUpdateClues();
    clearTimeout(pzSaveTimer);
    pzSaveTimer = setTimeout(() => { savePuzzle(); }, 800);
  }
  function pzUpdateClues() {
    pz.words.forEach((wd) => {
      if (!wd.li) return;
      const full = wd.cells.every(([cx, cy]) => {
        const inp = pz.cellInput.get(cx + "," + cy);
        return inp && inp.value;
      });
      wd.li.classList.toggle("done", full);
    });
  }
  function pzFitZoom() {
    const grid = $("puzzleGrid");
    const avail = grid && grid.parentElement ? grid.parentElement.clientWidth - 4 : 0;
    if (avail <= 0) return 1;
    const w = pz.w * (pz.baseCell || 34) + Math.max(0, pz.w - 1) * 2;
    return w > 0 ? Math.min(1, avail / w) : 1;
  }
  function pzApplyZoom() {
    if (!pz.w) return;
    pzZoom = Math.min(2, Math.max(0.4, pzZoom));
    $("puzzleGrid").style.setProperty("--pz-cell", ((pz.baseCell || 34) * pzZoom) + "px");
    pzUpdateLayout();
  }
  function pzZoomBy(f) {
    pzZoom = pzZoom * f;
    pzApplyZoom();
  }
  function resetPuzzleUI() {
    const pp = $("panel-puzzle");
    pz = { words: [], grid: null, w: 0, h: 0, ox: 0, oy: 0, cellInput: new Map(), type: "cw", sol: -1, showing: false, prevLetters: null };
    if (!pp) return;
    pp.querySelector("#puzzleGrid").innerHTML = "";
    pp.querySelector("#puzzleCluesA").innerHTML = "";
    pp.querySelector("#puzzleCluesD").innerHTML = "";
    pp.querySelector("#puzzleFeedback").textContent = "";
    pp.querySelector("#puzzleCount").textContent = "";
    const pzWrap = pp.querySelector(".puzzle-wrap"); if (pzWrap) pzWrap.classList.add("hidden");
    const pzTop = pp.querySelector(".quiz-controls"); if (pzTop) pzTop.classList.remove("hidden");
    const pzOpts = pp.querySelector(".quiz-options"); if (pzOpts) pzOpts.classList.remove("hidden");
    const pzBottom = pp.querySelector("#puzzleCheck") && pp.querySelector("#puzzleCheck").closest(".quiz-controls"); if (pzBottom) pzBottom.classList.add("hidden");
    pzSetShowLabel();
    updateNewlistTab();
  }
  async function savePuzzle() {
    if (!currentList || !pz.words.length) return;
    const st = {
      type: pz.type || "cw",
      sol: typeof pz.sol === "number" ? pz.sol : -1,
      words: pz.words, w: pz.w, h: pz.h, ox: pz.ox, oy: pz.oy,
      grid: [...pz.grid.entries()],
      letters: [...pz.cellInput.entries()].map(([k, inp]) => [k, inp.value]),
      prev: pz.prevLetters ? [...pz.prevLetters.entries()] : null,
      showing: !!pz.showing,
      opts: { dir: $("puzzleDirection") ? $("puzzleDirection").value : "1to2", pzType: pz.type || "cw" }
    };
    localStorage.setItem(quizSaveKey(), JSON.stringify({ mode: "pz", state: st, opts: st.opts, listId: currentList.id }));
    if (!GUEST) {
      const uid = await myUid();
      if (uid) {
        const { error } = await supabase.from("quiz_saves")
          .upsert({ user_id: uid, list_id: currentList.id, mode: "pz", state: st, opts: st.opts }, { onConflict: "user_id,list_id" });
        if (error) console.error("puzzle save failed", error);
      }
    }
    updateQuizSavedIndicator();
    try { localStorage.setItem("hippo-last-quiz", JSON.stringify({ listId: currentList ? currentList.id : null, mode: "pz" })); } catch (e) {}
  }
  function resyncPuzzle(state) {
    if (!state || !Array.isArray(state.words) || !Array.isArray(state.grid)) return false;
    const byId = new Map(words.map((w) => [w.id, w]));
    const kept = [];
    state.words.forEach((wd) => {
      const w = wd.id ? byId.get(wd.id) : null;
      if (!w || w.hidden || !String(w.a).trim() || !String(w.b).trim()) return;
      const ans = pzEligible(wd.ps === "b" ? w.a : w.b);
      if (!ans || ans.replace(/ /g, "") !== String(wd.answer || "").replace(/ /g, "")) return;
      wd.clue = wd.ps === "b" ? w.b : w.a;
      kept.push(wd);
    });
    if (!kept.length) return false;
    const grid = new Map();
    kept.forEach((wd) => {
      const ls = String(wd.answer).replace(/ /g, "").split("");
      (wd.cells || []).forEach(([cx, cy], i) => { if (ls[i]) grid.set(cx + "," + cy, ls[i]); });
    });
    if (state.type === "fi") kept.forEach((wd) => { if (typeof wd.x === "number") grid.set((wd.x - 1) + "," + wd.y, " "); });
    state.words = kept;
    state.grid = [...grid.entries()];
    let minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
    grid.forEach((v, k) => {
      const p = k.split(",").map(Number);
      minX = Math.min(minX, p[0]); minY = Math.min(minY, p[1]);
      maxX = Math.max(maxX, p[0]); maxY = Math.max(maxY, p[1]);
    });
    state.w = maxX - minX + 1; state.h = maxY - minY + 1; state.ox = -minX; state.oy = -minY;
    if (typeof state.sol !== "number" || state.sol < 0 || state.sol >= state.w) state.sol = -1;
    if (state.type !== "fi") state.type = "cw";
    return true;
  }
  async function maybeResumePuzzle() {
    const saved = await loadSavedQuiz();
    if (!saved || !saved.state || saved.mode !== "pz") return null;
    if (saved.listId && currentList && saved.listId !== currentList.id) return null;
    if (currentPuzzleActive()) return null;
    if (!resyncPuzzle(saved.state)) { await clearSavedQuiz(); updateQuizSavedIndicator(); return null; }
    const res = await showModal({
      title: "🧩 Unfinished puzzle",
      text: "This list has a saved puzzle. Resume it or start fresh?",
      okText: "Resume",
      extraButton: { label: "Discard", value: "discard" }
    });
    if (res === true || res === "save") {
      pz.words = saved.state.words;
      pz.grid = new Map(saved.state.grid);
      pz.w = saved.state.w; pz.h = saved.state.h; pz.ox = saved.state.ox; pz.oy = saved.state.oy;
      pz.type = saved.state.type === "fi" ? "fi" : "cw";
      pz.sol = typeof saved.state.sol === "number" ? saved.state.sol : -1;
      if ($("pzTypeFi")) $("pzTypeFi").checked = pz.type === "fi";
      if ($("pzTypeCw")) $("pzTypeCw").checked = pz.type !== "fi";
      if (saved.opts && saved.opts.dir && $("puzzleDirection")) $("puzzleDirection").value = saved.opts.dir;
      pzRender();
      (saved.state.letters || []).forEach(([k, v]) => { const inp = pz.cellInput.get(k); if (inp && v) { inp.value = v; pzMarkFilled(inp); } });
      pz.showing = typeof saved.state.showing === "boolean" ? saved.state.showing : (saved.state.letters || []).some(([, v]) => v); pz.prevLetters = saved.state.prev ? new Map(saved.state.prev) : null; pzSetShowLabel();
      const pp = $("panel-puzzle");
      if (pp) {
        const pzWrap = pp.querySelector(".puzzle-wrap"); if (pzWrap) pzWrap.classList.remove("hidden");
        const pzTop = pp.querySelector(".quiz-controls"); if (pzTop) pzTop.classList.add("hidden");
        const pzOpts = pp.querySelector(".quiz-options"); if (pzOpts) pzOpts.classList.add("hidden");
        const pzBottom = pp.querySelector("#puzzleCheck") && pp.querySelector("#puzzleCheck").closest(".quiz-controls"); if (pzBottom) pzBottom.classList.remove("hidden");
      }
      $("puzzleCount").textContent = pz.words.length + " words";
      pzZoom = pzFitZoom(); pzApplyZoom();
      updateNewlistTab();
      updateQuizSavedIndicator();
      return "resumed";
    }
    if (res === "discard") { await clearSavedQuiz(); updateQuizSavedIndicator(); return "discarded"; }
    updateQuizSavedIndicator();
    return "cancel";
  }
  async function confirmLeavePuzzle() {
    const res = await showModal({
      title: "Leave puzzle?",
      text: "Are you sure you want to leave?",
      okText: "End Puzzle",
      extraButton: { label: "Leave but save", value: "save" }
    });
    if (res === "save") { await savePuzzle(); resetPuzzleUI(); return true; }
    if (res === true) { await clearSavedQuiz(); resetPuzzleUI(); return true; }
    return false;
  }
  if ($("puzzleStart")) {
    $("puzzleCheck").addEventListener("click", () => {
      let ok = 0, total = 0;
      pz.grid.forEach((v, k) => {
        if (v === " ") return;
        const parts = k.split(",").map(Number);
        const inp = pz.cellInput.get(parts[0] + "," + parts[1]);
        if (!inp) return;
        total++;
        if (inp.value.toUpperCase() === v) { inp.classList.add("correct"); inp.classList.remove("wrong"); ok++; }
        else if (inp.value) { inp.classList.add("wrong"); inp.classList.remove("correct"); }
      });
      $("puzzleFeedback").textContent = ok + "/" + total + " letters correct";
      savePuzzle();
    });
    $("puzzleClear").addEventListener("click", () => {
      pz.cellInput.forEach((inp) => { inp.value = ""; inp.classList.remove("correct", "wrong"); pzMarkFilled(inp); });
      pz.showing = false; pz.prevLetters = null; pzSetShowLabel();
      pzUpdateClues();
      $("puzzleFeedback").textContent = "";
      savePuzzle();
    });
    const pzIn = $("pzZoomIn"), pzOut = $("pzZoomOut");
    if (pzIn) pzIn.addEventListener("click", () => { if (pz.words.length) pzZoomBy(1.25); });
    if (pzOut) pzOut.addEventListener("click", () => { if (pz.words.length) pzZoomBy(0.8); });
    const pzShow = $("puzzleShow");
    if (pzShow) pzShow.addEventListener("click", () => {
      if (pz.showing) {
        pz.showing = false;
        const prev = pz.prevLetters || new Map();
        pz.cellInput.forEach((inp, k) => { inp.value = prev.get(k) || ""; inp.classList.remove("correct", "wrong"); pzMarkFilled(inp); });
        pz.prevLetters = null;
        pzUpdateClues();
        $("puzzleFeedback").textContent = "";
        pzSetShowLabel();
        savePuzzle();
        return;
      }
      pz.showing = true;
      pz.prevLetters = new Map([...pz.cellInput.entries()].map(([k, inp]) => [k, inp.value]));
      let shown = 0;
      pz.grid.forEach((v, k) => {
        if (v === " ") return;
        const inp = pz.cellInput.get(k);
        if (!inp) return;
        inp.value = v;
        inp.classList.add("correct");
        inp.classList.remove("wrong");
        pzMarkFilled(inp);
        shown++;
      });
      pzUpdateClues();
      $("puzzleFeedback").textContent = "👁 " + shown + " answers shown";
      pzSetShowLabel();
      savePuzzle();
    });
    $("puzzleStart").addEventListener("click", puzzleStart);
    $("puzzleBack").addEventListener("click", backToList);
    const pzCw = $("pzTypeCw"), pzFi = $("pzTypeFi");
    if (pzCw && pzFi) {
      pzCw.addEventListener("change", () => { if (pzCw.checked) pzFi.checked = false; else pzCw.checked = true; });
      pzFi.addEventListener("change", () => { if (pzFi.checked) pzCw.checked = false; else pzFi.checked = true; });
    }
    const pzPanel = $("panel-puzzle");
    window.addEventListener("resize", () => { if (pz.words.length) pzUpdateLayout(); });
    pzPanel.addEventListener("wheel", (e) => {
      if (!e.ctrlKey || !pz.words.length) return;
      e.preventDefault();
      pzZoomBy(e.deltaY > 0 ? 0.9 : 1 / 0.9);
    }, { passive: false });
    let pzPinchD = null;
    const pzTouchDist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    pzPanel.addEventListener("touchstart", (e) => { if (e.touches.length === 2) pzPinchD = pzTouchDist(e.touches); });
    pzPanel.addEventListener("touchmove", (e) => {
      if (pzPinchD && e.touches.length === 2 && pz.words.length) {
        e.preventDefault();
        const d = pzTouchDist(e.touches);
        if (d > 0) pzZoomBy(d / pzPinchD);
        pzPinchD = d;
      }
    }, { passive: false });
    pzPanel.addEventListener("touchend", () => { pzPinchD = null; });
  }
  
  // ---------- Exam ----------
  const EXAM_LANGS = ["French","Russian"];
  const CASE_SUBS = ["2","3","4","5","6"];
  const CASE_LABELS = { "1":"1 Nominative", "2":"2 Genitive", "3":"3 Dative", "4":"4 Accusative", "5":"5 Instrumental", "6":"6 Prepositional" };
  const VERB_SUBS = ["pres","past-impf","past-pf","fut-comp","fut-simple","imperative"];
  const VERB_LABELS = {
    pres: "1. Present (i)", 
    "past-impf": "2. Past imperfective", 
    "past-pf": "3. Past perfective",
    "fut-comp": "4. Compound future (i)", 
    "fut-simple": "5. Simple future (p)", 
    imperative: "6. Imperative"
  };
  const EXAM_PARTS_BY_LANG = {
    "Russian": [
      { id: "cases",    label: "Cases",              subs: CASE_SUBS, subLabels: CASE_LABELS },
      { id: "verbs",    label: "Verb conjugations",  subs: VERB_SUBS, subLabels: VERB_LABELS },
      { id: "pronouns", label: "Pronoun declension", subs: CASE_SUBS, subLabels: CASE_LABELS, needsPronouns: true }
    ],
    "French": [
      { 
        id: "grammar", label: "Grammar words", subs: ["articles","pronouns","poss","refl","ton","negation","questions","partitive"],
        subLabels: { 
          articles: "Articles", 
          pronouns: "Pronouns", 
          poss: "Possessive (mon/ton)", 
          refl: "Reflective (me/se)",
          ton: "Stressed (moi/toi)",
          negation: "Negation",
          questions: "Questions",
          partitive: "Partitive"
        } 
      },
      { 
        id: "tenses", label: "Verb tenses", subs: ["pres","impf","pc","fp","fs","imp","cond","subj"],
        subLabels: {
          pres: "Présent", 
          impf: "Imparfait",
          pc: "Passé composé",
          fp: "Futur proche", 
          fs: "Futur simple",
          imp: "Impératif", 
          cond: "Conditionnel", 
          subj: "Subjonctif" 
        } 
      },
      { 
        id: "adjectives", label: "Adjectives", subs: ["agree","place"], 
        subLabels: { 
          agree: "Accord (gender)", 
          place: "Place (avant/après)" 
        } 
      }
    ]
  };
  function examParts() { return EXAM_PARTS_BY_LANG[exam.lang] || []; }
  const EXAM_PRONOUNS = window.EXAM_PRONOUNS || {};
  const EXAM_QUESTION_COUNT = 30;
  const EXAM_BANK = window.EXAM_BANK || {};
  const EXAM_SUBJECTS = window.EXAM_SUBJECTS || {};
  let exam = { step: "pick", listIds: [], pool: [], queue: [], idx: 0, score: 0, locked: false, timer: null, lang: "", subs: {}, parts: [], includeWords: true };
  let examOptsFilled = false;

  function examStep(name) {
    exam.step = name;
    ["examPick", "examOpts", "examRun"].forEach((id) =>
      $(id).classList.toggle("hidden", id !== "exam" + name[0].toUpperCase() + name.slice(1)));
  }
  function partLabel(id, sub) {
    if (id === "words") return "Vocabulary from lists";
    const p = examParts().find((x) => x.id === id);
    if (!p) return id;
    let s = p.label;
    if (sub && p.subLabels && p.subLabels[sub]) s += " — " + p.subLabels[sub];
    return s;
  }
  function openExam() {
    activateTab("exam");
    fillExamOpts();
    examStep("opts");
  }
  function renderExamPick() {
    const box = $("examPickList");
    box.innerHTML = "";
    const mk = (attrs, label, onChange) => {
      const lab = document.createElement("label");
      lab.className = "opt-pill";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      Object.entries(attrs).forEach(([k, v]) => { cb.dataset[k] = v; });
      cb.addEventListener("change", onChange);
      lab.appendChild(cb);
      lab.appendChild(document.createTextNode(" " + label));
      box.appendChild(lab);
      return cb;
    };
    folders.forEach((f) => {
      mk({ folder: f.id }, "📁 " + f.name + "  (all lists in this folder)", (e) => {
        const ids = lists.filter((l) => l.folder === f.id).map((l) => l.id);
        box.querySelectorAll("input[data-list]").forEach((cb) => { if (ids.includes(cb.dataset.list)) cb.checked = e.target.checked; });
      });
    });
    lists.forEach((l) => {
      const fname = l.folder ? ((folders.find((f) => f.id === l.folder) || {}).name || "") : "";
      mk({ list: l.id }, "📋 " + l.name + (fname ? "  —  in folder: " + fname : ""), () => {});
    });
    if (!lists.length) box.innerHTML = '<p class="empty">No lists yet — create one first with ➕ New list.</p>';
  }
  function fillExamOpts() {
    if (examOptsFilled) return;
    examOptsFilled = true;
    $("examLang").innerHTML = '<option value="">Choose a language</option>' + EXAM_LANGS.slice().sort((a, b) => a.localeCompare(b, "en")).map((l) => "<option>" + l + "</option>").join("");
    $("examLang").addEventListener("change", () => {
      const v = $("examLang").value;
      $("examPartsSection").classList.toggle("hidden", !v);
      if (v) { exam.lang = v; renderExamParts(); }
    });
  }
  function renderExamParts() {
    const pbox = $("examParts");
    pbox.innerHTML = "";
    exam.subs = {};
    const parts = examParts();
    if (!parts.length) { pbox.innerHTML = '<p class="hint">No exam components for this language yet — add them in its z-exam file.</p>'; return; }
    parts.forEach((p) => {
      if (p.needsPronouns && !(EXAM_PRONOUNS[exam.lang] || []).length) return;
      const wrap = document.createElement("div");
      wrap.className = "exam-part";
      const lab = document.createElement("label");
      lab.className = "opt-pill";
      const cb = document.createElement("input");
      cb.type = "checkbox"; cb.value = p.id; cb.dataset.part = p.id; cb.checked = false;
      lab.appendChild(cb);
      lab.appendChild(document.createTextNode(" " + p.label));
      wrap.appendChild(lab);
      const subRow = document.createElement("div");
      subRow.className = "exam-subrow hidden";
      exam.subs[p.id] = [];
      (p.subs || []).forEach((s) => {
        const sl = document.createElement("label");
        sl.className = "opt-pill";
        const sc = document.createElement("input");
        sc.type = "checkbox"; sc.value = s; sc.checked = true;
        sl.appendChild(sc);
        sl.appendChild(document.createTextNode(" " + (p.subLabels[s] || s)));
        subRow.appendChild(sl);
        sc.addEventListener("change", () => {
          exam.subs[p.id] = [...subRow.querySelectorAll("input:checked")].map((x) => x.value);
          anum.min = Math.max(1, exam.subs[p.id].length);
          if (parseInt(anum.value, 10) < anum.min) anum.value = anum.min;
        });
        exam.subs[p.id].push(s);
      });
      const amtRow = document.createElement("div");
      amtRow.className = "exam-inline-row hidden";
      const alab = document.createElement("label");
      alab.className = "opt-pill";
      alab.appendChild(document.createTextNode("Question amount "));
      const anum = document.createElement("input");
      anum.addEventListener("change", () => { anum.value = Math.max(parseInt(anum.min, 10) || 1, Math.min(25, parseInt(anum.value, 10) || 1)); });
      anum.type = "number"; anum.min = (p.subs || []).length || 1; anum.max = 25; anum.value = Math.max(anum.min, 8); anum.className = "opt-max"; anum.dataset.amt = p.id;
      alab.appendChild(anum);
      amtRow.appendChild(alab);
      wrap.appendChild(subRow);
      wrap.appendChild(amtRow);
      pbox.appendChild(wrap);
      cb.addEventListener("change", () => {
        subRow.classList.toggle("hidden", !cb.checked);
        amtRow.classList.toggle("hidden", !cb.checked);
      });
    });
  }
  async function loadExamWords(listIds) {
    if (GUEST) {
      let all = [];
      try { all = JSON.parse(localStorage.getItem(GUEST_WORDS_KEY) || "[]"); } catch (e) {}
      return all.filter((w) => listIds.includes(w.listId) && w.a && w.b && w.a.trim() && w.b.trim() && !w.hidden)
        .map((w) => ({ id: w.id, a: w.a, b: w.b }));
    }
    const { data, error } = await supabase.from("words")
      .select("id, lang1, lang2, hidden, list_id").in("list_id", listIds);
    if (error) { console.error(error); return []; }
    return (data || []).filter((w) => w.lang1 && w.lang2 && w.lang1.trim() && w.lang2.trim() && !w.hidden)
      .map((w) => ({ id: w.id, a: w.lang1, b: w.lang2 }));
  }
  function buildExamQueue() {
    const bank = EXAM_BANK[exam.lang] || [];
    const compQs = [];
    exam.parts.forEach((pid) => {
      const p = examParts().find((x) => x.id === pid);
      const selSubs = exam.subs[pid] || [];
      const subs = selSubs.length ? selSubs : CASE_SUBS;
      bank.filter((e) => e && e[0] === pid).forEach((e) => {
        const sub = e[1] || "";
        if (sub && !selSubs.includes(sub)) return;
        if (String(e[3]).indexOf("{p") === 0) {
          const gm = String(e[3]).match(/\{p:?(m|f|n|pl)?\}/);
          const gi = gm && gm[1] ? { m: 0, f: 1, n: 2, pl: 3 }[gm[1]] : -1;
          const idx = parseInt(sub, 10) - 1;
          if (idx < 0 || idx > 5) return;
          (EXAM_PRONOUNS[exam.lang] || []).forEach((pr) => {
            if (pr.bare) return;
            let answer;
            if (pr.paradigm && pr.paradigm[sub] && gi >= 0) answer = pr.paradigm[sub][gi];
            else if (pr.forms) answer = pr.forms[idx];
            else return;
            compQs.push({ part: pid, sub, prompt: String(e[2]).replace("___", "___ (" + pr.name + ")"), answer });
          });
          return;
        }
        let prompt = String(e[2]), answer = e[3];
        if (prompt.indexOf("[subject]") >= 0) {
          const subs = EXAM_SUBJECTS[exam.lang] || ["я","ты","он","она","мы","вы","они"];
          const si = Math.floor(Math.random() * subs.length);
          prompt = prompt.split("[subject]").join(subs[si]);
          const forms = String(e[3]).split(",").map((s) => s.trim());
          answer = forms[si] || forms[forms.length - 1];
        }
        compQs.push({ part: pid, sub, prompt, answer });
      });
    });
    const wordQs = [];
    if (exam.includeWords && exam.pool.length) {
      const wdir = $("examWordsDir").value;
      exam.pool.forEach((w) => {
        [true, false].forEach((toB) => {
          if (wdir === "1to2" && !toB) return;
          if (wdir === "2to1" && toB) return;
          const prompt = toB ? w.a : w.b, answer = toB ? w.b : w.a;
          if (prompt === answer) return;
          wordQs.push({ part: "words", prompt, answer, id: w.id });
        });
      });
    }
    const seen = new Set();
    const byPart = {};
    shuffle(compQs.concat(wordQs)).forEach((q) => {
      const key = (q.prompt || "").trim().toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      (byPart[q.part] = byPart[q.part] || []).push(q);
    });
    const queue = [];
    Object.keys(byPart).forEach((part) => {
      const subs = exam.subs[part] || [];
      const minCap = part === "words" ? 1 : Math.max(1, subs.length);
      const cap = Math.max(minCap, Math.min(25, parseInt(exam.amounts[part], 10) || 8));
      const items = byPart[part];
      if (part === "words" || !subs.length) { queue.push(...items.slice(0, cap)); return; }
      const bySub = {};
      items.forEach((q) => { const k = q.sub || ""; (bySub[k] = bySub[k] || []).push(q); });
      const base = Math.floor(cap / subs.length);
      const picked = new Set();
      const out = [];
      subs.forEach((s) => {
        (bySub[s] || []).slice(0, Math.max(1, base)).forEach((q) => {
          if (out.length < cap && !picked.has(q)) { picked.add(q); out.push(q); }
        });
      });
      const need = cap - out.length;
      if (need > 0) shuffle(items.filter((q) => !picked.has(q))).slice(0, need).forEach((q) => { picked.add(q); out.push(q); });
      queue.push(...out);
    });
    return shuffle(queue);
  }
  function startExamTimer() {
    clearInterval(exam.timer);
    exam.timer = null;
    if (exam.noLimit) { $("examTimer").textContent = "∞"; return; }
    let secs = (exam.minutes || 30) * 60;
    $("examTimer").textContent = (exam.minutes || 30) + ":00";
    exam.timer = setInterval(() => {
      secs--;
      const m = Math.floor(Math.max(0, secs) / 60), s = Math.max(0, secs) % 60;
      $("examTimer").textContent = m + ":" + String(s).padStart(2, "0");
      if (secs <= 0) examSubmit();
    }, 1000);
  }
  function examUpdCount() {
    let n = 0;
    $("examQuestions").querySelectorAll(".exam-q").forEach((w) => {
      const inp = w.querySelector("input.exam-answer");
      if (inp && inp.value.trim()) n++;
    });
    $("examCount").textContent = "Answered: " + n + "/" + exam.queue.length;
    $("examProgress").style.width = (exam.queue.length ? (n / exam.queue.length * 100) : 0) + "%";
  }
  function examSortKey(item, idx) {
    const parts = examParts();
    const pi = item.part === "words" ? parts.length : parts.findIndex((p) => p.id === item.part);
    return (pi === -1 ? parts.length - 1 : pi) * 10000 + idx;
  }
  function renderExamQuestions() {
    const box = $("examQuestions");
    box.innerHTML = "";
    const ordered = exam.queue.map((q, i) => ({ q, i })).sort((a, b) => examSortKey(a.q, a.i) - examSortKey(b.q, b.i));
    let lastPart = null, num = 0;
    ordered.forEach(({ q: item, i }) => {
      if (item.part !== lastPart) {
        lastPart = item.part;
        const h = document.createElement("h3");
        h.className = "exam-cat";
        h.textContent = partLabel(item.part, "");
        box.appendChild(h);
      }
      num++;
      const wrap = document.createElement("div");
      wrap.className = "exam-q";
      wrap.dataset.qi = i;
      const pr = document.createElement("div");
      pr.className = "prompt exam-prompt";
      const inp = document.createElement("input");
      inp.type = "text";
      inp.className = "answer-input exam-answer";
      inp.addEventListener("input", examUpdCount);
      const ansLen = String(item.answer || "").split(";")[0].trim().length;
      inp.size = Math.round(Math.max(12, Math.min(30, ansLen + 4)) * 1.5);
      let text = String(item.prompt);
      let hint = "";
      const hm = text.match(/\(([^)]*)\)/);
      if (hm) { hint = " (" + hm[1] + ")"; text = (text.slice(0, hm.index) + text.slice(hm.index + hm[0].length)).replace(/\s+/g, " ").trim(); }
      const pos = text.indexOf("___");
      pr.appendChild(document.createTextNode(num + ". "));
      if (pos >= 0) {
        pr.appendChild(document.createTextNode(text.slice(0, pos)));
        pr.appendChild(inp);
        pr.appendChild(document.createTextNode(text.slice(pos + 3) + hint));
      } else {
        pr.appendChild(document.createTextNode(text + " "));
        pr.appendChild(inp);
        if (hint) pr.appendChild(document.createTextNode(hint));
      }
      wrap.appendChild(pr);
      box.appendChild(wrap);
    });
    examUpdCount();
  }
  function examSubmit() {
    if (exam.done) return;
    exam.done = true;
    clearInterval(exam.timer);
    exam.timer = null;
    let score = 0;
    $("examQuestions").querySelectorAll(".exam-q").forEach((wrap) => {
      const item = exam.queue[+wrap.dataset.qi];
      if (!item) return;
      const inp = wrap.querySelector("input.exam-answer");
      const given = inp ? inp.value.trim() : "";
      if (inp) inp.disabled = true;
      const ok = !!given && acceptedAnswers(item.answer).includes(normalize(given));
      if (ok) score++;
      if (item.id) bumpStat(item.id, ok ? "right" : "wrong");
      const fb = document.createElement("div");
      fb.className = "feedback " + (ok ? "good" : "bad");
      fb.textContent = ok ? "✔ Correct!" : "✘ Correct answer: " + item.answer;
      wrap.appendChild(fb);
      if (inp) inp.classList.add(ok ? "correct" : "wrong");
    });
    exam.score = score;
    const total = exam.queue.length;
    const grade = total ? Math.max(1, Math.min(10, Math.round((1 + 9 * (score / total)) * 10) / 10)) : 0;
    $("examResult").classList.remove("hidden");
    $("examGrade").style.fontSize = "4.5rem";
    $("examGrade").textContent = grade.toFixed(1);
    $("examResultText").textContent = "Score " + score + "/" + total + " — " + gradeFeedback(grade);
    $("examDoneBar").classList.remove("hidden");
    $("examSubmit").disabled = true;
    $("examSubmit2").disabled = true;
    $("examScore").textContent = "Score: " + score + "/" + total;
    $("examCount").textContent = total + "/" + total;
    $("examProgress").style.width = "100%";
  }
  $("examSubmit").addEventListener("click", examSubmit);
  $("examSubmit2").addEventListener("click", examSubmit);
  $("examToOpts").addEventListener("click", async () => {
    const ids = [...$("examPickList").querySelectorAll("input[data-list]:checked")].map((cb) => cb.dataset.list);
    if (!ids.length) { showModal({ title: "📝 Exam", text: "Check at least one list first.", okText: "OK" }); return; }
    exam.listIds = ids;
    await startExamRun();
  });
  $("examOptsBack").addEventListener("click", () => activateTab("overview"));
  $("examCancelBtn").addEventListener("click", () => examStep("opts"));
  $("examWords").addEventListener("change", () => {
    $("examWordsDirRow").classList.toggle("hidden", !$("examWords").checked);
    $("examWordsAmtRow").classList.toggle("hidden", !$("examWords").checked);
  });
  $("examWordsAmt").addEventListener("change", (e) => {
    e.target.value = Math.max(1, Math.min(25, parseInt(e.target.value, 10) || 1));
  });
  $("examTimeLimit").addEventListener("change", () => $("examTimeOptsRow").classList.toggle("hidden", !$("examTimeLimit").checked));
  async function startExamRun() {
    exam.pool = exam.includeWords ? await loadExamWords(exam.listIds) : [];
    if (exam.includeWords && !exam.pool.length) {
      showModal({ title: "📝 Exam", text: "The selected lists contain no words.", okText: "OK" });
      return;
    }
    exam.queue = buildExamQueue();
    if (!exam.queue.length) {
      showModal({ title: "📝 Exam", text: "No questions available for this combination.", okText: "OK" });
      return;
    }
    exam.idx = 0; exam.score = 0; exam.locked = false; exam.done = false;
    examStep("run");
    $("examResult").classList.add("hidden");
    $("examDoneBar").classList.add("hidden");
    $("examSubmit").disabled = false;
    $("examSubmit2").disabled = false;
    $("examScore").textContent = "Score: 0/0";
    $("examGrade").textContent = "";
    $("examResultText").textContent = "";
    startExamTimer();
    renderExamQuestions();
  }
  $("examStart").addEventListener("click", () => {
    const lang = $("examLang").value;
    if (!lang) { showModal({ title: "📝 Exam", text: "Choose a language first.", okText: "OK" }); return; }
    exam.noLimit = !$("examTimeLimit").checked;
    exam.lang = lang;
    exam.parts = [...$("examParts").querySelectorAll("input[data-part]:checked")].map((cb) => cb.value);
    exam.includeWords = $("examWords").checked;
    const t = document.querySelector('input[name="examTime"]:checked');
    exam.minutes = t ? parseInt(t.value, 10) : 30;
    exam.amounts = { words: $("examWordsAmt").value };
    $("examParts").querySelectorAll("input[data-amt]").forEach((n) => { exam.amounts[n.dataset.amt] = n.value; });
    if (!exam.parts.length && !exam.includeWords) {
      showModal({ title: "📝 Exam", text: "Choose at least one exam part or check 'Include words from lists'.", okText: "OK" });
      return;
    }
    if (exam.includeWords) {
      renderExamPick();
      examStep("pick");
      return;
    }
    startExamRun();
  });
  $("examQuit").addEventListener("click", async () => {
    if (exam.step === "run" && !exam.done) {
      const res = await showModal({
        title: "Leave exam?",
        text: "Are you sure you want to quit? Your answers will be lost.",
        okText: "Quit exam",
        extraButton: { label: "Stay in exam", value: "stay" },
        hideCancel: true
      });
      if (res !== true) return;
    }
    clearInterval(exam.timer); exam.timer = null; activateTab("overview");
  });  $("examToOverview").addEventListener("click", () => { clearInterval(exam.timer); exam.timer = null; activateTab("overview"); });
  
  // ---------- Init ----------
  async function startGuest() {
    $("loginScreen").classList.add("hidden");
    $("app").classList.remove("hidden");
    $("loggedInUser").textContent = "🦛 Guest (local only)";
    { const uib = $("loggedInUserBottom"); if (uib) uib.textContent = $("loggedInUser").textContent; }
    await loadLists();
    loadColNames();
    renderOverview();
    try {
      const lt = localStorage.getItem("hippo-tab");
      const ll = localStorage.getItem("hippo-list");
      if (lt === "list" && ll) { openList(ll); }
      else activateTab(lt && lt !== "exam" && $("panel-" + lt) && !lt.startsWith("quiz") && lt !== "flash" && lt !== "puzzle" ? lt : "overview");
    } catch (e) { activateTab("overview"); }
    setQuizTabs(false);
    await showModal({
      title: "Guest mode",
      text: "Guest lists are stored in your browser cache — clearing browsing data deletes them.",
      okText: "OK"
    });
  }

  let authReady = false;
  if (GUEST) {
    startGuest();
  } else {
    supabase.auth.onAuthStateChange(async (event, session) => {
      if (session) {
        $("loginScreen").classList.add("hidden");
        $("app").classList.remove("hidden");
        $("loggedInUser").textContent = "🦛 " + session.user.email;
        { const uib = $("loggedInUserBottom"); if (uib) uib.textContent = $("loggedInUser").textContent; }
        if (authReady) return;
        authReady = true;
        await loadLists();
        await loadWordStats();
        loadColNames();
        renderOverview();
        try {
          const lt = localStorage.getItem("hippo-tab");
          const ll = localStorage.getItem("hippo-list");
          if (lt === "list" && ll) { openList(ll); }
          else activateTab(lt && lt !== "exam" && $("panel-" + lt) && !lt.startsWith("quiz") && lt !== "flash" && lt !== "puzzle" ? lt : "overview");
        } catch (e) { activateTab("overview"); }
        setQuizTabs(false);
      } else {
        authReady = false;
        words = [];
        $("app").classList.add("hidden");
        $("loginScreen").classList.remove("hidden");
        $("authPass").value = "";
        pass2Field.value = "";
        pass2Field.classList.add("hidden");
        authMsg("", false);
      }
    });
  }
})();
