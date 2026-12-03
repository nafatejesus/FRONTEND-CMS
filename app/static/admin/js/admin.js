(() => {
  "use strict";

  const API = "/api/v1";
  const DRAFT_PREFIX = "cms_draft:";
  const DRAFT_TTL = 30 * 24 * 60 * 60 * 1000;
  const THEME_KEY = "cms_theme";
  const SVG_NS = "http://www.w3.org/2000/svg";

  const TIPOS = {
    projects: { singular: "Proyecto", plural: "Proyectos", idKey: "project_id" },
    events: { singular: "Evento", plural: "Eventos", idKey: "event_id" },
    certifications: { singular: "Certificación", plural: "Certificaciones", idKey: "certification_id" },
  };

  const METRIC_KINDS = { pageviews: "int", visitors: "int", views: "int", time_sec: "time" };
  const METRIC_LABELS = { pageviews: "visitas", visitors: "visitantes", views: "vistas de contenido", time_sec: "tiempo" };

  const KPI_DEFS = [
    { key: "pageviews", label: "Visitas", kind: "int" },
    { key: "visitors", label: "Visitantes únicos", kind: "int" },
    { key: "content_views", label: "Vistas de contenido", kind: "int" },
    { key: "avg_time_sec", label: "Tiempo medio por visita", kind: "time" },
    { key: "bounce_rate", label: "Tasa de rebote", kind: "pct", lowerBetter: true },
    { key: "ctr", label: "CTR", kind: "pct" },
  ];

  const state = {
    system: null,
    sites: [],
    landingSite: { projects: "", events: "", certifications: "" },
    metrics: {
      site: "all",
      days: 28,
      metric: "pageviews",
      trafficView: "bars",
      contentQuery: "",
      contentLimit: 10,
      detail: null,
    },
    realtimeTimer: null,
  };

  // ------------------------------------------------------------ API
  class ApiError extends Error {
    constructor(status, data) {
      super(`API ${status}`);
      this.status = status;
      this.data = data;
    }
  }

  function uuid() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") return window.crypto.randomUUID();
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
    });
  }

  async function api(method, path, { body, query, idem } = {}) {
    const url = new URL(API + path, window.location.origin);
    for (const [k, v] of Object.entries(query || {})) {
      if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, v);
    }
    const headers = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (idem) headers["Idempotency-Key"] = uuid();
    let res;
    try {
      res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch (_) {
      throw new ApiError(0, null);
    }
    let data = null;
    if (res.status !== 204) {
      try { data = await res.json(); } catch (_) { data = null; }
    }
    if (!res.ok) throw new ApiError(res.status, data);
    return { status: res.status, data };
  }

  async function apiUpload(file) {
    const formData = new FormData();
    formData.append("file", file);
    let res;
    try {
      res = await fetch(new URL(API + "/images/upload", window.location.origin), { method: "POST", body: formData });
    } catch (_) {
      throw new ApiError(0, null);
    }
    let data = null;
    try { data = await res.json(); } catch (_) { data = null; }
    if (!res.ok) throw new ApiError(res.status, data);
    return data;
  }

  // ------------------------------------------------------------ errores
  function traducirMensaje(msg) {
    if (typeof msg !== "string") return "Valor no válido.";
    let m = msg.match(/^String should have at least (\d+) characters?$/i);
    if (m) return `Debe tener al menos ${m[1]} caracteres.`;
    m = msg.match(/^String should have at most (\d+) characters?$/i);
    if (m) return `Debe tener como máximo ${m[1]} caracteres.`;
    m = msg.match(/^Field required$/i);
    if (m) return "Este campo es obligatorio.";
    m = msg.match(/^Input should be a valid integer/i);
    if (m) return "Debe ser un número entero.";
    m = msg.match(/^Input should be a valid date/i);
    if (m) return "Debe ser una fecha válida.";
    m = msg.match(/^Input should be a valid boolean/i);
    if (m) return "Debe ser verdadero o falso.";
    m = msg.match(/^List should have at least (\d+) items?/i);
    if (m) return `Debe tener al menos ${m[1]} elemento${m[1] === "1" ? "" : "s"}.`;
    m = msg.match(/^List should have at most (\d+) items?/i);
    if (m) return `Debe tener como máximo ${m[1]} elementos.`;
    m = msg.match(/^Value error, (.+)$/i);
    if (m) return m[1];
    return msg;
  }

  function describeError(err) {
    if (!(err instanceof ApiError)) return { message: "Error inesperado en el panel.", fields: {} };
    if (err.status === 0) return { message: "No se pudo conectar con la API. ¿Está en ejecución?", fields: {} };
    const data = err.data || {};
    const fields = {};
    let message = "";
    if (Array.isArray(data.detail)) {
      for (const item of data.detail) {
        const loc = Array.isArray(item.loc) ? item.loc.filter((x) => x !== "body" && x !== "query") : [];
        const named = loc.filter((x) => typeof x === "string");
        const key = named.length ? named[named.length - 1] : "";
        const msg = traducirMensaje(item.msg);
        if (key) fields[key] = fields[key] ? `${fields[key]} ${msg}` : msg;
        else message = message ? `${message} ${msg}` : msg;
      }
      if (!message) message = "Revisa los campos marcados.";
    } else if (typeof data.detail === "string") {
      message = data.detail;
    } else if (err.status === 404) {
      message = "No se encontró el elemento.";
    } else if (err.status >= 500) {
      message = "Error interno de la API.";
    } else {
      message = `La API respondió con el código ${err.status}.`;
    }
    return { message, fields };
  }

  function errorBanner(err) {
    return h("div", { class: "banner error" }, describeError(err).message);
  }

  function toast(message, kind) {
    const box = document.getElementById("toasts");
    if (!box) return;
    const item = h("div", { class: `toast ${kind || "ok"}` },
      h("span", { class: "toast-text" }, message),
      h("button", { type: "button", class: "toast-close", "aria-label": "Cerrar aviso", onclick: () => item.remove() }, "×")
    );
    box.append(item);
    setTimeout(() => item.remove(), 5200);
  }

  function toastError(err) {
    toast(describeError(err).message, "error");
  }

  // ------------------------------------------------------------ DOM
  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "dataset") Object.assign(el.dataset, v);
      else if (k === "style") el.style.cssText = v;
      else if (k === "value") el.value = v;
      else if (k === "checked") el.checked = Boolean(v);
      else if (k === "selected") el.selected = Boolean(v);
      else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (v === true) el.setAttribute(k, "");
      else el.setAttribute(k, String(v));
    }
    for (const c of children.flat(Infinity)) {
      if (c === null || c === undefined || c === false) continue;
      el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
  }

  function svgEl(tag, attrs, ...children) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      el.setAttribute(k, String(v));
    }
    for (const c of children.flat(Infinity)) {
      if (c === null || c === undefined || c === false) continue;
      el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
  }

  const btn = (label, onclick, cls) => h("button", { type: "button", class: `btn ${cls || ""}`.trim(), onclick }, label);
  const badge = (status) => h("span", { class: `badge ${status === "PUBLICADO" ? "publicado" : "borrador"}` }, status === "PUBLICADO" ? "Publicado" : "Borrador");
  const go = (hash) => { window.location.hash = hash; };

  function pageHead({ back, title, subtitle, actions } = {}) {
    const left = h("div", null);
    if (back) left.append(h("a", { class: "back", href: back.href }, back.label));
    left.append(h("h1", null, title));
    if (subtitle) left.append(h("p", { class: "muted small" }, subtitle));
    return h("div", { class: "page-head" }, left, actions && actions.length ? h("div", { class: "actions" }, ...actions) : null);
  }

  function field(labelText, control, { required = false, hint = "", id, extra } = {}) {
    const wrapper = h("div", { class: "field" });
    const label = h("label", { for: id || null }, labelText);
    if (required) label.append(h("span", { class: "req", "aria-hidden": "true" }, "*"));
    wrapper.append(label, control);
    if (hint) wrapper.append(h("p", { class: "hint" }, hint));
    if (extra) wrapper.append(extra);
    return wrapper;
  }

  function counterFor(input, max) {
    const el = h("p", { class: "counter" });
    const update = () => { el.textContent = `${input.value.length} / ${max}`; };
    input.addEventListener("input", update);
    update();
    el.update = update;
    return el;
  }

  function confirmDialog({ title = "Confirmar", message, confirmLabel = "Confirmar", danger = false }) {
    return new Promise((resolve) => {
      const overlay = h("div", { class: "overlay" });
      const dialog = h("div", { class: "dialog", role: "dialog", "aria-modal": "true", "aria-label": title });
      const onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); close(false); } };
      const close = (value) => {
        overlay.remove();
        document.removeEventListener("keydown", onKey);
        resolve(value);
      };
      const confirmBtn = btn(confirmLabel, () => close(true), danger ? "danger" : "primary");
      const cancelBtn = btn("Cancelar", () => close(false));
      overlay.addEventListener("click", (e) => { if (e.target === overlay) close(false); });
      dialog.append(h("h2", null, title), h("p", null, message), h("div", { class: "dialog-actions" }, cancelBtn, confirmBtn));
      overlay.append(dialog);
      document.body.append(overlay);
      document.addEventListener("keydown", onKey);
      confirmBtn.focus();
    });
  }

  // ------------------------------------------------------------ tema
  function initTheme() {
    const button = document.getElementById("theme-toggle");
    if (!button) return;
    const apply = (theme) => {
      document.documentElement.dataset.theme = theme;
      button.textContent = theme === "dark" ? "☀ Tema claro" : "☾ Tema oscuro";
      button.setAttribute("aria-pressed", theme === "dark" ? "true" : "false");
    };
    let current = document.documentElement.dataset.theme;
    if (current !== "dark" && current !== "light") {
      current = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    }
    apply(current);
    button.addEventListener("click", () => {
      const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
      apply(next);
      try { localStorage.setItem(THEME_KEY, next); } catch (_) { /* sin localStorage */ }
    });
  }

  // ------------------------------------------------------------ borradores
  function draftStorageKey(kind, id) {
    return DRAFT_PREFIX + kind + ":" + (id || "nuevo");
  }

  function readDraft(key) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || !parsed.values) return null;
      if (parsed.savedAt && Date.now() - parsed.savedAt > DRAFT_TTL) {
        localStorage.removeItem(key);
        return null;
      }
      return parsed;
    } catch (_) {
      return null;
    }
  }

  function writeDraft(key, values) {
    try { localStorage.setItem(key, JSON.stringify({ savedAt: Date.now(), values })); } catch (_) { /* sin localStorage */ }
  }

  function clearDraft(key) {
    try { localStorage.removeItem(key); } catch (_) { /* sin localStorage */ }
  }

  function attachDraft(container, form, key, { collect, restore, reset, before }) {
    const draft = readDraft(key);
    let timer = null;
    let banner = null;
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(() => writeDraft(key, collect()), 350);
    };
    if (draft) {
      try { restore(draft.values); } catch (_) { /* borrador incompatible */ }
      banner = h("div", { class: "banner draft" },
        h("div", { class: "draft-text" }, "Se restauró un borrador guardado en este navegador. Guarda los cambios o descarta el borrador."),
        btn("Descartar borrador", () => {
          clearTimeout(timer);
          clearDraft(key);
          reset();
          if (banner) banner.remove();
          toast("Borrador descartado.");
        }, "small")
      );
      container.insertBefore(banner, before || form);
    }
    form.addEventListener("input", schedule);
    form.addEventListener("change", schedule);
    return {
      clear() {
        clearTimeout(timer);
        clearDraft(key);
      },
    };
  }

  // ------------------------------------------------------------ validación en formularios
  function clearFieldErrors(form) {
    form.querySelectorAll(".field-error").forEach((el) => el.remove());
    form.querySelectorAll(".field.has-error").forEach((el) => el.classList.remove("has-error"));
  }

  function showFieldErrors(form, fields) {
    for (const [name, msg] of Object.entries(fields || {})) {
      const safe = String(name).replace(/"/g, '\\"');
      const control = form.querySelector(`[name="${safe}"], [data-field="${safe}"]`);
      if (!control) continue;
      const wrapper = control.closest(".field");
      if (!wrapper) continue;
      wrapper.classList.add("has-error");
      wrapper.append(h("p", { class: "field-error" }, msg));
    }
  }

  // ------------------------------------------------------------ formato
  function todayISO() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  function formatDate(iso) {
    if (!iso) return "";
    const d = new Date(iso + "T12:00:00");
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleDateString("es-MX", { day: "2-digit", month: "short", year: "numeric" });
  }

  function formatDayShort(iso) {
    const d = new Date(iso + "T12:00:00");
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleDateString("es-MX", { day: "2-digit", month: "short" });
  }

  function formatDayLong(iso) {
    const d = new Date(iso + "T12:00:00");
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleDateString("es-MX", { day: "2-digit", month: "long", year: "numeric" });
  }

  function fmtInt(n) {
    return Number(n || 0).toLocaleString("es-MX");
  }

  function fmtPct(n) {
    return `${Number(n || 0).toFixed(1)} %`;
  }

  function fmtDuration(sec) {
    sec = Math.round(Number(sec) || 0);
    if (sec < 60) return `${sec} s`;
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    if (m < 60) return `${m} min ${s} s`;
    const hh = Math.floor(m / 60);
    return `${hh} h ${m % 60} min`;
  }

  function fmtShortDuration(sec) {
    sec = Number(sec) || 0;
    if (sec < 60) return `${Math.round(sec)} s`;
    if (sec < 3600) return `${Math.round(sec / 60)} min`;
    return `${(sec / 3600).toFixed(1)} h`;
  }

  function formatMetric(value, kind) {
    if (kind === "time") return fmtDuration(value);
    if (kind === "pct") return fmtPct(value);
    return fmtInt(value);
  }

  function formatAxisValue(value, metric) {
    if (metric === "time_sec") return fmtShortDuration(value);
    return fmtInt(Math.round(value));
  }

  function debounce(fn, ms) {
    let timer;
    return (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => fn(...args), ms);
    };
  }

  // ------------------------------------------------------------ controles compuestos
  function imageControl({ current = "", onChange } = {}) {
    const wrapper = h("div", { class: "field" });
    const label = h("label", null, "Imagen");
    const drop = h("div", { class: "image-dropzone", role: "button", tabindex: "0" },
      h("span", { class: "image-dropzone-icon", "aria-hidden": "true" }, "🖼"),
      h("span", { class: "image-dropzone-text" }, "Arrastra una imagen o haz clic para seleccionarla"),
      h("span", { class: "image-dropzone-hint" }, "JPG, PNG o WEBP · máx. 5 MB")
    );
    const input = h("input", { type: "file", accept: "image/jpeg,image/png,image/webp", hidden: true });
    const preview = h("div", { class: "image-preview-wrap" });
    const status = h("p", { class: "image-status muted small" });
    let path = current || "";

    function setValue(next, notify = true) {
      path = next || "";
      preview.innerHTML = "";
      input.value = "";
      if (path) {
        const img = document.createElement("img");
        img.className = "image-preview-img";
        img.alt = path;
        img.src = `${(state.system && state.system.images_url_prefix) || "/images"}/${path}`;
        img.onerror = () => {
          img.remove();
          preview.append(h("span", { class: "image-preview-text" }, path));
        };
        preview.append(img, btn("Quitar imagen", () => setValue(""), "danger small"));
      }
      status.className = "image-status muted small";
      status.textContent = path ? `Archivo: ${path}` : "";
      if (notify) {
        if (onChange) onChange(path);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
    }

    async function upload(file) {
      if (!file) return;
      const validType = /^image\/(jpeg|png|webp)$/i.test(file.type || "");
      const validExt = /\.(jpe?g|png|webp)$/i.test(file.name || "");
      if (!validType && !validExt) {
        status.className = "image-status image-status-error";
        status.textContent = "Formato no válido: usa JPG, PNG o WEBP.";
        return;
      }
      if (file.size > 5 * 1024 * 1024) {
        status.className = "image-status image-status-error";
        status.textContent = "La imagen supera los 5 MB permitidos.";
        return;
      }
      drop.classList.add("drag-over");
      status.className = "image-status muted small";
      status.textContent = "Subiendo…";
      try {
        const data = await apiUpload(file);
        if (!data || !data.path) throw new ApiError(0, null);
        setValue(data.path);
        status.className = "image-status muted small";
        status.textContent = `Imagen subida: ${data.path}`;
      } catch (err) {
        status.className = "image-status image-status-error";
        status.textContent = describeError(err).message;
        toastError(err);
      } finally {
        drop.classList.remove("drag-over");
      }
    }

    input.addEventListener("change", () => upload(input.files && input.files[0]));
    drop.addEventListener("click", () => input.click());
    drop.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); input.click(); }
    });
    ["dragenter", "dragover"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("drag-over"); }));
    ["dragleave", "dragend"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("drag-over"); }));
    drop.addEventListener("drop", (e) => {
      e.preventDefault();
      drop.classList.remove("drag-over");
      upload(e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]);
    });
    wrapper.append(label, drop, input, preview, status);
    setValue(current, false);
    return { el: wrapper, getValue: () => path, setValue };
  }

  function chipsControl(initial) {
    const box = h("div", { class: "chips-box" });
    box.dataset.field = "technologies";
    const list = h("ul", { class: "chips" });
    const input = h("input", { type: "text", class: "chip-input", placeholder: "Escribe una tecnología y pulsa Enter", "aria-label": "Agregar tecnología" });
    let values = Array.isArray(initial) ? [...initial] : [];

    function render() {
      list.innerHTML = "";
      values.forEach((value, index) => {
        list.append(h("li", { class: "chip" }, value,
          h("button", {
            type: "button",
            "aria-label": `Quitar ${value}`,
            onclick: () => {
              values.splice(index, 1);
              render();
              input.dispatchEvent(new Event("input", { bubbles: true }));
            },
          }, "×")
        ));
      });
    }

    function add() {
      const raw = input.value.trim().replace(/,$/, "").trim();
      if (!raw) return;
      if (values.length >= 10) { toast("Puedes agregar hasta 10 tecnologías.", "warn"); return; }
      if (raw.length > 30) { toast("Cada tecnología debe tener 30 caracteres o menos.", "warn"); return; }
      if (!values.includes(raw)) values.push(raw);
      input.value = "";
      render();
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }

    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === ",") { e.preventDefault(); add(); }
      else if (e.key === "Backspace" && !input.value && values.length) {
        values.pop();
        render();
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    box.append(list, input);
    render();
    return {
      el: box,
      getValue: () => [...values],
      setValue: (arr) => { values = Array.isArray(arr) ? [...arr] : []; render(); },
    };
  }

  // ------------------------------------------------------------ gráficas
  let chartSeq = 0;

  function niceCeil(value) {
    if (value <= 4) return 4;
    const pow = Math.pow(10, Math.floor(Math.log10(value)));
    const n = value / pow;
    let step;
    if (n <= 1) step = 1;
    else if (n <= 2) step = 2;
    else if (n <= 5) step = 5;
    else step = 10;
    return step * pow;
  }

  function renderLineChart(series, metric) {
    const width = 760;
    const height = 260;
    const pad = { top: 18, right: 18, bottom: 30, left: 58 };
    const innerW = width - pad.left - pad.right;
    const innerH = height - pad.top - pad.bottom;
    const values = (series || []).map((d) => Number(d[metric]) || 0);
    const max = Math.max(1, ...values);
    const top = niceCeil(max);
    const n = values.length;
    const x = (i) => pad.left + (n <= 1 ? innerW / 2 : (i / (n - 1)) * innerW);
    const y = (v) => pad.top + innerH - (v / top) * innerH;

    const svg = svgEl("svg", {
      class: "chart",
      viewBox: `0 0 ${width} ${height}`,
      role: "img",
      "aria-label": `Evolución de ${METRIC_LABELS[metric] || metric}`,
    });

    for (let t = 0; t <= 4; t += 1) {
      const value = (top * t) / 4;
      const yy = y(value);
      svg.append(svgEl("line", { class: "chart-grid", x1: pad.left, x2: width - pad.right, y1: yy, y2: yy }));
      svg.append(svgEl("text", { class: "chart-axis", x: pad.left - 8, y: yy + 4, "text-anchor": "end" }, formatAxisValue(value, metric)));
    }

    const step = Math.max(1, Math.ceil(n / 8));
    (series || []).forEach((d, i) => {
      if (i % step !== 0 && i !== n - 1) return;
      svg.append(svgEl("text", { class: "chart-axis", x: x(i), y: height - 8, "text-anchor": "middle" }, formatDayShort(d.day)));
    });

    if (n > 0) {
      const points = (series || []).map((d, i) => [x(i), y(Number(d[metric]) || 0)]);
      const linePath = points.map((p, i) => `${i === 0 ? "M" : "L"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
      const baseY = (pad.top + innerH).toFixed(1);
      const areaPath = `${linePath} L${points[points.length - 1][0].toFixed(1)},${baseY} L${points[0][0].toFixed(1)},${baseY} Z`;
      const gradId = `chart-fill-${++chartSeq}`;
      svg.append(svgEl("defs", null, svgEl("linearGradient", { id: gradId, x1: "0", y1: "0", x2: "0", y2: "1" },
        svgEl("stop", { offset: "0%", "stop-color": "var(--accent)", "stop-opacity": "0.28" }),
        svgEl("stop", { offset: "100%", "stop-color": "var(--accent)", "stop-opacity": "0" })
      )));
      svg.append(svgEl("path", { d: areaPath, fill: `url(#${gradId})`, stroke: "none" }));
      svg.append(svgEl("path", { d: linePath, fill: "none", stroke: "var(--accent)", "stroke-width": "2.5", "stroke-linejoin": "round", "stroke-linecap": "round" }));
      if (n <= 60) {
        points.forEach((p, i) => {
          const dot = svgEl("circle", { class: "chart-dot", cx: p[0], cy: p[1], r: 3, fill: "var(--accent)" });
          dot.append(svgEl("title", null, `${formatDayLong(series[i].day)}: ${formatMetric(Number(series[i][metric]) || 0, METRIC_KINDS[metric] || "int")}`));
          svg.append(dot);
        });
      }
    }

    if (!values.some((v) => v > 0)) {
      svg.append(svgEl("text", { x: width / 2, y: pad.top + innerH / 2, "text-anchor": "middle", fill: "var(--muted)", "font-size": "13" }, "Sin datos en el periodo"));
    }

    return h("div", { class: "chart-host" }, svg);
  }

  function barList(items) {
    if (!items || !items.length) return h("p", { class: "empty" }, "Sin datos.");
    const max = Math.max(...items.map((i) => Number(i.value) || 0), 1);
    const ul = h("ul", { class: "bar-list" });
    for (const item of items) {
      const value = Number(item.value) || 0;
      ul.append(h("li", null,
        h("div", { class: "bar-top" }, h("span", { title: item.name }, item.name), h("span", { class: "muted" }, `${fmtInt(value)} · ${fmtPct(item.pct)}`)),
        h("div", { class: "bar-track" }, h("div", { class: "bar-fill", style: `width:${Math.max(2, (value / max) * 100)}%` }))
      ));
    }
    return ul;
  }

  function donutView(items) {
    const total = items.reduce((sum, item) => sum + (Number(item.value) || 0), 0) || 1;
    const size = 160;
    const radius = 62;
    const circumference = 2 * Math.PI * radius;
    const svg = svgEl("svg", { class: "donut", viewBox: `0 0 ${size} ${size}`, role: "img", "aria-label": "Distribución de fuentes de tráfico" });
    let offset = 0;
    items.forEach((item, index) => {
      const value = Number(item.value) || 0;
      const len = (value / total) * circumference;
      const circle = svgEl("circle", {
        class: "donut-seg",
        cx: size / 2,
        cy: size / 2,
        r: radius,
        fill: "none",
        stroke: `var(--chart-${(index % 6) + 1})`,
        "stroke-width": 22,
        "stroke-dasharray": `${len} ${circumference - len}`,
        "stroke-dashoffset": `${-offset}`,
        transform: `rotate(-90 ${size / 2} ${size / 2})`,
      });
      circle.append(svgEl("title", null, `${item.name}: ${fmtInt(value)} (${fmtPct(item.pct)})`));
      svg.append(circle);
      offset += len;
    });
    svg.append(svgEl("text", { x: size / 2, y: size / 2 + 5, "text-anchor": "middle", fill: "var(--text)", "font-size": "18", "font-weight": "700" }, fmtInt(total)));

    const legend = h("ul", { class: "donut-legend" });
    items.forEach((item, index) => {
      legend.append(h("li", null,
        h("span", { class: "dot", style: `background: var(--chart-${(index % 6) + 1})` }),
        h("span", { class: "legend-name", title: item.name }, item.name),
        h("span", { class: "muted small" }, `${fmtInt(item.value)} · ${fmtPct(item.pct)}`)
      ));
    });
    return h("div", { class: "donut-wrap" }, svg, legend);
  }

  function miniKpi(label, value) {
    return h("div", { class: "kpi" }, h("span", { class: "kpi-label" }, label), h("div", { class: "kpi-value" }, value));
  }

  function breakdownCard(title, items, emptyText) {
    return h("div", { class: "card metrics-card" },
      h("div", { class: "card-head" }, h("h2", null, title)),
      items && items.length ? barList(items) : h("p", { class: "empty" }, emptyText)
    );
  }

  // ------------------------------------------------------------ sistema y sitios
  function configWarning(section) {
    if (!state.system) return null;
    if (section === "blog" && state.system.blog_file_configured === false) {
      return h("div", { class: "banner" }, "POSTS_JS_PATH no está configurado en el .env: los cambios se guardan en la base de datos, pero el archivo posts.js de tu blog no se actualizará.");
    }
    if (section === "landing" && state.system.landing_file_configured === false) {
      return h("div", { class: "banner" }, "LANDING_JS_PATH no está configurado en el .env: los cambios se guardan en la base de datos, pero el archivo landing-data.js de tu landing no se actualizará.");
    }
    return null;
  }

  async function getSites(force) {
    if (!force && state.sites.length) return state.sites;
    const res = await api("GET", "/sites");
    state.sites = Array.isArray(res.data) ? res.data : [];
    return state.sites;
  }

  // ------------------------------------------------------------ métricas auxiliares
  function stopRealtime() {
    if (state.realtimeTimer) {
      clearInterval(state.realtimeTimer);
      state.realtimeTimer = null;
    }
  }

  async function openContentDetail(row) {
    const m = state.metrics;
    try {
      const res = await api("GET", `/analytics/content/${encodeURIComponent(row.content_id)}`, { query: { site: m.site, days: m.days } });
      m.detail = res.data;
      render();
    } catch (err) {
      toastError(err);
    }
  }

  // ------------------------------------------------------------ blog: lista
  async function viewBlogList() {
    const main = document.getElementById("main");
    main.append(pageHead({
      title: "Blog",
      subtitle: "Artículos del blog",
      actions: [h("a", { href: "#/blog/nuevo", class: "btn primary" }, "+ Nuevo artículo")],
    }));
    const warning = configWarning("blog");
    if (warning) main.append(warning);

    let categories = [];
    try {
      const res = await api("GET", "/categories");
      categories = res.data.items || [];
    } catch (_) { /* sin categorías: se puede escribir una nueva */ }

    const search = h("input", { type: "search", placeholder: "Buscar por título…", "aria-label": "Buscar por título" });
    const category = h("select", { "aria-label": "Filtrar por categoría" },
      h("option", { value: "" }, "Todas las categorías"),
      ...categories.map((c) => h("option", { value: c.name }, `${c.name} (${c.articles_count})`))
    );
    const status = h("select", { "aria-label": "Filtrar por estado" },
      h("option", { value: "" }, "Todos los estados"),
      h("option", { value: "BORRADOR" }, "Borradores"),
      h("option", { value: "PUBLICADO" }, "Publicados")
    );
    const limit = h("select", { "aria-label": "Artículos por página" },
      ...[10, 20, 50].map((n) => h("option", { value: n, selected: n === 20 }, `${n} por página`))
    );
    main.append(h("div", { class: "filters" }, search, category, status, limit));

    const tableWrap = h("div", { class: "table-wrap" });
    const table = h("table");
    table.append(h("thead", null, h("tr", null,
      h("th", null, "Título"),
      h("th", null, "Categoría"),
      h("th", null, "Fecha"),
      h("th", null, "Estado"),
      h("th", { class: "actions" }, "Acciones")
    )));
    const tbody = h("tbody");
    table.append(tbody);
    tableWrap.append(table);
    main.append(tableWrap);

    const foot = h("div", { class: "list-foot" });
    const count = h("span", { class: "muted small" });
    const more = btn("Cargar más", () => load(false), "small");
    foot.append(count, more);
    main.append(foot);

    let nextCursor = null;
    let loaded = 0;
    let loading = false;

    async function togglePublish(item, action) {
      try {
        await api("POST", `/articles/${encodeURIComponent(item.article_id)}/${action}`, { idem: true });
        toast(action === "publish" ? "Artículo publicado." : "Artículo despublicado.");
        await load(true);
      } catch (err) {
        toastError(err);
      }
    }

    async function removeArticle(item) {
      const ok = await confirmDialog({
        title: "Eliminar artículo",
        message: `¿Eliminar "${item.title}"? Esta acción no se puede deshacer.`,
        confirmLabel: "Eliminar",
        danger: true,
      });
      if (!ok) return;
      try {
        await api("DELETE", `/articles/${encodeURIComponent(item.article_id)}`, { query: { confirm: true } });
        toast("Artículo eliminado.");
        await load(true);
      } catch (err) {
        toastError(err);
      }
    }

    function rowFor(item) {
      return h("tr", null,
        h("td", null, h("a", { class: "row-link", href: `#/blog/editar/${item.article_id}` }, item.title)),
        h("td", null, item.category),
        h("td", null, formatDate(item.display_date)),
        h("td", null, badge(item.status)),
        h("td", null, h("div", { class: "actions" },
          btn("Editar", () => go(`#/blog/editar/${item.article_id}`), "small"),
          item.status === "PUBLICADO"
            ? btn("Despublicar", () => togglePublish(item, "unpublish"), "small")
            : btn("Publicar", () => togglePublish(item, "publish"), "small primary"),
          btn("Eliminar", () => removeArticle(item), "danger small")
        ))
      );
    }

    async function load(reset) {
      if (loading) return;
      loading = true;
      more.disabled = true;
      if (reset) {
        tbody.innerHTML = "";
        nextCursor = null;
        loaded = 0;
      }
      try {
        const res = await api("GET", "/articles", {
          query: {
            q: search.value.trim(),
            category: category.value,
            status: status.value,
            limit: limit.value,
            cursor: nextCursor,
          },
        });
        const items = res.data.items || [];
        nextCursor = res.data.next_cursor || null;
        if (!items.length && reset) {
          tbody.append(h("tr", null, h("td", { colspan: 5, class: "empty" }, "No hay artículos con esos filtros.")));
        }
        for (const item of items) tbody.append(rowFor(item));
        loaded += items.length;
        count.textContent = `${loaded} artículo${loaded === 1 ? "" : "s"}${nextCursor ? " (hay más)" : ""}`;
        more.hidden = !nextCursor;
      } catch (err) {
        if (reset) tbody.innerHTML = "";
        tbody.append(h("tr", null, h("td", { colspan: 5 }, errorBanner(err))));
        count.textContent = "";
        more.hidden = true;
      } finally {
        loading = false;
        more.disabled = false;
      }
    }

    search.addEventListener("input", debounce(() => load(true), 300));
    category.addEventListener("change", () => load(true));
    status.addEventListener("change", () => load(true));
    limit.addEventListener("change", () => load(true));
    await load(true);
  }

  // ------------------------------------------------------------ blog: formulario
  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, (c) => (
      { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
    ));
  }

  function formatBlogBody(text) {
    const value = String(text || "");
    if (!value.trim()) return "";
    return value.split(/\n{2,}/).map((block) => {
      const isHeading = block.startsWith("## ");
      const html = escapeHtml(isHeading ? block.slice(3) : block)
        .replace(/`([^`]+)`/g, "<code>$1</code>")
        .replace(/\n/g, "<br>");
      return isHeading ? `<h3>${html}</h3>` : `<p>${html}</p>`;
    }).join("");
  }

  async function viewBlogForm(id) {
    const main = document.getElementById("main");
    const esNuevo = !id;
    let item = null;
    if (!esNuevo) {
      try {
        const res = await api("GET", `/articles/${encodeURIComponent(id)}`);
        item = res.data;
      } catch (err) {
        main.append(errorBanner(err));
        return;
      }
    }

    const publicado = Boolean(item && item.status === "PUBLICADO");
    const slugLocked = Boolean(item && item.published_at);
    main.append(pageHead({
      back: { href: "#/blog", label: "← Volver al blog" },
      title: esNuevo ? "Nuevo artículo" : "Editar artículo",
      actions: [badge(item ? item.status : "BORRADOR")],
    }));
    const warning = configWarning("blog");
    if (warning) main.append(warning);

    const title = h("input", { type: "text", id: "blog-title", name: "title", required: true, maxlength: 120, value: (item && item.title) || "" });
    const slug = h("input", { type: "text", id: "blog-slug", name: "slug", maxlength: 80, value: (item && item.slug) || "", placeholder: "Se genera desde el título si lo dejas vacío", disabled: slugLocked });
    const category = h("input", { type: "text", id: "blog-category", name: "category", required: true, maxlength: 30, value: (item && item.category) || "", list: "blog-categorias" });
    const displayDate = h("input", { type: "date", id: "blog-date", name: "display_date", required: true, value: (item && item.display_date) || todayISO() });
    const summary = h("textarea", { id: "blog-summary", name: "summary", required: true, maxlength: 300, rows: 3 }, (item && item.summary) || "");
    const body = h("textarea", { id: "blog-body", name: "body", required: true, maxlength: 50000, rows: 14 }, (item && item.body) || "");

    const summaryCounter = counterFor(summary, 300);
    const bodyCounter = counterFor(body, 50000);

    const datalist = h("datalist", { id: "blog-categorias" });
    try {
      const res = await api("GET", "/categories");
      for (const c of res.data.items || []) datalist.append(h("option", { value: c.name }));
    } catch (_) { /* sin sugerencias */ }

    let draft = null;

    async function save(publish) {
      clearFieldErrors(form);
      const payload = {
        title: title.value.trim(),
        category: category.value.trim(),
        display_date: displayDate.value,
        summary: summary.value.trim(),
        body: body.value,
      };
      if (slug.value.trim()) payload.slug = slug.value.trim();
      let articleId = id;
      try {
        if (esNuevo) {
          const res = await api("POST", "/articles", { body: payload, idem: true });
          articleId = res.data.article_id;
        } else {
          await api("PUT", `/articles/${encodeURIComponent(id)}`, { body: payload });
        }
        if (draft) draft.clear();
        if (publish) {
          try {
            await api("POST", `/articles/${encodeURIComponent(articleId)}/publish`, { idem: true });
          } catch (err) {
            toast(`Se guardó como borrador, pero no se pudo publicar: ${describeError(err).message}`, "error");
            if (esNuevo) go(`#/blog/editar/${articleId}`);
            return;
          }
        }
        toast(publish ? "Artículo publicado." : (esNuevo ? "Borrador guardado." : "Cambios guardados."));
        go("#/blog");
      } catch (err) {
        const info = describeError(err);
        showFieldErrors(form, info.fields);
        toast(info.message, "error");
      }
    }

    const actions = h("div", { class: "form-actions" });
    const saveBtn = h("button", { type: "submit", class: "btn primary" }, esNuevo ? "Guardar borrador" : (publicado ? "Guardar cambios" : "Guardar borrador"));
    actions.append(saveBtn);
    if (!publicado) {
      actions.append(btn("Guardar y publicar", () => save(true)));
    } else {
      actions.append(btn("Despublicar", async () => {
        const ok = await confirmDialog({
          title: "Despublicar artículo",
          message: "Volverá a BORRADOR y desaparecerá del blog publicado.",
          confirmLabel: "Despublicar",
          danger: true,
        });
        if (!ok) return;
        try {
          await api("POST", `/articles/${encodeURIComponent(id)}/unpublish`, { idem: true });
          if (draft) draft.clear();
          toast("Artículo despublicado.");
          go("#/blog");
        } catch (err) {
          toastError(err);
        }
      }, "danger-outline"));
    }
    actions.append(h("span", { class: "spacer" }), h("a", { href: "#/blog", class: "btn" }, "Cancelar"));

    const form = h("form", { class: "form", novalidate: true });
    form.append(
      field("Título", title, { required: true, id: "blog-title", hint: "Entre 5 y 120 caracteres." }),
      h("div", { class: "form-grid" },
        field("Categoría", category, { required: true, id: "blog-category", hint: "Entre 2 y 30 caracteres." }),
        field("Fecha de publicación", displayDate, { required: true, id: "blog-date" })
      ),
      field("Slug (dirección)", slug, {
        id: "blog-slug",
        hint: slugLocked ? "El slug no se puede cambiar después de la primera publicación." : "Opcional. Solo minúsculas, números y guiones.",
      }),
      field("Resumen", summary, { required: true, id: "blog-summary", hint: "Entre 20 y 300 caracteres.", extra: summaryCounter }),
      field("Cuerpo", body, { required: true, id: "blog-body", hint: "Usa ## para subtítulos, `código` entre acentos graves y una línea en blanco entre párrafos.", extra: bodyCounter }),
      datalist,
      actions
    );
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      save(false);
    });

    const previewCat = h("span", { class: "preview-cat" });
    const previewDate = h("span", { class: "muted small" });
    const previewTitle = h("h3", { class: "preview-title" });
    const previewSummary = h("p", { class: "preview-summary" });
    const previewBody = h("div", { class: "preview-body" });
    const preview = h("div", { class: "preview-article" },
      h("div", { class: "preview-meta" }, previewCat, previewDate),
      previewTitle,
      previewSummary,
      previewBody
    );

    function updatePreview() {
      previewCat.textContent = category.value.trim() || "Sin categoría";
      previewDate.textContent = formatDate(displayDate.value);
      previewTitle.textContent = title.value.trim() || "Título del artículo";
      previewSummary.textContent = summary.value.trim() || "Aquí aparecerá el resumen del artículo.";
      previewBody.innerHTML = formatBlogBody(body.value || "El cuerpo del artículo se verá aquí.");
    }

    form.addEventListener("input", updatePreview);
    form.addEventListener("change", updatePreview);

    const formCard = h("div", { class: "card" }, form);
    const previewCard = h("div", { class: "card preview-card" },
      h("div", { class: "card-head" },
        h("div", null,
          h("h2", null, "Vista previa"),
          h("p", { class: "muted small" }, "Aproximada: tu sitio puede verse distinto.")
        )
      ),
      preview
    );
    const grid = h("div", { class: "editor-grid" }, formCard, previewCard);
    main.append(grid);

    draft = attachDraft(main, form, draftStorageKey("blog", esNuevo ? null : id), {
      before: grid,
      collect: () => ({
        title: title.value,
        slug: slug.value,
        category: category.value,
        display_date: displayDate.value,
        summary: summary.value,
        body: body.value,
      }),
      restore: (values) => {
        if (typeof values.title === "string") title.value = values.title;
        if (typeof values.slug === "string" && !slugLocked) slug.value = values.slug;
        if (typeof values.category === "string") category.value = values.category;
        if (typeof values.display_date === "string") displayDate.value = values.display_date;
        if (typeof values.summary === "string") summary.value = values.summary;
        if (typeof values.body === "string") body.value = values.body;
        summaryCounter.update();
        bodyCounter.update();
        updatePreview();
      },
      reset: () => {
        title.value = (item && item.title) || "";
        slug.value = (item && item.slug) || "";
        category.value = (item && item.category) || "";
        displayDate.value = (item && item.display_date) || todayISO();
        summary.value = (item && item.summary) || "";
        body.value = (item && item.body) || "";
        summaryCounter.update();
        bodyCounter.update();
        updatePreview();
      },
    });

    updatePreview();
  }

  // ------------------------------------------------------------ landing: lista
  function landingTitle(tipo, item) {
    return tipo === "certifications" ? item.name : item.title;
  }

  function landingId(tipo, item) {
    return item[TIPOS[tipo].idKey];
  }

  async function viewLandingList(tipo) {
    const meta = TIPOS[tipo];
    const main = document.getElementById("main");
    main.append(pageHead({
      title: "Landing",
      subtitle: meta.plural,
      actions: [h("a", { href: `#/landing/${tipo}/nuevo`, class: "btn primary" }, `+ Nuevo ${meta.singular.toLowerCase()}`)],
    }));
    const warning = configWarning("landing");
    if (warning) main.append(warning);

    const tabs = h("div", { class: "tabs", role: "tablist", "aria-label": "Tipo de contenido" });
    for (const [key, value] of Object.entries(TIPOS)) {
      tabs.append(h("a", {
        href: `#/landing/${key}`,
        "aria-current": key === tipo ? "page" : null,
      }, value.plural));
    }
    main.append(tabs);

    const siteSelect = h("select", { "aria-label": "Filtrar por sitio" },
      h("option", { value: "" }, "Todos los sitios")
    );
    main.append(h("div", { class: "filters" }, siteSelect));

    let sites = [];
    try {
      sites = await getSites(true);
    } catch (err) {
      toastError(err);
    }
    const landingSites = sites.filter((s) => s.type === "landing");
    for (const site of landingSites) {
      siteSelect.append(h("option", { value: site.site_id }, site.name));
    }
    if (state.landingSite[tipo] && !landingSites.some((s) => s.site_id === state.landingSite[tipo])) {
      state.landingSite[tipo] = "";
    }
    siteSelect.value = state.landingSite[tipo] || "";

    const tableWrap = h("div", { class: "table-wrap" });
    const table = h("table");
    const headRow = h("tr");
    if (tipo === "certifications") {
      headRow.append(h("th", null, "Nombre"), h("th", null, "Institución"), h("th", null, "Año"));
    } else {
      headRow.append(h("th", null, "Título"));
      if (tipo === "projects") headRow.append(h("th", null, "Tecnologías"));
      if (tipo === "events") headRow.append(h("th", null, "Etiqueta"));
    }
    headRow.append(h("th", null, "Visible"), h("th", null, "Orden"), h("th", { class: "actions" }, "Acciones"));
    table.append(h("thead", null, headRow));
    const tbody = h("tbody");
    table.append(tbody);
    tableWrap.append(table);
    main.append(tableWrap);

    const foot = h("div", { class: "list-foot" });
    const count = h("span", { class: "muted small" });
    foot.append(count);
    main.append(foot);

    function visibilitySwitch(item) {
      const id = landingId(tipo, item);
      const sw = h("button", {
        type: "button",
        class: `switch${item.visible ? " on" : ""}`,
        role: "switch",
        "aria-checked": item.visible ? "true" : "false",
        "aria-label": `Visible: ${landingTitle(tipo, item)}`,
      });
      sw.addEventListener("click", async () => {
        const next = !item.visible;
        sw.disabled = true;
        try {
          await api("PATCH", `/landing/${tipo}/${encodeURIComponent(id)}/visibility`, { body: { visible: next } });
          item.visible = next;
          sw.classList.toggle("on", next);
          sw.setAttribute("aria-checked", next ? "true" : "false");
          toast(next ? "Elemento visible en la landing." : "Elemento oculto.");
        } catch (err) {
          toastError(err);
        } finally {
          sw.disabled = false;
        }
      });
      return sw;
    }

    async function removeItem(item) {
      const ok = await confirmDialog({
        title: `Eliminar ${meta.singular.toLowerCase()}`,
        message: `¿Eliminar "${landingTitle(tipo, item)}"? Esta acción no se puede deshacer.`,
        confirmLabel: "Eliminar",
        danger: true,
      });
      if (!ok) return;
      try {
        await api("DELETE", `/landing/${tipo}/${encodeURIComponent(landingId(tipo, item))}`, { query: { confirm: true } });
        toast("Elemento eliminado.");
        await load();
      } catch (err) {
        toastError(err);
      }
    }

    function rowFor(item) {
      const cells = [];
      if (tipo === "certifications") {
        cells.push(h("td", null, h("a", { class: "row-link", href: `#/landing/${tipo}/editar/${landingId(tipo, item)}` }, item.name)));
        cells.push(h("td", null, item.institution));
        cells.push(h("td", null, String(item.year)));
      } else {
        cells.push(h("td", null, h("a", { class: "row-link", href: `#/landing/${tipo}/editar/${landingId(tipo, item)}` }, item.title)));
        if (tipo === "projects") cells.push(h("td", null, (item.technologies || []).join(", ")));
        if (tipo === "events") cells.push(h("td", null, item.tag));
      }
      cells.push(h("td", null, visibilitySwitch(item)));
      cells.push(h("td", null, String(item.position)));
      cells.push(h("td", null, h("div", { class: "actions" },
        btn("Editar", () => go(`#/landing/${tipo}/editar/${landingId(tipo, item)}`), "small"),
        btn("Eliminar", () => removeItem(item), "danger small")
      )));
      return h("tr", null, ...cells);
    }

    async function load() {
      tbody.innerHTML = "";
      try {
        const res = await api("GET", `/landing/${tipo}`, {
          query: state.landingSite[tipo] ? { site_id: state.landingSite[tipo] } : undefined,
        });
        const items = res.data.items || [];
        if (!items.length) {
          const cols = tipo === "certifications" ? 6 : 5;
          tbody.append(h("tr", null, h("td", { colspan: cols, class: "empty" }, `No hay ${meta.plural.toLowerCase()} todavía.`)));
        }
        for (const item of items) tbody.append(rowFor(item));
        count.textContent = `${items.length} ${meta.plural.toLowerCase()}`;
      } catch (err) {
        tbody.append(h("tr", null, h("td", { colspan: tipo === "certifications" ? 6 : 5 }, errorBanner(err))));
        count.textContent = "";
      }
    }

    siteSelect.addEventListener("change", () => {
      state.landingSite[tipo] = siteSelect.value;
      load();
    });
    await load();
  }

  // ------------------------------------------------------------ landing: formulario
  async function viewLandingForm(tipo, id) {
    const meta = TIPOS[tipo];
    const main = document.getElementById("main");
    const esNuevo = !id;
    let item = null;
    if (!esNuevo) {
      try {
        const res = await api("GET", `/landing/${tipo}/${encodeURIComponent(id)}`);
        item = res.data;
      } catch (err) {
        main.append(errorBanner(err));
        return;
      }
    }

    let sites = [];
    try {
      sites = await getSites(true);
    } catch (err) {
      toastError(err);
    }
    const landingSites = sites.filter((s) => s.type === "landing");

    main.append(pageHead({
      back: { href: `#/landing/${tipo}`, label: `← Volver a ${meta.plural.toLowerCase()}` },
      title: esNuevo ? `Nuevo ${meta.singular.toLowerCase()}` : `Editar ${meta.singular.toLowerCase()}`,
      actions: [h("span", { class: `badge ${item && !item.visible ? "borrador" : "publicado"}` }, item && !item.visible ? "Oculto" : "Visible")],
    }));
    const warning = configWarning("landing");
    if (warning) main.append(warning);

    const siteSelect = h("select", { id: "landing-site", name: "site_id" });
    if (!landingSites.length) siteSelect.append(h("option", { value: "default" }, "Sitio Principal"));
    for (const site of landingSites) siteSelect.append(h("option", { value: site.site_id }, site.name));
    if (item && item.site_id && !landingSites.some((s) => s.site_id === item.site_id)) {
      siteSelect.append(h("option", { value: item.site_id }, "Sitio actual"));
    }
    const initialSite = (item && item.site_id) || state.landingSite[tipo] || (landingSites[0] && landingSites[0].site_id) || "default";
    siteSelect.value = initialSite;

    const position = h("input", {
      type: "number",
      id: "landing-position",
      name: "position",
      min: 1,
      max: 999,
      value: item && item.position != null ? item.position : "",
      placeholder: "Al final",
    });

    const switchEl = h("button", { type: "button", class: "switch", role: "switch", "aria-checked": "true", "aria-label": "Visible en la landing" });
    const setVisible = (value) => {
      switchEl.classList.toggle("on", Boolean(value));
      switchEl.setAttribute("aria-checked", value ? "true" : "false");
    };
    setVisible(item ? Boolean(item.visible) : true);
    switchEl.addEventListener("click", () => setVisible(!switchEl.classList.contains("on")));

    const siteField = field("Sitio", siteSelect, { id: "landing-site", hint: "Sitio de la landing al que pertenece." });
    const positionField = field("Orden", position, { id: "landing-position", hint: "Número menor = aparece antes. Si lo dejas vacío, va al final." });
    const visibleField = h("div", { class: "field" },
      h("span", { class: "label" }, "Visible"),
      h("div", { class: "switch-field" }, switchEl, h("span", { class: "muted small" }, "Mostrar en la landing publicada"))
    );

    const controls = {};
    let fields = [];
    let descCounter = null;

    if (tipo === "projects") {
      controls.title = h("input", { type: "text", id: "landing-title", name: "title", required: true, maxlength: 80, value: (item && item.title) || "" });
      controls.description = h("textarea", { id: "landing-description", name: "description", required: true, maxlength: 400, rows: 4 }, (item && item.description) || "");
      descCounter = counterFor(controls.description, 400);
      controls.tech = chipsControl((item && item.technologies) || []);
      fields = [
        field("Título", controls.title, { required: true, id: "landing-title", hint: "Entre 3 y 80 caracteres." }),
        field("Descripción", controls.description, { required: true, id: "landing-description", hint: "Entre 20 y 400 caracteres.", extra: descCounter }),
        field("Tecnologías", controls.tech.el, { required: true, hint: "Escribe una tecnología y pulsa Enter. De 1 a 10." }),
      ];
    } else if (tipo === "events") {
      controls.tag = h("input", { type: "text", id: "landing-tag", name: "tag", required: true, maxlength: 40, value: (item && item.tag) || "" });
      controls.title = h("input", { type: "text", id: "landing-title", name: "title", required: true, maxlength: 120, value: (item && item.title) || "" });
      controls.description = h("textarea", { id: "landing-description", name: "description", required: true, maxlength: 300, rows: 3 }, (item && item.description) || "");
      descCounter = counterFor(controls.description, 300);
      controls.image = imageControl({ current: (item && item.image) || "", onChange: () => updatePreview() });
      controls.image.el.dataset.field = "image";
      controls.alt = h("input", { type: "text", id: "landing-alt", name: "alt_text", required: true, maxlength: 200, value: (item && item.alt_text) || "" });
      fields = [
        field("Etiqueta", controls.tag, { required: true, id: "landing-tag", hint: "Entre 3 y 40 caracteres." }),
        field("Título", controls.title, { required: true, id: "landing-title", hint: "Entre 5 y 120 caracteres." }),
        field("Descripción", controls.description, { required: true, id: "landing-description", hint: "Entre 10 y 300 caracteres.", extra: descCounter }),
        controls.image.el,
        field("Texto alternativo", controls.alt, { required: true, id: "landing-alt", hint: "Describe la imagen para accesibilidad (10 a 200 caracteres)." }),
      ];
    } else {
      controls.name = h("input", { type: "text", id: "landing-name", name: "name", required: true, maxlength: 120, value: (item && item.name) || "" });
      controls.institution = h("input", { type: "text", id: "landing-institution", name: "institution", required: true, maxlength: 80, value: (item && item.institution) || "" });
      controls.year = h("input", { type: "number", id: "landing-year", name: "year", required: true, min: 1990, max: 2100, value: (item && item.year) || new Date().getFullYear() });
      fields = [
        field("Nombre", controls.name, { required: true, id: "landing-name", hint: "Entre 3 y 120 caracteres." }),
        h("div", { class: "form-grid" },
          field("Institución", controls.institution, { required: true, id: "landing-institution", hint: "Entre 2 y 80 caracteres." }),
          field("Año", controls.year, { required: true, id: "landing-year", hint: "Entre 1990 y 2100." })
        ),
      ];
    }

    const preview = h("div", { class: "preview-landing" });
    const previewOff = h("span", { class: "badge borrador preview-off" }, "Oculto");
    let pTitle = null;
    let pDesc = null;
    let pTech = null;
    let pTag = null;
    let pImg = null;
    let pName = null;
    let pInst = null;
    let pYear = null;
    let lastImage = null;

    if (tipo === "projects") {
      pTitle = h("h3");
      pDesc = h("p");
      pTech = h("ul", { class: "preview-tech" });
      preview.append(h("div", { class: "preview-project" }, pTitle, pDesc, pTech), previewOff);
    } else if (tipo === "events") {
      pTag = h("span", { class: "preview-tag" });
      pTitle = h("h3");
      pImg = h("div", { class: "preview-event-img" });
      pDesc = h("p");
      preview.append(h("div", { class: "preview-event" }, pTag, pTitle, pImg, pDesc), previewOff);
    } else {
      pName = h("h3");
      pInst = h("p");
      pYear = h("span", { class: "preview-cert-year" });
      preview.append(h("div", { class: "preview-cert" }, h("div", null, pName, pInst), pYear), previewOff);
    }

    function updatePreview() {
      previewOff.hidden = switchEl.classList.contains("on");
      if (tipo === "projects") {
        pTitle.textContent = controls.title.value.trim() || "Título del proyecto";
        pDesc.textContent = controls.description.value.trim() || "Descripción del proyecto.";
        pTech.innerHTML = "";
        for (const tech of controls.tech.getValue()) pTech.append(h("li", null, tech));
      } else if (tipo === "events") {
        pTag.textContent = controls.tag.value.trim() || "Etiqueta";
        pTitle.textContent = controls.title.value.trim() || "Título del evento";
        pDesc.textContent = controls.description.value.trim() || "Descripción del evento.";
        const path = controls.image.getValue();
        if (path !== lastImage) {
          lastImage = path;
          pImg.innerHTML = "";
          if (path) {
            const img = document.createElement("img");
            img.className = "image-preview-img";
            img.alt = controls.alt.value.trim();
            img.src = `${(state.system && state.system.images_url_prefix) || "/images"}/${path}`;
            img.onerror = () => {
              img.remove();
              pImg.append(h("span", { class: "image-preview-text" }, path));
            };
            pImg.append(img);
          } else {
            pImg.append(h("span", { class: "image-preview-text" }, "Sin imagen"));
          }
        }
      } else {
        pName.textContent = controls.name.value.trim() || "Nombre de la certificación";
        pInst.textContent = controls.institution.value.trim() || "Institución";
        pYear.textContent = controls.year.value || "Año";
      }
    }

    let draft = null;

    function buildPayload() {
      const base = { visible: switchEl.classList.contains("on"), site_id: siteSelect.value || null };
      if (position.value.trim()) base.position = Number(position.value);
      if (tipo === "projects") {
        return { ...base, title: controls.title.value.trim(), description: controls.description.value.trim(), technologies: controls.tech.getValue() };
      }
      if (tipo === "events") {
        return { ...base, tag: controls.tag.value.trim(), title: controls.title.value.trim(), description: controls.description.value.trim(), image: controls.image.getValue(), alt_text: controls.alt.value.trim() };
      }
      return { ...base, name: controls.name.value.trim(), institution: controls.institution.value.trim(), year: Number(controls.year.value) };
    }

    async function save() {
      clearFieldErrors(form);
      const payload = buildPayload();
      try {
        if (esNuevo) await api("POST", `/landing/${tipo}`, { body: payload, idem: true });
        else await api("PUT", `/landing/${tipo}/${encodeURIComponent(id)}`, { body: payload });
        if (draft) draft.clear();
        state.landingSite[tipo] = payload.site_id || "";
        toast(esNuevo ? `${meta.singular} creado.` : `${meta.singular} actualizado.`);
        go(`#/landing/${tipo}`);
      } catch (err) {
        const info = describeError(err);
        showFieldErrors(form, info.fields);
        toast(info.message, "error");
      }
    }

    const actions = h("div", { class: "form-actions" },
      h("button", { type: "submit", class: "btn primary" }, esNuevo ? `Crear ${meta.singular.toLowerCase()}` : "Guardar cambios"),
      h("span", { class: "spacer" }),
      h("a", { href: `#/landing/${tipo}`, class: "btn" }, "Cancelar")
    );

    const form = h("form", { class: "form", novalidate: true });
    form.append(...fields, h("div", { class: "form-grid" }, siteField, positionField), visibleField, actions);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      save();
    });
    form.addEventListener("input", updatePreview);
    form.addEventListener("change", updatePreview);

    const previewCard = h("div", { class: "card preview-card" },
      h("div", { class: "card-head" },
        h("div", null,
          h("h2", null, "Vista previa"),
          h("p", { class: "muted small" }, "Aproximada: tu sitio puede verse distinto.")
        )
      ),
      preview
    );
    const grid = h("div", { class: "editor-grid" }, h("div", { class: "card" }, form), previewCard);
    main.append(grid);

    draft = attachDraft(main, form, draftStorageKey(`landing:${tipo}`, esNuevo ? null : id), {
      before: grid,
      collect: () => {
        const base = {
          site_id: siteSelect.value,
          visible: switchEl.classList.contains("on"),
          position: position.value,
        };
        if (tipo === "projects") {
          return { ...base, title: controls.title.value, description: controls.description.value, technologies: controls.tech.getValue() };
        }
        if (tipo === "events") {
          return { ...base, tag: controls.tag.value, title: controls.title.value, description: controls.description.value, image: controls.image.getValue(), alt_text: controls.alt.value };
        }
        return { ...base, name: controls.name.value, institution: controls.institution.value, year: controls.year.value };
      },
      restore: (values) => {
        if (typeof values.site_id === "string" && values.site_id) siteSelect.value = values.site_id;
        if (typeof values.visible === "boolean") setVisible(values.visible);
        if (values.position !== undefined && values.position !== null) position.value = values.position;
        if (tipo === "projects") {
          if (typeof values.title === "string") controls.title.value = values.title;
          if (typeof values.description === "string") controls.description.value = values.description;
          if (Array.isArray(values.technologies)) controls.tech.setValue(values.technologies);
        } else if (tipo === "events") {
          if (typeof values.tag === "string") controls.tag.value = values.tag;
          if (typeof values.title === "string") controls.title.value = values.title;
          if (typeof values.description === "string") controls.description.value = values.description;
          if (typeof values.image === "string") controls.image.setValue(values.image, false);
          if (typeof values.alt_text === "string") controls.alt.value = values.alt_text;
        } else {
          if (typeof values.name === "string") controls.name.value = values.name;
          if (typeof values.institution === "string") controls.institution.value = values.institution;
          if (values.year !== undefined && values.year !== null) controls.year.value = values.year;
        }
        if (descCounter) descCounter.update();
        updatePreview();
      },
      reset: () => {
        siteSelect.value = (item && item.site_id) || initialSite;
        setVisible(item ? Boolean(item.visible) : true);
        position.value = item && item.position != null ? item.position : "";
        if (tipo === "projects") {
          controls.title.value = (item && item.title) || "";
          controls.description.value = (item && item.description) || "";
          controls.tech.setValue((item && item.technologies) || []);
        } else if (tipo === "events") {
          controls.tag.value = (item && item.tag) || "";
          controls.title.value = (item && item.title) || "";
          controls.description.value = (item && item.description) || "";
          controls.image.setValue((item && item.image) || "", false);
          controls.alt.value = (item && item.alt_text) || "";
        } else {
          controls.name.value = (item && item.name) || "";
          controls.institution.value = (item && item.institution) || "";
          controls.year.value = (item && item.year) || new Date().getFullYear();
        }
        if (descCounter) descCounter.update();
        updatePreview();
      },
    });

    updatePreview();
  }

  // ------------------------------------------------------------ sitios: lista
  async function viewSitesList() {
    const main = document.getElementById("main");
    main.append(pageHead({
      title: "Sitios",
      subtitle: "Blogs y landings administrados por este CMS",
      actions: [h("a", { href: "#/sites/nuevo", class: "btn primary" }, "+ Nuevo sitio")],
    }));

    let sites;
    try {
      sites = await getSites(true);
    } catch (err) {
      main.append(errorBanner(err));
      return;
    }

    if (!sites.length) {
      main.append(h("p", { class: "empty" }, "No hay sitios todavía. Crea el primero para organizar tu contenido."));
      return;
    }

    async function removeSite(site) {
      const ok = await confirmDialog({
        title: "Eliminar sitio",
        message: `¿Eliminar "${site.name}"? También se borrarán todos sus artículos y elementos de la landing. Esta acción no se puede deshacer.`,
        confirmLabel: "Eliminar sitio",
        danger: true,
      });
      if (!ok) return;
      try {
        await api("DELETE", `/sites/${encodeURIComponent(site.site_id)}`, { query: { confirm: true } });
        state.sites = [];
        toast("Sitio eliminado.");
        render();
      } catch (err) {
        toastError(err);
      }
    }

    const tableWrap = h("div", { class: "table-wrap" });
    const table = h("table");
    table.append(h("thead", null, h("tr", null,
      h("th", null, "Nombre"),
      h("th", null, "Tipo"),
      h("th", null, "Ruta de salida"),
      h("th", { class: "actions" }, "Acciones")
    )));
    const tbody = h("tbody");
    for (const site of sites) {
      tbody.append(h("tr", null,
        h("td", null, h("a", { class: "row-link", href: `#/sites/editar/${site.site_id}` }, site.name)),
        h("td", null, h("span", { class: `badge site-${site.type}` }, site.type === "landing" ? "Landing" : "Blog")),
        h("td", null, site.output_path ? h("code", null, site.output_path) : h("span", { class: "muted" }, "—")),
        h("td", null, h("div", { class: "actions" },
          btn("Editar", () => go(`#/sites/editar/${site.site_id}`), "small"),
          btn("Eliminar", () => removeSite(site), "danger small")
        ))
      ));
    }
    table.append(tbody);
    tableWrap.append(table);
    main.append(tableWrap);
  }

  // ------------------------------------------------------------ sitios: formulario
  async function viewSitesForm(id) {
    const main = document.getElementById("main");
    const esNuevo = !id;
    let item = null;
    if (!esNuevo) {
      try {
        const res = await api("GET", `/sites/${encodeURIComponent(id)}`);
        item = res.data;
      } catch (err) {
        main.append(errorBanner(err));
        return;
      }
    }

    main.append(pageHead({
      back: { href: "#/sites", label: "← Volver a sitios" },
      title: esNuevo ? "Nuevo sitio" : "Editar sitio",
    }));

    const name = h("input", { type: "text", id: "site-name", name: "name", required: true, maxlength: 100, value: (item && item.name) || "" });
    const type = h("select", { id: "site-type", name: "type" },
      h("option", { value: "landing", selected: !item || item.type === "landing" }, "Landing"),
      h("option", { value: "blog", selected: Boolean(item && item.type === "blog") }, "Blog")
    );
    const output = h("input", {
      type: "text",
      id: "site-output",
      name: "output_path",
      value: (item && item.output_path) || "",
      placeholder: "C:\\ruta\\a\\posts.js o landing-data.js",
    });

    let draft = null;

    async function save() {
      clearFieldErrors(form);
      const payload = {
        name: name.value.trim(),
        type: type.value,
        output_path: output.value.trim(),
      };
      try {
        if (esNuevo) await api("POST", "/sites", { body: payload, idem: true });
        else await api("PUT", `/sites/${encodeURIComponent(id)}`, { body: payload, idem: true });
        if (draft) draft.clear();
        state.sites = [];
        toast(esNuevo ? "Sitio creado." : "Sitio actualizado.");
        go("#/sites");
      } catch (err) {
        const info = describeError(err);
        showFieldErrors(form, info.fields);
        toast(info.message, "error");
      }
    }

    const form = h("form", { class: "form", novalidate: true });
    form.append(
      field("Nombre", name, { required: true, id: "site-name", hint: "Entre 3 y 100 caracteres." }),
      field("Tipo", type, { id: "site-type", hint: "Blog para artículos; Landing para proyectos, eventos y certificaciones." }),
      field("Ruta de salida", output, { id: "site-output", hint: "Ruta absoluta del archivo .js que el CMS reescribe para este sitio." }),
      h("div", { class: "form-actions" },
        h("button", { type: "submit", class: "btn primary" }, esNuevo ? "Crear sitio" : "Guardar cambios"),
        h("span", { class: "spacer" }),
        h("a", { href: "#/sites", class: "btn" }, "Cancelar")
      )
    );
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      save();
    });

    const card = h("div", { class: "card" }, form);
    main.append(card);

    draft = attachDraft(main, form, draftStorageKey("sites", esNuevo ? null : id), {
      before: card,
      collect: () => ({ name: name.value, type: type.value, output_path: output.value }),
      restore: (values) => {
        if (typeof values.name === "string") name.value = values.name;
        if (values.type === "blog" || values.type === "landing") type.value = values.type;
        if (typeof values.output_path === "string") output.value = values.output_path;
      },
      reset: () => {
        name.value = (item && item.name) || "";
        type.value = (item && item.type) || "landing";
        output.value = (item && item.output_path) || "";
      },
    });
  }

  // ------------------------------------------------------------ métricas
  function deltaChip(current, previous, def) {
    current = Number(current) || 0;
    previous = Number(previous) || 0;
    if (!current && !previous) return h("span", { class: "delta flat" }, "Sin datos");
    if (!previous) return h("span", { class: "delta new" }, "Nuevo");
    const change = ((current - previous) / previous) * 100;
    if (Math.abs(change) < 0.05) return h("span", { class: "delta flat" }, "0 %");
    const good = def.lowerBetter ? change < 0 : change > 0;
    return h("span", { class: `delta ${good ? "good" : "bad"}` }, `${change > 0 ? "+" : ""}${change.toFixed(1)} %`);
  }

  function kpiGrid(data) {
    const grid = h("div", { class: "kpi-grid" });
    for (const def of KPI_DEFS) {
      const current = data.totals[def.key] || 0;
      const previous = data.previous[def.key] || 0;
      grid.append(h("div", { class: "kpi" },
        h("span", { class: "kpi-label" }, def.label),
        h("div", { class: "kpi-value" }, formatMetric(current, def.kind)),
        h("div", { class: "kpi-foot" }, deltaChip(current, previous, def), h("span", { class: "muted small" }, "vs. periodo anterior"))
      ));
    }
    return grid;
  }

  function realtimeCard(rt) {
    const visitors = h("strong", null, `${fmtInt(rt.visitors)} visitante${rt.visitors === 1 ? "" : "s"} en tiempo real`);
    const meta = h("p", { class: "muted small" }, `Últimos ${rt.minutes} min · ${fmtInt(rt.pageviews)} visitas · ${fmtInt(rt.views)} vistas de contenido`);
    if (rt.top && rt.top.length) meta.textContent += ` · ${rt.top.slice(0, 3).map((t) => t.title).join(", ")}`;
    const card = h("div", { class: "realtime" },
      h("span", { class: "pulse", "aria-hidden": "true" }),
      h("div", { class: "realtime-text" }, visitors, meta)
    );
    card._visitors = visitors;
    card._meta = meta;
    return card;
  }

  function startRealtime() {
    stopRealtime();
    const card = document.querySelector(".realtime");
    if (!card || !card._visitors) return;
    const m = state.metrics;
    state.realtimeTimer = setInterval(async () => {
      if (!document.body.contains(card)) {
        stopRealtime();
        return;
      }
      try {
        const rt = (await api("GET", "/analytics/realtime", { query: { site: m.site, minutes: 5 } })).data;
        card._visitors.textContent = `${fmtInt(rt.visitors)} visitante${rt.visitors === 1 ? "" : "s"} en tiempo real`;
        let text = `Últimos ${rt.minutes} min · ${fmtInt(rt.pageviews)} visitas · ${fmtInt(rt.views)} vistas de contenido`;
        if (rt.top && rt.top.length) text += ` · ${rt.top.slice(0, 3).map((t) => t.title).join(", ")}`;
        card._meta.textContent = text;
      } catch (_) { /* se reintenta en el siguiente ciclo */ }
    }, 20000);
  }

  function chartCard(data) {
    const m = state.metrics;
    const select = h("select", { class: "metric-select", "aria-label": "Métrica de la gráfica" },
      ...[["pageviews", "Visitas"], ["visitors", "Visitantes únicos"], ["views", "Vistas de contenido"], ["time_sec", "Tiempo"]]
        .map(([value, label]) => h("option", { value, selected: value === m.metric }, label))
    );
    const host = h("div");
    const draw = () => {
      host.innerHTML = "";
      host.append(renderLineChart(data.timeseries, m.metric));
    };
    select.addEventListener("change", () => {
      m.metric = select.value;
      draw();
    });
    draw();
    return h("div", { class: "card metrics-card" },
      h("div", { class: "card-head" },
        h("div", null,
          h("h2", null, "Evolución diaria"),
          h("p", { class: "muted small" }, `${formatDayLong(data.range.from)} — ${formatDayLong(data.range.to)}`)
        ),
        select
      ),
      host
    );
  }

  function topContentCard(data) {
    const m = state.metrics;
    const search = h("input", { type: "search", placeholder: "Buscar por título o categoría…", value: m.contentQuery, "aria-label": "Buscar contenido", style: "max-width: 240px" });
    const limit = h("select", { class: "metric-select", "aria-label": "Cantidad de contenido" },
      ...[5, 10, 25, 50].map((n) => h("option", { value: n, selected: n === m.contentLimit }, `${n} elementos`))
    );
    const tableWrap = h("div", { class: "table-wrap" });
    const table = h("table", { class: "metrics-table" });
    table.append(h("thead", null, h("tr", null,
      h("th", null, "Contenido"),
      h("th", null, "Sitio"),
      h("th", { class: "num" }, "Vistas"),
      h("th", { class: "num" }, "Impresiones"),
      h("th", { class: "num" }, "CTR"),
      h("th", { class: "num" }, "Tiempo")
    )));
    const tbody = h("tbody");
    table.append(tbody);
    tableWrap.append(table);

    function renderRows() {
      tbody.innerHTML = "";
      const q = m.contentQuery.trim().toLowerCase();
      const rows = (data.top_content || [])
        .filter((row) => !q || String(row.title || "").toLowerCase().includes(q) || String(row.category || "").toLowerCase().includes(q))
        .slice(0, m.contentLimit);
      if (!rows.length) {
        tbody.append(h("tr", null, h("td", { colspan: 6, class: "empty" }, q ? "Ningún contenido coincide con la búsqueda." : "Todavía no hay contenido medido.")));
        return;
      }
      for (const row of rows) {
        const tr = h("tr", { class: "clickable", tabindex: "0", role: "button", "aria-label": `Ver métricas de ${row.title}` },
          h("td", null, h("strong", null, row.title || row.content_id), row.category ? h("div", { class: "muted small" }, row.category) : null),
          h("td", null, h("span", { class: `badge site-${row.site}` }, row.site === "blog" ? "Blog" : "Landing")),
          h("td", { class: "num" }, fmtInt(row.views)),
          h("td", { class: "num" }, fmtInt(row.impressions)),
          h("td", { class: "num" }, fmtPct(row.ctr)),
          h("td", { class: "num" }, fmtDuration(row.avg_time_sec))
        );
        const open = () => openContentDetail(row);
        tr.addEventListener("click", open);
        tr.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); }
        });
        tbody.append(tr);
      }
    }

    search.addEventListener("input", debounce(() => {
      m.contentQuery = search.value;
      renderRows();
    }, 200));
    limit.addEventListener("change", () => {
      m.contentLimit = Number(limit.value);
      renderRows();
    });
    renderRows();

    return h("div", { class: "card metrics-card" },
      h("div", { class: "card-head" },
        h("div", null,
          h("h2", null, "Contenido más visto"),
          h("p", { class: "muted small" }, "Haz clic en una fila para ver su detalle.")
        ),
        h("div", { class: "metrics-actions" }, search, limit)
      ),
      tableWrap
    );
  }

  function trafficCard(data) {
    const m = state.metrics;
    const body = h("div");
    const barsBtn = h("button", { type: "button" }, "Barras");
    const donutBtn = h("button", { type: "button" }, "Dona");
    const segmented = h("div", { class: "segmented" }, barsBtn, donutBtn);

    function setView(view) {
      m.trafficView = view;
      barsBtn.classList.toggle("on", view === "bars");
      donutBtn.classList.toggle("on", view === "donut");
      body.innerHTML = "";
      if (!data.sources || !data.sources.length) {
        body.append(h("p", { class: "empty" }, "Sin fuentes de tráfico registradas."));
      } else if (view === "donut") {
        body.append(donutView(data.sources));
      } else {
        body.append(barList(data.sources));
      }
    }

    barsBtn.addEventListener("click", () => setView("bars"));
    donutBtn.addEventListener("click", () => setView("donut"));
    setView(m.trafficView);

    return h("div", { class: "card metrics-card" },
      h("div", { class: "card-head" },
        h("div", null,
          h("h2", null, "Fuentes de tráfico"),
          h("p", { class: "muted small" }, "De dónde llegan las visitas")
        ),
        segmented
      ),
      body
    );
  }

  function contentDetailCard(detail) {
    const m = state.metrics;
    const c = detail.content;
    const card = h("div", { class: "card metrics-card" });
    card.append(h("div", { class: "card-head" },
      h("div", null,
        h("h2", null, c.title || c.content_id),
        h("p", { class: "muted small" }, `${c.category || "Sin categoría"} · ${detail.range.from} — ${detail.range.to}`)
      ),
      h("div", { class: "metrics-actions" },
        h("span", { class: `badge site-${c.site}` }, c.site === "blog" ? "Blog" : "Landing"),
        btn("Cerrar detalle", () => { m.detail = null; render(); }, "small")
      )
    ));
    card.append(h("div", { class: "kpi-grid" },
      miniKpi("Vistas", fmtInt(c.views)),
      miniKpi("Impresiones", fmtInt(c.impressions)),
      miniKpi("CTR", fmtPct(c.ctr)),
      miniKpi("Tiempo medio", fmtDuration(c.avg_time_sec)),
      miniKpi("Scroll", `${fmtInt(c.scroll_pct)} %`),
      miniKpi("Clics", fmtInt(c.clicks))
    ));
    card.append(renderLineChart(detail.timeseries, "views"));
    card.append(h("div", { class: "panel-grid" },
      breakdownCard("Fuentes de tráfico", detail.sources, "Sin fuentes registradas."),
      breakdownCard("Dispositivos", detail.devices, "Sin dispositivos registrados.")
    ));
    return card;
  }

  async function viewMetricas() {
    const main = document.getElementById("main");
    const m = state.metrics;
    main.append(pageHead({ title: "Métricas", subtitle: "Rendimiento del blog y la landing" }));

    const tabs = h("div", { class: "tabs", role: "tablist", "aria-label": "Sitio" });
    for (const [value, label] of [["all", "Todo"], ["blog", "Blog"], ["landing", "Landing"]]) {
      tabs.append(h("a", {
        href: "#/metricas",
        "aria-current": value === m.site ? "page" : null,
        onclick: (e) => {
          e.preventDefault();
          if (m.site !== value) {
            m.site = value;
            m.detail = null;
            render();
          }
        },
      }, label));
    }

    const period = h("select", { class: "metric-select", "aria-label": "Periodo" },
      ...[["1", "Últimas 24 h"], ["7", "Últimos 7 días"], ["14", "Últimos 14 días"], ["28", "Últimos 28 días"], ["90", "Últimos 90 días"], ["365", "Último año"]]
        .map(([value, label]) => h("option", { value, selected: Number(value) === m.days }, label))
    );
    period.addEventListener("change", () => {
      m.days = Number(period.value);
      m.detail = null;
      render();
    });
    const exportLink = h("a", {
      class: "btn",
      href: `${API}/analytics/export.csv?site=${encodeURIComponent(m.site)}&days=${m.days}`,
      download: "",
    }, "Exportar CSV");
    main.append(h("div", { class: "metrics-toolbar" }, tabs, h("div", { class: "metrics-actions" }, period, exportLink)));

    let data;
    try {
      data = (await api("GET", "/analytics/overview", { query: { site: m.site, days: m.days } })).data;
    } catch (err) {
      main.append(errorBanner(err));
      return;
    }

    main.append(realtimeCard(data.realtime));
    main.append(kpiGrid(data));
    main.append(chartCard(data));
    if (m.detail) main.append(contentDetailCard(m.detail));
    main.append(topContentCard(data));
    main.append(trafficCard(data));
    main.append(h("div", { class: "panel-grid" },
      breakdownCard("Páginas", data.pages, "Sin páginas registradas."),
      breakdownCard("Categorías o tipos", data.categories, "Sin categorías registradas."),
      breakdownCard("Dispositivos", data.devices, "Sin dispositivos registrados."),
      breakdownCard("Navegadores", data.browsers, "Sin navegadores registrados.")
    ));
    startRealtime();
  }

  // ------------------------------------------------------------ rutas
  function parseHash() {
    const raw = window.location.hash.replace(/^#\/?/, "");
    const parts = raw.split("/").filter(Boolean);
    return { section: parts[0] || "blog", parts };
  }

  function setNav(section) {
    document.querySelectorAll("#nav a").forEach((link) => {
      if (link.dataset.section === section) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    });
  }

  async function render() {
    stopRealtime();
    const main = document.getElementById("main");
    const { section, parts } = parseHash();
    setNav(section);
    main.innerHTML = "";
    try {
      if (section === "blog") {
        if (parts[1] === "nuevo") await viewBlogForm(null);
        else if (parts[1] === "editar" && parts[2]) await viewBlogForm(parts[2]);
        else await viewBlogList();
      } else if (section === "landing") {
        const tipo = TIPOS[parts[1]] ? parts[1] : "projects";
        if (parts[2] === "nuevo") await viewLandingForm(tipo, null);
        else if (parts[2] === "editar" && parts[3]) await viewLandingForm(tipo, parts[3]);
        else await viewLandingList(tipo);
      } else if (section === "sites") {
        if (parts[1] === "nuevo") await viewSitesForm(null);
        else if (parts[1] === "editar" && parts[2]) await viewSitesForm(parts[2]);
        else await viewSitesList();
      } else if (section === "metricas") {
        await viewMetricas();
      } else {
        main.append(pageHead({ title: "Sección no encontrada" }), h("p", null, "Usa el menú de la izquierda."));
      }
    } catch (err) {
      main.append(errorBanner(err));
    }
  }

  async function init() {
    initTheme();
    window.addEventListener("hashchange", render);
    try {
      state.system = (await api("GET", "/system/status")).data || null;
    } catch (_) {
      state.system = null;
    }
    await render();
  }

  init();
})();
