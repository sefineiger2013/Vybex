(() => {
  const $ = id => document.getElementById(id);
  const esc = value => String(value ?? "").replace(/[&<>"']/g, c =>
    ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])
  );

  async function api(path, options = {}) {
    const headers = new Headers(options.headers || {});
    if (options.body) headers.set("Content-Type", "application/json");
    const response = await fetch(path, {...options, headers, credentials:"same-origin"});
    if (!response.ok) {
      let message = await response.text();
      try { message = JSON.parse(message).detail || message; } catch {}
      throw new Error(String(message).slice(0, 300));
    }
    return response.json();
  }

  function showError(error) {
    $("adminError").textContent = error.message || String(error);
  }

  async function loadIdentity() {
    const user = await api("/api/auth/me");
    const role = user.role || user.user?.role;
    const username = user.username || user.user?.username || "";
    $("adminWelcome").textContent =
      `מחובר בתור ${username} · ${role === "owner" ? "בעלים" : "מנהל"}`;
    if (role !== "owner") $("adminsSection").hidden = true;
    return role;
  }

  async function loadUsers() {
    const [users, identity] = await Promise.all([
      api("/api/admin/users"),
      api("/api/auth/me")
    ]);
    const owner = identity.role === "owner" || identity.user?.role === "owner";
    $("usersList").innerHTML = users.map(user => `
      <div class="admin-item">
        <b>${esc(user.username)}</b>
        <small>תפקיד: ${esc(user.role)} · מזהה: ${esc(user.id)} · ${user.active ? "פעיל" : "לא פעיל"}</small>
        ${owner && user.role !== "owner" ? `
          <button data-role-id="${esc(user.id)}" data-role="${user.role === "admin" ? "user" : "admin"}">
            ${user.role === "admin" ? "הסר הרשאת מנהל" : "מנה את המשתמש למנהל"}
          </button>` : ""}
      </div>`).join("") || '<p class="admin-muted">לא נמצאו משתמשים.</p>';

    $("adminsList").innerHTML = owner
      ? users.filter(u => u.role === "admin").map(u =>
          `<div class="admin-item"><b>${esc(u.username)}</b><small>מנהל מערכת</small></div>`
        ).join("") || '<p class="admin-muted">אין מנהלים נוספים.</p>'
      : "";

    $("usersList").querySelectorAll("[data-role-id]").forEach(button => {
      button.onclick = async () => {
        const action = button.dataset.role === "admin" ? "למנות למנהל" : "להסיר הרשאת מנהל";
        if (!confirm(`לאשר ${action} עבור המשתמש?`)) return;
        try {
          await api(`/api/admin/users/${encodeURIComponent(button.dataset.roleId)}/role`, {
            method:"PATCH",
            body:JSON.stringify({role:button.dataset.role})
          });
          await Promise.all([loadUsers(), loadAudit()]);
        } catch (error) { showError(error); }
      };
    });
  }

  async function loadReports() {
    const data = await api("/api/admin/reports");
    $("reports").innerHTML = data.map(item => `
      <div class="admin-item">
        <b>דיווח #${item.id}</b>
        <small>מדווח: ${esc(item.reporter_id)} · משתמש מדווח: ${esc(item.reported_id)}</small>
        <small>סיבה: ${esc(item.reason)} · סטטוס: ${esc(item.status)}</small>
        <small>${esc(item.details)}</small>
        <button data-report="${item.id}" data-status="reviewed">סמן כטופל</button>
        <button data-report="${item.id}" data-status="dismissed">דחה דיווח</button>
        <button data-report="${item.id}" data-status="open">פתח מחדש</button>
      </div>`).join("") || '<p class="admin-muted">אין דיווחים.</p>';

    $("reports").querySelectorAll("[data-report]").forEach(button => {
      button.onclick = async () => {
        try {
          await api(`/api/admin/reports/${button.dataset.report}`, {
            method:"PATCH",
            body:JSON.stringify({status:button.dataset.status})
          });
          await Promise.all([loadReports(), loadAudit()]);
        } catch (error) { showError(error); }
      };
    });
  }

  async function loadBans() {
    const data = await api("/api/admin/bans");
    $("bans").innerHTML = data.filter(item => item.active).map(item => `
      <div class="admin-item">
        <b>${esc(item.client_id)}</b>
        <small>${esc(item.reason)}</small>
        <button class="admin-danger" data-unban="${esc(item.client_id)}">הסר חסימה</button>
      </div>`).join("") || '<p class="admin-muted">אין חסימות פעילות.</p>';

    $("bans").querySelectorAll("[data-unban]").forEach(button => {
      button.onclick = async () => {
        if (!confirm("להסיר את החסימה?")) return;
        try {
          await api(`/api/admin/bans/${encodeURIComponent(button.dataset.unban)}`, {method:"DELETE"});
          await Promise.all([loadBans(), loadAudit()]);
        } catch (error) { showError(error); }
      };
    });
  }

  async function loadAudit() {
    const data = await api("/api/admin/audit");
    $("auditList").innerHTML = data.map(item => `
      <div class="admin-item">
        <b>${esc(item.action)}</b>
        <small>מבצע: ${esc(item.actor)} · יעד: ${esc(item.target)}</small>
        <small>${esc(item.details)} · ${new Date(item.created_at * 1000).toLocaleString("he-IL")}</small>
      </div>`).join("") || '<p class="admin-muted">אין פעולות מתועדות.</p>';
  }

  $("banForm").onsubmit = async event => {
    event.preventDefault();
    const client_id = $("clientId").value.trim();
    const reason = $("reason").value.trim();
    const hours = $("hours").value;
    try {
      await api("/api/admin/bans", {
        method:"POST",
        body:JSON.stringify({
          client_id, reason,
          duration_hours:hours ? Number(hours) : null
        })
      });
      $("notice").textContent = "החסימה נשמרה.";
      event.target.reset();
      await Promise.all([loadBans(), loadAudit()]);
    } catch (error) { $("notice").textContent = error.message; }
  };

  $("refreshUsers").onclick = () => loadUsers().catch(showError);
  $("refreshReports").onclick = () => loadReports().catch(showError);
  $("refreshBans").onclick = () => loadBans().catch(showError);
  $("refreshAudit").onclick = () => loadAudit().catch(showError);

  (async () => {
    try {
      const role = await loadIdentity();
      await Promise.all([loadUsers(), loadReports(), loadBans(), loadAudit()]);
    } catch (error) {
      showError(error);
    }
  })();
})();
