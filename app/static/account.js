document.addEventListener("DOMContentLoaded", () => {
  const $ = id => document.getElementById(id);
  const panel = $("accountPanel");
  const button = $("accountButton");
  if (!panel || !button) return;

  const status = $("accountStatus");
  const say = msg => { if (status) status.textContent = msg; };

  async function api(url, options = {}) {
    const response = await fetch(url, {
      credentials: "same-origin",
      ...options
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.detail || "הפעולה נכשלה");
    return data;
  }

  async function loadBlocks() {
    const list = $("blockedUsersList");
    if (!list) return;
    list.textContent = "טוען...";
    try {
      const data = await api("/api/auth/blocks");
      list.replaceChildren();
      if (!data.blocks || !data.blocks.length) {
        list.textContent = "אין משתמשים חסומים";
        return;
      }
      data.blocks.forEach(user => {
        const item = document.createElement("div");
        const name = document.createElement("span");
        name.textContent = user.username;
        const unblock = document.createElement("button");
        unblock.textContent = "ביטול חסימה";
        unblock.addEventListener("click", async () => {
          try {
            await api("/api/auth/blocks/" + encodeURIComponent(user.id), {
              method: "DELETE"
            });
            await loadBlocks();
          } catch (e) { say(e.message); }
        });
        item.append(name, unblock);
        list.append(item);
      });
    } catch (e) {
      list.textContent = e.message;
    }
  }

  button.addEventListener("click", async () => {
    panel.hidden = !panel.hidden;
    if (!panel.hidden) {
      try {
        const data = await api("/api/auth/me");
        const user = data.user || data;
        if ($("accountUsername")) $("accountUsername").value = user.username || "";
        await loadBlocks();
      } catch (e) { say(e.message); }
    }
  });

  $("saveAccountButton")?.addEventListener("click", async () => {
    try {
      await api("/api/auth/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: $("accountUsername")?.value.trim()
        })
      });
      say("פרטי החשבון נשמרו");
    } catch (e) { say(e.message); }
  });

  async function upload(kind, inputId) {
    const file = $(inputId)?.files?.[0];
    if (!file) return say("בחר קובץ קודם");
    const form = new FormData();
    form.append("file", file);
    try {
      await api("/api/auth/profile/image/" + kind, {
        method: "POST",
        body: form
      });
      say("התמונה הועלתה בהצלחה");
    } catch (e) { say(e.message); }
  }

  $("uploadAvatarButton")?.addEventListener("click", () => upload("avatar", "avatarInput"));
  $("uploadBackgroundButton")?.addEventListener("click", () => upload("background", "backgroundInput"));
});
