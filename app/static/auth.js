(() => {
  const $ = id => document.getElementById(id);
  const forms = $("authForms");
  const logged = $("authLoggedIn");
  const message = $("authMessage");

  function say(text) {
    message.textContent = text;
  }

  function showUser(user) {
    document.body.classList.remove("auth-locked");
    forms.hidden = true;
    logged.hidden = false;
    $("authWelcome").textContent =
      `שלום ${user.username} · ${user.role === "owner" ? "בעלים" : user.role === "admin" ? "מנהל" : "משתמש"}`;
    const canManage = ["owner", "admin"].includes(user.role);
    const adminCard = $("adminSettingsCard");
    const adminLink = $("adminLink");
    if (adminCard) adminCard.hidden = !canManage;
    if (adminLink) adminLink.hidden = !canManage;
  }

  function showLogin() {
    forms.hidden = false;
    logged.hidden = true;
    const adminCard = $("adminSettingsCard");
    if (adminCard) adminCard.hidden = true;
    $("loginForm").hidden = false;
    $("registerForm").hidden = true;
    document.body.classList.add("auth-locked");
  }

  $("showRegister").onclick = () => {
    $("loginForm").hidden = true;
    $("registerForm").hidden = false;
    say("");
  };

  $("showLogin").onclick = () => {
    $("registerForm").hidden = true;
    $("loginForm").hidden = false;
    say("");
  };

  $("loginForm").onsubmit = async event => {
    event.preventDefault();
    say("מתחברים...");
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({
          username: $("loginName").value.trim(),
          password: $("loginPassword").value
        })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || "ההתחברות נכשלה");
      $("loginPassword").value = "";
      showUser(data.user);
    } catch (error) {
      say(error.message || "שגיאת התחברות");
    }
  };

  $("registerForm").onsubmit = async event => {
    event.preventDefault();

    const username = $("registerName").value.trim();
    const email = $("registerEmail").value.trim();
    const password = $("registerPassword").value;

    if (!/^[a-zA-Z0-9_.-]{4,24}$/.test(username)) {
      say("שם המשתמש חייב להכיל 4–24 תווים באנגלית, מספרים או _. - בלבד, ללא רווחים.");
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      say("נא להזין כתובת אימייל תקינה.");
      return;
    }
    if (password.length < 10) {
      say("הסיסמה חייבת להכיל לפחות 10 תווים.");
      return;
    }

    say("יוצרים חשבון...");
    try {
      const response = await fetch("/api/auth/register", {
        method: "POST",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({
          username: $("registerName").value.trim(),
          email: $("registerEmail").value.trim(),
          password: $("registerPassword").value
        })
      });
      const data = await response.json();
      if (!response.ok) {
        const detail = data.detail;
        if (Array.isArray(detail)) {
          throw new Error("פרטי ההרשמה אינם תקינים. בדקו את שם המשתמש, האימייל והסיסמה.");
        }
        throw new Error(typeof detail === "string" ? detail : "ההרשמה נכשלה. בדקו את הפרטים ונסו שוב.");
      }
      $("loginName").value = $("registerName").value.trim();
      $("registerPassword").value = "";
      $("registerForm").hidden = true;
      $("loginForm").hidden = false;
      say("החשבון נוצר! עכשיו אפשר להתחבר.");
    } catch (error) {
      say(error.message || "שגיאת הרשמה");
    }
  };

  async function switchAccount() {
    try {
      await fetch("/api/auth/logout", {method: "POST"});
    } catch (error) {
      console.error("Logout error:", error);
    }
    $("loginPassword").value = "";
    $("registerPassword").value = "";
    $("authPanel").hidden = false;
    showLogin();
    say("התנתקת בהצלחה. אפשר להתחבר לחשבון אחר.");
    $("loginName").focus();
  }

  $("logoutButton").onclick = switchAccount;
  $("switchAccountButton")?.addEventListener("click", switchAccount);

  $("anonymousButton").onclick = () => {
    forms.hidden = true;
    logged.hidden = true;
    document.body.classList.remove("auth-locked");
    $("authPanel").hidden = true;
  };

  fetch("/api/auth/me")
    .then(async response => {
      if (!response.ok) throw new Error("לא מחובר");
      return response.json();
    })
    .then(data => showUser(data.user))
    .catch(showLogin);
})();
