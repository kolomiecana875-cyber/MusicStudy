const defaultState = {
  xp: 200,
  tasks: [
    { id: 1, name: "Підготуватися до уроку", xp: 50, done: false, priority: "medium" },
    { id: 2, name: "Прочитати 20 сторінок", xp: 50, done: false, priority: "medium" },
    { id: 3, name: "Потренуватися 30 хвилин", xp: 50, done: false, priority: "medium" }
  ],
  studySeconds: 0,
  diary: { text: "", photo: "" },
  collection: []
};

const PRIORITY_VALUES = ["high", "medium", "low"];
const PRIORITY_ORDER = { high: 0, medium: 1, low: 2 };

const userId = JSON.parse(document.getElementById("skillup-user-id").textContent);
const stateStorageKey = `skillupState:${userId}`;
const photoApiUrl = document.getElementById("homePhotoCard").dataset.photoApi;
const packsApiUrl = document.body.dataset.packsApi;
const userRewardsApiUrl = document.body.dataset.userRewardsApi;
const progressApiUrl = document.body.dataset.progressApi;
const progressInitializeApiUrl = document.body.dataset.progressInitializeApi;
const tasksApiUrl = document.body.dataset.tasksApi;
const calendarApiUrl = document.body.dataset.calendarApi;
const userSettingsApiUrl = document.body.dataset.settingsApi;
const musicChatApiUrl = document.body.dataset.musicChatApi;
const csrfToken = document.querySelector("#csrfForm input[name=csrfmiddlewaretoken]").value;
let taskSortMode = localStorage.getItem(`skillupTaskSort:${userId}`) === "priority" ? "priority" : "default";
let calendarState = {
  year: null,
  month: null,
  today: null,
  days: [],
  stats: null,
  selectedDate: null,
  loading: false,
  error: ""
};
let calendarRequestId = 0;
let levelUpSoundEnabled = localStorage.getItem(`skillupLevelUpSound:${userId}`) !== "false";
let levelUpAudioContext = null;
let levelUpHideTimer = null;
let levelUpReturnFocus = null;
let state = loadState();
let timerSeconds = 0;
let timerId = null;
let pendingResult = null;
let activePack = null;
let activePackButton = null;
let ripPointerStart = null;
let ripOffset = 0;
let packDrawInProgress = false;
let homePhotoUrl = null;
let homePhotoPosition = { x: 50, y: 50 };
let serverRewards = [];
let displayedCollection = [];
let selectedAlbumKey = null;
let availablePacks = null;
let shopLoadError = "";
let tearAudioContext = null;
let packSoundEnabled = localStorage.getItem(`skillupPackSound:${userId}`) !== "false";
let musicChatHistory = [];
let motivationQueue = [];
let lastMotivationArtist = "";
let userSettingsLoaded = false;
let userSettingsLoadPromise = null;
const packCoverSourceCache = new Map();
const pendingTaskIds = new Set();

/* ------------------------------------------------------------------
   Interface preferences: themes, custom accent and i18n
   ------------------------------------------------------------------ */
const userPreferencesApiUrl = document.body.dataset.preferencesApi || "";
const i18nBaseUrl = document.body.dataset.i18nBase || "/static/core/i18n/";
const uiThemes = JSON.parse(document.getElementById("skillup-themes").textContent);
const uiLanguages = JSON.parse(document.getElementById("skillup-languages").textContent);
const uiAvailableLanguages = new Set(JSON.parse(document.getElementById("skillup-available-languages").textContent));
const initialPreferences = JSON.parse(document.getElementById("skillup-preferences").textContent);
const THEME_MAP = new Map(uiThemes.map(theme => [theme.code, theme]));
const LANGUAGE_MAP = new Map(uiLanguages.map(language => [language.code, language]));
const THEME_CACHE_KEY = "skillupTheme";
const ACCENT_CACHE_KEY = "skillupAccent";
const LANGUAGE_CACHE_KEY = "skillupLanguage";
const LANGUAGE_ALIASES = {
  iw: "he", in: "id", ji: "yi", jw: "jv", sh: "sr",
  "zh-cn": "zh", "zh-sg": "zh", "zh-hans": "zh", "zh-tw": "zh-hant", "zh-hk": "zh-hant", "zh-mo": "zh-hant",
  "pt-br": "pt", "pt-pt": "pt", "en-us": "en", "en-gb": "en", "fil-ph": "fil",
  "nb-no": "nb", "nn-no": "nn", "no-no": "no", "sr-latn": "sr", "sr-cyrl": "sr",
  "az-latn": "az", "uz-latn": "uz", "ku-arab": "ckb"
};
const DYNAMIC_I18N_IDS = new Set(["currentTrackTitle", "albumPlayerStatus"]);

function normalizeLanguage(code) {
  if (typeof code !== "string") return "";
  const value = code.trim().toLowerCase().replace(/_/g, "-");
  if (!value) return "";
  if (LANGUAGE_MAP.has(value)) return value;
  if (LANGUAGE_ALIASES[value]) return LANGUAGE_ALIASES[value];
  if (value.includes("-")) {
    const base = value.split("-")[0];
    if (LANGUAGE_MAP.has(base)) return base;
    if (base === "zh") return "zh";
  }
  return "";
}

function readPreviousLanguage() {
  try {
    const code = localStorage.getItem(`skillupPreviousLanguage:${userId}`) || "";
    return normalizeLanguage(code);
  } catch {
    return "";
  }
}

const i18n = {
  code: normalizeLanguage(document.documentElement.lang) || "en",
  manual: Boolean(initialPreferences.language),
  messages: {},
  fallback: {},
  rawLocales: new Map(),
  hasFullTranslation: true,
  requestId: 0,
  previousCode: readPreviousLanguage()
};

const preferencesState = {
  theme: THEME_MAP.has(initialPreferences.theme) ? initialPreferences.theme : "midnight",
  accent: ""
};
let localPreferencesDirty = false;
let accentPersistTimer = null;

function interpolate(template, vars) {
  const text = String(template ?? "");
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (match, name) => (
    Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match
  ));
}

function t(key, vars) {
  const raw = i18n.messages[key] ?? i18n.fallback[key] ?? key;
  return interpolate(raw, vars);
}

function tn(baseKey, count, vars = {}) {
  const locale = i18n.code || "en";
  let category = "other";
  try {
    category = new Intl.PluralRules(locale).select(count);
  } catch {
    category = count === 1 ? "one" : "other";
  }
  const candidates = [`${baseKey}_${category}`, `${baseKey}_other`];
  let raw;
  for (const candidate of candidates) {
    const value = i18n.messages[candidate] ?? i18n.fallback[candidate];
    if (value !== undefined) {
      raw = value;
      break;
    }
  }
  if (raw === undefined) raw = i18n.messages[baseKey] ?? i18n.fallback[baseKey] ?? baseKey;
  return interpolate(raw, { ...vars, count });
}

async function fetchLocaleFile(code) {
  try {
    const response = await fetch(`${i18nBaseUrl}${encodeURIComponent(code)}.json`, { cache: "no-cache" });
    if (!response.ok) return {};
    const data = await response.json();
    return data && typeof data === "object" ? data : {};
  } catch {
    return {};
  }
}

async function ensureFallbackLocale() {
  if (Object.keys(i18n.fallback).length) return;
  i18n.fallback = await fetchLocaleFile("en");
}

async function loadLocale(code) {
  await ensureFallbackLocale();
  if (i18n.rawLocales.has(code)) return i18n.rawLocales.get(code);
  if (code !== "en" && !uiAvailableLanguages.has(code)) {
    i18n.rawLocales.set(code, {});
    return {};
  }
  const raw = code === "en" ? i18n.fallback : await fetchLocaleFile(code);
  i18n.rawLocales.set(code, raw);
  return raw;
}

function formattingLocale() {
  return i18n.hasFullTranslation ? (i18n.code || "en") : "en";
}

function applyLocale(code, raw) {
  i18n.code = code;
  i18n.messages = code === "en" ? i18n.fallback : { ...i18n.fallback, ...raw };
  const totalKeys = Object.keys(i18n.fallback).length || 1;
  const translatedKeys = Object.keys(raw).length;
  i18n.hasFullTranslation = code === "en"
    || (uiAvailableLanguages.has(code) && translatedKeys >= Math.floor(totalKeys * 0.9));
}

function applyTranslations(root = document) {
  root.querySelectorAll("[data-i18n]").forEach(element => {
    if (DYNAMIC_I18N_IDS.has(element.id)) return;
    if (element.id === "motivationQuote" && element.dataset.i18nSkip === "true") return;
    const key = element.dataset.i18n;
    if (!key) return;
    element.textContent = t(key);
  });
  root.querySelectorAll("[data-i18n-placeholder]").forEach(element => {
    element.setAttribute("placeholder", t(element.dataset.i18nPlaceholder));
  });
  root.querySelectorAll("[data-i18n-aria-label]").forEach(element => {
    element.setAttribute("aria-label", t(element.dataset.i18nAriaLabel));
  });
  root.querySelectorAll("[data-i18n-title]").forEach(element => {
    element.setAttribute("title", t(element.dataset.i18nTitle));
  });
  root.querySelectorAll("[data-i18n-alt]").forEach(element => {
    element.setAttribute("alt", t(element.dataset.i18nAlt));
  });
}

function applyLanguageDocumentAttributes() {
  const language = LANGUAGE_MAP.get(i18n.code);
  document.documentElement.lang = i18n.code;
  document.documentElement.dir = language?.dir === "rtl" ? "rtl" : "ltr";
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

function updatePreferenceCache() {
  try {
    localStorage.setItem(THEME_CACHE_KEY, preferencesState.theme);
    localStorage.setItem(ACCENT_CACHE_KEY, preferencesState.accent || "");
    localStorage.setItem(LANGUAGE_CACHE_KEY, i18n.code);
  } catch {
    /* storage can be unavailable in private mode */
  }
}

function normalizeHex(value) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim().toLowerCase();
  return /^#[0-9a-f]{6}$/.test(trimmed) ? trimmed : "";
}

function hexToRgb(hex) {
  const value = normalizeHex(hex);
  if (!value) return null;
  return {
    r: parseInt(value.slice(1, 3), 16),
    g: parseInt(value.slice(3, 5), 16),
    b: parseInt(value.slice(5, 7), 16)
  };
}

function relativeLuminance({ r, g, b }) {
  const channel = value => {
    const ratio = value / 255;
    return ratio <= 0.03928 ? ratio / 12.92 : Math.pow((ratio + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrastColorFor(hex) {
  const rgb = hexToRgb(hex);
  if (!rgb) return "#ffffff";
  const luminance = relativeLuminance(rgb);
  const whiteContrast = 1.05 / (luminance + 0.05);
  const darkContrast = (luminance + 0.05) / 0.062;
  return darkContrast > whiteContrast ? "#140f1c" : "#ffffff";
}

function applyThemeVisual(code) {
  const theme = THEME_MAP.get(code) || THEME_MAP.get("midnight");
  preferencesState.theme = theme.code;
  document.documentElement.dataset.theme = theme.code;
}

function applyAccentVisual(hex) {
  const accent = normalizeHex(hex);
  const root = document.documentElement;
  if (accent) {
    root.style.setProperty("--accent-custom", accent);
    root.style.setProperty("--on-accent", contrastColorFor(accent));
    root.dataset.accent = accent;
  } else {
    root.style.removeProperty("--accent-custom");
    root.style.removeProperty("--on-accent");
    delete root.dataset.accent;
  }
}

function renderThemeCards() {
  const activeTheme = preferencesState.theme;
  document.querySelectorAll("[data-theme-card]").forEach(card => {
    const code = card.dataset.themeCard;
    const selected = code === activeTheme;
    card.setAttribute("aria-checked", String(selected));
    const themeInfo = THEME_MAP.get(code);
    if (themeInfo) {
      const name = t(themeInfo.name_key);
      const description = t(themeInfo.desc_key);
      card.setAttribute("aria-label", description ? `${name} — ${description}` : name);
    }
  });
  const theme = THEME_MAP.get(activeTheme) || THEME_MAP.get("midnight");
  const shownAccent = preferencesState.accent || theme.accent;
  const accentInput = document.getElementById("settingsAccentColor");
  const accentOutput = document.getElementById("settingsAccentValue");
  if (accentInput) accentInput.value = shownAccent;
  if (accentOutput) accentOutput.textContent = shownAccent.toUpperCase();
}

async function savePreferences(payload) {
  if (!userPreferencesApiUrl) return null;
  let response;
  try {
    response = await fetch(userPreferencesApiUrl, {
      method: "POST",
      headers: {
        "X-CSRFToken": csrfToken,
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify(payload)
    });
  } catch {
    const error = new Error(t("errors.preferences"));
    setSettingsStatus(error.message, true);
    throw error;
  }
  let data = {};
  try {
    data = await response.json();
  } catch {
    data = {};
  }
  if (!response.ok) {
    const error = new Error(t(response.status === 400 ? "errors.invalid_preferences" : "errors.preferences"));
    setSettingsStatus(error.message, true);
    throw error;
  }
  return data;
}

function setTheme(code, { persist = true } = {}) {
  if (!THEME_MAP.has(code)) return;
  localPreferencesDirty = true;
  applyThemeVisual(code);
  renderThemeCards();
  updatePreferenceCache();
  if (persist) savePreferences({ theme: code }).catch(() => {});
}

function setAccent(hex, { persist = true } = {}) {
  localPreferencesDirty = true;
  preferencesState.accent = normalizeHex(hex) || "";
  applyAccentVisual(preferencesState.accent);
  renderThemeCards();
  updatePreferenceCache();
  if (persist) savePreferences({ accent_color: preferencesState.accent }).catch(() => {});
}

function resetThemeToDefault() {
  clearTimeout(accentPersistTimer);
  localPreferencesDirty = true;
  preferencesState.accent = "";
  applyThemeVisual("midnight");
  applyAccentVisual("");
  const appearanceSelect = document.getElementById("settingsAppearance");
  if (appearanceSelect) appearanceSelect.value = "violet";
  document.documentElement.dataset.appearance = "violet";
  renderThemeCards();
  updatePreferenceCache();
  setSettingsStatus("");
  savePreferences({ theme: "midnight", accent_color: "" }).catch(() => {});
}

function renderLanguageSettings() {
  const list = document.getElementById("settingsLanguageList");
  if (!list) return;
  const searchInput = document.getElementById("languageSearch");
  const empty = document.getElementById("languageEmpty");
  const currentLabel = document.getElementById("currentLanguageLabel");
  const fallbackNote = document.getElementById("languageFallbackNote");
  const previousButton = document.getElementById("restorePreviousLanguage");
  const current = LANGUAGE_MAP.get(i18n.code);

  if (currentLabel) {
    currentLabel.textContent = current ? `${current.native} — ${current.english}` : i18n.code.toUpperCase();
    currentLabel.lang = i18n.code;
  }
  if (fallbackNote) fallbackNote.hidden = i18n.hasFullTranslation;

  if (previousButton) {
    const previous = i18n.previousCode ? LANGUAGE_MAP.get(i18n.previousCode) : null;
    const showPrevious = Boolean(previous && previous.code !== i18n.code);
    previousButton.hidden = !showPrevious;
    if (showPrevious) {
      previousButton.textContent = t("settings.language_prev");
      previousButton.title = previous.native;
      previousButton.setAttribute("aria-label", t("settings.language_prev_aria", { language: previous.native }));
    }
  }

  const query = (searchInput?.value || "").trim();
  const fold = value => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase();
  const foldedQuery = fold(query);
  const scrollTop = list.scrollTop;
  const fragment = document.createDocumentFragment();
  let visibleCount = 0;
  uiLanguages.forEach(language => {
    const haystack = `${language.native} ${language.english} ${language.code}`;
    if (foldedQuery && !fold(haystack).includes(foldedQuery)) return;
    visibleCount += 1;
    const option = document.createElement("button");
    option.type = "button";
    option.className = "language-option";
    option.dataset.languageCode = language.code;
    option.setAttribute("role", "option");
    const selected = language.code === i18n.code;
    option.setAttribute("aria-selected", String(selected));
    option.title = language.english;
    const native = document.createElement("span");
    native.className = "language-option-native";
    native.lang = language.code;
    native.dir = language.dir || "ltr";
    native.textContent = language.native;
    const english = document.createElement("span");
    english.className = "language-option-english";
    english.lang = "en";
    english.textContent = language.english === language.native ? language.code.toUpperCase() : language.english;
    option.append(native, english);
    option.addEventListener("click", () => selectLanguage(language.code));
    fragment.appendChild(option);
  });
  list.replaceChildren(fragment);
  list.scrollTop = scrollTop;
  if (empty) empty.hidden = visibleCount > 0;
}

function renderCalendarWeekdays() {
  const container = document.getElementById("calendarWeekdays");
  if (!container) return;
  const locale = formattingLocale();
  let labels;
  try {
    const formatter = new Intl.DateTimeFormat(locale, { weekday: "short" });
    labels = Array.from({ length: 7 }, (_, index) => formatter.format(new Date(2024, 0, 1 + index)));
  } catch {
    labels = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  }
  container.replaceChildren(...labels.map(label => {
    const span = document.createElement("span");
    span.textContent = label;
    return span;
  }));
}

async function changeLanguage(code, { persist = true, manual = true } = {}) {
  const normalized = normalizeLanguage(code) || "en";
  const changed = normalized !== i18n.code;
  if (changed) {
    i18n.previousCode = i18n.code;
    try {
      localStorage.setItem(`skillupPreviousLanguage:${userId}`, i18n.previousCode);
    } catch {
      /* ignore storage errors */
    }
  }
  const requestId = ++i18n.requestId;
  const raw = await loadLocale(normalized);
  if (requestId !== i18n.requestId) return;
  if (manual) {
    i18n.manual = true;
    localPreferencesDirty = true;
  }
  applyLocale(normalized, raw);
  applyTranslations();
  applyLanguageDocumentAttributes();
  updatePreferenceCache();
  refreshLocalizedUI();
  setSettingsStatus("");
  if (persist && manual) {
    try {
      await savePreferences({ language: normalized });
    } catch {
      /* status message is already shown by savePreferences */
    }
  }
  renderLanguageSettings();
}

function selectLanguage(code) {
  const normalized = normalizeLanguage(code);
  if (!normalized) return;
  setSettingsStatus("");
  return changeLanguage(normalized, { persist: true, manual: true });
}

async function initInterfacePreferences() {
  const theme = THEME_MAP.has(initialPreferences.theme) ? initialPreferences.theme : "midnight";
  preferencesState.theme = theme;
  preferencesState.accent = normalizeHex(initialPreferences.accent_color) || "";
  applyThemeVisual(theme);
  applyAccentVisual(preferencesState.accent);
  let language = i18n.code;
  if (!i18n.manual) {
    language = detectBrowserLanguage() || i18n.code || "en";
  }
  const raw = await loadLocale(language);
  applyLocale(language, raw);
  if (i18n.manual) localPreferencesDirty = false;
  applyTranslations();
  applyLanguageDocumentAttributes();
  updatePreferenceCache();
}

function refreshLocalizedUI() {
  renderAll();
  renderCalendarWeekdays();
  if (calendarState.year) renderCalendar();
  else renderCalendarControls();
  updateTimerDisplays();
  refreshAlbumPlayerTexts();
  renderPackSoundToggle();
  renderLevelUpSoundToggle();
  renderThemeCards();
  renderLanguageSettings();
  const chatToggle = document.getElementById("toggleMusicChat");
  if (chatToggle) chatToggle.textContent = t(musicChatPanel.hidden ? "diary.open_ai" : "diary.collapse_chat");
  const welcome = musicChatMessages.querySelector(".music-chat-bubble.assistant");
  if (welcome && musicChatMessages.children.length === 1) welcome.textContent = t("diary.chat_welcome");
  if (calendarState.loading) setCalendarStatus(t("calendar.loading_activity"));
  else if (calendarState.error) setCalendarStatus(t("calendar.load_error", { error: calendarState.error }), true);
  else setCalendarStatus("");
}

function setupPreferenceControls() {
  const themeGrid = document.getElementById("settingsThemeGrid");
  themeGrid?.addEventListener("click", event => {
    const card = event.target.closest("[data-theme-card]");
    if (card) setTheme(card.dataset.themeCard);
  });
  themeGrid?.addEventListener("keydown", event => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    const cards = [...themeGrid.querySelectorAll("[data-theme-card]")];
    const index = cards.indexOf(document.activeElement);
    if (index < 0) return;
    event.preventDefault();
    const offset = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : -1;
    const next = cards[(index + offset + cards.length) % cards.length];
    next.focus();
    setTheme(next.dataset.themeCard);
  });

  const accentInput = document.getElementById("settingsAccentColor");
  accentInput?.addEventListener("input", () => {
    preferencesState.accent = normalizeHex(accentInput.value) || "";
    localPreferencesDirty = true;
    applyAccentVisual(preferencesState.accent);
    renderThemeCards();
    updatePreferenceCache();
    clearTimeout(accentPersistTimer);
    accentPersistTimer = window.setTimeout(() => {
      savePreferences({ accent_color: preferencesState.accent }).catch(() => {});
    }, 250);
  });
  accentInput?.addEventListener("change", () => {
    clearTimeout(accentPersistTimer);
    preferencesState.accent = normalizeHex(accentInput.value) || "";
    localPreferencesDirty = true;
    applyAccentVisual(preferencesState.accent);
    renderThemeCards();
    updatePreferenceCache();
    savePreferences({ accent_color: preferencesState.accent }).catch(() => {});
  });
  document.getElementById("resetThemeButton")?.addEventListener("click", resetThemeToDefault);
  document.getElementById("languageSearch")?.addEventListener("input", renderLanguageSettings);
  document.getElementById("restorePreviousLanguage")?.addEventListener("click", () => {
    if (i18n.previousCode) changeLanguage(i18n.previousCode);
  });
}
const motivationSpeeches = [
  {
    id: "beyonce-grammys-2025",
    summary: "Бейонсе говорить про те, як жанрові рамки можуть стримувати митців. Її головна думка — наполегливо йти за тим, що справді захоплює, навіть коли інші сумніваються.",
    artist: "Бейонсе",
    event: "Grammy Awards",
    year: 2025,
    source: "Текст промови, ELLE",
    url: "https://www.elle.com/culture/celebrities/a63562668/beyonce-speech-grammys-2025-transcript/"
  },
  {
    id: "taylor-swift-nyu-2022",
    summary: "У випускній промові Тейлор нагадує, що помилки й невдалі рішення — неминуча частина дорослішання. Вона закликає не вимагати від себе бездоганності та вчитися рухатися далі.",
    artist: "Тейлор Свіфт",
    event: "Випускна промова NYU",
    year: 2022,
    source: "Відео промови",
    url: "https://www.youtube.com/watch?v=OBG50aoUwlI"
  },
  {
    id: "rihanna-harvard-2017",
    summary: "Ріанна зосереджується на співчутті та допомозі іншим: для доброго вчинку не потрібні слава чи великі статки. Навіть невеликий крок може стати для когось важливою підтримкою.",
    artist: "Ріанна",
    event: "Harvard Humanitarian of the Year",
    year: 2017,
    source: "Відео промови",
    url: "https://www.youtube.com/watch?v=LUrfSjtmUak"
  },
  {
    id: "lady-gaga-yale-2015",
    summary: "У розмові про емоційне здоров’я Леді Гага ділиться тим, як важливо не втрачати себе під тиском очікувань. Переказ нагадує: турбота про внутрішній стан — не слабкість, а необхідна опора.",
    artist: "Леді Гага",
    event: "Emotion Revolution, Yale",
    year: 2015,
    source: "Відео виступу",
    url: "https://www.youtube.com/watch?v=oLnYSHo7u7s"
  },
  {
    id: "madonna-billboard-2016",
    summary: "Мадонна говорить про перешкоди, з якими стикаються жінки в музичній індустрії, та про ціну власного голосу. Її виступ — про стійкість і право не підлаштовуватися під чужі обмеження.",
    artist: "Мадонна",
    event: "Billboard Women in Music",
    year: 2016,
    source: "Відео промови",
    url: "https://www.youtube.com/watch?v=c6Xgbh2E0NM"
  },
  {
    id: "selena-gomez-billboard-2017",
    summary: "Селена Гомес присвячує слова вдячності людям, які підтримували її у складний період. У промові звучить думка про силу вразливості, дружби та прийняття допомоги.",
    artist: "Селена Гомес",
    event: "Billboard Women in Music",
    year: 2017,
    source: "Відео промови",
    url: "https://www.youtube.com/watch?v=bMrRN99DYKU"
  },
  {
    id: "ariana-grande-billboard-2018",
    summary: "Аріана Гранде говорить про особисті труднощі, які не зникають разом із професійним успіхом. Її виступ підтримує ідею, що можна переживати складний час і водночас продовжувати будувати власне життя.",
    artist: "Аріана Гранде",
    event: "Billboard Women in Music",
    year: 2018,
    source: "Відео промови",
    url: "https://www.youtube.com/watch?v=BE9GDcQEIlk"
  },
  {
    id: "billie-eilish-billboard-2019",
    summary: "Біллі Айліш говорить про власний шлях і тиск публічної уваги. Її виступ нагадує, що чужі оцінки не мають визначати твою самооцінку чи творчий вибір.",
    artist: "Біллі Айліш",
    event: "Billboard Women in Music",
    year: 2019,
    source: "Відео промови",
    url: "https://www.youtube.com/watch?v=I0L1MYciVuw"
  },
  {
    id: "kesha-billboard-2016",
    summary: "Кеша приймає відзнаку після непростого періоду в кар’єрі й говорить про пошук власного голосу. Її промова — про стійкість і людей, які допомагають не здаватися.",
    artist: "Кеша",
    event: "Billboard Women in Music — Trailblazer Award",
    year: 2016,
    source: "Відео промови",
    url: "https://www.youtube.com/watch?v=XvsdyLbPsr8"
  },
  {
    id: "halsey-billboard-2016",
    summary: "Гелсі ділиться гордістю за створене й підтримує право молодих жінок на власні амбіції. Її слова нагадують цінувати власний шлях, навіть якщо він не схожий на чужий.",
    artist: "Гелсі",
    event: "Billboard Women in Music — Rising Star",
    year: 2016,
    source: "Відео промови",
    url: "https://www.youtube.com/watch?v=7_c2XNJZMYw"
  },
  {
    id: "alessia-cara-billboard-2016",
    summary: "Алессія Кара говорить про те, що труднощі й упередження не повинні зменшувати віру у власні здібності. Її виступ заохочує перетворювати перешкоди на привід рухатися далі.",
    artist: "Алессія Кара",
    event: "Billboard Women in Music — Rulebreaker Award",
    year: 2016,
    source: "Відео промови",
    url: "https://www.youtube.com/watch?v=eBgwfRjqVZs"
  },
  {
    id: "dua-lipa-grammys-2019",
    summary: "Дуа Ліпа приймає нагороду за прорив і дякує тим, хто допоміг їй дійти до цього моменту. Її шлях нагадує, що велика ціль складається з наполегливої праці та підтримки.",
    artist: "Дуа Ліпа",
    event: "Grammy Awards — Best New Artist",
    year: 2019,
    source: "Відео промови",
    url: "https://www.youtube.com/watch?v=F3jA5woMR6k"
  },
  {
    id: "olivia-rodrigo-billboard-2022",
    summary: "Олівія Родріго звертається до молодих жінок, які шукають свій шлях у творчості. Її виступ — про сміливість пробувати, довіряти власним ідеям і не чекати на дозвіл бути почутою.",
    artist: "Олівія Родріго",
    event: "Billboard Women in Music",
    year: 2022,
    source: "Відео промови",
    url: "https://www.youtube.com/watch?v=z8_DeQNGnQk"
  },
  {
    id: "michael-jackson-oxford-2001",
    summary: "У промові в Oxford Union Майкл Джексон зосереджується на співчутті, турботі про дітей і відповідальності дорослих. Її мотив — починати зміни з конкретної уваги до людей поруч.",
    artist: "Майкл Джексон",
    event: "Oxford Union",
    year: 2001,
    source: "Відео промови",
    url: "https://www.youtube.com/watch?v=z-8lZB0OP5s"
  }
];

function getPackCoverSource(url) {
  if (!url) return Promise.resolve("");
  if (packCoverSourceCache.has(url)) return packCoverSourceCache.get(url);

  const sourcePromise = (async () => {
    const image = new Image();
    image.src = url;
    await image.decode();

    const scale = Math.min(1, 1200 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("Не вдалося обробити обкладинку паку.");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);

    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    for (let index = 0; index < pixels.data.length; index += 4) {
      const red = pixels.data[index];
      const green = pixels.data[index + 1];
      const blue = pixels.data[index + 2];
      const lightest = Math.max(red, green, blue);
      const darkest = Math.min(red, green, blue);
      const brightness = (red + green + blue) / 3;
      if (brightness > 208 && lightest - darkest < 34) {
        const opacity = Math.max(0, Math.min(1, (250 - brightness) / 42));
        pixels.data[index + 3] = Math.round(pixels.data[index + 3] * opacity);
      }
    }
    context.putImageData(pixels, 0, 0);
    return canvas.toDataURL("image/png");
  })().catch(error => {
    console.warn("Обкладинку паку показано без видалення світлого фону:", error);
    return url;
  });

  packCoverSourceCache.set(url, sourcePromise);
  return sourcePromise;
}

function preparePackCover(imageElement, url) {
  getPackCoverSource(url).then(source => {
    if (imageElement.isConnected) imageElement.src = source;
  });
}

function playPackTearSound() {
  if (!packSoundEnabled) return;
  const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextConstructor) return;

  try {
    tearAudioContext = tearAudioContext || new AudioContextConstructor();
    const play = () => {
      const context = tearAudioContext;
      const duration = 0.28;
      const buffer = context.createBuffer(1, Math.floor(context.sampleRate * duration), context.sampleRate);
      const samples = buffer.getChannelData(0);
      for (let index = 0; index < samples.length; index += 1) {
        const fade = 1 - index / samples.length;
        samples[index] = (Math.random() * 2 - 1) * fade;
      }

      const source = context.createBufferSource();
      const filter = context.createBiquadFilter();
      const volume = context.createGain();
      source.buffer = buffer;
      filter.type = "bandpass";
      filter.frequency.setValueAtTime(2400, context.currentTime);
      filter.frequency.exponentialRampToValueAtTime(650, context.currentTime + duration);
      filter.Q.value = 0.7;
      volume.gain.setValueAtTime(0.001, context.currentTime);
      volume.gain.exponentialRampToValueAtTime(0.22, context.currentTime + 0.025);
      volume.gain.exponentialRampToValueAtTime(0.001, context.currentTime + duration);
      source.connect(filter);
      filter.connect(volume);
      volume.connect(context.destination);
      source.start();
      source.stop(context.currentTime + duration);
    };

    if (tearAudioContext.state === "suspended") {
      tearAudioContext.resume().then(play).catch(error => {
        console.warn("Браузер заблокував звук розпакування:", error);
      });
    } else {
      play();
    }
  } catch (error) {
    console.warn("Звук розпакування недоступний у цьому браузері:", error);
  }
}

function normalizeTask(task) {
  return {
    ...task,
    priority: PRIORITY_VALUES.includes(task.priority) ? task.priority : "medium"
  };
}

function loadState() {
  try {
    const stored = { ...defaultState, ...JSON.parse(localStorage.getItem(stateStorageKey)) };
    return {
      ...stored,
      tasks: Array.isArray(stored.tasks) ? stored.tasks.map(normalizeTask) : structuredClone(defaultState.tasks)
    };
  } catch {
    return structuredClone(defaultState);
  }
}

function persistState() {
  localStorage.setItem(stateStorageKey, JSON.stringify(state));
}

function applyProgress(progress) {
  state.xp = progress.xp;
  state.tasks = (progress.tasks || []).map(normalizeTask);
  persistState();
  renderAll();
  refreshCalendar();
}

async function loadProgress() {
  const response = await fetch(progressApiUrl, { headers: { Accept: "application/json" } });
  let progress = await response.json();
  if (!response.ok) throw new Error(t("errors.load_progress"));
  if (!progress.initialized) {
    const initialized = await fetch(progressInitializeApiUrl, {
      method: "POST",
      headers: {
        "X-CSRFToken": csrfToken,
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify({ xp: state.xp, tasks: state.tasks })
    });
    progress = await initialized.json();
    if (!initialized.ok) throw new Error(t("errors.transfer_progress"));
  }
  applyProgress(progress);
}

function saveState() {
  persistState();
  renderAll();
}

function showHomePhotoError(message) {
  document.getElementById("homePhotoError").textContent = message;
}

function renderHomePhoto() {
  const emptyState = document.getElementById("homePhotoEmpty");
  const content = document.getElementById("homePhotoContent");
  const image = document.getElementById("homePhotoImage");
  emptyState.hidden = Boolean(homePhotoUrl);
  content.hidden = !homePhotoUrl;
  if (homePhotoUrl) image.src = homePhotoUrl;
  image.style.objectPosition = `${homePhotoPosition.x}% ${homePhotoPosition.y}%`;
  document.getElementById("photoPositionX").value = homePhotoPosition.x;
  document.getElementById("photoPositionY").value = homePhotoPosition.y;
}

async function loadHomePhoto() {
  const response = await fetch(photoApiUrl, { headers: { Accept: "application/json" } });
  const record = await response.json();
  if (!response.ok) throw new Error(t("errors.load_photo"));
  homePhotoUrl = record.image;
  homePhotoPosition = {
    x: Number.isFinite(record.x) ? record.x : 50,
    y: Number.isFinite(record.y) ? record.y : 50
  };
  renderHomePhoto();
}

async function storeHomePhoto(file) {
  const supportedTypes = ["image/jpeg", "image/png", "image/webp"];
  if (!supportedTypes.includes(file.type)) {
    showHomePhotoError(t("photo.supported_types"));
    return;
  }
  const formData = new FormData();
  formData.append("image", file);
  formData.append("x", homePhotoPosition.x);
  formData.append("y", homePhotoPosition.y);
  document.getElementById("photoSaveStatus").textContent = t("photo.status_uploading");
  try {
    const response = await fetch(photoApiUrl, {
      method: "POST",
      headers: { "X-CSRFToken": csrfToken, Accept: "application/json" },
      body: formData
    });
    const record = await response.json();
    if (!response.ok) throw new Error(t("errors.save_photo"));
    homePhotoUrl = record.image;
    homePhotoPosition = { x: record.x, y: record.y };
    showHomePhotoError("");
    document.getElementById("photoSaveStatus").textContent = t("home.photo_saved");
    renderHomePhoto();
  } catch (error) {
    document.getElementById("photoSaveStatus").textContent = t("photo.status_save_failed");
    showHomePhotoError(t("photo.error_save", { error: error.message }));
  }
}

async function saveHomePhotoPosition() {
  if (!homePhotoUrl) return;
  try {
    const response = await fetch(photoApiUrl, {
      method: "POST",
      headers: {
        "X-CSRFToken": csrfToken,
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify(homePhotoPosition)
    });
    const record = await response.json();
    if (!response.ok) throw new Error(t("errors.save_photo_position"));
    homePhotoPosition = { x: record.x, y: record.y };
    document.getElementById("photoSaveStatus").textContent = t("photo.status_position_saved");
    showHomePhotoError("");
  } catch (error) {
    document.getElementById("photoSaveStatus").textContent = t("photo.status_position_failed");
    showHomePhotoError(t("photo.error_save", { error: error.message }));
  }
}

async function removeHomePhoto() {
  try {
    const response = await fetch(photoApiUrl, {
      method: "DELETE",
      headers: { "X-CSRFToken": csrfToken, Accept: "application/json" }
    });
    const result = await response.json();
    if (!response.ok) throw new Error(t("errors.delete_photo"));
    homePhotoUrl = null;
    homePhotoPosition = { x: 50, y: 50 };
    document.getElementById("homePhotoInput").value = "";
    document.getElementById("photoSaveStatus").textContent = t("home.photo_saved");
    showHomePhotoError("");
    renderHomePhoto();
  } catch (error) {
    showHomePhotoError(t("photo.error_delete", { error: error.message }));
  }
}

function setSettingsStatus(message, isError = false) {
  const status = document.getElementById("settingsStatus");
  status.textContent = message;
  status.classList.toggle("error", isError);
}

function applySettingsAppearance(appearance) {
  document.documentElement.dataset.appearance = appearance === "indigo" ? "indigo" : "violet";
}

function addSettingsInterest(value, checked = true) {
  const list = document.getElementById("settingsInterests");
  const existing = [...list.querySelectorAll('input[name="interests"]')]
    .find(input => input.value.toLocaleLowerCase() === value.toLocaleLowerCase());
  if (existing) {
    existing.checked = checked;
    return;
  }

  const label = document.createElement("label");
  label.className = "settings-interest";
  const input = document.createElement("input");
  input.type = "checkbox";
  input.name = "interests";
  input.value = value;
  input.checked = checked;
  const text = document.createElement("span");
  text.textContent = value;
  label.append(input, text);
  list.appendChild(label);
}

function loadUserSettings() {
  if (userSettingsLoaded) return Promise.resolve();
  if (!userSettingsLoadPromise) {
    userSettingsLoadPromise = (async () => {
      setSettingsStatus(t("settings.loading"));
      const response = await fetch(userSettingsApiUrl, { headers: { Accept: "application/json" } });
      const settings = await response.json();
      if (!response.ok) throw new Error(t("errors.load_settings"));

      document.getElementById("settingsFirstName").value = settings.profile.first_name;
      document.getElementById("settingsLastName").value = settings.profile.last_name;
      document.getElementById("settingsEmail").value = settings.profile.email;
      document.getElementById("settingsWeeklySummary").checked = settings.preferences.weekly_summary;
      document.getElementById("settingsStudyReminders").checked = settings.preferences.study_reminders;
      document.getElementById("settingsAppearance").value = settings.preferences.appearance;
      document.querySelectorAll('#settingsInterests input[name="interests"]').forEach(input => {
        input.checked = settings.preferences.interests.includes(input.value);
      });
      settings.preferences.interests.forEach(interest => addSettingsInterest(interest));
      applySettingsAppearance(settings.preferences.appearance);
      if (!localPreferencesDirty) {
        const preferences = settings.preferences;
        if (preferences.theme && THEME_MAP.has(preferences.theme) && preferences.theme !== preferencesState.theme) {
          applyThemeVisual(preferences.theme);
        }
        const serverAccent = normalizeHex(preferences.accent_color) || "";
        if (serverAccent !== preferencesState.accent) {
          preferencesState.accent = serverAccent;
          applyAccentVisual(serverAccent);
        }
        renderThemeCards();
        if (preferences.language && preferences.language !== i18n.code) {
          await changeLanguage(preferences.language, { persist: false, manual: true });
          localPreferencesDirty = false;
        }
      }
      userSettingsLoaded = true;
      setSettingsStatus("");
    })().catch(error => {
      userSettingsLoadPromise = null;
      throw error;
    });
  }
  return userSettingsLoadPromise;
}

function showPage(page) {
  document.querySelectorAll(".page").forEach(el => el.classList.toggle("active", el.id === page));
  document.querySelectorAll(".nav-item").forEach(el => el.classList.toggle("active", el.dataset.page === page));
  if (page === "settings") {
    loadUserSettings().catch(error => setSettingsStatus(error.message, true));
  }
}

function navigate(page) {
  showPage(page);
  if (window.location.hash !== `#${page}`) window.location.hash = page;
}

window.addEventListener("hashchange", () => {
  const page = window.location.hash.replace("#", "");
  if (document.getElementById(page)) showPage(page);
});

function getLevel() {
  return Math.floor(state.xp / 500) + 1;
}

function renderAll() {
  const level = getLevel();
  const levelXp = state.xp % 500;
  document.getElementById("levelText").textContent = t("home.level", { level });
  document.getElementById("xpText").textContent = t("home.xp_progress", { xp: levelXp });
  document.getElementById("xpProgress").style.width = `${levelXp / 5}%`;
  document.querySelector(".home-header .progress").setAttribute("aria-valuenow", levelXp);
  document.getElementById("shopXp").textContent = `${state.xp} XP`;
  renderTasks();
  renderShop();
  renderCollection();
  document.getElementById("diaryText").value = state.diary.text;
  renderDiaryPreview();
  renderHomePhoto();
  renderHomeStats();
}

function renderHomeStats() {
  const totalMinutes = Math.floor(Math.max(0, Number(state.studySeconds) || 0) / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  document.getElementById("studyTimeStat").textContent = hours
    ? t("stats.hours_minutes", { hours, minutes })
    : t("stats.minutes", { minutes });
  document.getElementById("completedTasksStat").textContent = state.tasks.filter(task => task.done).length;
  document.getElementById("rewardsCountStat").textContent = state.collection.length + serverRewards.length;
}

function sortedTasks(tasks = state.tasks) {
  if (taskSortMode !== "priority") return tasks;
  return tasks
    .map((task, index) => ({ task, index }))
    .sort((first, second) => {
      const firstOrder = PRIORITY_ORDER[first.task.priority] ?? PRIORITY_ORDER.medium;
      const secondOrder = PRIORITY_ORDER[second.task.priority] ?? PRIORITY_ORDER.medium;
      return (firstOrder - secondOrder) || (first.index - second.index);
    })
    .map(entry => entry.task);
}

function renderTasks() {
  const taskList = document.getElementById("taskList");
  taskList.innerHTML = "";
  const orderedTasks = sortedTasks();
  if (!orderedTasks.length) {
    const empty = document.createElement("p");
    empty.className = "tasks-empty";
    empty.textContent = t("tasks.empty");
    taskList.appendChild(empty);
  }
  orderedTasks.forEach(task => {
    const priority = PRIORITY_VALUES.includes(task.priority) ? task.priority : "medium";
    const row = document.createElement("div");
    row.className = `task-row ${task.done ? "done" : ""}`;
    row.dataset.taskId = String(task.id);
    row.innerHTML = `
      <button class="task-check ${task.done ? "done" : ""}" aria-label="${escapeHtml(t(task.done ? "tasks.mark_undone" : "tasks.mark_done"))}">${task.done ? "✓" : ""}</button>
      <div class="task-main">
        <span class="task-name">${escapeHtml(task.name)}</span>
        <label class="priority-pill priority-${priority}" title="${escapeHtml(t(`priority.${priority}_title`))}">
          <span class="priority-dot" aria-hidden="true"></span>
          <select class="task-priority">
            <option value="high">${escapeHtml(t("tasks.priority_high"))}</option>
            <option value="medium">${escapeHtml(t("tasks.priority_medium"))}</option>
            <option value="low">${escapeHtml(t("tasks.priority_low"))}</option>
          </select>
        </label>
      </div>
      <span class="task-xp">${task.done ? escapeHtml(t("tasks.completed_badge")) : `+${task.xp} XP`}</span>
      <button class="delete-task" aria-label="${escapeHtml(t("tasks.delete_aria"))}">×</button>`;
    const checkButton = row.querySelector(".task-check");
    const prioritySelect = row.querySelector(".task-priority");
    prioritySelect.value = priority;
    prioritySelect.setAttribute("aria-label", t("tasks.priority_aria", { name: task.name }));
    checkButton.addEventListener("click", event => toggleTask(task.id, event.currentTarget));
    prioritySelect.addEventListener("change", event => updateTaskPriority(task.id, event.target.value, event.target));
    row.querySelector(".delete-task").addEventListener("click", event => deleteTask(task.id, event.currentTarget));
    taskList.appendChild(row);
  });

  const tasksSummary = document.getElementById("tasksSummary");
  if (tasksSummary) {
    const doneCount = state.tasks.filter(task => task.done).length;
    tasksSummary.textContent = `${tn("tasks.count", state.tasks.length)} · ${tn("tasks.completed", doneCount)}`;
  }

  const today = document.getElementById("todayTasks");
  today.innerHTML = "";
  const todayTasks = sortedTasks().slice(0, 4);
  todayTasks.forEach(task => {
    const item = document.createElement("div");
    item.className = "today-task";
    item.innerHTML = `<button class="task-check ${task.done ? "done" : ""}">${task.done ? "✓" : ""}</button><span>${escapeHtml(task.name)}</span>`;
    item.querySelector("button").addEventListener("click", event => toggleTask(task.id, event.currentTarget));
    today.appendChild(item);
  });
  if (!state.tasks.length) today.innerHTML = `<span style="color:var(--text-muted)">${escapeHtml(t("tasks.today_empty"))}</span>`;
  const todayXp = document.getElementById("todayXp");
  if (todayXp) {
    const remainingXp = todayTasks.filter(task => !task.done).reduce((sum, task) => sum + task.xp, 0);
    todayXp.textContent = `+${remainingXp} XP`;
  }
}

async function updateTaskPriority(id, priority, select) {
  if (!PRIORITY_VALUES.includes(priority) || pendingTaskIds.has(id)) {
    const currentTask = state.tasks.find(task => task.id === id);
    if (select && currentTask) select.value = currentTask.priority || "medium";
    return;
  }
  pendingTaskIds.add(id);
  select.disabled = true;
  try {
    const response = await fetch(`${tasksApiUrl}${id}/priority/`, {
      method: "POST",
      headers: {
        "X-CSRFToken": csrfToken,
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify({ priority })
    });
    const progress = await response.json();
    if (!response.ok) throw new Error(t("errors.update_priority"));
    applyProgress(progress);
  } catch (error) {
    const currentTask = state.tasks.find(task => task.id === id);
    if (select && currentTask) select.value = currentTask.priority || "medium";
    if (select) select.disabled = false;
    alert(error.message);
  } finally {
    pendingTaskIds.delete(id);
  }
}

async function toggleTask(id, button) {
  if (pendingTaskIds.has(id)) return;
  pendingTaskIds.add(id);
  button.disabled = true;
  try {
    const response = await fetch(`${tasksApiUrl}${id}/toggle/`, {
      method: "POST",
      headers: { "X-CSRFToken": csrfToken, Accept: "application/json" }
    });
    const progress = await response.json();
    if (!response.ok) throw new Error(t("errors.update_task"));
    applyProgress(progress);
    if (progress.level_up && progress.level_up.to > progress.level_up.from) {
      showLevelUp(progress.level_up);
    }
  } catch (error) {
    alert(error.message);
  } finally {
    pendingTaskIds.delete(id);
    button.disabled = false;
  }
}

async function deleteTask(id, button) {
  button.disabled = true;
  try {
    const response = await fetch(`${tasksApiUrl}${id}/`, {
      method: "DELETE",
      headers: { "X-CSRFToken": csrfToken, Accept: "application/json" }
    });
    const result = await response.json();
    if (!response.ok) throw new Error(t("errors.delete_task"));
    state.tasks = state.tasks.filter(task => task.id !== id);
    saveState();
  } catch (error) {
    alert(error.message);
  } finally {
    button.disabled = false;
  }
}

function pad2(value) {
  return String(value).padStart(2, "0");
}

function parseCalendarDate(dateString) {
  const [year, month, day] = dateString.split("-").map(Number);
  return { year, month, day, date: new Date(year, month - 1, day) };
}

function formatCalendarWeekday(dateString) {
  const { date } = parseCalendarDate(dateString);
  try {
    return new Intl.DateTimeFormat(formattingLocale(), { weekday: "long" }).format(date);
  } catch {
    return date.toLocaleDateString();
  }
}

function formatCalendarDate(dateString, withWeekday = false) {
  const { year, month, day, date } = parseCalendarDate(dateString);
  try {
    const options = withWeekday
      ? { weekday: "long", day: "numeric", month: "long", year: "numeric" }
      : { day: "numeric", month: "long", year: "numeric" };
    return new Intl.DateTimeFormat(formattingLocale(), options).format(date);
  } catch {
    const formatted = `${day}.${String(month).padStart(2, "0")}.${year}`;
    return withWeekday ? `${formatCalendarWeekday(dateString)}, ${formatted}` : formatted;
  }
}

function formatCalendarMonth(year, month) {
  try {
    const locale = formattingLocale();
    const formatted = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" })
      .format(new Date(year, month - 1, 1));
    return formatted.charAt(0).toLocaleUpperCase(locale) + formatted.slice(1);
  } catch {
    return `${String(month).padStart(2, "0")}.${year}`;
  }
}

function setCalendarStatus(message, isError = false) {
  const status = document.getElementById("calendarStatus");
  if (!status) return;
  status.textContent = message;
  status.classList.toggle("is-error", isError);
}

function refreshCalendar() {
  if (!calendarState.year || !calendarState.month) return;
  loadCalendar(calendarState.year, calendarState.month);
}

async function loadCalendar(year = null, month = null, { resetSelection = false, direction = "none" } = {}) {
  const requestId = ++calendarRequestId;
  calendarState.loading = true;
  calendarState.error = "";
  setCalendarStatus(t("calendar.loading_activity"));
  renderCalendarControls();
  document.getElementById("calendarGrid")?.classList.add("is-loading");
  try {
    const url = new URL(calendarApiUrl, window.location.origin);
    if (year !== null && month !== null) {
      url.searchParams.set("year", String(year));
      url.searchParams.set("month", String(month));
    }
    const response = await fetch(url, { headers: { Accept: "application/json" } });
    const data = await response.json();
    if (!response.ok) throw new Error(t("calendar.error_message"));
    if (requestId !== calendarRequestId) return;
    const monthChanged = calendarState.year !== data.year || calendarState.month !== data.month;
    calendarState.year = data.year;
    calendarState.month = data.month;
    calendarState.today = data.today;
    calendarState.days = Array.isArray(data.days) ? data.days : [];
    calendarState.stats = data.stats || null;
    calendarState.loading = false;
    const monthPrefix = `${data.year}-${pad2(data.month)}-`;
    if (resetSelection || monthChanged) {
      if (data.today.startsWith(monthPrefix)) {
        calendarState.selectedDate = data.today;
      } else if (calendarState.days.length) {
        calendarState.selectedDate = calendarState.days[calendarState.days.length - 1].date;
      } else {
        calendarState.selectedDate = null;
      }
    } else if (calendarState.selectedDate && !calendarState.selectedDate.startsWith(monthPrefix)) {
      calendarState.selectedDate = null;
    }
    setCalendarStatus("");
    renderCalendar(direction);
  } catch (error) {
    if (requestId !== calendarRequestId) return;
    calendarState.loading = false;
    calendarState.error = error.message;
    setCalendarStatus(t("calendar.load_error", { error: error.message }), true);
    renderCalendarControls();
    document.getElementById("calendarGrid")?.classList.remove("is-loading");
  }
}

function renderCalendarControls() {
  const prev = document.getElementById("calendarPrev");
  const next = document.getElementById("calendarNext");
  const label = document.getElementById("calendarMonthLabel");
  if (!prev || !next || !label) return;
  const hasMonth = Boolean(calendarState.year && calendarState.month);
  label.textContent = hasMonth ? formatCalendarMonth(calendarState.year, calendarState.month) : "—";
  let isCurrentMonth = false;
  if (hasMonth && calendarState.today) {
    const [todayYear, todayMonth] = calendarState.today.split("-").map(Number);
    isCurrentMonth = todayYear === calendarState.year && todayMonth === calendarState.month;
  }
  prev.disabled = !hasMonth || calendarState.loading;
  next.disabled = !hasMonth || calendarState.loading || isCurrentMonth;
}

function renderCalendar(direction = "none") {
  renderCalendarControls();
  renderCalendarGrid(direction);
  renderCalendarStats();
  renderCalendarDayPanel();
}

function renderCalendarGrid(direction = "none") {
  const grid = document.getElementById("calendarGrid");
  if (!grid) return;
  grid.classList.remove("is-loading", "calendar-anim-prev", "calendar-anim-next");
  grid.innerHTML = "";
  if (!calendarState.year || !calendarState.month) return;
  const { year, month } = calendarState;
  const firstWeekday = (new Date(year, month - 1, 1).getDay() + 6) % 7;
  const daysInMonth = new Date(year, month, 0).getDate();
  const activityByDate = new Map(calendarState.days.map(day => [day.date, day]));
  const fragment = document.createDocumentFragment();

  const appendPlaceholder = () => {
    const placeholder = document.createElement("span");
    placeholder.className = "calendar-day is-placeholder";
    placeholder.setAttribute("aria-hidden", "true");
    fragment.appendChild(placeholder);
  };
  for (let index = 0; index < firstWeekday; index += 1) appendPlaceholder();

  for (let day = 1; day <= daysInMonth; day += 1) {
    const dateKey = `${year}-${pad2(month)}-${pad2(day)}`;
    const activity = activityByDate.get(dateKey);
    const count = activity ? activity.count : 0;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "calendar-day";
    button.dataset.date = dateKey;
    if (dateKey === calendarState.today) button.classList.add("is-today");
    if (count > 0) {
      button.classList.add("has-activity", `activity-${Math.min(count, 4)}`);
    }
    const isSelected = dateKey === calendarState.selectedDate;
    button.classList.toggle("is-selected", isSelected);
    button.setAttribute("aria-pressed", String(isSelected));
    button.setAttribute(
      "aria-label",
      count > 0
        ? `${formatCalendarDate(dateKey, true)}, ${tn("calendar.completed", count)}`
        : t("calendar.day_aria_empty", { date: formatCalendarDate(dateKey, true) })
    );
    const number = document.createElement("span");
    number.className = "calendar-day-number";
    number.textContent = String(day);
    button.appendChild(number);
    if (count > 0) {
      const badge = document.createElement("span");
      badge.className = "calendar-day-count";
      badge.textContent = String(count);
      badge.setAttribute("aria-hidden", "true");
      button.appendChild(badge);
    }
    button.addEventListener("click", () => selectCalendarDate(dateKey));
    fragment.appendChild(button);
  }

  const trailing = (7 - ((firstWeekday + daysInMonth) % 7)) % 7;
  for (let index = 0; index < trailing; index += 1) appendPlaceholder();
  grid.appendChild(fragment);

  if (direction === "prev" || direction === "next") {
    grid.classList.remove("calendar-anim-prev", "calendar-anim-next");
    void grid.offsetWidth;
    grid.classList.add(direction === "prev" ? "calendar-anim-prev" : "calendar-anim-next");
  }
}

function selectCalendarDate(dateKey) {
  if (calendarState.selectedDate === dateKey) return;
  calendarState.selectedDate = dateKey;
  document.querySelectorAll("#calendarGrid .calendar-day[data-date]").forEach(button => {
    const selected = button.dataset.date === dateKey;
    button.classList.toggle("is-selected", selected);
    button.setAttribute("aria-pressed", String(selected));
  });
  renderCalendarDayPanel();
}

function renderCalendarStats() {
  const container = document.getElementById("calendarStats");
  if (!container) return;
  const stats = calendarState.stats || {};
  const items = [
    [t("calendar.stats_completed"), Number(stats.completed_count) || 0],
    [t("calendar.stats_active_days"), Number(stats.active_days) || 0],
    [t("calendar.stats_xp"), Number(stats.xp_earned) || 0]
  ];
  container.replaceChildren();
  items.forEach(([label, value]) => {
    const item = document.createElement("div");
    item.className = "calendar-stat";
    const caption = document.createElement("span");
    caption.textContent = label;
    const strong = document.createElement("strong");
    strong.textContent = String(value);
    item.append(caption, strong);
    container.appendChild(item);
  });
}

function renderCalendarDayPanel() {
  const panel = document.getElementById("calendarDayPanel");
  if (!panel) return;
  panel.replaceChildren();
  const hint = text => {
    const paragraph = document.createElement("p");
    paragraph.className = "calendar-day-hint";
    paragraph.textContent = text;
    return paragraph;
  };
  if (calendarState.loading && !calendarState.year) {
    panel.appendChild(hint(t("calendar.loading")));
    return;
  }
  if (!calendarState.selectedDate) {
    panel.appendChild(hint(t("calendar.pick_day")));
    return;
  }
  const activity = calendarState.days.find(day => day.date === calendarState.selectedDate);
  const tasks = activity ? activity.tasks : [];
  const head = document.createElement("div");
  head.className = "calendar-day-head";
  const titleWrap = document.createElement("div");
  const title = document.createElement("h3");
  title.className = "calendar-day-title";
  title.textContent = formatCalendarDate(calendarState.selectedDate);
  const weekday = document.createElement("p");
  weekday.className = "calendar-day-weekday";
  weekday.textContent = formatCalendarWeekday(calendarState.selectedDate)
    + (calendarState.selectedDate === calendarState.today ? t("calendar.today_suffix") : "");
  titleWrap.append(title, weekday);
  const countLabel = document.createElement("span");
  countLabel.className = "calendar-day-count-label";
  countLabel.textContent = tn("tasks.count", tasks.length);
  head.append(titleWrap, countLabel);
  panel.appendChild(head);

  if (!tasks.length) {
    panel.appendChild(hint(t("calendar.no_tasks_day")));
    return;
  }
  const list = document.createElement("ul");
  list.className = "calendar-task-list";
  tasks.forEach(task => {
    const item = document.createElement("li");
    item.className = "calendar-task-item";
    const dot = document.createElement("span");
    dot.className = `calendar-task-dot priority-dot-${PRIORITY_VALUES.includes(task.priority) ? task.priority : "medium"}`;
    dot.setAttribute("aria-hidden", "true");
    const name = document.createElement("span");
    name.className = "calendar-task-name";
    name.textContent = task.name;
    const xp = document.createElement("span");
    xp.className = "calendar-task-xp";
    xp.textContent = `+${Number(task.xp) || 0} XP`;
    item.append(dot, name, xp);
    list.appendChild(item);
  });
  panel.appendChild(list);
}

function shiftCalendarMonth(delta) {
  if (!calendarState.year || !calendarState.month || calendarState.loading) return;
  let year = calendarState.year;
  let month = calendarState.month + delta;
  if (month < 1) {
    month = 12;
    year -= 1;
  } else if (month > 12) {
    month = 1;
    year += 1;
  }
  if (calendarState.today) {
    const [todayYear, todayMonth] = calendarState.today.split("-").map(Number);
    if (year * 12 + (month - 1) > todayYear * 12 + (todayMonth - 1)) return;
  }
  loadCalendar(year, month, { resetSelection: true, direction: delta < 0 ? "prev" : "next" });
}

function renderShop() {
  const grid = document.getElementById("shopGrid");
  grid.innerHTML = "";
  if (shopLoadError) {
    grid.innerHTML = `<p class="shop-status">${escapeHtml(t("shop.error", { error: shopLoadError }))}</p>`;
    return;
  }
  if (availablePacks === null) {
    grid.innerHTML = `<p class="shop-status">${escapeHtml(t("shop.loading"))}</p>`;
    return;
  }
  if (!availablePacks.length) {
    grid.innerHTML = `<p class="shop-status">${escapeHtml(t("shop.empty"))}</p>`;
    return;
  }
  availablePacks.forEach(pack => {
    const card = document.createElement("article");
    card.className = "panel shop-card";
    card.innerHTML = `
      <div class="pack-art-frame">
        ${pack.cover
          ? `<img class="pack-cover" src="${escapeHtml(pack.cover)}" alt="">`
          : `<div class="pack-cover-placeholder">${escapeHtml(t("shop.placeholder"))}</div>`}
      </div>
      <h3>${escapeHtml(pack.name)}</h3>
      <p class="pack-description">${escapeHtml(pack.description || "")}</p>
      <div class="pack-progress">
        <div class="pack-progress-label">
          <span>${escapeHtml(t("shop.progress_label", { collected: pack.collected_count, total: pack.total_count }))}</span>
          <strong>${pack.percentage}%</strong>
        </div>
        <div class="pack-progress-track" role="progressbar" aria-label="${escapeHtml(t("shop.progress_aria", { name: pack.name }))}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pack.percentage}">
          <span style="width:${pack.percentage}%"></span>
        </div>
      </div>
      <strong>${pack.cost_xp} XP</strong>
      ${pack.complete ? `<p class="pack-complete">${escapeHtml(t("shop.complete_message"))}</p>` : ""}
      <button class="buy-button" ${pack.complete ? "disabled" : ""}>${escapeHtml(t(pack.complete ? "shop.collection_complete" : "shop.open_pack"))}</button>`;
    const buyButton = card.querySelector("button");
    if (!pack.complete) buyButton.addEventListener("click", () => buyPack(pack, buyButton));
    grid.appendChild(card);
    const coverImage = card.querySelector(".pack-cover");
    if (coverImage && pack.cover) preparePackCover(coverImage, pack.cover);
  });
}

function renderHomePacks() {
  const grid = document.getElementById("homePacksGrid");
  if (!grid) return;
  grid.innerHTML = "";
  if (!availablePacks || !availablePacks.length) {
    grid.innerHTML = `<p class="shop-status">${escapeHtml(t("shop.home_empty"))}</p>`;
    return;
  }
  availablePacks.forEach(pack => {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "home-pack-card";
    card.disabled = pack.complete;
    card.innerHTML = `
      <span class="home-pack-art">
        ${pack.cover
          ? `<img src="${escapeHtml(pack.cover)}" alt="">`
          : `<span class="home-pack-placeholder">${escapeHtml(t("shop.placeholder"))}</span>`}
      </span>
      <span class="home-pack-name">${escapeHtml(pack.name)}</span>
      <span class="home-pack-progress">${escapeHtml(t("shop.progress_label", { collected: pack.collected_count, total: pack.total_count }))}</span>`;
    if (!pack.complete) card.addEventListener("click", () => buyPack(pack, card));
    grid.appendChild(card);
    const coverImage = card.querySelector(".home-pack-art img");
    if (coverImage && pack.cover) preparePackCover(coverImage, pack.cover);
  });
}

async function loadShop() {
  try {
    const response = await fetch(packsApiUrl, { headers: { Accept: "application/json" } });
    const data = await response.json();
    if (!response.ok) throw new Error(t("shop.load_error"));
    availablePacks = data.packs;
  } catch (error) {
    shopLoadError = error.message;
  }
  renderShop();
  renderHomePacks();
}

async function loadUserRewards() {
  const response = await fetch(userRewardsApiUrl, { headers: { Accept: "application/json" } });
  const data = await response.json();
  if (!response.ok) throw new Error(t("collection.load_error"));
  serverRewards = data.photos || data.rewards || [];
  renderCollection();
  renderHomeStats();
}

function buyPack(pack, button) {
  if (activePack || packDrawInProgress) return;
  if (state.xp < pack.cost_xp) {
    alert(t("packs.need_xp"));
    return;
  }

  activePack = pack;
  activePackButton = button;
  button.disabled = true;
  const dialog = document.getElementById("packDialog");
  const ripStage = document.getElementById("packRipStage");
  const ripButton = document.getElementById("packRip");
  const art = ripButton.querySelector(".pack-rip-art");
  ripButton.classList.remove("pack-ripping");
  ripButton.style.transform = "";
  ripButton.style.setProperty("--pack-image", "none");
  art.style.backgroundImage = "";
  if (pack.cover) {
    getPackCoverSource(pack.cover).then(source => {
      if (activePack !== pack) return;
      const cssImage = `url("${source}")`;
      ripButton.style.setProperty("--pack-image", cssImage);
      art.style.backgroundImage = cssImage;
    });
  }
  document.getElementById("packRipProgress").style.width = "0%";
  document.getElementById("packRipHint").textContent = t("packs.rip_hint");
  ripStage.hidden = false;
  document.getElementById("packRevealContent").hidden = true;
  dialog.showModal();
}

async function tearAndOpenPack() {
  if (!activePack || packDrawInProgress) return;
  packDrawInProgress = true;
  const pack = activePack;
  const ripButton = document.getElementById("packRip");
  const ripHint = document.getElementById("packRipHint");
  ripButton.style.transform = "";
  ripButton.classList.add("pack-ripping");
  ripHint.textContent = t("packs.opening");
  playPackTearSound();

  try {
    await new Promise(resolve => window.setTimeout(resolve, 650));
    const response = await fetch(pack.open_url, {
      method: "POST",
      headers: { "X-CSRFToken": csrfToken, Accept: "application/json" }
    });
    const data = await response.json();
    if (!response.ok) {
      if (data.complete) {
        Object.assign(pack, data);
        renderShop();
        renderHomePacks();
        document.getElementById("packDialog").close();
        alert(t("packs.complete_alert"));
        return;
      }
      throw new Error(t("packs.open_error"));
    }
    state.xp = data.xp;
    Object.assign(pack, data);
    renderShop();
    renderHomePacks();
    const openedPhoto = data.photo || data.reward;
    pendingResult = {
      reward: {
        ...openedPhoto,
        userRewardId: data.opened_photo_id || data.user_reward_id,
        pack_id: pack.id,
        pack_name: pack.name
      }
    };
    serverRewards.unshift(pendingResult.reward);
    const resultTitle = document.getElementById("resultTitle");
    const resultArtist = document.getElementById("resultArtist");
    resultTitle.textContent = openedPhoto.name || openedPhoto.caption || t("packs.mystery_album");
    resultArtist.textContent = t("packs.dropped_from", { pack: pack.name });
    const resultCover = document.getElementById("resultCover");
    resultCover.style.background = openedPhoto.image
      ? `url("${openedPhoto.image}") center / cover`
      : "";
    resultCover.querySelector("span").hidden = Boolean(openedPhoto.image);
    resultCover.classList.remove("pack-opening");
    resultCover.classList.add("pack-revealed");
    document.getElementById("packRipStage").hidden = true;
    document.getElementById("packRevealContent").hidden = false;
    updatePackResultOverflow();
    saveState();
  } catch (error) {
    ripButton.classList.remove("pack-ripping");
    ripButton.style.transform = "";
    ripOffset = 0;
    document.getElementById("packRipProgress").style.width = "0%";
    ripHint.textContent = t("packs.retry_suffix", { error: error.message });
  } finally {
    packDrawInProgress = false;
  }
}

const albumAudio = document.getElementById("albumAudio");
const albumTrackSelect = document.getElementById("albumTrackSelect");
const trackProgress = document.getElementById("trackProgress");
const shuffleTrackButton = document.getElementById("toggleTrackShuffle");
const previousTrackButton = document.getElementById("previousTrack");
const nextTrackButton = document.getElementById("nextTrack");
const playTrackButton = document.getElementById("toggleTrackPlayback");
let selectedAlbumTracks = [];
let selectedTrackIndex = -1;
let shuffleMode = false;
let shuffleQueue = [];
let playedTrackIndexes = new Set();
let albumCycleComplete = false;
let isSeekingTrack = false;
let visualizerAudioContext = null;
let visualizerAnalyser = null;
let visualizerSource = null;
let visualizerAnimationFrame = null;
let randomRecordIndex = -1;
let randomRecordTimer = null;
albumAudio.loop = false;

function initMusicVisualizer() {
  if (!window.AudioContext && !window.webkitAudioContext) return;
  if (!visualizerAudioContext) {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    visualizerAudioContext = new AudioContextClass();
    visualizerAnalyser = visualizerAudioContext.createAnalyser();
    visualizerAnalyser.fftSize = 64;
    visualizerAnalyser.smoothingTimeConstant = .82;
    visualizerSource = visualizerAudioContext.createMediaElementSource(albumAudio);
    visualizerSource.connect(visualizerAnalyser);
    visualizerAnalyser.connect(visualizerAudioContext.destination);
  }
  if (visualizerAudioContext.state === "suspended") visualizerAudioContext.resume();
}

function setVisualizerPlaying(isPlaying) {
  const bars = document.getElementById("musicVisualizer");
  const state = document.getElementById("visualizerState");
  bars?.classList.toggle("is-playing", isPlaying);
  if (state) state.textContent = t(isPlaying ? "collection.playing" : "collection.paused");
  if (isPlaying) {
    initMusicVisualizer();
    drawMusicVisualizer();
  } else if (visualizerAnimationFrame) {
    cancelAnimationFrame(visualizerAnimationFrame);
    visualizerAnimationFrame = null;
  }
}

function drawMusicVisualizer() {
  const bars = document.querySelectorAll("#musicVisualizer span");
  if (!bars.length) return;
  if (visualizerAnalyser && visualizerAudioContext?.state === "running") {
    const values = new Uint8Array(visualizerAnalyser.frequencyBinCount);
    visualizerAnalyser.getByteFrequencyData(values);
    bars.forEach((bar, index) => {
      const sourceIndex = Math.floor((index / bars.length) * values.length);
      const energy = values[sourceIndex] / 255;
      bar.style.height = `${18 + energy * 82}%`;
    });
  }
  if (!albumAudio.paused && !albumAudio.ended) {
    visualizerAnimationFrame = requestAnimationFrame(drawMusicVisualizer);
  }
}

function collectionItemKey(album) {
  const earnedId = album.user_reward_id || album.userRewardId;
  if (earnedId) return `reward:${earnedId}`;
  if (album.pack_id !== undefined) return `photo:${album.pack_id}:${album.id}`;
  return `local:${album.id ?? `${album.name}:${album.artist || ""}`}`;
}

function formatTrackTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const minutes = Math.floor(seconds / 60);
  const remainder = Math.floor(seconds % 60).toString().padStart(2, "0");
  return `${minutes}:${remainder}`;
}

function currentAlbumTrack() {
  return selectedAlbumTracks[selectedTrackIndex] || null;
}

function playableTrackIndexes() {
  return selectedAlbumTracks
    .map((track, index) => track.audio_url ? index : -1)
    .filter(index => index >= 0);
}

function shuffledIndexes(indexes) {
  const shuffled = [...indexes];
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[index]];
  }
  return shuffled;
}

function resetShuffleQueue(excludedIndex = selectedTrackIndex) {
  shuffleQueue = shuffledIndexes(
    playableTrackIndexes().filter(index =>
      index !== excludedIndex && !playedTrackIndexes.has(index)
    )
  );
}

function updateShuffleButton() {
  shuffleTrackButton.setAttribute("aria-pressed", String(shuffleMode));
  shuffleTrackButton.setAttribute(
    "aria-label",
    t(shuffleMode ? "player.random_on_aria" : "player.random_off_aria")
  );
  shuffleTrackButton.title = t(shuffleMode ? "player.random_enabled" : "player.random");
}

function updatePlayerControls() {
  const playableIndexes = playableTrackIndexes();
  const hasAudio = Boolean(currentAlbumTrack()?.audio_url);
  previousTrackButton.disabled = shuffleMode ||
    !playableIndexes.some(index => index < selectedTrackIndex);
  nextTrackButton.disabled = shuffleMode
    ? shuffleQueue.length === 0
    : !playableIndexes.some(index => index > selectedTrackIndex);
  shuffleTrackButton.disabled = playableIndexes.length < 2;
  playTrackButton.disabled = !hasAudio;
  trackProgress.disabled = !hasAudio || !Number.isFinite(albumAudio.duration) || albumAudio.duration <= 0;
  const isPlaying = !albumAudio.paused && !albumAudio.ended;
  playTrackButton.classList.toggle("is-playing", isPlaying);
  playTrackButton.setAttribute("aria-label", t(isPlaying ? "player.pause" : "player.play"));
  document.getElementById("featuredVinyl").classList.toggle("is-playing", isPlaying);
  updateShuffleButton();
}

function updateTrackProgress() {
  const duration = Number.isFinite(albumAudio.duration) ? albumAudio.duration : 0;
  const currentTime = Number.isFinite(albumAudio.currentTime) ? albumAudio.currentTime : 0;
  trackProgress.max = String(duration);
  if (isSeekingTrack) {
    document.getElementById("trackCurrentTime").textContent =
      formatTrackTime(Number(trackProgress.value));
  } else {
    trackProgress.value = String(duration > 0 ? Math.min(currentTime, duration) : currentTime);
    document.getElementById("trackCurrentTime").textContent = formatTrackTime(currentTime);
  }
  document.getElementById("trackDuration").textContent = duration ? formatTrackTime(duration) : "--:--";
  updatePlayerControls();
}

function startNewAlbumCycle() {
  const playableIndexes = playableTrackIndexes();
  if (!playableIndexes.length) return false;

  albumCycleComplete = false;
  playedTrackIndexes.clear();
  if (shuffleMode) {
    shuffleQueue = shuffledIndexes(playableIndexes);
    const firstIndex = shuffleQueue.shift();
    setAlbumTrack(firstIndex, false, true);
  } else {
    shuffleQueue = [];
    setAlbumTrack(playableIndexes[0], false, true);
  }
  return true;
}

async function playCurrentTrack() {
  if (albumCycleComplete && !startNewAlbumCycle()) return;
  const track = currentAlbumTrack();
  if (!track?.audio_url) {
    document.getElementById("albumPlayerStatus").textContent = t("player.no_audio_none");
    return;
  }
  try {
    await albumAudio.play();
    document.getElementById("albumPlayerStatus").textContent =
      t("player.playing", { title: track.title }) + (shuffleMode ? t("player.random_suffix") : "");
  } catch (error) {
    document.getElementById("albumPlayerStatus").textContent = t("player.play_error");
    updatePlayerControls();
  }
}

function setAlbumTrack(index, autoplay = false, preserveShuffleQueue = false) {
  const track = selectedAlbumTracks[index];
  if (!track) return;
  selectedTrackIndex = index;
  albumCycleComplete = false;
  if (!preserveShuffleQueue) {
    playedTrackIndexes.clear();
    if (shuffleMode) resetShuffleQueue(index);
    else shuffleQueue = [];
  }
  albumAudio.pause();
  albumAudio.removeAttribute("src");
  albumAudio.load();
  albumTrackSelect.value = String(index);
  document.getElementById("currentTrackTitle").textContent = [
    track.title,
    track.artist
  ].filter(Boolean).join(" — ");
  document.getElementById("visualizerTrackTitle").textContent = [
    track.title,
    track.artist
  ].filter(Boolean).join(" — ");
  document.getElementById("trackCurrentTime").textContent = "0:00";
  document.getElementById("trackDuration").textContent = "--:--";
  trackProgress.value = "0";
  trackProgress.max = "0";
  if (!track.audio_url) {
    document.getElementById("albumPlayerStatus").textContent = t("player.no_audio_named", { title: track.title });
    updatePlayerControls();
    return;
  }
  albumAudio.src = track.audio_url;
  albumAudio.load();
  document.getElementById("albumPlayerStatus").textContent = t("player.track_ready");
  updatePlayerControls();
  if (autoplay) playCurrentTrack();
}

function setupAlbumPlayer(album, autoplay = false) {
  selectedAlbumTracks = Array.isArray(album.tracks) ? album.tracks : [];
  shuffleQueue = [];
  playedTrackIndexes.clear();
  albumCycleComplete = false;
  albumTrackSelect.replaceChildren();
  if (!selectedAlbumTracks.length) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = t("collection.tracks_not_added");
    albumTrackSelect.appendChild(option);
    albumTrackSelect.disabled = true;
    selectedTrackIndex = -1;
    albumAudio.pause();
    albumAudio.removeAttribute("src");
    albumAudio.load();
    document.getElementById("currentTrackTitle").textContent = t("player.playlist_empty");
    document.getElementById("albumPlayerStatus").textContent = t("player.no_tracks_admin");
    trackProgress.value = "0";
    trackProgress.max = "0";
    document.getElementById("trackCurrentTime").textContent = "0:00";
    document.getElementById("trackDuration").textContent = "--:--";
    updatePlayerControls();
    return;
  }

  albumTrackSelect.disabled = false;
  selectedAlbumTracks.forEach((track, index) => {
    const option = document.createElement("option");
    option.value = String(index);
    option.textContent = [
      track.title,
      track.artist,
      track.audio_url ? "" : t("player.no_audio_option")
    ].filter(Boolean).join(" — ");
    albumTrackSelect.appendChild(option);
  });
  const firstPlayableTrack = selectedAlbumTracks.findIndex(track => track.audio_url);
  const initialTrack = firstPlayableTrack >= 0 ? firstPlayableTrack : 0;
  setAlbumTrack(initialTrack, autoplay && firstPlayableTrack >= 0);
}

function clearAlbumPlayer() {
  selectedAlbumTracks = [];
  selectedTrackIndex = -1;
  shuffleQueue = [];
  playedTrackIndexes.clear();
  albumCycleComplete = false;
  albumAudio.pause();
  albumAudio.removeAttribute("src");
  albumAudio.load();
  albumTrackSelect.replaceChildren();
  const option = document.createElement("option");
  option.value = "";
  option.textContent = t("collection.tracks_not_added");
  albumTrackSelect.appendChild(option);
  albumTrackSelect.disabled = true;
  document.getElementById("currentTrackTitle").textContent = t("player.pick_record");
  document.getElementById("albumPlayerStatus").textContent = t("player.open_album_hint");
  document.getElementById("trackCurrentTime").textContent = "0:00";
  document.getElementById("trackDuration").textContent = "--:--";
  trackProgress.value = "0";
  trackProgress.max = "0";
  updatePlayerControls();
}

function nextPlayableTrackIndex() {
  if (shuffleMode) return shuffleQueue.shift() ?? -1;

  return playableTrackIndexes().find(index => index > selectedTrackIndex) ?? -1;
}

function moveToNextTrack(autoAdvance = false) {
  const nextIndex = nextPlayableTrackIndex();
  if (nextIndex >= 0) setAlbumTrack(nextIndex, true, true);
  else if (autoAdvance) finishAlbumCycle();
}

function moveToPreviousTrack() {
  if (shuffleMode) return;
  const previousIndex = [...playableTrackIndexes()]
    .reverse()
    .find(index => index < selectedTrackIndex);
  if (previousIndex !== undefined) setAlbumTrack(previousIndex, true);
}

function finishAlbumCycle() {
  albumCycleComplete = true;
  albumAudio.pause();
  document.getElementById("albumPlayerStatus").textContent = t("player.album_complete");
  updateTrackProgress();
}

function seekTrackFromProgress() {
  const duration = albumAudio.duration;
  if (!Number.isFinite(duration) || duration <= 0) return;

  const targetTime = Math.max(0, Math.min(Number(trackProgress.value), duration));
  trackProgress.value = String(targetTime);
  document.getElementById("trackCurrentTime").textContent = formatTrackTime(targetTime);
  if (!isSeekingTrack) albumAudio.currentTime = targetTime;
}

function finishTrackSeeking() {
  if (!isSeekingTrack) return;
  seekTrackFromProgress();
  isSeekingTrack = false;
  albumAudio.currentTime = Number(trackProgress.value);
}

albumTrackSelect.addEventListener("change", () => {
  const trackIndex = Number(albumTrackSelect.value);
  if (!Number.isInteger(trackIndex) || !selectedAlbumTracks[trackIndex]) return;
  setAlbumTrack(trackIndex, Boolean(selectedAlbumTracks[trackIndex]?.audio_url));
});
previousTrackButton.addEventListener("click", moveToPreviousTrack);
nextTrackButton.addEventListener("click", () => moveToNextTrack());
playTrackButton.addEventListener("click", () => {
  if (albumAudio.paused) playCurrentTrack();
  else albumAudio.pause();
});
shuffleTrackButton.addEventListener("click", () => {
  shuffleMode = !shuffleMode;
  if (shuffleMode) resetShuffleQueue();
  else shuffleQueue = [];
  updatePlayerControls();
  if (!albumCycleComplete && currentAlbumTrack()) {
    document.getElementById("albumPlayerStatus").textContent = t(
      shuffleMode ? "player.random_on_status" : "player.random_off_status"
    );
  }
});
document.getElementById("toggleTrackMute").addEventListener("click", event => {
  albumAudio.muted = !albumAudio.muted;
  event.currentTarget.classList.toggle("is-muted", albumAudio.muted);
  event.currentTarget.setAttribute("aria-pressed", String(albumAudio.muted));
  event.currentTarget.setAttribute("aria-label", t(albumAudio.muted ? "player.unmute" : "player.mute"));
});
trackProgress.addEventListener("pointerdown", () => {
  isSeekingTrack = true;
});
trackProgress.addEventListener("touchstart", () => {
  isSeekingTrack = true;
});
trackProgress.addEventListener("input", seekTrackFromProgress);
trackProgress.addEventListener("change", () => {
  if (isSeekingTrack) finishTrackSeeking();
  else seekTrackFromProgress();
});
document.addEventListener("pointerup", finishTrackSeeking);
document.addEventListener("pointercancel", finishTrackSeeking);
document.addEventListener("touchend", finishTrackSeeking);
document.addEventListener("touchcancel", finishTrackSeeking);
albumAudio.addEventListener("loadedmetadata", updateTrackProgress);
albumAudio.addEventListener("durationchange", updateTrackProgress);
albumAudio.addEventListener("timeupdate", updateTrackProgress);
albumAudio.addEventListener("play", () => {
  if (selectedTrackIndex >= 0) {
    playedTrackIndexes.add(selectedTrackIndex);
    shuffleQueue = shuffleQueue.filter(index => index !== selectedTrackIndex);
  }
  setVisualizerPlaying(true);
  updatePlayerControls();
});
albumAudio.addEventListener("pause", () => {
  setVisualizerPlaying(false);
  updatePlayerControls();
});
albumAudio.addEventListener("seeked", updateTrackProgress);
albumAudio.addEventListener("ended", () => moveToNextTrack(true));
albumAudio.addEventListener("error", () => {
  if (currentAlbumTrack()?.audio_url) {
    document.getElementById("albumPlayerStatus").textContent = t("player.audio_error");
  }
  updatePlayerControls();
});

function refreshAlbumPlayerTexts() {
  const title = document.getElementById("currentTrackTitle");
  const status = document.getElementById("albumPlayerStatus");
  const select = albumTrackSelect;
  if (!selectedAlbumTracks.length || selectedTrackIndex < 0) {
    title.textContent = t("collection.pick_record");
    select.replaceChildren();
    const option = document.createElement("option");
    option.value = "";
    option.textContent = t("collection.tracks_not_added");
    select.appendChild(option);
    select.disabled = true;
    status.textContent = t("player.open_album_hint");
  } else {
    const track = currentAlbumTrack();
    title.textContent = [track.title, track.artist].filter(Boolean).join(" — ");
    select.replaceChildren();
    selectedAlbumTracks.forEach((item, index) => {
      const option = document.createElement("option");
      option.value = String(index);
      option.textContent = [
        item.title,
        item.artist,
        item.audio_url ? "" : t("player.no_audio_option")
      ].filter(Boolean).join(" — ");
      select.appendChild(option);
    });
    select.disabled = false;
    select.value = String(selectedTrackIndex);
    const isPlaying = !albumAudio.paused && !albumAudio.ended;
    if (!track.audio_url) status.textContent = t("player.no_audio_named", { title: track.title });
    else if (isPlaying) status.textContent = t("player.playing", { title: track.title }) + (shuffleMode ? t("player.random_suffix") : "");
    else if (albumCycleComplete) status.textContent = t("player.album_complete");
    else status.textContent = t("player.track_ready");
  }
  const isPlaying = !albumAudio.paused && !albumAudio.ended;
  playTrackButton.setAttribute("aria-label", t(isPlaying ? "player.pause" : "player.play"));
  document.getElementById("toggleTrackMute").setAttribute("aria-label", t(albumAudio.muted ? "player.unmute" : "player.mute"));
  updatePlayerControls();
}

function renderCollection() {
  const grid = document.getElementById("albumGrid");
  const preserveKey = selectedAlbumKey;
  grid.innerHTML = "";
  displayedCollection = [...state.collection, ...serverRewards];
  displayedCollection.forEach((album, index) => {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "album-card";
    card.setAttribute("aria-label", t("collection.select_album_aria", { name: album.name }));
    card.setAttribute("aria-pressed", "false");
    const artwork = document.createElement("span");
    artwork.className = "album-card-art";
    if (album.image) {
      const image = document.createElement("img");
      image.className = "mini-reward-image";
      image.src = album.image;
      image.alt = "";
      artwork.appendChild(image);
    } else {
      const miniVinyl = document.createElement("span");
      miniVinyl.className = "mini-vinyl";
      artwork.appendChild(miniVinyl);
    }
    card.appendChild(artwork);
    const title = document.createElement("span");
    title.className = "album-card-title";
    title.textContent = album.name;
    card.appendChild(title);
    card.addEventListener("click", () => {
      showAlbum(index, true);
      if (window.matchMedia("(max-width: 1024px)").matches) {
        const featuredAlbum = document.getElementById("featuredAlbum");
        const behavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches
          ? "auto"
          : "smooth";
        featuredAlbum.scrollIntoView({ behavior, block: "start" });
      }
    });
    grid.appendChild(card);
  });
  for (let i = displayedCollection.length; i < 8; i++) {
    const empty = document.createElement("div");
    empty.className = "album-card empty-slot";
    empty.setAttribute("aria-hidden", "true");
    const placeholder = document.createElement("span");
    placeholder.className = "empty-slot-record";
    empty.appendChild(placeholder);
    grid.appendChild(empty);
  }
  document.getElementById("discoverRandomRecord").disabled =
    displayedCollection.length === 0;
  if (!displayedCollection.length) {
    randomRecordIndex = -1;
    document.getElementById("randomRecordName").textContent = t("collection.no_records");
    document.getElementById("playRandomRecord").hidden = true;
  }
  if (displayedCollection.length) {
    const preservedIndex = displayedCollection.findIndex(album => collectionItemKey(album) === preserveKey);
    showAlbum(preservedIndex >= 0 ? preservedIndex : displayedCollection.length - 1);
  }
  else {
    selectedAlbumKey = null;
    document.getElementById("featuredAlbum").classList.add("is-empty");
    document.getElementById("featuredName").textContent = t("collection.no_album");
    document.getElementById("featuredArtist").textContent = t("collection.empty");
    document.getElementById("featuredVinylCenter").hidden = false;
    document.getElementById("featuredRecordImage").hidden = true;
    clearAlbumPlayer();
  }
}

function showAlbum(index, autoplay = false) {
  const album = displayedCollection[index];
  if (!album) return;
  const itemKey = collectionItemKey(album);
  const changedAlbum = selectedAlbumKey !== itemKey;
  selectedAlbumKey = itemKey;
  document.getElementById("featuredAlbum").classList.remove("is-empty");
  document.querySelectorAll("#albumGrid .album-card:not(.empty-slot)").forEach((card, cardIndex) => {
    const selected = cardIndex === index;
    card.classList.toggle("is-selected", selected);
    card.setAttribute("aria-pressed", String(selected));
  });
  document.getElementById("featuredName").textContent = album.name;
  document.getElementById("featuredArtist").textContent = [
    album.artist,
    album.description
  ].filter(Boolean).join(" · ") || t("collection.musicstudy_reward");
  const vinylCenter = document.getElementById("featuredVinylCenter");
  const recordImage = document.getElementById("featuredRecordImage");
  vinylCenter.hidden = Boolean(album.image);
  recordImage.hidden = !album.image;
  if (album.image) recordImage.src = album.image;
  const labelColor = /^#[0-9a-f]{6}$/i.test(album.color || "") ? album.color : "#b44dff";
  document.getElementById("featuredVinyl").style.setProperty("--record-label", labelColor);
  if (changedAlbum) setupAlbumPlayer(album, autoplay);
  else if (autoplay && albumAudio.paused) playCurrentTrack();
}

function chooseRandomCollectionRecord() {
  if (!displayedCollection.length) return;

  const currentKey = randomRecordIndex >= 0
    ? collectionItemKey(displayedCollection[randomRecordIndex])
    : null;
  const alternatives = displayedCollection
    .map((album, index) => ({ album, index }))
    .filter(({ album }) => collectionItemKey(album) !== currentKey);
  const candidates = alternatives.length
    ? alternatives
    : displayedCollection.map((album, index) => ({ album, index }));
  const chosen = candidates[Math.floor(Math.random() * candidates.length)];
  randomRecordIndex = chosen.index;

  const stage = document.getElementById("randomRecordStage");
  const image = document.getElementById("randomRecordImage");
  const name = document.getElementById("randomRecordName");
  const playButton = document.getElementById("playRandomRecord");

  stage.classList.remove("is-spinning");
  name.textContent = chosen.album.name;
  if (chosen.album.image) {
    image.src = chosen.album.image;
    image.alt = chosen.album.name;
    image.hidden = false;
  } else {
    image.removeAttribute("src");
    image.hidden = true;
  }
  playButton.hidden = false;
  document.getElementById("discoverRandomRecord").disabled = false;
}

function setupRandomRecordPanel() {
  const discoverButton = document.getElementById("discoverRandomRecord");
  const playButton = document.getElementById("playRandomRecord");
  const stage = document.getElementById("randomRecordStage");

  discoverButton.addEventListener("click", () => {
    if (!displayedCollection.length) return;
    if (randomRecordTimer) clearTimeout(randomRecordTimer);
    discoverButton.disabled = true;
    stage.classList.add("is-spinning");
    document.getElementById("randomRecordName").textContent =
      t(displayedCollection.length === 1 ? "collection.one_record" : "collection.finding");
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    randomRecordTimer = setTimeout(chooseRandomCollectionRecord, reducedMotion ? 120 : 850);
  });

  playButton.addEventListener("click", () => {
    if (randomRecordIndex < 0) return;
    showAlbum(randomRecordIndex, true);
  });
}

setupRandomRecordPanel();

function renderDiaryPreview() {
  const preview = document.getElementById("diaryPreview");
  if (state.diary.photo) {
    preview.innerHTML = `<img src="${state.diary.photo}" alt="${escapeHtml(t("diary.photo_alt"))}">`;
  } else preview.textContent = t("diary.no_photo");
}

function escapeHtml(value) {
  const div = document.createElement("div");
  div.textContent = value;
  return div.innerHTML;
}

function formatTimer(seconds) {
  const minutes = Math.floor(seconds / 60).toString().padStart(2, "0");
  const secs = (seconds % 60).toString().padStart(2, "0");
  return `${minutes}:${secs}`;
}

function updateTimerDisplays() {
  const text = formatTimer(timerSeconds);
  document.getElementById("mainTimer").textContent = text;
  document.getElementById("homeTimer").textContent = text;
  document.querySelectorAll("#timerButton, #homeTimerButton").forEach(button => {
    button.textContent = timerId ? "Ⅱ" : "▶";
  });
}

function toggleTimer() {
  if (timerId) {
    clearInterval(timerId);
    timerId = null;
  } else {
    timerId = setInterval(() => {
      timerSeconds++;
      state.studySeconds = (Number(state.studySeconds) || 0) + 1;
      persistState();
      updateTimerDisplays();
      renderHomeStats();
    }, 1000);
  }
  updateTimerDisplays();
}

document.querySelectorAll("[data-page]").forEach(el => el.addEventListener("click", () => navigate(el.dataset.page)));

document.querySelectorAll(".settings-tab").forEach(button => button.addEventListener("click", () => {
  document.querySelectorAll(".settings-tab").forEach(tab => {
    const active = tab === button;
    tab.classList.toggle("active", active);
    tab.setAttribute("aria-selected", String(active));
  });
  document.querySelectorAll("[data-settings-panel]").forEach(panel => {
    panel.hidden = panel.dataset.settingsPanel !== button.dataset.settingsTab;
  });
}));

document.getElementById("addSettingsInterest").addEventListener("click", () => {
  const input = document.getElementById("settingsCustomInterest");
  const interest = input.value.trim();
  if (!interest) {
    setSettingsStatus(t("settings.enter_interest"), true);
    input.focus();
    return;
  }
  addSettingsInterest(interest);
  input.value = "";
  setSettingsStatus("");
});

document.getElementById("settingsCustomInterest").addEventListener("keydown", event => {
  if (event.key === "Enter") {
    event.preventDefault();
    document.getElementById("addSettingsInterest").click();
  }
});

document.getElementById("settingsAppearance").addEventListener("change", event => {
  applySettingsAppearance(event.target.value);
});

document.getElementById("settingsForm").addEventListener("submit", async event => {
  event.preventDefault();
  const submitButton = document.getElementById("saveSettings");
  submitButton.disabled = true;
  try {
    await loadUserSettings();
    setSettingsStatus(t("settings.saving"));
    const payload = {
      first_name: document.getElementById("settingsFirstName").value,
      last_name: document.getElementById("settingsLastName").value,
      email: document.getElementById("settingsEmail").value,
      interests: [...document.querySelectorAll('#settingsInterests input[name="interests"]:checked')]
        .map(input => input.value),
      weekly_summary: document.getElementById("settingsWeeklySummary").checked,
      study_reminders: document.getElementById("settingsStudyReminders").checked,
      appearance: document.getElementById("settingsAppearance").value,
      theme: preferencesState.theme,
      accent_color: preferencesState.accent,
      language: i18n.manual ? i18n.code : ""
    };
    const response = await fetch(userSettingsApiUrl, {
      method: "POST",
      headers: {
        "X-CSRFToken": csrfToken,
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify(payload)
    });
    const settings = await response.json();
    if (!response.ok) throw new Error(t("settings.save_error"));
    applySettingsAppearance(settings.preferences.appearance);
    if (settings.preferences.theme && THEME_MAP.has(settings.preferences.theme)) {
      applyThemeVisual(settings.preferences.theme);
    }
    preferencesState.accent = normalizeHex(settings.preferences.accent_color) || "";
    applyAccentVisual(preferencesState.accent);
    renderThemeCards();
    updatePreferenceCache();
    setSettingsStatus(t("settings.saved"));
  } catch (error) {
    setSettingsStatus(t("settings.save_failed", { error: error.message }), true);
  } finally {
    submitButton.disabled = false;
  }
});

document.getElementById("addTaskButton").addEventListener("click", () => document.getElementById("taskDialog").showModal());
document.getElementById("cancelTask").addEventListener("click", () => document.getElementById("taskDialog").close());
const taskSortSelect = document.getElementById("taskSort");
taskSortSelect.value = taskSortMode;
taskSortSelect.addEventListener("change", event => {
  taskSortMode = event.target.value === "priority" ? "priority" : "default";
  localStorage.setItem(`skillupTaskSort:${userId}`, taskSortMode);
  renderTasks();
});
document.getElementById("taskForm").addEventListener("submit", event => {
  event.preventDefault();
  const name = document.getElementById("taskName").value.trim();
  if (!name) return;
  const submitButton = document.querySelector("#taskForm button[type=submit]");
  const xp = Number(document.getElementById("taskXp").value);
  const priority = document.getElementById("taskPriority").value;
  submitButton.disabled = true;
  fetch(tasksApiUrl, {
    method: "POST",
    headers: {
      "X-CSRFToken": csrfToken,
      "Content-Type": "application/json",
      Accept: "application/json"
    },
    body: JSON.stringify({ name, xp, priority })
  })
    .then(async response => {
      const result = await response.json();
      if (!response.ok) throw new Error(t("errors.create_task"));
      state.tasks.push(result.task);
      state.xp = result.xp;
      document.getElementById("taskName").value = "";
      document.getElementById("taskDialog").close();
      saveState();
    })
    .catch(error => alert(error.message))
    .finally(() => {
      submitButton.disabled = false;
    });
});

document.getElementById("timerButton").addEventListener("click", toggleTimer);
document.getElementById("homeTimerButton").addEventListener("click", () => { navigate("timer"); toggleTimer(); });
document.querySelectorAll(".preset-buttons button").forEach(button => button.addEventListener("click", () => {
  timerSeconds += Number(button.dataset.minutes) * 60;
  updateTimerDisplays();
}));
document.getElementById("resetTimer").addEventListener("click", () => {
  if (timerId) clearInterval(timerId);
  timerId = null;
  timerSeconds = 0;
  updateTimerDisplays();
});

document.getElementById("photoInput").addEventListener("change", event => {
  const file = event.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    state.diary.photo = reader.result;
    renderDiaryPreview();
  };
  reader.readAsDataURL(file);
});
const homePhotoInput = document.getElementById("homePhotoInput");
function chooseHomePhoto() {
  homePhotoInput.value = "";
  homePhotoInput.click();
}
document.getElementById("addHomePhoto").addEventListener("click", chooseHomePhoto);
document.getElementById("changeHomePhoto").addEventListener("click", chooseHomePhoto);
homePhotoInput.addEventListener("change", event => {
  const file = event.target.files[0];
  if (file) storeHomePhoto(file);
});
document.getElementById("deleteHomePhoto").addEventListener("click", removeHomePhoto);
document.getElementById("photoPositionX").addEventListener("input", event => {
  homePhotoPosition.x = Number(event.target.value);
  renderHomePhoto();
});
document.getElementById("photoPositionY").addEventListener("input", event => {
  homePhotoPosition.y = Number(event.target.value);
  renderHomePhoto();
});
document.getElementById("photoPositionX").addEventListener("change", saveHomePhotoPosition);
document.getElementById("photoPositionY").addEventListener("change", saveHomePhotoPosition);
document.getElementById("diaryText").addEventListener("input", event => {
  state.diary.text = event.target.value;
});
document.getElementById("saveDiary").addEventListener("click", () => {
  state.diary.text = document.getElementById("diaryText").value;
  saveState();
  document.getElementById("saveDiary").textContent = t("diary.saved");
  setTimeout(() => {
    document.getElementById("saveDiary").textContent = t("diary.save");
  }, 900);
});

document.getElementById("inspireMe").addEventListener("click", () => {
  if (motivationQueue.length === 0) {
    motivationQueue = shuffledIndexes(motivationSpeeches.map((_, index) => index));
    const firstSpeech = motivationSpeeches[motivationQueue[0]];
    if (firstSpeech.artist === lastMotivationArtist) {
      const differentArtistPosition = motivationQueue.findIndex(index =>
        motivationSpeeches[index].artist !== lastMotivationArtist
      );
      if (differentArtistPosition > 0) {
        [motivationQueue[0], motivationQueue[differentArtistPosition]] =
          [motivationQueue[differentArtistPosition], motivationQueue[0]];
      }
    }
  }

  const speech = motivationSpeeches[motivationQueue.shift()];
  lastMotivationArtist = speech.artist;
  const motivationQuote = document.getElementById("motivationQuote");
  motivationQuote.dataset.i18nSkip = "true";
  motivationQuote.textContent = speech.summary;
  const attribution = document.getElementById("motivationAttribution");
  attribution.replaceChildren();
  attribution.append(`${speech.artist} · ${speech.event}, ${speech.year} · `);
  const source = document.createElement("a");
  source.href = speech.url;
  source.target = "_blank";
  source.rel = "noopener noreferrer";
  source.textContent = speech.source;
  attribution.appendChild(source);
});

const musicChatPanel = document.getElementById("musicChatPanel");
const musicChatInput = document.getElementById("musicChatInput");
const musicChatMessages = document.getElementById("musicChatMessages");
const musicChatStatus = document.getElementById("musicChatStatus");
const musicChatSend = document.getElementById("musicChatSend");

document.getElementById("toggleMusicChat").addEventListener("click", event => {
  musicChatPanel.hidden = !musicChatPanel.hidden;
  event.currentTarget.setAttribute("aria-expanded", String(!musicChatPanel.hidden));
  event.currentTarget.textContent = t(musicChatPanel.hidden ? "diary.open_ai" : "diary.collapse_chat");
  if (!musicChatPanel.hidden) musicChatInput.focus();
});

function appendMusicChatMessage(role, text) {
  const message = document.createElement("p");
  message.className = `music-chat-bubble ${role}`;
  message.textContent = text;
  musicChatMessages.appendChild(message);
  musicChatMessages.scrollTop = musicChatMessages.scrollHeight;
}

document.getElementById("musicChatForm").addEventListener("submit", async event => {
  event.preventDefault();
  const text = musicChatInput.value.trim();
  if (!text || musicChatSend.disabled) return;

  const requestMessages = [...musicChatHistory, { role: "user", content: text }].slice(-12);
  appendMusicChatMessage("user", text);
  musicChatInput.value = "";
  musicChatStatus.textContent = t("diary.chat_thinking");
  musicChatSend.disabled = true;

  try {
    const response = await fetch(musicChatApiUrl, {
      method: "POST",
      headers: {
        "X-CSRFToken": csrfToken,
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify({ messages: requestMessages })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(t("diary.chat_error_reply"));
    if (typeof result.reply !== "string" || !result.reply.trim()) {
      throw new Error(t("diary.chat_empty"));
    }
    musicChatHistory = [...requestMessages, { role: "assistant", content: result.reply }].slice(-12);
    appendMusicChatMessage("assistant", result.reply);
    musicChatStatus.textContent = "";
  } catch (error) {
    musicChatStatus.textContent = error.message || t("diary.chat_generic");
  } finally {
    musicChatSend.disabled = false;
    musicChatInput.focus();
  }
});

const packDialog = document.getElementById("packDialog");
const packRip = document.getElementById("packRip");
const packRipProgress = document.getElementById("packRipProgress");
const packSoundToggle = document.getElementById("packSoundToggle");

function renderPackSoundToggle() {
  packSoundToggle.replaceChildren();
  packSoundToggle.append(`${packSoundEnabled ? "🔊 " : "🔇 "}`);
  const label = document.createElement("span");
  label.textContent = t(packSoundEnabled ? "packs.sound_on" : "packs.sound_off");
  packSoundToggle.appendChild(label);
  packSoundToggle.setAttribute("aria-pressed", String(packSoundEnabled));
}
packSoundToggle.addEventListener("click", () => {
  packSoundEnabled = !packSoundEnabled;
  localStorage.setItem(`skillupPackSound:${userId}`, String(packSoundEnabled));
  renderPackSoundToggle();
});

packRip.addEventListener("pointerdown", event => {
  if (!activePack || packDrawInProgress) return;
  ripPointerStart = { id: event.pointerId, x: event.clientX };
  packRip.setPointerCapture(event.pointerId);
  event.preventDefault();
});
packRip.addEventListener("pointermove", event => {
  if (!ripPointerStart || event.pointerId !== ripPointerStart.id || packDrawInProgress) return;
  const delta = event.clientX - ripPointerStart.x;
  const threshold = Math.min(140, packRip.clientWidth * 0.45);
  const progress = Math.min(1, Math.max(0, -delta / threshold));
  ripOffset = Math.min(0, delta);
  packRip.style.transform = `translateX(${Math.max(-150, ripOffset)}px) rotate(${Math.max(-10, ripOffset / 14)}deg)`;
  packRipProgress.style.width = `${progress * 100}%`;
});
packRip.addEventListener("pointerup", event => {
  if (!ripPointerStart || event.pointerId !== ripPointerStart.id) return;
  const delta = event.clientX - ripPointerStart.x;
  const threshold = Math.min(140, packRip.clientWidth * 0.45);
  ripPointerStart = null;
  if (delta <= -threshold) {
    ripOffset = 0;
    packRip.style.transform = "";
    packRipProgress.style.width = "100%";
    tearAndOpenPack();
    return;
  }
  ripOffset = 0;
  packRip.style.transform = "";
  packRipProgress.style.width = "0%";
});
packRip.addEventListener("pointercancel", () => {
  ripPointerStart = null;
  ripOffset = 0;
  packRip.style.transform = "";
  packRipProgress.style.width = "0%";
});
packRip.addEventListener("keydown", event => {
  if ((event.key === "Enter" || event.key === " ") && activePack && !packDrawInProgress) {
    event.preventDefault();
    tearAndOpenPack();
  }
});
packDialog.addEventListener("cancel", event => {
  if (packDrawInProgress) event.preventDefault();
});
document.getElementById("closePack").addEventListener("click", () => {
  pendingResult = null;
  saveState();
  document.getElementById("packDialog").close();
  navigate("collection");
});
packDialog.addEventListener("close", () => {
  document.getElementById("resultCover").classList.remove("pack-opening", "pack-revealed");
  if (activePackButton) activePackButton.disabled = false;
  activePackButton = null;
  activePack = null;
  packDrawInProgress = false;
  ripPointerStart = null;
  ripOffset = 0;
  if (!pendingResult) return;
  pendingResult = null;
  saveState();
  renderShop();
  renderHomePacks();
});

function updatePackResultOverflow() {
  ["resultTitle", "resultArtist"].forEach(id => {
    const element = document.getElementById(id);
    if (!element) return;
    const text = element.textContent.trim();
    element.classList.remove("is-expanded", "is-truncated");
    element.removeAttribute("role");
    element.removeAttribute("tabindex");
    element.removeAttribute("aria-expanded");
    element.removeAttribute("aria-label");
    if (!text) {
      element.removeAttribute("title");
      return;
    }
    element.title = text;
    const truncated = element.scrollHeight > element.clientHeight + 2
      || element.scrollWidth > element.clientWidth + 2;
    if (truncated) {
      element.classList.add("is-truncated");
      element.setAttribute("role", "button");
      element.setAttribute("tabindex", "0");
      element.setAttribute("aria-expanded", "false");
      element.setAttribute("aria-label", `${text}. ${t("packs.expand_hint")}`);
    }
  });
}

function togglePackResultExpansion(element) {
  if (!element.classList.contains("is-truncated")) return;
  const expanded = element.classList.toggle("is-expanded");
  element.setAttribute("aria-expanded", String(expanded));
}

function setupPackResultHandlers() {
  ["resultTitle", "resultArtist"].forEach(id => {
    const element = document.getElementById(id);
    if (!element) return;
    element.addEventListener("click", () => togglePackResultExpansion(element));
    element.addEventListener("keydown", event => {
      if (event.key !== "Enter" && event.key !== " ") return;
      if (!element.classList.contains("is-truncated")) return;
      event.preventDefault();
      togglePackResultExpansion(element);
    });
  });
  window.addEventListener("resize", () => {
    const dialog = document.getElementById("packDialog");
    const reveal = document.getElementById("packRevealContent");
    if (dialog?.open && reveal && !reveal.hidden) updatePackResultOverflow();
  });
}

function renderLevelUpSoundToggle() {
  const toggle = document.getElementById("levelUpSoundToggle");
  const label = document.getElementById("levelUpSoundLabel");
  if (!toggle || !label) return;
  toggle.setAttribute("aria-pressed", String(levelUpSoundEnabled));
  toggle.setAttribute("aria-label", t(levelUpSoundEnabled ? "levelup.sound_disable_aria" : "levelup.sound_enable_aria"));
  label.textContent = t(levelUpSoundEnabled ? "levelup.sound_on" : "levelup.sound_off");
}

function playLevelUpSound() {
  if (!levelUpSoundEnabled) return;
  const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextConstructor) return;
  try {
    levelUpAudioContext = levelUpAudioContext || new AudioContextConstructor();
    const play = () => {
      const context = levelUpAudioContext;
      const now = context.currentTime;
      const master = context.createGain();
      master.gain.setValueAtTime(0.0001, now);
      master.gain.exponentialRampToValueAtTime(0.2, now + 0.06);
      master.gain.exponentialRampToValueAtTime(0.0001, now + 1.7);
      master.connect(context.destination);
      const notes = [
        { frequency: 523.25, start: 0, duration: 0.5 },
        { frequency: 659.25, start: 0.12, duration: 0.55 },
        { frequency: 783.99, start: 0.24, duration: 0.6 },
        { frequency: 1046.5, start: 0.38, duration: 1.0 }
      ];
      notes.forEach(({ frequency, start, duration }) => {
        const oscillator = context.createOscillator();
        const shimmer = context.createOscillator();
        const voice = context.createGain();
        const shimmerGain = context.createGain();
        oscillator.type = "sine";
        oscillator.frequency.setValueAtTime(frequency, now + start);
        shimmer.type = "triangle";
        shimmer.frequency.setValueAtTime(frequency * 2, now + start);
        voice.gain.setValueAtTime(0.0001, now + start);
        voice.gain.exponentialRampToValueAtTime(0.9, now + start + 0.03);
        voice.gain.exponentialRampToValueAtTime(0.0001, now + start + duration);
        shimmerGain.gain.setValueAtTime(0.0001, now + start);
        shimmerGain.gain.exponentialRampToValueAtTime(0.16, now + start + 0.04);
        shimmerGain.gain.exponentialRampToValueAtTime(0.0001, now + start + duration);
        oscillator.connect(voice);
        shimmer.connect(shimmerGain);
        voice.connect(master);
        shimmerGain.connect(master);
        oscillator.start(now + start);
        shimmer.start(now + start);
        oscillator.stop(now + start + duration + 0.05);
        shimmer.stop(now + start + duration + 0.05);
      });
    };
    if (levelUpAudioContext.state === "suspended") {
      levelUpAudioContext.resume().then(play).catch(error => {
        console.warn("Браузер заблокував звук підвищення рівня:", error);
      });
    } else {
      play();
    }
  } catch (error) {
    console.warn("Звук підвищення рівня недоступний у цьому браузері:", error);
  }
}

function spawnLevelUpParticles() {
  const container = document.getElementById("levelUpParticles");
  if (!container) return;
  container.replaceChildren();
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const colors = ["#c7b3ff", "#a78bfa", "#f4f2f8", "#e8c98f", "#8f9df5"];
  for (let index = 0; index < 28; index += 1) {
    const particle = document.createElement("span");
    particle.className = `levelup-particle${index % 5 === 0 ? " is-sparkle" : ""}`;
    particle.style.setProperty("--x", `${Math.round(8 + Math.random() * 84)}%`);
    particle.style.setProperty("--y", `${Math.round(54 + Math.random() * 32)}%`);
    particle.style.setProperty("--size", `${(2 + Math.random() * 4).toFixed(1)}px`);
    particle.style.setProperty("--rise", `${(120 + Math.random() * 280).toFixed(0)}px`);
    particle.style.setProperty("--drift", `${(Math.random() * 90 - 45).toFixed(0)}px`);
    particle.style.setProperty("--duration", `${(1.8 + Math.random() * 1.6).toFixed(2)}s`);
    particle.style.setProperty("--delay", `${(Math.random() * 0.7).toFixed(2)}s`);
    particle.style.setProperty("--color", colors[index % colors.length]);
    container.appendChild(particle);
  }
}

function showLevelUp(levelUp) {
  const overlay = document.getElementById("levelUpOverlay");
  if (!overlay || !levelUp) return;
  clearTimeout(levelUpHideTimer);
  levelUpHideTimer = null;
  levelUpReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const targetLevel = Number(levelUp.to) || 1;
  const gained = Number(levelUp.gained) || 1;
  document.getElementById("levelUpNumber").textContent = String(targetLevel);
  document.getElementById("levelUpText").textContent = t("levelup.text", { level: targetLevel });
  const jump = document.getElementById("levelUpJump");
  if (gained > 1) {
    jump.textContent = t("levelup.jump", { count: gained });
    jump.hidden = false;
  } else {
    jump.hidden = true;
    jump.textContent = "";
  }
  renderLevelUpSoundToggle();
  spawnLevelUpParticles();
  overlay.hidden = false;
  overlay.classList.remove("is-open");
  void overlay.offsetWidth;
  overlay.classList.add("is-open");
  document.body.classList.add("levelup-open");
  playLevelUpSound();
  document.getElementById("levelUpContinue")?.focus({ preventScroll: true });
}

function hideLevelUp() {
  const overlay = document.getElementById("levelUpOverlay");
  if (!overlay || overlay.hidden) return;
  overlay.classList.remove("is-open");
  document.body.classList.remove("levelup-open");
  const finish = () => {
    overlay.hidden = true;
    document.getElementById("levelUpParticles")?.replaceChildren();
    levelUpHideTimer = null;
  };
  clearTimeout(levelUpHideTimer);
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) finish();
  else levelUpHideTimer = setTimeout(finish, 240);
  if (levelUpReturnFocus && document.contains(levelUpReturnFocus)) {
    levelUpReturnFocus.focus({ preventScroll: true });
  }
  levelUpReturnFocus = null;
}

document.getElementById("levelUpContinue").addEventListener("click", hideLevelUp);
document.getElementById("levelUpSoundToggle").addEventListener("click", () => {
  levelUpSoundEnabled = !levelUpSoundEnabled;
  localStorage.setItem(`skillupLevelUpSound:${userId}`, String(levelUpSoundEnabled));
  renderLevelUpSoundToggle();
});
document.addEventListener("keydown", event => {
  const overlay = document.getElementById("levelUpOverlay");
  if (!overlay || overlay.hidden) return;
  if (event.key === "Escape") {
    event.preventDefault();
    hideLevelUp();
    return;
  }
  if (event.key === "Tab") {
    const focusable = [...overlay.querySelectorAll("button:not(:disabled)")];
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }
});
document.getElementById("calendarPrev")?.addEventListener("click", () => shiftCalendarMonth(-1));
document.getElementById("calendarNext")?.addEventListener("click", () => shiftCalendarMonth(1));

async function initApp() {
  setupPreferenceControls();
  setupPackResultHandlers();
  await initInterfacePreferences();
  renderPackSoundToggle();
  renderLevelUpSoundToggle();
  const initialPage = window.location.hash.replace("#", "");
  if (document.getElementById(initialPage)) navigate(initialPage);
  else navigate("home");
  refreshLocalizedUI();
  loadCalendar();
  loadUserSettings().catch(error => setSettingsStatus(error.message, true));
  loadProgress().catch(error => {
    alert(t("errors.load_progress_alert", { error: error.message }));
  });
  loadShop();
  loadUserRewards().catch(error => {
    const artist = document.getElementById("featuredArtist");
    if (artist) artist.textContent = t("errors.load_collection", { error: error.message });
  });
  loadHomePhoto().catch(error => {
    showHomePhotoError(t("errors.load_home_photo", { error: error.message }));
  });
}

initApp();
