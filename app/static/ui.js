(() => {
  const buttons = [...document.querySelectorAll(".nav-button")];
  const views = [...document.querySelectorAll(".view")];

  function showView(id) {
    views.forEach(view => view.classList.toggle("active", view.id === id));
    buttons.forEach(button =>
      button.classList.toggle("active", button.dataset.target === id)
    );
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  buttons.forEach(button => {
    button.addEventListener("click", () => showView(button.dataset.target));
  });

  const updateButton = document.getElementById("checkUpdatesButton");
  updateButton?.addEventListener("click", async () => {
    const status = document.getElementById("updateStatus");
    const android = window.VybexAndroid;

    if (!status) return;
    if (!android) {
      status.textContent = "בדיקת עדכונים זמינה מתוך אפליקציית Android בלבד.";
      return;
    }

    updateButton.disabled = true;
    status.textContent = "בודק אם קיימת גרסה חדשה...";

    try {
      const installedCode = Number(android.getVersionCode());
      const response = await fetch(
        "https://api.github.com/repos/Sefineiger2013/Vybex/releases/latest",
        { cache: "no-store", headers: { Accept: "application/vnd.github+json" } }
      );

      if (!response.ok) throw new Error("לא ניתן לבדוק כרגע את הגרסה האחרונה.");

      const release = await response.json();
      const match = String(release.body || "").match(/versionCode\s*:\s*(\d+)/i);
      if (!match) throw new Error("פרטי הגרסה חסרים בפרסום.");

      const latestCode = Number(match[1]);
      const apk = (release.assets || []).find(asset => asset.name === "app-release.apk");

      if (latestCode <= installedCode) {
        status.textContent = "האפליקציה מעודכנת לגרסה האחרונה.";
        return;
      }

      if (!apk || !apk.browser_download_url.startsWith(
        "https://github.com/Sefineiger2013/Vybex/releases/download/"
      )) {
        throw new Error("קובץ העדכון לא נמצא בפרסום.");
      }

      status.textContent = "נמצאה גרסה חדשה! מתחיל להוריד...";
      if (!android.downloadAndInstall(apk.browser_download_url)) {
        throw new Error("לא ניתן להתחיל את הורדת העדכון.");
      }
    } catch (error) {
      status.textContent = error.message || "בדיקת העדכונים נכשלה. נסה שוב מאוחר יותר.";
    } finally {
      updateButton.disabled = false;
    }
  });

  // Personal backgrounds, saved locally on this device.
  const backgroundKey = "vybex-personal-backgrounds";
  let savedBackgrounds = {};
  try {
    savedBackgrounds = JSON.parse(localStorage.getItem(backgroundKey) || "{}");
  } catch (_) {}

  function applyBackground(viewId, dataUrl) {
    const view = document.getElementById(viewId);
    if (!view || !dataUrl) return;
    view.style.setProperty("--user-background", `url("${dataUrl}")`);
    view.classList.add("has-personal-background");
  }

  function setupBackground(viewId, inputId, buttonId, storageName) {
    const input = document.getElementById(inputId);
    const button = document.getElementById(buttonId);
    if (!input || !button) return;

    applyBackground(viewId, savedBackgrounds[storageName]);

    button.addEventListener("click", () => input.click());
    input.addEventListener("change", () => {
      const file = input.files && input.files[0];
      if (!file) return;
      if (!file.type.startsWith("image/")) {
        alert("נא לבחור קובץ תמונה.");
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
          const canvas = document.createElement("canvas");
          canvas.width = Math.round(img.width * scale);
          canvas.height = Math.round(img.height * scale);
          canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
          const compressed = canvas.toDataURL("image/jpeg", 0.78);
          try {
            savedBackgrounds[storageName] = compressed;
            localStorage.setItem(backgroundKey, JSON.stringify(savedBackgrounds));
            applyBackground(viewId, compressed);
            alert("הרקע נשמר במכשיר!");
          } catch (_) {
            alert("התמונה גדולה מדי לשמירה. נסו תמונה קטנה יותר.");
          }
        };
        img.onerror = () => alert("לא הצלחנו לפתוח את התמונה.");
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  setupBackground("callsView", "callsBackgroundInput", "chooseCallsBackground", "calls");
  setupBackground("searchView", "searchBackgroundInput", "chooseSearchBackground", "search");

  window.vybexShowView = showView;
})();
