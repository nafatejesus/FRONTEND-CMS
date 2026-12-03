/* analytics.js — seguimiento de visitas para el blog y la landing.
 *
 * Se incluye con una etiqueta <script> y envía eventos al CMS:
 *
 *   <script src="http://localhost:8000/track/analytics.js" data-site="blog"></script>
 *
 * Opciones (atributos de la etiqueta):
 *   data-site="blog|landing"   sitio que se está midiendo (por defecto blog)
 *   data-api="http://..."      URL del CMS si no es el mismo origen del script
 *
 * API pública para los sitios:
 *   CMSMetrics.contentView({ id, title, category })   abrir un artículo/elemento
 *   CMSMetrics.contentLeave()                          cerrar el artículo
 *   CMSMetrics.event(type, data)                       evento suelto
 *
 * Nunca guarda IPs ni el user-agent. El visitante y la sesión usan identificadores
 * aleatorios del navegador (localStorage / sessionStorage).
 */
(function () {
  "use strict";

  if (window.CMSMetrics) return;

  var script = document.currentScript;
  var API = (script && script.getAttribute("data-api")) || (script && script.src ? new URL(script.src).origin : window.location.origin);
  API = API.replace(/\/+$/, "");
  var SITE = (script && script.getAttribute("data-site")) ||
    ((document.querySelector('meta[name="cms-site"]') || {}).content) || "blog";

  var HEARTBEAT_MS = 15000;
  var SESSION_GAP_MS = 30 * 60 * 1000;
  var MAX_QUEUE = 250;
  var VISITOR_KEY = "cms_metrics_visitor";
  var SESSION_KEY = "cms_metrics_session";
  var QUEUE_KEY = "cms_metrics_queue_" + SITE;

  var queue = [];
  var sending = false;
  var flushTimer = null;
  var lastBeat = 0;
  var paused = false;
  var current = null;          // contenido abierto (artículo o tarjeta)
  var firstReferrer = null;

  // ---------------------------------------------------------------- utilidades
  function uid() {
    try {
      if (window.crypto && typeof window.crypto.randomUUID === "function") return window.crypto.randomUUID();
      if (window.crypto && typeof window.crypto.getRandomValues === "function") {
        var bytes = window.crypto.getRandomValues(new Uint8Array(16));
        var hex = "";
        for (var i = 0; i < bytes.length; i++) hex += ("0" + bytes[i].toString(16)).slice(-2);
        return hex;
      }
    } catch (_) { /* sin crypto: se usa Math.random */ }
    return "id-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
  }

  function localDay(date) {
    var d = date || new Date();
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }

  function readText(storage, key) {
    try { return storage.getItem(key); } catch (_) { return null; }
  }

  function writeText(storage, key, value) {
    try { storage.setItem(key, value); } catch (_) { /* modo privado o file:// restringido */ }
  }

  // ---------------------------------------------------------------- identidad
  function visitorId() {
    var id = readText(window.localStorage, VISITOR_KEY);
    if (!id) {
      id = uid();
      writeText(window.localStorage, VISITOR_KEY, id);
    }
    return id;
  }

  var session = null;

  function sessionId() {
    var now = Date.now();
    if (!session) {
      try { session = JSON.parse(readText(window.sessionStorage, SESSION_KEY) || "null"); } catch (_) { session = null; }
    }
    if (!session || !session.id || now - (session.last || 0) > SESSION_GAP_MS) {
      session = { id: uid(), last: now };
    } else {
      session.last = now;
    }
    writeText(window.sessionStorage, SESSION_KEY, JSON.stringify(session));
    return session.id;
  }

  // ---------------------------------------------------------------- cola
  function saveQueue() {
    try { writeText(window.localStorage, QUEUE_KEY, JSON.stringify(queue.slice(-MAX_QUEUE))); } catch (_) { /* sin espacio */ }
  }

  function loadQueue() {
    try {
      var saved = JSON.parse(readText(window.localStorage, QUEUE_KEY) || "[]");
      if (Array.isArray(saved)) queue = saved.concat(queue).slice(-MAX_QUEUE);
    } catch (_) { /* cola corrupta: se ignora */ }
  }

  function payloadEvent(ev) {
    return {
      id: ev.id,
      type: ev.type,
      path: ev.path,
      content_id: ev.content_id,
      content_title: ev.content_title,
      category: ev.category,
      label: ev.label,
      referrer: ev.referrer,
      duration_sec: ev.duration_sec,
      scroll_pct: ev.scroll_pct,
      session_id: ev.session_id,
      day: ev.day
    };
  }

  function flush(immediate) {
    if (!queue.length) return;
    if (sending) { scheduleFlush(1500); return; }
    sending = true;
    var batch = queue.slice(0, 40);
    var body = JSON.stringify({
      site: SITE,
      visitor_id: visitorId(),
      session_id: batch[0].session_id || sessionId(),
      events: batch.map(payloadEvent)
    });
    var done = function (ok) {
      sending = false;
      if (ok) {
        queue.splice(0, batch.length);
        saveQueue();
        if (queue.length) scheduleFlush(1200);
      } else {
        scheduleFlush(immediate ? 4000 : 10000);
      }
    };
    try {
      fetch(API + "/api/v1/analytics/collect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: body,
        keepalive: true,
        mode: "cors"
      }).then(function (res) { done(res.ok); }).catch(function () { done(false); });
    } catch (_) {
      done(false);
    }
  }

  function scheduleFlush(ms) {
    if (flushTimer) return;
    flushTimer = window.setTimeout(function () { flushTimer = null; flush(); }, ms || 2000);
  }

  function push(type, data) {
    try {
      var ev = {
        id: uid(),
        type: type,
        path: window.location.pathname || "/",
        session_id: sessionId(),
        day: localDay(),
        duration_sec: 0,
        scroll_pct: 0
      };
      if (data) {
        for (var k in data) {
          if (Object.prototype.hasOwnProperty.call(data, k) && data[k] !== undefined) ev[k] = data[k];
        }
      }
      queue.push(ev);
      if (queue.length > MAX_QUEUE) queue = queue.slice(-MAX_QUEUE);
      saveQueue();
      if (type === "pageview") flush();
      else scheduleFlush(type === "heartbeat" ? 1200 : 2500);
    } catch (_) { /* medir nunca debe romper la página */ }
  }

  // ---------------------------------------------------------------- métricas de página
  function scrollPct() {
    try {
      var doc = document.documentElement;
      var total = Math.max(doc.scrollHeight, document.body ? document.body.scrollHeight : 0);
      if (!total) return 0;
      var seen = window.scrollY + window.innerHeight;
      return Math.max(0, Math.min(100, Math.round((seen / total) * 100)));
    } catch (_) { return 0; }
  }

  function beat(force) {
    var now = Date.now();
    if (!lastBeat) { lastBeat = now; return; }
    var seconds = (now - lastBeat) / 1000;
    if (seconds <= 0.2) return;
    lastBeat = now;
    if (!force && (paused || document.visibilityState === "hidden")) return;
    if (seconds > 120) seconds = 120;
    var data = { duration_sec: Math.round(seconds * 10) / 10, scroll_pct: scrollPct() };
    if (current) {
      data.content_id = current.id;
      data.content_title = current.title;
      data.category = current.category;
    }
    push("heartbeat", data);
  }

  function pageview() {
    firstReferrer = document.referrer || "";
    push("pageview", { referrer: firstReferrer, content_title: document.title || null });
    lastBeat = Date.now();
  }

  function contentView(data) {
    if (!data || !data.id) return;
    beat(true);
    current = { id: String(data.id), title: data.title ? String(data.title) : null, category: data.category ? String(data.category) : null };
    push("content_view", { content_id: current.id, content_title: current.title, category: current.category });
    lastBeat = Date.now();
  }

  function contentLeave() {
    beat(true);
    current = null;
    lastBeat = Date.now();
  }

  // ---------------------------------------------------------------- visibilidad
  function visibleEnough(rect, threshold) {
    const vh = window.innerHeight || document.documentElement.clientHeight || 0;
    const visible = Math.min(rect.bottom, vh) - Math.max(rect.top, 0);
    return visible > Math.min(vh * threshold, Math.max(rect.height * 0.6, 1));
  }

  // Un solo barrido para las tres marcas: impresiones, tarjetas y secciones.
  // Se hace al cargar, al hacer scroll/resize y cuando el sitio pinta contenido nuevo.
  var visibilityVisible = false;
  var checkTimer = null;
  var seenSections = {};

  function runChecks() {
    const groups = [
      { attr: "data-metric-impression", type: "impression", threshold: 0.5, prefix: "i:", category: null },
      { attr: "data-metric-card", type: "content_view", threshold: 0.5, prefix: "c:", category: null },
      { attr: "data-metric-section", type: "content_view", threshold: 0.35, prefix: "s:", category: "Sección" },
    ];
    for (let g = 0; g < groups.length; g++) {
      const group = groups[g];
      const nodes = document.querySelectorAll("[" + group.attr + "]");
      for (let i = 0; i < nodes.length; i++) {
        const el = nodes[i];
        const id = el.getAttribute("data-metric-id");
        const key = group.prefix + id;
        if (!id || seenSections[key]) continue;
        if (!visibleEnough(el.getBoundingClientRect(), group.threshold)) continue;
        seenSections[key] = true;
        push(group.type, {
          content_id: id,
          content_title: el.getAttribute("data-metric-title") || null,
          category: el.getAttribute("data-metric-category") || group.category
        });
      }
    }
  }

  function scheduleChecks() {
    if (checkTimer) return;
    checkTimer = window.setTimeout(function () { checkTimer = null; runChecks(); }, 300);
  }

  function observeVisibility() {
    if (!visibilityVisible) {
      visibilityVisible = true;
      window.addEventListener("scroll", scheduleChecks, { passive: true });
      window.addEventListener("resize", scheduleChecks);
    }
    runChecks();
  }

  function watchDynamicCards() {
    if (!("MutationObserver" in window)) return;
    var timer = null;
    var mo = new MutationObserver(function () {
      if (timer) clearTimeout(timer);
      timer = window.setTimeout(observeVisibility, 250);
    });
    mo.observe(document.body, { childList: true, subtree: true });
  }

  // ---------------------------------------------------------------- clics
  function clickLabel(a) {
    var text = (a.getAttribute("aria-label") || a.textContent || "").replace(/\s+/g, " ").trim();
    if (text) return text.slice(0, 120);
    var href = a.getAttribute("href") || "";
    return href.slice(0, 120);
  }

  function trackClicks() {
    document.addEventListener("click", function (event) {
      try {
        var a = event.target && event.target.closest ? event.target.closest("a[href]") : null;
        if (!a) return;
        var href = a.getAttribute("href") || "";
        if (!href || href === "#") return;
        var data = { label: clickLabel(a) };
        var id = a.getAttribute("data-metric-id");
        if (id) data.content_id = id;
        data.category = a.getAttribute("data-metric-category") || "Enlace";
        push("click", data);
      } catch (_) { /* se ignora */ }
    }, true);
  }

  // ---------------------------------------------------------------- ciclo de vida
  function listen() {
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "hidden") {
        beat(true);
        flush();
        paused = true;
      } else {
        paused = false;
        lastBeat = Date.now();
      }
    });
    window.addEventListener("pagehide", function () { beat(true); flush(); });
    window.addEventListener("beforeunload", function () { beat(true); flush(); });
    window.setInterval(function () {
      if (document.visibilityState === "visible") beat(false);
    }, HEARTBEAT_MS);
  }

  function start() {
    listen();
    trackClicks();
    pageview();
    observeVisibility();
    watchDynamicCards();
    loadQueue();
    scheduleFlush(1500);
  }

  // ---------------------------------------------------------------- API pública
  window.CMSMetrics = {
    site: SITE,
    event: function (type, data) { push(type, data); },
    contentView: contentView,
    contentLeave: contentLeave,
    refresh: observeVisibility,
    flush: flush
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();
