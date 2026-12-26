/* SIGAT panel Win7 — JS simple (sin React). Compatible Chrome 109. */
(function () {
  var TOKEN_KEY = "sigat_legacy_token";
  var pollTimer = null;
  var POLL_MS = 50000;
  var lastDayFetchAt = 0;
  var lastIdlePeers = [];
  var lastHandoffLabel = "Pasar a operador";
  var lastDayTickets = [];
  var operatorDayQueueOn = true;
  var catalogAreas = [];
  var catalogProcs = [];
  var issueAreaId = "";
  var issueProcId = "";
  var issueKey = "";
  var lastIssued = null;
  var issueBusy = false;

  function $(id) {
    return document.getElementById(id);
  }

  function getToken() {
    try {
      return localStorage.getItem(TOKEN_KEY) || "";
    } catch (e) {
      return "";
    }
  }

  function setToken(token) {
    try {
      if (token) localStorage.setItem(TOKEN_KEY, token);
      else localStorage.removeItem(TOKEN_KEY);
    } catch (e) {}
  }

  function show(el, yes) {
    if (!el) return;
    if (yes) {
      el.removeAttribute("hidden");
      el.style.display = "";
    } else {
      el.setAttribute("hidden", "hidden");
      el.style.display = "none";
    }
  }

  function showBootError(msg) {
    var el = $("boot-error");
    if (!el) return;
    el.style.display = "block";
    el.textContent = msg || "Error al cargar el panel Win7";
  }

  function setMsg(text, isError) {
    var el = $("desk-msg");
    if (!text) {
      show(el, false);
      return;
    }
    el.textContent = text;
    el.style.background = isError ? "#fde8e6" : "#e8f2ed";
    el.style.borderColor = isError ? "#e2a39c" : "#b8cfc4";
    show(el, true);
  }

  function api(path, options) {
    options = options || {};
    var headers = options.headers || {};
    headers["Content-Type"] = "application/json";
    var token = getToken();
    if (token) headers["Authorization"] = "Bearer " + token;
    return fetch(path, {
      method: options.method || "GET",
      headers: headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
    }).then(function (res) {
      return res.json().then(function (data) {
        if (!res.ok) {
          var err = new Error((data && data.error) || "Error " + res.status);
          err.status = res.status;
          throw err;
        }
        return data;
      });
    });
  }

  function deskRoleText(sp) {
    if (!sp) return "Sin puesto asignado";
    var kind = sp.kind || "standard";
    var name = (sp.name || "").toLowerCase();
    if (kind === "ruat") {
      return name.indexOf("jefe") >= 0
        ? "Jefe de Recaudaciones — puede derivar a ventanilla o caja"
        : "Operador RUAT — puede derivar a ventanilla o caja";
    }
    if (kind === "counter") return "Ventanilla — puede derivar a caja o devolver al origen";
    if (kind === "cashier") return "Caja — puede devolver al origen (RUAT o Jefe)";
    return "Puesto general";
  }

  /** Misma lógica de StatusPill del panel moderno */
  function statusPill(s, transferTo) {
    if (s === "waiting" && transferTo === "counter") return { label: "A ventanilla", cls: "pill-warn" };
    if (s === "waiting" && transferTo === "origin") return { label: "Vuelve al origen", cls: "pill-primary" };
    if (s === "waiting" && transferTo === "ruat") return { label: "A RUAT / Jefe", cls: "pill-primary" };
    if (s === "waiting" && transferTo === "cashier") return { label: "A caja", cls: "pill-warn" };
    if (s === "waiting") return { label: "En espera", cls: "pill-muted" };
    if (s === "calling") return { label: "Llamando", cls: "pill-warn" };
    if (s === "in_service") return { label: "En atención", cls: "pill-primary" };
    if (s === "finished") return { label: "Finalizado", cls: "pill-ok" };
    if (s === "absent") return { label: "Ausente", cls: "pill-danger" };
    if (s === "cancelled") return { label: "Cancelado", cls: "pill-danger" };
    return { label: s || "—", cls: "pill-muted" };
  }

  function renderTags(mine) {
    var box = $("active-tags");
    box.innerHTML = "";
    if (!mine) return;
    if (mine.area) {
      var a = document.createElement("span");
      a.className = "tag";
      a.textContent = mine.area;
      box.appendChild(a);
    }
    if (mine.procedure) {
      var p = document.createElement("span");
      p.className = "tag";
      p.textContent = mine.procedure;
      box.appendChild(p);
    }
    if (mine.ci) {
      var c = document.createElement("span");
      c.className = "tag tag-ci";
      c.textContent = "CI: " + mine.ci;
      box.appendChild(c);
    }
  }

  function renderNav(state) {
    var user = state.user || {};
    var roles = user.roles || [];
    var isAdmin = roles.indexOf("admin") >= 0;
    var isHost = roles.indexOf("host") >= 0;
    var isOperator = roles.indexOf("operator") >= 0 || roles.length === 0 || isAdmin;

    $("user-email").textContent = user.email || "";
    $("app-version").textContent = state.version || "";

    var items = [];
    if (isOperator) {
      items.push({ href: "/legacy/index.html", label: "Mi puesto", active: true });
    }
    if (isHost || isAdmin || isOperator) {
      items.push({ href: "#sacar-turno", label: "Sacar turnos", active: false, issue: true });
    }
    if (isAdmin) {
      items.push({ href: "/admin", label: "Dashboard", active: false });
      items.push({ href: "/admin/users", label: "Usuarios", active: false });
      items.push({ href: "/admin/service-points", label: "Puestos", active: false });
      items.push({ href: "/admin/procedures", label: "Áreas y trámites", active: false });
      items.push({ href: "/admin/settings", label: "Configuración", active: false });
    }

    var nav = $("sidebar-nav");
    nav.innerHTML = "";
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      var a = document.createElement("a");
      a.className = "nav-link" + (item.active ? " active" : "");
      a.href = item.href;
      a.textContent = item.label;
      if (item.issue) {
        a.onclick = function (ev) {
          if (ev && ev.preventDefault) ev.preventDefault();
          setMenuOpen(false);
          openIssue();
          return false;
        };
      }
      nav.appendChild(a);
    }
  }

  function setMenuOpen(open) {
    var desk = $("view-desk");
    if (!desk) return;
    if (open) desk.className = "page page-desk menu-open";
    else desk.className = "page page-desk";
    // El backdrop se muestra vía CSS (.menu-open .menu-backdrop)
    var bd = $("menu-backdrop");
    if (bd) {
      if (open) bd.removeAttribute("hidden");
      else bd.setAttribute("hidden", "hidden");
    }
  }

  function renderState(state) {
    renderNav(state);
    var sp = state.servicePoint;
    $("desk-title").textContent = sp ? sp.name : "Sin puesto asignado";
    $("desk-role").textContent = deskRoleText(sp);
    show($("desk-inactive"), !!(sp && sp.active === false));
    $("queue-count").textContent = String(state.queueCount || 0);

    var actions = state.actions || {};
    show($("transfer-counter-btn"), !!actions.canTransferToCounter);
    show($("transfer-cashier-btn"), !!actions.canTransferToCashier);
    show($("transfer-origin-btn"), !!actions.canReturnToOrigin);
    if (actions.returnLabel) {
      $("transfer-origin-btn").textContent = actions.returnLabel;
    }
    lastHandoffLabel = actions.handoffLabel || "Pasar a operador";
    lastIdlePeers = state.idlePeers || [];
    var handoffBtn = $("handoff-btn");
    if (handoffBtn) handoffBtn.textContent = lastHandoffLabel;
    show(handoffBtn, !!actions.canHandoff);

    var mine = state.myCalling;
    if (mine) {
      $("my-code").textContent = mine.displayCode || mine.code || "—";
      $("my-code").className = mine.preferential ? "stat-value stat-ticket prio" : "stat-value stat-ticket";
      $("my-status").textContent = mine.status === "calling" ? "Llamando" : "Atención";
      $("active-code").textContent = mine.displayCode || mine.code || "—";
      renderTags(mine);
      show($("panel-idle"), false);
      show($("panel-active"), true);
      $("call-btn").disabled = true;
    } else {
      $("my-code").textContent = "—";
      $("my-code").className = "stat-value stat-ticket";
      $("my-status").textContent = "Libre";
      $("active-tags").innerHTML = "";
      show($("panel-idle"), true);
      show($("panel-active"), false);
      $("call-btn").disabled = !(sp && sp.active);
      show($("transfer-counter-btn"), false);
      show($("transfer-cashier-btn"), false);
      show($("transfer-origin-btn"), false);
      show($("handoff-btn"), false);
      show($("handoff-overlay"), false);
    }

    var wasDayQueueOn = operatorDayQueueOn;
    if (typeof state.dayQueueEnabled === "boolean") {
      operatorDayQueueOn = state.dayQueueEnabled;
    }
    show($("day-section"), operatorDayQueueOn);
    if (!operatorDayQueueOn) {
      lastDayTickets = [];
      lastDayFetchAt = 0;
    } else if (state.dayTickets || state.recent) {
      lastDayTickets = state.dayTickets || state.recent || [];
      lastDayFetchAt = Date.now();
      renderDayTable();
    } else if (!wasDayQueueOn && deskIsOpen()) {
      refresh(true);
    }
  }

  function compactCode(s) {
    return String(s || "").toLowerCase().replace(/[\s-]/g, "");
  }

  function ticketCodeMatches(code, query) {
    var q = compactCode(query);
    if (!q) return true;
    var raw = compactCode(code);
    if (raw.indexOf(q) !== -1) return true;
    var codeLetters = raw.replace(/\d+$/, "");
    var codeNumMatch = raw.match(/\d+$/);
    var codeNum = codeNumMatch ? String(parseInt(codeNumMatch[0], 10)) : "0";
    var qLetters = q.replace(/\d+$/, "");
    var qNumMatch = q.match(/\d+$/);
    var qNum = qNumMatch ? String(parseInt(qNumMatch[0], 10)) : "";
    if (!qNum) return codeLetters.indexOf(qLetters) !== -1;
    if (codeNum !== qNum && codeNum.indexOf(qNum) === -1) return false;
    return !qLetters || codeLetters.indexOf(qLetters) !== -1;
  }

  function renderDayTable() {
    var tbody = $("day-tbody");
    var emptyEl = $("day-empty");
    var wrap = $("day-table-wrap");
    var countEl = $("day-count");
    var searchEl = $("day-search");
    if (!tbody) return;
    tbody.innerHTML = "";
    var query = searchEl ? searchEl.value : "";
    var all = lastDayTickets || [];
    var dayTickets = [];
    var i;
    for (i = 0; i < all.length; i++) {
      if (ticketCodeMatches(all[i].code, query)) dayTickets.push(all[i]);
    }
    if (countEl) {
      countEl.textContent = compactCode(query)
        ? (dayTickets.length + " de " + all.length + " turnos")
        : (all.length + " turno" + (all.length === 1 ? "" : "s") + " de hoy");
    }
    if (!dayTickets.length) {
      show(emptyEl, true);
      emptyEl.textContent = all.length === 0
        ? "Sin turnos hoy"
        : ("No hay un turno que coincida con “" + (query || "").trim() + "”");
      show(wrap, false);
      return;
    }
    show(emptyEl, false);
    show(wrap, true);
    for (i = 0; i < dayTickets.length; i++) {
      var t = dayTickets[i];
      var pill = statusPill(t.status, t.transfer_to);
      var tr = document.createElement("tr");
      if (t.preferential) tr.className = "prio";
      tr.innerHTML =
        "<td class=\"col-code\">" + escapeHtml(t.code || "—") + "</td>" +
        "<td>" + escapeHtml(t.procedure || "—") + "</td>" +
        "<td><span class=\"pill " + pill.cls + "\">" + escapeHtml(pill.label) + "</span></td>" +
        "<td class=\"col-muted\">" + escapeHtml(t.service_point || "—") + "</td>";
      tbody.appendChild(tr);
    }
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function deskIsOpen() {
    var desk = $("view-desk");
    return !!(desk && !desk.hasAttribute("hidden") && desk.style.display !== "none");
  }

  function pageIsVisible() {
    return typeof document.hidden === "undefined" || !document.hidden;
  }

  function stopPoll() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function startPoll() {
    stopPoll();
    if (!getToken() || !deskIsOpen() || !pageIsVisible()) return;
    pollTimer = setInterval(function () {
      if (!pageIsVisible()) return;
      refresh(false);
    }, POLL_MS);
  }

  function statePath(withDay) {
    return withDay ? "/api/legacy/state?day=1" : "/api/legacy/state";
  }

  function loadState(withDay) {
    return api(statePath(!!withDay));
  }

  function showLogin() {
    show($("view-login"), true);
    show($("view-desk"), false);
    setMenuOpen(false);
    stopPoll();
  }

  function showDesk() {
    show($("view-login"), false);
    show($("view-desk"), true);
    setMenuOpen(false);
    refresh(operatorDayQueueOn);
    startPoll();
  }

  function refresh(withDay) {
    if (!getToken()) return;
    loadState(withDay)
      .then(function (state) {
        renderState(state);
        if (!state.servicePoint) {
          setMsg("Tu usuario no tiene un puesto asignado. Pedile al admin que te asigne uno.", true);
        }
      })
      .catch(function (err) {
        if (err.status === 401) {
          setToken("");
          showLogin();
          $("login-error").textContent = "Sesión vencida. Ingresá de nuevo.";
          show($("login-error"), true);
          return;
        }
        setMsg(err.message || "No se pudo actualizar", true);
      });
  }

  function refreshDayIfNeeded() {
    if (!getToken() || !deskIsOpen() || !operatorDayQueueOn) return;
    if (Date.now() - lastDayFetchAt < 15000) {
      renderDayTable();
      return;
    }
    refresh(true);
  }

  if (typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", function () {
      if (!getToken() || !deskIsOpen()) return;
      if (!pageIsVisible()) {
        stopPoll();
        return;
      }
      refresh(operatorDayQueueOn);
      startPoll();
    });
  }

  function currentTicketId() {
    return $("panel-active").getAttribute("data-ticket-id") || "";
  }

  var _origRender = renderState;
  renderState = function (state) {
    _origRender(state);
    if (state.myCalling) {
      $("panel-active").setAttribute("data-ticket-id", state.myCalling.id);
    } else {
      $("panel-active").removeAttribute("data-ticket-id");
    }
  };

  function bindClick(id, fn) {
    var el = $(id);
    if (el) el.onclick = fn;
  }

  function doLogout() {
    setToken("");
    setMenuOpen(false);
    showLogin();
  }

  bindClick("logout-btn", doLogout);
  bindClick("logout-btn-top", doLogout);
  bindClick("menu-open", function () { setMenuOpen(true); });
  bindClick("menu-close", function () { setMenuOpen(false); });
  bindClick("menu-backdrop", function () { setMenuOpen(false); });
  bindClick("refresh-btn", function () { refresh(operatorDayQueueOn); });
  var daySearch = $("day-search");
  if (daySearch) {
    daySearch.oninput = function () { refreshDayIfNeeded(); };
    daySearch.onfocus = function () { refreshDayIfNeeded(); };
  }

  $("login-form").onsubmit = function (e) {
    e.preventDefault();
    var btn = $("login-btn");
    var err = $("login-error");
    show(err, false);
    btn.disabled = true;
    btn.textContent = "Ingresando...";
    api("/api/legacy/login", {
      method: "POST",
      body: {
        email: $("email").value,
        password: $("password").value,
      },
    })
      .then(function (data) {
        setToken(data.access_token);
        showDesk();
      })
      .catch(function (ex) {
        err.textContent = ex.message || "No se pudo ingresar";
        show(err, true);
      })
      .then(function () {
        btn.disabled = false;
        btn.textContent = "Ingresar";
      });
  };

  bindClick("call-btn", function () {
    var btn = $("call-btn");
    btn.disabled = true;
    setMsg("Llamando...", false);
    api("/api/legacy/call-next", { method: "POST", body: {} })
      .then(function (data) {
        if (!data.ticket) {
          setMsg(data.message || "No hay turnos en espera", false);
        } else {
          setMsg("Llamando " + (data.ticket.displayCode || data.ticket.code), false);
        }
        return loadState(true);
      })
      .then(function (state) {
        renderState(state);
      })
      .catch(function (ex) {
        setMsg(ex.message || "Error al llamar", true);
        return loadState(true).then(function (state) {
          renderState(state);
        }).catch(function () {});
      });
  });

  function updateStatus(status, label) {
    var id = currentTicketId();
    if (!id) {
      setMsg("No hay turno activo", true);
      return;
    }
    setMsg(label + "...", false);
    api("/api/legacy/ticket-status", {
      method: "POST",
      body: { ticketId: id, status: status },
    })
      .then(function () {
        return loadState(true);
      })
      .then(function (state) {
        renderState(state);
        setMsg(label + " listo", false);
      })
      .catch(function (ex) {
        setMsg(ex.message || "Error", true);
      });
  }

  bindClick("recall-btn", function () {
    updateStatus("calling", "Repetir llamado");
  });
  bindClick("finish-btn", function () {
    updateStatus("finished", "Finalizar");
  });
  bindClick("absent-btn", function () {
    updateStatus("absent", "Ausente");
  });
  bindClick("cancel-btn", function () {
    if (!window.confirm("¿Cancelar este turno?")) return;
    updateStatus("cancelled", "Cancelar");
  });

  function doTransfer(action, label) {
    var id = currentTicketId();
    if (!id) {
      setMsg("No hay turno activo", true);
      return;
    }
    setMsg(label + "...", false);
    api("/api/legacy/transfer", {
      method: "POST",
      body: { ticketId: id, action: action },
    })
      .then(function () {
        return loadState(true);
      })
      .then(function (state) {
        renderState(state);
        setMsg(label + " listo", false);
      })
      .catch(function (ex) {
        setMsg(ex.message || "Error al derivar", true);
      });
  }

  bindClick("transfer-counter-btn", function () {
    doTransfer("counter", "Derivar a ventanilla");
  });
  bindClick("transfer-cashier-btn", function () {
    doTransfer("cashier", "Derivar a caja");
  });
  bindClick("transfer-origin-btn", function () {
    var label = $("transfer-origin-btn").textContent || "Devolver";
    doTransfer("origin", label);
  });

  function closeHandoff() {
    show($("handoff-overlay"), false);
  }

  function openHandoff() {
    var title = $("handoff-title");
    if (title) title.textContent = lastHandoffLabel;
    var list = $("handoff-list");
    if (!list) return;
    list.innerHTML = "";
    if (!lastIdlePeers.length) {
      var empty = document.createElement("p");
      empty.className = "handoff-empty";
      empty.textContent = "No hay operadores libres del mismo tipo.";
      list.appendChild(empty);
    } else {
      for (var i = 0; i < lastIdlePeers.length; i++) {
        (function (peer) {
          var btn = document.createElement("button");
          btn.type = "button";
          btn.className = "btn btn-block handoff-peer";
          btn.innerHTML =
            "<strong>" + escapeHtml(peer.servicePointName) + "</strong>" +
            (peer.operatorName && peer.operatorName !== peer.servicePointName
              ? "<span>" + escapeHtml(peer.operatorName) + "</span>"
              : "");
          btn.onclick = function () {
            doHandoff(peer.servicePointId, peer.servicePointName);
          };
          list.appendChild(btn);
        })(lastIdlePeers[i]);
      }
    }
    show($("handoff-overlay"), true);
  }

  function doHandoff(targetServicePointId, targetLabel) {
    var id = currentTicketId();
    if (!id) {
      setMsg("No hay turno activo", true);
      return;
    }
    closeHandoff();
    setMsg(lastHandoffLabel + "...", false);
    api("/api/legacy/handoff", {
      method: "POST",
      body: { ticketId: id, targetServicePointId: targetServicePointId },
    })
      .then(function () {
        return loadState(true);
      })
      .then(function (state) {
        renderState(state);
        setMsg("Pasado a " + targetLabel, false);
      })
      .catch(function (ex) {
        setMsg(ex.message || "Error al pasar el turno", true);
      });
  }

  bindClick("handoff-btn", function () {
    openHandoff();
  });
  bindClick("handoff-close", function () {
    closeHandoff();
  });

  function newIssueKey() {
    try {
      if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    } catch (e) {}
    var s = "";
    var i;
    for (i = 0; i < 32; i++) s += "0123456789abcdef".charAt(Math.floor(Math.random() * 16));
    return s.slice(0, 8) + "-" + s.slice(8, 12) + "-4" + s.slice(13, 16) + "-a" + s.slice(17, 20) + "-" + s.slice(20);
  }

  function setIssueMsg(text, isError) {
    var el = $("issue-msg");
    if (!el) return;
    if (!text) {
      show(el, false);
      return;
    }
    el.textContent = text;
    el.style.background = isError ? "#fde8e6" : "#e8f2ed";
    el.style.borderColor = isError ? "#e2a39c" : "#b8cfc4";
    show(el, true);
  }

  function renderIssueAreas() {
    var box = $("issue-areas");
    if (!box) return;
    box.innerHTML = "";
    for (var i = 0; i < catalogAreas.length; i++) {
      (function (area) {
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = "issue-chip" + (issueAreaId === area.id ? " on" : "");
        btn.textContent = area.name;
        btn.onclick = function () {
          issueAreaId = area.id;
          issueProcId = "";
          renderIssueAreas();
          renderIssueProcs();
        };
        box.appendChild(btn);
      })(catalogAreas[i]);
    }
  }

  function renderIssueProcs() {
    var label = $("issue-proc-label");
    var box = $("issue-procs");
    var gen = $("issue-generate-btn");
    if (!box) return;
    box.innerHTML = "";
    if (!issueAreaId) {
      show(label, false);
      show(box, false);
      if (gen) gen.disabled = true;
      return;
    }
    show(label, true);
    show(box, true);
    var any = false;
    for (var i = 0; i < catalogProcs.length; i++) {
      if (catalogProcs[i].area_id !== issueAreaId) continue;
      any = true;
      (function (proc) {
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = "issue-proc" + (issueProcId === proc.id ? " on" : "");
        btn.textContent = proc.name;
        btn.onclick = function () {
          issueProcId = proc.id;
          renderIssueProcs();
        };
        box.appendChild(btn);
      })(catalogProcs[i]);
    }
    if (!any) {
      var empty = document.createElement("p");
      empty.className = "handoff-empty";
      empty.textContent = "No hay trámites activos en esta área.";
      box.appendChild(empty);
    }
    if (gen) gen.disabled = !issueAreaId || !issueProcId || issueBusy;
  }

  function showIssueForm() {
    show($("issue-form"), true);
    show($("issue-result"), false);
    lastIssued = null;
    issueAreaId = "";
    issueProcId = "";
    issueKey = "";
    var pref = $("issue-pref");
    if (pref) pref.checked = false;
    renderIssueAreas();
    renderIssueProcs();
  }

  function showIssueResult(ticket) {
    lastIssued = ticket;
    show($("issue-form"), false);
    show($("issue-result"), true);
    $("issue-code").textContent = ticket.displayCode || ticket.code || "—";
    var bits = [];
    if (ticket.area) bits.push(ticket.area);
    if (ticket.procedure) bits.push(ticket.procedure);
    if (ticket.preferential) bits.push("Prioridad");
    $("issue-meta").textContent = bits.join(" · ");
  }

  function openIssue() {
    setIssueMsg("", false);
    showIssueForm();
    show($("issue-overlay"), true);
    api("/api/legacy/catalog")
      .then(function (data) {
        catalogAreas = data.areas || [];
        catalogProcs = data.procedures || [];
        renderIssueAreas();
        renderIssueProcs();
      })
      .catch(function (ex) {
        setIssueMsg(ex.message || "No se pudieron cargar los trámites", true);
      });
  }

  function closeIssue() {
    show($("issue-overlay"), false);
  }

  function printIssued() {
    if (!lastIssued) return;
    var code = lastIssued.displayCode || lastIssued.code || "";
    var w = window.open("", "_blank", "width=320,height=420");
    if (!w) {
      setIssueMsg("El navegador bloqueó la impresión. Permití ventanas emergentes.", true);
      return;
    }
    w.document.write(
      "<html><head><title>" + code + "</title></head><body style=\"font-family:Tahoma,Arial,sans-serif;text-align:center;padding:16px;\">" +
      "<p>SIGAT</p>" +
      "<p style=\"font-size:42px;font-weight:bold;margin:8px 0;\">" + code + "</p>" +
      "<p>" + (lastIssued.area || "") + "</p>" +
      "<p>" + (lastIssued.procedure || "") + "</p>" +
      (lastIssued.preferential ? "<p>Prioridad</p>" : "") +
      "</body></html>"
    );
    w.document.close();
    w.focus();
    w.print();
  }

  bindClick("issue-open-btn", function () { openIssue(); });
  bindClick("issue-close-btn", function () { closeIssue(); });
  bindClick("issue-again-btn", function () {
    setIssueMsg("", false);
    showIssueForm();
  });
  bindClick("issue-print-btn", function () { printIssued(); });
  bindClick("issue-generate-btn", function () {
    if (issueBusy || !issueAreaId || !issueProcId) return;
    issueBusy = true;
    var btn = $("issue-generate-btn");
    if (btn) btn.disabled = true;
    if (!issueKey) issueKey = newIssueKey();
    var pref = $("issue-pref");
    setIssueMsg("Generando...", false);
    api("/api/legacy/generate-ticket", {
      method: "POST",
      body: {
        areaId: issueAreaId,
        procedureId: issueProcId,
        preferential: !!(pref && pref.checked),
        idempotencyKey: issueKey,
      },
    })
      .then(function (data) {
        issueKey = "";
        showIssueResult(data.ticket || {});
        setIssueMsg("Turno generado", false);
        return loadState(true);
      })
      .then(function (state) {
        renderState(state);
      })
      .catch(function (ex) {
        setIssueMsg(ex.message || "No se pudo generar el turno", true);
      })
      .then(function () {
        issueBusy = false;
        renderIssueProcs();
      });
  });
  bindClick("issue-cancel-btn", function () {
    if (!lastIssued || !lastIssued.id) return;
    var code = lastIssued.displayCode || lastIssued.code || "";
    if (!window.confirm("¿Anular el turno " + code + "? Solo si todavía está en espera.")) return;
    api("/api/legacy/cancel-ticket", {
      method: "POST",
      body: { ticketId: lastIssued.id },
    })
      .then(function () {
        setIssueMsg("Turno " + code + " anulado", false);
        showIssueForm();
        return loadState(true);
      })
      .then(function (state) {
        renderState(state);
      })
      .catch(function (ex) {
        setIssueMsg(ex.message || "No se pudo anular", true);
      });
  });

  // Si es celular, mandar a la app moderna
  try {
    var ua = navigator.userAgent || "";
    if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) {
      window.location.replace("/auth");
      return;
    }

    if (getToken()) showDesk();
    else showLogin();
  } catch (bootErr) {
    showBootError(bootErr && bootErr.message ? bootErr.message : String(bootErr));
  }
})();
