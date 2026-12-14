document.addEventListener("DOMContentLoaded", () => {
  const $ = id => document.getElementById(id);
  const panel = $("accountPanel");
  const button = $("accountButton");
  // ממשיכים גם אם אזור פתיחת החשבון חסר; שאר הכפתורים יתחברו כרגיל.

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

  button?.addEventListener("click", async () => {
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
      await loadMyPublicProfile();
    } catch (e) { say(e.message); }
  });

  $("saveBioButton")?.addEventListener("click", async () => {
    try {
      const data = await api("/api/auth/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bio: $("profileBio")?.value || "" })
      });
      say("התיאור האישי נשמר");
      await loadMyPublicProfile();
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
      const input = $(inputId);
      if (input) input.value = "";
      say("הקובץ הועלה בהצלחה");
      await loadMyPublicProfile();
    } catch (e) { say(e.message); }
  }

  $("uploadAvatarButton")?.addEventListener("click", () => upload("avatar", "avatarInput"));
  $("uploadBackgroundButton")?.addEventListener("click", () => upload("background", "backgroundInput"));
  $("uploadBannerButton")?.addEventListener("click", () => upload("banner", "bannerInput"));

  // חיפוש משתמשים במסך החיפוש הראשי
  const searchInput = $("mainUserSearchInput");
  const searchResults = $("mainUserSearchResults");

  async function openSearchProfile(username) {
    const modal = $("profileModal");
    const name = $("profileName");
    const bio = $("profileBioText");
    const avatar = $("profileAvatar");
    const banner = $("profileBanner");
    if (!modal || !name || !bio || !banner) return;

    modal.hidden = false;
    name.textContent = "@" + username;
    bio.textContent = "טוען פרופיל...";
    avatar.hidden = true;
    banner.replaceChildren();

    try {
      const data = await api("/api/auth/profile/" + encodeURIComponent(username));
      const profile = data.profile;
      name.textContent = "@" + profile.username;
      bio.textContent = profile.bio || "עדיין אין תיאור אישי.";

      if (profile.avatar_url) {
        avatar.src = profile.avatar_url;
        avatar.hidden = false;
      }

      if (profile.banner_url) {
        let media;
        if (profile.banner_type === "video") {
          media = document.createElement("video");
          media.autoplay = true;
          media.muted = true;
          media.loop = true;
          media.playsInline = true;
        } else {
          media = document.createElement("img");
          media.alt = "באנר פרופיל";
        }
        media.src = profile.banner_url;
        media.className = "profile-banner";
        banner.append(media);
      }
    } catch (error) {
      bio.textContent = error.message;
    }
  }

  async function vybexSearchUsers() {
    if (!searchInput || !searchResults) return;
    const query = searchInput.value.trim();
    searchResults.replaceChildren();

    if (query.length < 2) {
      searchResults.textContent = "הקלידו לפחות שתי אותיות לחיפוש.";
      return;
    }

    searchResults.textContent = "מחפש משתמשים...";
    try {
      const data = await api("/api/auth/search?q=" + encodeURIComponent(query));
      searchResults.replaceChildren();

      if (!data.users || !data.users.length) {
        searchResults.textContent = "לא נמצאו משתמשים.";
        return;
      }

      data.users.forEach(user => {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "search-user-item";
        const avatar = document.createElement("img");
        avatar.className = "search-user-avatar";
        avatar.alt = "";
        avatar.src = user.avatar_url || "/static/default-avatar.png";
        const label = document.createElement("span");
        label.textContent = "@" + user.username;
        item.append(avatar, label);
        item.addEventListener("click", () => openSearchProfile(user.username));
        searchResults.append(item);
      });
    } catch (error) {
      searchResults.textContent = error.message;
    }
  }

  $("mainUserSearchButton")?.addEventListener("click", vybexSearchUsers);
  if (searchInput) {
    searchInput.addEventListener("keydown", event => {
      if (event.key === "Enter") vybexSearchUsers();
    });
  }


  // טעינת הפרופיל האישי במסך הפרופיל
  async function loadMyPublicProfile() {
    const avatar = $("myProfileAvatar");
    const banner = $("myProfileBanner");
    const username = $("myProfileUsername");
    const bio = $("myProfileBio");

    if (!avatar || !banner || !username || !bio) return;

    try {
      const me = await api("/api/auth/me");
      const user = me.user || me;
      if (!user.username) throw new Error("לא נמצאו פרטי משתמש");

      const data = await api("/api/auth/profile/" + encodeURIComponent(user.username));
      const profile = data.profile;

      username.textContent = "@" + profile.username;
      bio.textContent = profile.bio || "עדיין אין תיאור אישי.";

      const accountUsername = $("accountUsername");
      const profileBioInput = $("profileBio");
      if (accountUsername) accountUsername.value = profile.username;
      if (profileBioInput) profileBioInput.value = profile.bio || "";

      const freshUrl = url => url + (url.includes("?") ? "&" : "?") + "v=" + Date.now();
      avatar.src = profile.avatar_url ? freshUrl(profile.avatar_url) : "/static/default-avatar.png";

      banner.replaceChildren();
      banner.style.backgroundImage = "";
      banner.style.backgroundSize = "cover";
      banner.style.backgroundPosition = "center";

      if (profile.banner_url) {
        if (profile.banner_type === "video") {
          const video = document.createElement("video");
          video.src = freshUrl(profile.banner_url);
          video.autoplay = true;
          video.muted = true;
          video.loop = true;
          video.playsInline = true;
          video.className = "my-profile-banner-media";
          banner.append(video);
        } else {
          banner.style.backgroundImage = `url("${freshUrl(profile.banner_url)}")`;
        }
        banner.style.backgroundSize = "cover";
        banner.style.backgroundPosition = "center";
      }
    } catch (error) {
      username.textContent = "הפרופיל שלי";
      bio.textContent = error.message;
    }
  }

  window.vybexRefreshMyProfile = loadMyPublicProfile;

  document.querySelectorAll('.nav-button[data-target="profileView"]')
    .forEach(button => button.addEventListener("click", loadMyPublicProfile));

  loadMyPublicProfile();

});
