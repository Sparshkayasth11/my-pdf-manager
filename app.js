if (window.pdfjsLib) {
  pdfjsLib.GlobalWorkerOptions.workerSrc =
    "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
}

const DB_NAME = "VaultlyMultiUserDB";
const STORE = "pdfs";
const USERS_KEY = "vaultly_users_v1";
const SESSION_KEY = "vaultly_session_email";
const ALL_TAB = "All Files";

let isSignupMode = false;
let currentUser = localStorage.getItem(SESSION_KEY) || "";
let tabs = [];
let activeTab = ALL_TAB;
let query = "";
let db;
let currentPreviewUrl = "";

function getUsers() {
  return JSON.parse(localStorage.getItem(USERS_KEY) || "{}");
}

function saveUsers(users) {
  localStorage.setItem(USERS_KEY, JSON.stringify(users));
}

function tabsStorageKey(email) {
  return `vaultly_tabs_${encodeURIComponent(email.toLowerCase())}`;
}

function activeTabStorageKey(email) {
  return `vaultly_active_${encodeURIComponent(email.toLowerCase())}`;
}

function loadUserWorkspace(email) {
  tabs = JSON.parse(localStorage.getItem(tabsStorageKey(email)) || "[]");
  activeTab = localStorage.getItem(activeTabStorageKey(email)) || ALL_TAB;
  query = "";
  const searchInput = document.getElementById("searchInput");
  if (searchInput) searchInput.value = "";
}

function saveUserState() {
  if (!currentUser) return;
  localStorage.setItem(tabsStorageKey(currentUser), JSON.stringify(tabs));
  localStorage.setItem(activeTabStorageKey(currentUser), activeTab);
}

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = (e) => {
      const d = e.target.result;
      if (!d.objectStoreNames.contains(STORE)) {
        const store = d.createObjectStore(STORE, { keyPath: "id", autoIncrement: true });
        store.createIndex("ownerEmail", "ownerEmail", { unique: false });
      }
    };
    req.onsuccess = (e) => resolve(e.target.result);
    req.onerror = (e) => reject(e.target.error);
  });
}

function getUserDocs(email) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const store = tx.objectStore(STORE);
    const req = store.getAll();
    req.onsuccess = () => {
      const target = email.toLowerCase();
      resolve((req.result || []).filter((d) => (d.ownerEmail || "").toLowerCase() === target));
    };
    req.onerror = () => reject(req.error);
  });
}

function addDoc(record) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    const req = tx.objectStore(STORE).add(record);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function deleteDoc(id) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    const req = tx.objectStore(STORE).delete(id);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

function updateDocTab(doc, newTab) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    const req = tx.objectStore(STORE).put({ ...doc, tab: newTab });
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

async function clearUserDocs(email) {
  const docs = await getUserDocs(email);
  for (const d of docs) {
    await deleteDoc(d.id);
  }
}

async function readFirstPage(file) {
  if (!window.pdfjsLib) return "";
  try {
    const buf = await file.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
    const page = await pdf.getPage(1);
    const content = await page.getTextContent();
    return content.items.map((i) => i.str).join(" ").slice(0, 240);
  } catch {
    return "";
  }
}

function getTabName(fileName, textHint) {
  const combined = `${fileName} ${textHint}`.toLowerCase();
  if (/\bcertificate\b|\bcertificat\b/.test(combined)) {
    return "Certificates";
  }

  const base = fileName
    .replace(/\.pdf$/i, "")
    .replace(/[_-]+/g, " ")
    .trim()
    .split(/\s+/)
    .slice(0, 4)
    .join(" ");

  const candidate = base || "PDF Files";
  if (!tabs.includes(candidate)) return candidate;

  let n = 2;
  while (tabs.includes(`${candidate} ${n}`)) n++;
  return `${candidate} ${n}`;
}

function formatSize(bytes) {
  if (!bytes || bytes < 1024) return "1 KB";
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.round(kb)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}

function openPreviewModal(doc) {
  if (currentPreviewUrl) URL.revokeObjectURL(currentPreviewUrl);
  currentPreviewUrl = URL.createObjectURL(doc.blob);

  document.getElementById("previewTitle").textContent = doc.name;
  document.getElementById("previewFrame").src = currentPreviewUrl;
  document.getElementById("modalOpenTabBtn").onclick = () => {
    window.open(currentPreviewUrl, "_blank");
  };
  document.getElementById("previewModal").classList.add("open");
}

function closePreviewModal() {
  document.getElementById("previewModal").classList.remove("open");
  document.getElementById("previewFrame").src = "";
  if (currentPreviewUrl) {
    URL.revokeObjectURL(currentPreviewUrl);
    currentPreviewUrl = "";
  }
}

async function processFiles(fileList) {
  if (!currentUser) return;
  const files = Array.from(fileList || []).filter(
    (f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name)
  );
  if (!files.length) return;

  const btn = document.getElementById("uploadBtn");
  const msg = document.getElementById("msg");
  btn.disabled = true;

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    msg.textContent = `Processing ${i + 1} of ${files.length}: ${file.name}...`;

    const hint = await readFirstPage(file);
    const tabName = getTabName(file.name, hint);

    if (!tabs.includes(tabName)) tabs.push(tabName);
    await addDoc({
      ownerEmail: currentUser.toLowerCase(),
      name: file.name,
      tab: tabName,
      size: file.size,
      addedAt: new Date().toLocaleDateString(),
      blob: file,
    });
    activeTab = tabName;
  }

  saveUserState();
  btn.disabled = false;
  msg.textContent = `Uploaded ${files.length} PDF(s) into "${activeTab}".`;
  render();
}

function updateAuthUI() {
  document.getElementById("authTitle").textContent = isSignupMode ? "Create Account" : "Sign In";
  document.getElementById("authSubtitle").textContent = isSignupMode
    ? "Create a personal account to keep your PDFs and tabs saved."
    : "Sign in with your email and password to access your saved vault.";
  document.getElementById("authSubmitBtn").textContent = isSignupMode ? "Create Account" : "Sign In";
  document.getElementById("authSwitchText").textContent = isSignupMode
    ? "Already have an account?"
    : "New to Vaultly?";
  document.getElementById("toggleAuthModeBtn").textContent = isSignupMode ? "Sign In" : "Create Account";
  document.getElementById("authMsg").textContent = "";
}

function syncView() {
  const authView = document.getElementById("authView");
  const appView = document.getElementById("appView");

  if (!currentUser) {
    authView.style.display = "flex";
    appView.style.display = "none";
    updateAuthUI();
    return;
  }

  authView.style.display = "none";
  appView.style.display = "block";
  document.getElementById("userBadge").textContent = currentUser;
  loadUserWorkspace(currentUser);
  render();
}

async function render() {
  if (!currentUser || !db) return;
  const docs = await getUserDocs(currentUser);

  document.getElementById("statTotal").textContent = String(docs.length);
  document.getElementById("statCerts").textContent = String(
    docs.filter((d) => d.tab === "Certificates").length
  );
  document.getElementById("statTabs").textContent = String(tabs.length);

  const tabsBar = document.getElementById("tabsBar");
  tabsBar.innerHTML = "";

  const displayTabs = [ALL_TAB, ...tabs];
  if (!displayTabs.includes(activeTab)) activeTab = ALL_TAB;

  displayTabs.forEach((t) => {
    const count = t === ALL_TAB ? docs.length : docs.filter((d) => d.tab === t).length;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `tab-btn ${t === activeTab ? "active" : ""}`;
    btn.textContent = `${t} (${count})`;
    btn.onclick = () => {
      activeTab = t;
      saveUserState();
      render();
    };
    tabsBar.appendChild(btn);
  });

  const renameBtn = document.getElementById("renameTabBtn");
  renameBtn.style.display = activeTab !== ALL_TAB && tabs.includes(activeTab) ? "inline-block" : "none";

  const q = query.trim().toLowerCase();
  const filtered = docs.filter((d) => {
    const tabMatch = activeTab === ALL_TAB || d.tab === activeTab;
    const nameMatch = !q || d.name.toLowerCase().includes(q) || (d.tab || "").toLowerCase().includes(q);
    return tabMatch && nameMatch;
  });

  document.getElementById("tabTitle").textContent = activeTab;
  document.getElementById("resultCount").textContent = `${filtered.length} file${filtered.length === 1 ? "" : "s"}`;

  const listEl = document.getElementById("docList");
  if (!filtered.length) {
    listEl.innerHTML = `<div class="empty">No PDFs found in this view.</div>`;
    return;
  }

  listEl.innerHTML = "";
  filtered.forEach((doc) => {
    const item = document.createElement("div");
    item.className = "doc-item";

    const info = document.createElement("div");
    info.innerHTML = `
      <div class="doc-name">${doc.name}</div>
      <div class="doc-meta">${formatSize(doc.size)} • Tab: ${doc.tab}${doc.addedAt ? ` • ${doc.addedAt}` : ""}</div>
    `;

    const actions = document.createElement("div");
    actions.className = "doc-actions";

    const previewBtn = document.createElement("button");
    previewBtn.type = "button";
    previewBtn.className = "btn-outline btn-sm";
    previewBtn.textContent = "Preview";
    previewBtn.onclick = () => openPreviewModal(doc);

    const dlBtn = document.createElement("button");
    dlBtn.type = "button";
    dlBtn.className = "btn-sm";
    dlBtn.textContent = "Download";
    dlBtn.onclick = () => {
      const url = URL.createObjectURL(doc.blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = doc.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    };

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn-danger btn-sm";
    delBtn.textContent = "Delete";
    delBtn.onclick = async () => {
      await deleteDoc(doc.id);
      const remaining = (await getUserDocs(currentUser)).filter((d) => d.tab === doc.tab);
      if (!remaining.length) {
        tabs = tabs.filter((t) => t !== doc.tab);
        if (activeTab === doc.tab) activeTab = ALL_TAB;
        saveUserState();
      }
      render();
    };

    actions.append(previewBtn, dlBtn, delBtn);
    item.append(info, actions);
    listEl.appendChild(item);
  });
}

document.getElementById("toggleAuthModeBtn").addEventListener("click", () => {
  isSignupMode = !isSignupMode;
  updateAuthUI();
});

document.getElementById("authForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const email = document.getElementById("authEmail").value.trim().toLowerCase();
  const password = document.getElementById("authPassword").value;
  const authMsg = document.getElementById("authMsg");
  const users = getUsers();

  if (!email || password.length < 4) {
    authMsg.textContent = "Enter a valid email and at least 4 characters password.";
    return;
  }

  if (isSignupMode) {
    if (users[email]) {
      authMsg.textContent = "Account already exists. Please sign in.";
      return;
    }
    users[email] = { password };
    saveUsers(users);
    currentUser = email;
    localStorage.setItem(SESSION_KEY, currentUser);
    document.getElementById("authForm").reset();
    syncView();
  } else {
    if (!users[email] || users[email].password !== password) {
      authMsg.textContent = "Invalid email or password.";
      return;
    }
    currentUser = email;
    localStorage.setItem(SESSION_KEY, currentUser);
    document.getElementById("authForm").reset();
    syncView();
  }
});

document.getElementById("logoutBtn").addEventListener("click", () => {
  currentUser = "";
  localStorage.removeItem(SESSION_KEY);
  closePreviewModal();
  syncView();
});

document.getElementById("uploadForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = document.getElementById("pdfInput");
  await processFiles(input.files);
  input.value = "";
});

const dropZone = document.getElementById("dropZone");
dropZone.addEventListener("dragover", (e) => {
  e.preventDefault();
  dropZone.classList.add("drag-over");
});
dropZone.addEventListener("dragleave", () => {
  dropZone.classList.remove("drag-over");
});
dropZone.addEventListener("drop", async (e) => {
  e.preventDefault();
  dropZone.classList.remove("drag-over");
  await processFiles(e.dataTransfer.files);
});

document.getElementById("renameTabBtn").addEventListener("click", async () => {
  if (!tabs.includes(activeTab) || !currentUser) return;
  const nextName = prompt("Enter new tab name:", activeTab);
  if (!nextName) return;
  const clean = nextName.trim();
  if (!clean || clean === activeTab || clean === ALL_TAB) return;

  const docs = await getUserDocs(currentUser);
  for (const d of docs) {
    if (d.tab === activeTab) {
      await updateDocTab(d, clean);
    }
  }

  tabs = tabs.map((t) => (t === activeTab ? clean : t));
  activeTab = clean;
  saveUserState();
  document.getElementById("msg").textContent = `Renamed tab to "${clean}".`;
  render();
});

document.getElementById("searchInput").addEventListener("input", (e) => {
  query = e.target.value;
  render();
});

document.getElementById("clearBtn").addEventListener("click", async () => {
  if (!currentUser) return;
  await clearUserDocs(currentUser);
  tabs = [];
  activeTab = ALL_TAB;
  saveUserState();
  document.getElementById("msg").textContent = "Your vault has been cleared.";
  render();
});

document.getElementById("closeModalBtn").addEventListener("click", closePreviewModal);
document.getElementById("previewModal").addEventListener("click", (e) => {
  if (e.target.id === "previewModal") closePreviewModal();
});

openDB().then((d) => {
  db = d;
  syncView();
});