(function () {
  const THEME_CODES = new Set([
    "midnight", "pure-black", "dark-blue", "ocean", "rose",
    "lavender", "emerald", "sunset", "cherry", "light"
  ]);
  const RTL_LANGUAGES = new Set(["ar", "he", "fa", "ur", "ps", "sd", "ug", "yi", "dv", "ks", "ckb"]);
  const LANGUAGE_ALIASES = {
    iw: "he", in: "id", ji: "yi", jw: "jv", sh: "sr",
    "zh-cn": "zh", "zh-sg": "zh", "zh-hans": "zh", "zh-tw": "zh-hant", "zh-hk": "zh-hant", "zh-mo": "zh-hant",
    "pt-br": "pt", "pt-pt": "pt", "en-us": "en", "en-gb": "en", "fil-ph": "fil",
    "nb-no": "nb", "nn-no": "nn", "no-no": "no", "sr-latn": "sr", "sr-cyrl": "sr",
    "az-latn": "az", "uz-latn": "uz", "ku-arab": "ckb"
  };
  const root = document.documentElement;
  const script = document.currentScript;
  const localeBase = script
    ? new URL("../i18n/", script.src).href
    : "/static/core/i18n/";

  function readCache(key) {
    try {
      return localStorage.getItem(key) || "";
    } catch {
      return "";
    }
  }

  function normalizeHex(value) {
    if (typeof value !== "string") return "";
    const trimmed = value.trim().toLowerCase();
    return /^#[0-9a-f]{6}$/.test(trimmed) ? trimmed : "";
  }

  function contrastColorFor(hex) {
    const value = normalizeHex(hex);
    if (!value) return "#ffffff";
    const channel = raw => {
      const ratio = raw / 255;
      return ratio <= 0.03928 ? ratio / 12.92 : Math.pow((ratio + 0.055) / 1.055, 2.4);
    };
    const r = parseInt(value.slice(1, 3), 16);
    const g = parseInt(value.slice(3, 5), 16);
    const b = parseInt(value.slice(5, 7), 16);
    const luminance = 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    const whiteContrast = 1.05 / (luminance + 0.05);
    const darkContrast = (luminance + 0.05) / 0.062;
    return darkContrast > whiteContrast ? "#140f1c" : "#ffffff";
  }

  function normalizeLanguage(code) {
    if (typeof code !== "string") return "";
    const value = code.trim().toLowerCase().replace(/_/g, "-");
    if (!value) return "";
    if (LANGUAGE_ALIASES[value]) return LANGUAGE_ALIASES[value];
    const base = value.split("-")[0];
    return LANGUAGE_ALIASES[base] || base;
  }

  function detectBrowserLanguage() {
    const candidates = [];
    if (Array.isArray(navigator.languages)) candidates.push(...navigator.languages);
    if (navigator.language) candidates.push(navigator.language);
    for (const candidate of candidates) {
      const normalized = normalizeLanguage(candidate);
      if (normalized) return normalized;
    }
    return "";
  }

  // Apply cached appearance before the page paints.
  const cachedTheme = readCache("skillupTheme");
  root.dataset.theme = THEME_CODES.has(cachedTheme) ? cachedTheme : "midnight";
  const cachedAccent = normalizeHex(readCache("skillupAccent"));
  if (cachedAccent) {
    root.style.setProperty("--accent-custom", cachedAccent);
    root.style.setProperty("--on-accent", contrastColorFor(cachedAccent));
    root.dataset.accent = cachedAccent;
  }

  const savedLanguage = normalizeLanguage(readCache("skillupLanguage"));
  const targetLanguage = savedLanguage || detectBrowserLanguage() || "en";
  root.lang = targetLanguage;
  root.dir = RTL_LANGUAGES.has(targetLanguage) ? "rtl" : "ltr";
  const availableLanguages = new Set(
    (root.dataset.availableLanguages || "en,uk").split(",").map(code => code.trim()).filter(Boolean)
  );
  const localeAvailable = targetLanguage === "en" || availableLanguages.has(targetLanguage);

  function interpolate(template, vars) {
    const text = String(template ?? "");
    if (!vars) return text;
    return text.replace(/\{(\w+)\}/g, (match, name) => (
      Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match
    ));
  }

  let messages = {};

  function t(key, vars) {
    return interpolate(messages[key] ?? key, vars);
  }

  async function fetchLocale(code) {
    try {
      const response = await fetch(`${localeBase}${encodeURIComponent(code)}.json`, { cache: "no-cache" });
      if (!response.ok) return {};
      const data = await response.json();
      return data && typeof data === "object" ? data : {};
    } catch {
      return {};
    }
  }

  function applyTranslations() {
    document.querySelectorAll("[data-i18n]").forEach(element => {
      const key = element.dataset.i18n;
      if (key) element.textContent = t(key);
    });
    document.querySelectorAll("[data-i18n-placeholder]").forEach(element => {
      element.setAttribute("placeholder", t(element.dataset.i18nPlaceholder));
    });
    document.querySelectorAll("[data-i18n-aria-label]").forEach(element => {
      element.setAttribute("aria-label", t(element.dataset.i18nAriaLabel));
    });
    document.querySelectorAll("[data-i18n-title]").forEach(element => {
      element.setAttribute("title", t(element.dataset.i18nTitle));
    });
    document.querySelectorAll("[data-i18n-alt]").forEach(element => {
      element.setAttribute("alt", t(element.dataset.i18nAlt));
    });
    const page = document.body?.dataset.authPage;
    if (page === "login") document.title = t("auth.login_doc_title");
    if (page === "register") document.title = t("auth.register_doc_title");
  }

  const domReady = document.readyState === "loading"
    ? new Promise(resolve => document.addEventListener("DOMContentLoaded", resolve, { once: true }))
    : Promise.resolve();

  Promise.all([fetchLocale("en"), localeAvailable && targetLanguage !== "en" ? fetchLocale(targetLanguage) : null])
    .then(([fallback, localized]) => {
      messages = targetLanguage === "en"
        ? fallback
        : { ...fallback, ...(localized || {}) };
      return domReady;
    })
    .then(applyTranslations)
    .catch(() => domReady.then(applyTranslations));
})();
