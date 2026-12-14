
const $ = id => document.getElementById(id);

const el = {
  local: $("localVideo"),
  remote: $("remoteVideo"),
  lp: $("localPlaceholder"),
  rp: $("remotePlaceholder"),
  status: $("status"),
  start: $("startBtn"),
  next: $("nextBtn"),
  stop: $("stopBtn"),
  mic: $("micBtn"),
  cam: $("cameraBtn"),
  screen: $("screenBtn"),
  report: $("reportBtn"),
  form: $("chatForm"),
  input: $("chatInput"),
  send: $("sendBtn"),
  messages: $("messages")
};

const clientId = (() => {
  let id = localStorage.getItem("sc_client_id");
  if (!id) {
    id = crypto.randomUUID().replaceAll("-", "");
    localStorage.setItem("sc_client_id", id);
  }
  return id;
})();

let ws = null;
let stream = null;
let screenStream = null;
let pc = null;
let partnerId = null;
let partnerUsername = null;
let matched = false;
let initiator = false;
let pendingCandidates = [];

function status(text) {
  el.status.textContent = text;
}

function msg(text, system = true) {
  const p = document.createElement("p");
  p.className = system ? "system-message" : "chat-message";
  p.textContent = text;
  el.messages.append(p);
  el.messages.scrollTop = el.messages.scrollHeight;
}

function send(data) {
  if (ws?.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(data));
  }
}

function uiMatch(value) {
  matched = value;
  el.next.disabled = !value;
  el.report.disabled = !value;
  el.input.disabled = !value;
  el.send.disabled = !value;
}

async function checkBan() {
  const response = await fetch(`/api/check/${encodeURIComponent(clientId)}`);
  const data = await response.json();
  if (data.banned) throw Error(`הגישה נחסמה: ${data.reason}`);
}

async function media() {
  if (stream) return stream;

  if (!navigator.mediaDevices?.getUserMedia) {
    throw Error("יש לפתוח דרך HTTPS ולאשר גישה למצלמה ולמיקרופון.");
  }

  stream = await navigator.mediaDevices.getUserMedia({
    audio: true,
    video: { facingMode: "user" }
  });

  el.local.muted = true;
  el.local.autoplay = true;
  el.local.playsInline = true;
  el.local.srcObject = stream;
  el.lp.style.setProperty("display", "none", "important");

  try {
    await el.local.play();
  } catch (error) {
    console.warn("Local video playback:", error);
  }

  [el.mic, el.cam, el.screen].forEach(button => {
    button.disabled = false;
  });

  return stream;
}

async function closePC() {
  if (pc) {
    pc.ontrack = null;
    pc.onicecandidate = null;
    pc.close();
    pc = null;
  }

  pendingCandidates = [];
  el.remote.srcObject = null;
  el.rp.hidden = false;
}

async function createPC() {
  const response = await fetch("/api/config");
  const config = await response.json();

  pc = new RTCPeerConnection(config);

  stream.getTracks().forEach(track => {
    pc.addTrack(track, stream);
  });

  pc.ontrack = async event => {
    const remoteStream = event.streams[0];
    el.remote.autoplay = true;
    el.remote.playsInline = true;
    el.remote.srcObject = remoteStream;
    el.rp.hidden = true;

    try {
      await el.remote.play();
    } catch (error) {
      console.warn("Remote video playback:", error);
    }
  };

  pc.onicecandidate = event => {
    if (event.candidate) {
      send({
        type: "ice",
        candidate: event.candidate
      });
    }
  };

  pc.onconnectionstatechange = () => {
    if (!pc) return;

    if (pc.connectionState === "connected") {
      status("הווידאו מחובר!");
    } else if (
      ["failed", "disconnected"].includes(pc.connectionState)
    ) {
      status("החיבור נכשל. נסו ללחוץ הבא.");
    }
  };

  if (initiator) {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    send({
      type: "offer",
      sdp: pc.localDescription
    });
  }
}

async function addCandidate(candidate) {
  if (!pc) return;

  if (pc.remoteDescription) {
    try {
      await pc.addIceCandidate(candidate);
    } catch (error) {
      console.warn("ICE candidate:", error);
    }
  } else {
    pendingCandidates.push(candidate);
  }
}

async function processPendingCandidates() {
  const candidates = pendingCandidates;
  pendingCandidates = [];

  for (const candidate of candidates) {
    await addCandidate(candidate);
  }
}

async function connect() {
  return new Promise((resolve, reject) => {
    const protocol =
      location.protocol === "https:" ? "wss" : "ws";

    ws = new WebSocket(
      `${protocol}://${location.host}/ws?client_id=${encodeURIComponent(clientId)}`
    );

    ws.onopen = resolve;
    ws.onerror = () => reject(Error("לא ניתן להתחבר לשרת"));

    ws.onclose = () => {
      uiMatch(false);
      status("החיבור לשרת נסגר");
    };

    ws.onmessage = async event => {
      const data = JSON.parse(event.data);

      try {
        switch (data.type) {
          case "ready":
            status("מחפשים משתמש...");
            break;

          case "banned":
            status("הגישה נחסמה: " + data.reason);
            break;

          case "matched":
            partnerId = data.partner_client_id || null;
            partnerUsername = data.partner_username || "משתמש אורח";
            const profileButton = document.getElementById("partnerProfileButton");
            const usernameLabel = document.getElementById("partnerUsername");
            if (usernameLabel) usernameLabel.textContent = "@" + partnerUsername;
            if (profileButton) profileButton.disabled = !data.partner_username;
            initiator = !!data.initiator;

            await closePC();
            await createPC();

            uiMatch(true);
            status("מחוברים! ממתינים לווידאו...");
            msg("התחלתם שיחה חדשה");
            break;

          case "offer":
            if (!pc) await createPC();

            await pc.setRemoteDescription(data.sdp);

            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);

            send({
              type: "answer",
              sdp: pc.localDescription
            });

            await processPendingCandidates();
            break;

          case "answer":
            if (pc) {
              await pc.setRemoteDescription(data.sdp);
              await processPendingCandidates();
            }
            break;

          case "ice":
            if (data.candidate) {
              await addCandidate(data.candidate);
            }
            break;

          case "chat":
            msg("הצד השני: " + data.text, false);
            break;

          case "partner_left":
            await closePC();
            uiMatch(false);
            status("המשתמש התנתק. מחפשים חיבור חדש...");
            break;

          case "error":
            msg(data.message);
            break;
        }
      } catch (error) {
        console.error(error);
        status("שגיאת שיחה: " + error.message);
      }
    };
  });
}

el.start.onclick = async () => {
  el.start.disabled = true;

  try {
    await checkBan();
    await media();
    await connect();

    el.stop.disabled = false;
    status("מחפשים מישהו לשיחה...");
  } catch (error) {
    status(error.message);
    el.start.disabled = false;
  }
};

el.next.onclick = async () => {
  await closePC();
  uiMatch(false);
  send({ type: "next" });
  status("מחפשים אדם אחר...");
};

el.stop.onclick = async () => {
  if (ws) {
    ws.close();
    ws = null;
  }

  await closePC();

  uiMatch(false);

  if (screenStream) {
    screenStream.getTracks().forEach(track => track.stop());
    screenStream = null;
  }

  if (stream) {
    stream.getTracks().forEach(track => track.stop());
    stream = null;
  }

  el.local.srcObject = null;
  el.lp.hidden = false;

  [el.mic, el.cam, el.screen].forEach(button => {
    button.disabled = true;
  });

  el.stop.disabled = true;
  el.start.disabled = false;
  status("השיחה נעצרה");
};

el.mic.onclick = () => {
  if (!stream) return;

  const track = stream.getAudioTracks()[0];

  if (track) {
    track.enabled = !track.enabled;
    el.mic.querySelector("span").textContent =
      track.enabled ? "השתקת מיקרופון" : "הפעלת מיקרופון";
  }
};

el.cam.onclick = () => {
  if (!stream) return;

  const track = stream.getVideoTracks()[0];

  if (track) {
    track.enabled = !track.enabled;
    el.cam.querySelector("span").textContent =
      track.enabled ? "כיבוי מצלמה" : "הפעלת מצלמה";
  }
};

el.screen.onclick = async () => {
  try {
    if (!pc || !matched) {
      throw Error("יש להתחבר לאדם לפני שיתוף מסך");
    }

    if (!navigator.mediaDevices.getDisplayMedia) {
      throw Error("שיתוף מסך אינו נתמך בדפדפן זה");
    }

    screenStream = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: false
    });

    const track = screenStream.getVideoTracks()[0];
    const sender = pc.getSenders().find(
      item => item.track?.kind === "video"
    );

    if (sender) {
      await sender.replaceTrack(track);
    }

    el.local.srcObject = screenStream;
    await el.local.play();

    track.onended = async () => {
      if (sender && stream) {
        await sender.replaceTrack(stream.getVideoTracks()[0]);
        el.local.srcObject = stream;
        await el.local.play();
      }

      screenStream = null;
    };
  } catch (error) {
    msg(error.message);
  }
};

// חלון פרופיל ציבורי
async function openPartnerProfile() {
  if (!partnerUsername || partnerUsername === "משתמש אורח") return;

  const modal = document.getElementById("profileModal");
  const name = document.getElementById("profileName");
  const bio = document.getElementById("profileBioText");
  const avatar = document.getElementById("profileAvatar");
  const banner = document.getElementById("profileBanner");

  modal.hidden = false;
  name.textContent = "@" + partnerUsername;
  bio.textContent = "טוען פרופיל...";
  avatar.hidden = true;
  banner.replaceChildren();

  try {
    const response = await fetch(
      "/api/auth/profile/" + encodeURIComponent(partnerUsername),
      { credentials: "same-origin" }
    );
    if (!response.ok) throw new Error("לא ניתן לטעון את הפרופיל");

    const data = await response.json();
    const profile = data.profile;

    name.textContent = "@" + profile.username;
    bio.textContent = profile.bio || "עדיין אין תיאור אישי.";

    if (profile.avatar_url) {
      avatar.src = profile.avatar_url;
      avatar.hidden = false;
    }

    if (profile.banner_url) {
      if (profile.banner_type === "video") {
        const video = document.createElement("video");
        video.src = profile.banner_url;
        video.autoplay = true;
        video.muted = true;
        video.loop = true;
        video.playsInline = true;
        video.className = "profile-banner";
        banner.append(video);
      } else {
        const image = document.createElement("img");
        image.src = profile.banner_url;
        image.alt = "באנר פרופיל";
        image.className = "profile-banner";
        banner.append(image);
      }
    }
  } catch (error) {
    bio.textContent = error.message;
  }
}

(() => {
  const profileButton = document.getElementById("partnerProfileButton");
  const modal = document.getElementById("profileModal");
  const close = document.getElementById("profileClose");
  if (!profileButton || !modal) return;

  let timer = null;

  profileButton.addEventListener("pointerdown", () => {
    if (profileButton.disabled) return;
    timer = setTimeout(() => {
      timer = null;
      openPartnerProfile();
    }, 600);
  });

  const cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };

  profileButton.addEventListener("pointerup", cancel);
  profileButton.addEventListener("pointerleave", cancel);
  profileButton.addEventListener("pointercancel", cancel);
  profileButton.addEventListener("contextmenu", event => event.preventDefault());

  close?.addEventListener("click", () => {
    modal.hidden = true;
  });

  modal.addEventListener("click", event => {
    if (event.target === modal) modal.hidden = true;
  });
})();

el.form.onsubmit = event => {
  event.preventDefault();

  const text = el.input.value.trim();

  if (text && matched) {
    send({ type: "chat", text });
    msg("את/ה: " + text, false);
    el.input.value = "";
  }
};

el.report.onclick = async () => {
  if (!matched || !partnerId) {
    msg("לא ניתן לזהות את המשתמש בדמו הזה.");
    return;
  }

  const reason = prompt("סיבת הדיווח?");
  if (!reason) return;

  try {
    const response = await fetch("/api/reports", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        reporter_id: clientId,
        reported_id: partnerId,
        reason
      })
    });

    msg(
      response.ok
        ? "הדיווח נשלח. תודה."
        : "שליחת הדיווח נכשלה."
    );
  } catch (error) {
    msg("שגיאה בשליחת הדיווח.");
  }
};

