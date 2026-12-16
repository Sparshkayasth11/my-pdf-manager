const FIREBASE_CONFIG = {
  apiKey: "AIzaSyAascckP72to0G_815cW9GzihjRCLUyBL0",
  authDomain: "vaultly-pdf-workspace.firebaseapp.com",
  projectId: "vaultly-pdf-workspace",
  storageBucket: "vaultly-pdf-workspace.firebasestorage.app",
  messagingSenderId: "147737573864",
  appId: "1:147737573864:web:f902bba528de46f63de8c5d",
  measurementId: "G-BDYL75ZJRM",
};

firebase.initializeApp(FIREBASE_CONFIG);
const auth = firebase.auth();
const cloudDb = firebase.firestore();

if (window.pdfjsLib) {
  pdfjsLib.GlobalWorkerOptions.workerSrc =
    "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
}

const DB_NAME = "VaultlyCloudSyncDB";
const STORE = "pdfs";
const ALL_TAB = "All Files";

let isSignupMode = false;
let currentUser = null;
let tabs = [];
let cloudMetaDocs = [];
let activeTab = ALL_TAB;
let query = "";
let db;
let currentPreviewUrl = "";

function ownerKey() {
  return currentUser ? currentUser.uid : "";
}

function localTabsKey(uid) {
  return `vaultly_cloud_tabs_${uid}`;
}

function localMetaKey(uid) {
  return `vaultly_cloud_meta_${uid}`;
}

function localActiveKey(uid) {
  return `vaultly_cloud_active_${uid}`;
}

async function loadCloudWorkspace(uid) {
  tabs = JSON.parse(localStorage.getItem(localTabsKey(uid)) || "[]");
  cloudMetaDocs = JSON.parse(localStorage.getItem(localMetaKey(uid)) || "[]");
  activeTab = localStorage.getItem(localActiveKey(uid)) || ALL_TAB;
  query = "";
  const searchInput = document.getElementById("searchInput");
  if (searchInput) searchInput.value = "";

  try {
    const snap = await cloudDb.collection("userWorkspaces").doc(uid).get();
    if (snap.exists) {
      const data = snap.data() || {};
      if (Array.isArray(data.tabs)) tabs = data.tabs;
      if (Array.isArray(data.docs)) cloudMetaDocs = data.docs;
      if (typeof data.activeTab === "string") activeTab = data.activeTab;

      localStorage.setItem(localTabsKey(uid), JSON.stringify(tabs));
      localStorage.setItem(localMetaKey(uid), JSON.stringify(cloudMetaDocs));
      localStorage.setItem(localActiveKey(uid), activeTab);
    } else {
      await syncCloudWorkspace();
    }
  } catch {
    // Fallback to local cache if offline
  }
}

async function syncCloudWorkspace() {
  const uid = ownerKey();
  if (!uid) return;
  localStorage.setItem(localTabsKey(uid), JSON.stringify(tabs));
  localStorage.setItem(localMetaKey(uid), JSON.stringify(cloudMetaDocs));
  localStorage.setItem(localActiveKey(uid), activeTab);

  try {
    await cloudDb.collection("userWorkspaces").doc(uid).set(
      {
        email: currentUser.email || "",
        tabs,
        docs: cloudMetaDocs,
        activeTab,
        updatedAt: Date.now(),
      },
      { merge: true }
    );
  } catch {
    // Ignore transient network errors
  }
}

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = (e) => {
      const d = e.target.result;
      if (!d.objectStoreNames.contains(STORE)) {
        const store = d.createObjectStore(STORE, { keyPath: "id", autoIncrement: true });
        store.createIndex("ownerUid", "ownerUid", { unique: false });
      }
    };
    req.onsuccess = (e) => resolve(e.target.result);
    req.onerror = (e) => reject(e.target.error);
  });
}

function getLocalDocs(uid) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).getAll();
    req.onsuccess = () => {
      resolve((req.result || []).filter((d) => d.ownerUid === uid));
    };
    req.onerror = () => reject(req.error);
  });
}

function putLocalDoc(record) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    const req = tx.objectStore(STORE).put(record);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function deleteLocalDocByDocId(uid, docId) {
  return new Promise(async (resolve, reject) => {
    try {
      const all = await getLocalDocs(uid);
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      for (const item of all) {
        if (item.docId === docId) {
          store.delete(item.id);
        }
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    } catch (err) {
      reject(err);
    }
  });
}

async function clearLocalUserDocs(uid) {
  const docs = await getLocalDocs(uid);
  for (const d of docs) {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      const req = tx.objectStore(STORE).delete(d.id);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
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

async function findLocalBlob(uid, docId) {
  const localList = await getLocalDocs(uid);
  const found = localList.find((d) => d.docId === docId && d.blob);
  return found ? found.blob : null;
}

async function openPreviewModal(docMeta) {
  const uid = ownerKey();
  const blob = await findLocalBlob(uid, docMeta.docId);
  if (!blob) {
    document.getElementById("msg").textContent =
      `"${docMeta.name}" is saved on another device's browser. Upload this PDF here to preview locally.`;
    return;
  }

  if (currentPreviewUrl) URL.revokeObjectURL(currentPreviewUrl);
  currentPreviewUrl = URL.createObjectURL(blob);

  document.getElementById("previewTitle").textContent = docMeta.name;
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
  const uid = ownerKey();
  if (!uid) return;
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
    const docId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    await putLocalDoc({
      ownerUid: uid,
      docId,
      name: file.name,
      blob: file,
    });

    if (!tabs.includes(tabName)) tabs.push(tabName);
    cloudMetaDocs.push({
      docId,
      ownerUid: uid,
      ownerEmail: (currentUser.email || "").toLowerCase(),
      name: file.name,
      tab: tabName,
      size: file.size,
      addedAt: new Date().toLocaleDateString(),
    });
    activeTab = tabName;
  }

  await syncCloudWorkspace();
  btn.disabled = false;
  msg.textContent = `Uploaded ${files.length} PDF(s) into "${activeTab}".`;
  render();
}

function updateAuthUI() {
  document.getElementById("authTitle").textContent = isSignupMode ? "Create Account" : "Sign In";
  document.getElementById("authSubtitle").textContent = isSignupMode
    ? "Create an account with email and password."
    : "Sign in with your email and password.";
  document.getElementById("authSubmitBtn").textContent = isSignupMode ? "Create Account" : "Sign In";
  document.getElementById("authSwitchText").textContent = isSignupMode
    ? "Already have an account?"
    : "New to Vaultly?";
  document.getElementById("toggleAuthModeBtn").textContent = isSignupMode ? "Sign In" : "Create Account";
  document.getElementById("authMsg").textContent = "";
}

async function syncView() {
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
  document.getElementById("userBadge").textContent = currentUser.email || "Signed In";
  await loadCloudWorkspace(currentUser.uid);
  render();
}

async function render() {
  const uid = ownerKey();
  if (!uid || !db) return;
  const docs = cloudMetaDocs;
  const localDocs = await getLocalDocs(uid);
  const localDocIds = new Set(localDocs.filter((d) => d.blob).map((d) => d.docId));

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
    btn.onclick = async () => {
      activeTab = t;
      await syncCloudWorkspace();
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
    const hasLocalFile = localDocIds.has(doc.docId);
    const item = document.createElement("div");
    item.className = "doc-item";

    const info = document.createElement("div");
    info.innerHTML = `
      <div class="doc-name">${doc.name}</div>
      <div class="doc-meta">${formatSize(doc.size)} • Tab: ${doc.tab}${doc.addedAt ? ` • ${doc.addedAt}` : ""} • ${hasLocalFile ? "Available locally" : "Other device"}</div>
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
    dlBtn.onclick = async () => {
      const blob = await findLocalBlob(uid, doc.docId);
      if (!blob) {
        document.getElementById("msg").textContent =
          `"${doc.name}" is not stored in this browser's local storage.`;
        return;
      }
      const url = URL.createObjectURL(blob);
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
      await deleteLocalDocByDocId(uid, doc.docId);
      cloudMetaDocs = cloudMetaDocs.filter((d) => d.docId !== doc.docId);

      const remaining = cloudMetaDocs.filter((d) => d.tab === doc.tab);
      if (!remaining.length) {
        tabs = tabs.filter((t) => t !== doc.tab);
        if (activeTab === doc.tab) activeTab = ALL_TAB;
      }
      await syncCloudWorkspace();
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

document.getElementById("authForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const email = document.getElementById("authEmail").value.trim();
  const password = document.getElementById("authPassword").value;
  const authMsg = document.getElementById("authMsg");
  const submitBtn = document.getElementById("authSubmitBtn");

  submitBtn.disabled = true;
  authMsg.textContent = isSignupMode ? "Creating account..." : "Signing in...";

  try {
    if (isSignupMode) {
      await auth.createUserWithEmailAndPassword(email, password);
    } else {
      await auth.signInWithEmailAndPassword(email, password);
    }
    document.getElementById("authForm").reset();
    authMsg.textContent = "";
  } catch (err) {
    authMsg.textContent = err.message || "Authentication failed.";
  } finally {
    submitBtn.disabled = false;
  }
});

document.getElementById("logoutBtn").addEventListener("click", async () => {
  closePreviewModal();
  await auth.signOut();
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
  const uid = ownerKey();
  if (!tabs.includes(activeTab) || !uid) return;
  const nextName = prompt("Enter new tab name:", activeTab);
  if (!nextName) return;
  const clean = nextName.trim();
  if (!clean || clean === activeTab || clean === ALL_TAB) return;

  cloudMetaDocs = cloudMetaDocs.map((d) => (d.tab === activeTab ? { ...d, tab: clean } : d));
  tabs = tabs.map((t) => (t === activeTab ? clean : t));
  activeTab = clean;
  await syncCloudWorkspace();
  document.getElementById("msg").textContent = `Renamed tab to "${clean}".`;
  render();
});

document.getElementById("searchInput").addEventListener("input", (e) => {
  query = e.target.value;
  render();
});

document.getElementById("clearBtn").addEventListener("click", async () => {
  const uid = ownerKey();
  if (!uid) return;
  await clearLocalUserDocs(uid);
  cloudMetaDocs = [];
  tabs = [];
  activeTab = ALL_TAB;
  await syncCloudWorkspace();
  document.getElementById("msg").textContent = "Your vault has been cleared.";
  render();
});

document.getElementById("closeModalBtn").addEventListener("click", closePreviewModal);
document.getElementById("previewModal").addEventListener("click", (e) => {
  if (e.target.id === "previewModal") closePreviewModal();
});

openDB().then((d) => {
  db = d;
  auth.onAuthStateChanged((user) => {
    currentUser = user || null;
    syncView();
  });
});