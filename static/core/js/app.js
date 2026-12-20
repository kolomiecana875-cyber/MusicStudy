const defaultState = {
  xp: 200,
  tasks: [
    { id: 1, name: "Підготуватися до уроку", xp: 50, done: false },
    { id: 2, name: "Прочитати 20 сторінок", xp: 50, done: false },
    { id: 3, name: "Потренуватися 30 хвилин", xp: 50, done: false }
  ],
  studySeconds: 0,
  diary: { text: "", photo: "" },
  collection: []
};

const userId = JSON.parse(document.getElementById("skillup-user-id").textContent);
const stateStorageKey = `skillupState:${userId}`;
const photoApiUrl = document.getElementById("homePhotoCard").dataset.photoApi;
const packsApiUrl = document.body.dataset.packsApi;
const userRewardsApiUrl = document.body.dataset.userRewardsApi;
const progressApiUrl = document.body.dataset.progressApi;
const progressInitializeApiUrl = document.body.dataset.progressInitializeApi;
const tasksApiUrl = document.body.dataset.tasksApi;
const musicChatApiUrl = document.body.dataset.musicChatApi;
const csrfToken = document.querySelector("#csrfForm input[name=csrfmiddlewaretoken]").value;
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
let lastMotivationIndex = -1;
const packCoverSourceCache = new Map();
const pendingTaskIds = new Set();
const motivationQuotes = [
  {
    text: "«I just wanna encourage people to do what they’re passionate about and to stay persistent.»",
    artist: "Бейонсе",
    source: "Промова на Grammy 2025, ELLE",
    url: "https://www.elle.com/culture/celebrities/a63562668/beyonce-speech-grammys-2025-transcript/"
  },
  {
    text: "«I’m not bossy. I’m the boss.»",
    artist: "Бейонсе",
    source: "Rolling Stone, 2014",
    url: "https://www.rollingstone.com/music/music-news/beyonce-wants-you-to-stop-saying-bossy-203689/"
  },
  {
    text: "«The only thing better than singing is more singing.»",
    artist: "Елла Фіцджеральд",
    source: "James Lane Post",
    url: "https://jameslanepost.com/ella-fitzgerald-the-only-thing-better-than-singing-is-more-singing/02/09/2021/Hamptons-News-Happenings"
  },
  {
    text: "«I don’t make music for eyes, I make music for ears.»",
    artist: "Адель",
    source: "Rolling Stone, 2011",
    url: "https://www.rollingstone.com/music/music-news/adele-opens-up-about-her-inspirations-looks-and-stage-fright-20120210/"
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

function loadState() {
  try {
    return { ...defaultState, ...JSON.parse(localStorage.getItem(stateStorageKey)) };
  } catch {
    return structuredClone(defaultState);
  }
}

function persistState() {
  localStorage.setItem(stateStorageKey, JSON.stringify(state));
}

function applyProgress(progress) {
  state.xp = progress.xp;
  state.tasks = progress.tasks;
  persistState();
  renderAll();
}

async function loadProgress() {
  const response = await fetch(progressApiUrl, { headers: { Accept: "application/json" } });
  let progress = await response.json();
  if (!response.ok) throw new Error(progress.error || "Не вдалося завантажити прогрес.");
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
    if (!initialized.ok) throw new Error(progress.error || "Не вдалося перенести прогрес до акаунта.");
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
  if (!response.ok) throw new Error(record.error || "Не вдалося отримати зображення профілю.");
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
    showHomePhotoError("Підтримуються лише JPG, PNG та WEBP.");
    return;
  }
  const formData = new FormData();
  formData.append("image", file);
  formData.append("x", homePhotoPosition.x);
  formData.append("y", homePhotoPosition.y);
  document.getElementById("photoSaveStatus").textContent = "Завантаження фото...";
  try {
    const response = await fetch(photoApiUrl, {
      method: "POST",
      headers: { "X-CSRFToken": csrfToken, Accept: "application/json" },
      body: formData
    });
    const record = await response.json();
    if (!response.ok) throw new Error(record.error || "Не вдалося зберегти фото.");
    homePhotoUrl = record.image;
    homePhotoPosition = { x: record.x, y: record.y };
    showHomePhotoError("");
    document.getElementById("photoSaveStatus").textContent = "Фото збережено в акаунті";
    renderHomePhoto();
  } catch (error) {
    document.getElementById("photoSaveStatus").textContent = "Не вдалося зберегти фото";
    showHomePhotoError(`Помилка збереження: ${error.message}`);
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
    if (!response.ok) throw new Error(record.error || "Не вдалося зберегти позицію фото.");
    homePhotoPosition = { x: record.x, y: record.y };
    document.getElementById("photoSaveStatus").textContent = "Позицію збережено";
    showHomePhotoError("");
  } catch (error) {
    document.getElementById("photoSaveStatus").textContent = "Не вдалося зберегти позицію";
    showHomePhotoError(`Помилка збереження: ${error.message}`);
  }
}

async function removeHomePhoto() {
  try {
    const response = await fetch(photoApiUrl, {
      method: "DELETE",
      headers: { "X-CSRFToken": csrfToken, Accept: "application/json" }
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Не вдалося видалити фото.");
    homePhotoUrl = null;
    homePhotoPosition = { x: 50, y: 50 };
    document.getElementById("homePhotoInput").value = "";
    document.getElementById("photoSaveStatus").textContent = "Фото збережено в акаунті";
    showHomePhotoError("");
    renderHomePhoto();
  } catch (error) {
    showHomePhotoError(`Не вдалося видалити фото: ${error.message}`);
  }
}

function showPage(page) {
  document.querySelectorAll(".page").forEach(el => el.classList.toggle("active", el.id === page));
  document.querySelectorAll(".nav-item").forEach(el => el.classList.toggle("active", el.dataset.page === page));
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
  document.getElementById("levelText").textContent = `Level ${level}`;
  document.getElementById("xpText").textContent = `${levelXp} / 500 XP`;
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
    ? `${hours} год ${minutes} хв`
    : `${minutes} хв`;
  document.getElementById("completedTasksStat").textContent = state.tasks.filter(task => task.done).length;
  document.getElementById("rewardsCountStat").textContent = state.collection.length + serverRewards.length;
}

function renderTasks() {
  const taskList = document.getElementById("taskList");
  taskList.innerHTML = "";
  state.tasks.forEach(task => {
    const row = document.createElement("div");
    row.className = `task-row ${task.done ? "done" : ""}`;
    row.innerHTML = `
      <button class="task-check ${task.done ? "done" : ""}" aria-label="Позначити завдання">${task.done ? "✓" : ""}</button>
      <span class="task-name">${escapeHtml(task.name)}</span>
      <span class="task-xp">${task.done ? "завершено" : `+${task.xp} XP`}</span>
      <button class="delete-task" aria-label="Видалити">×</button>`;
    row.querySelector(".task-check").addEventListener("click", event => toggleTask(task.id, event.currentTarget));
    row.querySelector(".delete-task").addEventListener("click", event => deleteTask(task.id, event.currentTarget));
    taskList.appendChild(row);
  });

  const today = document.getElementById("todayTasks");
  today.innerHTML = "";
  const todayTasks = state.tasks.slice(0, 4);
  todayTasks.forEach(task => {
    const item = document.createElement("div");
    item.className = "today-task";
    item.innerHTML = `<button class="task-check ${task.done ? "done" : ""}">${task.done ? "✓" : ""}</button><span>${escapeHtml(task.name)}</span>`;
    item.querySelector("button").addEventListener("click", event => toggleTask(task.id, event.currentTarget));
    today.appendChild(item);
  });
  if (!state.tasks.length) today.innerHTML = '<span style="color:#a68bb5">Завдань ще немає</span>';
  const todayXp = document.getElementById("todayXp");
  if (todayXp) {
    const remainingXp = todayTasks.filter(task => !task.done).reduce((sum, task) => sum + task.xp, 0);
    todayXp.textContent = `+${remainingXp} XP`;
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
    if (!response.ok) throw new Error(progress.error || "Не вдалося оновити завдання.");
    applyProgress(progress);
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
    if (!response.ok) throw new Error(result.error || "Не вдалося видалити завдання.");
    state.tasks = state.tasks.filter(task => task.id !== id);
    saveState();
  } catch (error) {
    alert(error.message);
  } finally {
    button.disabled = false;
  }
}

function renderShop() {
  const grid = document.getElementById("shopGrid");
  grid.innerHTML = "";
  if (shopLoadError) {
    grid.innerHTML = `<p class="shop-status">Помилка: ${escapeHtml(shopLoadError)}</p>`;
    return;
  }
  if (availablePacks === null) {
    grid.innerHTML = '<p class="shop-status">Завантажую Mystery Packs…</p>';
    return;
  }
  if (!availablePacks.length) {
    grid.innerHTML = '<p class="shop-status">Паків ще немає. Додай нагороди й пак у Django admin.</p>';
    return;
  }
  availablePacks.forEach(pack => {
    const card = document.createElement("article");
    card.className = "panel shop-card";
    card.innerHTML = `
      <div class="pack-art-frame">
        ${pack.cover
          ? `<img class="pack-cover" src="${escapeHtml(pack.cover)}" alt="">`
          : '<div class="pack-cover-placeholder">Mystery Pack</div>'}
      </div>
      <h3>${escapeHtml(pack.name)}</h3>
      <p class="pack-description">${escapeHtml(pack.description || "")}</p>
      <div class="pack-progress">
        <div class="pack-progress-label">
          <span>${escapeHtml(pack.progress_label)}</span>
          <strong>${pack.percentage}%</strong>
        </div>
        <div class="pack-progress-track" role="progressbar" aria-label="Прогрес колекції ${escapeHtml(pack.name)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pack.percentage}">
          <span style="width:${pack.percentage}%"></span>
        </div>
      </div>
      <strong>${pack.cost_xp} XP</strong>
      ${pack.complete ? '<p class="pack-complete">You\'ve collected them all! ♡</p>' : ""}
      <button class="buy-button" ${pack.complete ? "disabled" : ""}>${pack.complete ? "Collection complete" : "Open Mystery Pack"}</button>`;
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
    grid.innerHTML = '<p class="shop-status">Паків ще немає. Додай пак і фото в адмінці.</p>';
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
          : '<span class="home-pack-placeholder">Mystery Pack</span>'}
      </span>
      <span class="home-pack-name">${escapeHtml(pack.name)}</span>
      <span class="home-pack-progress">${escapeHtml(pack.progress_label)}</span>`;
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
    if (!response.ok) throw new Error(data.error || "Не вдалося завантажити Mystery Packs.");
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
  if (!response.ok) throw new Error(data.error || "Не вдалося завантажити колекцію.");
  serverRewards = data.photos || data.rewards || [];
  renderCollection();
  renderHomeStats();
}

function buyPack(pack, button) {
  if (activePack || packDrawInProgress) return;
  if (state.xp < pack.cost_xp) {
    alert("Недостатньо XP");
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
  document.getElementById("packRipHint").textContent = "Затисни пак і потягни вліво";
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
  ripHint.textContent = "Пак розривається…";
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
        alert("You've collected them all! ♡");
        return;
      }
      throw new Error(data.error || "Не вдалося відкрити пак.");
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
    document.getElementById("resultTitle").textContent = openedPhoto.name || openedPhoto.caption || pack.name;
    document.getElementById("resultArtist").textContent = `Випало з паку «${pack.name}»`;
    const resultCover = document.getElementById("resultCover");
    resultCover.style.background = openedPhoto.image
      ? `url("${openedPhoto.image}") center / cover`
      : "";
    resultCover.querySelector("span").hidden = Boolean(openedPhoto.image);
    resultCover.classList.remove("pack-opening");
    resultCover.classList.add("pack-revealed");
    document.getElementById("packRipStage").hidden = true;
    document.getElementById("packRevealContent").hidden = false;
    saveState();
  } catch (error) {
    ripButton.classList.remove("pack-ripping");
    ripButton.style.transform = "";
    ripOffset = 0;
    document.getElementById("packRipProgress").style.width = "0%";
    ripHint.textContent = `${error.message} Проведи вліво ще раз, щоб повторити.`;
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
  if (state) state.textContent = isPlaying ? "PLAYING" : "PAUSED";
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
    shuffleMode ? "Вимкнути Random" : "Увімкнути Random"
  );
  shuffleTrackButton.title = shuffleMode ? "Random увімкнено" : "Random";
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
  playTrackButton.setAttribute("aria-label", isPlaying ? "Пауза" : "Відтворити");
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
    document.getElementById("albumPlayerStatus").textContent =
      "Для цього треку ще немає аудіофайлу. Додай його в Django Admin.";
    return;
  }
  try {
    await albumAudio.play();
    document.getElementById("albumPlayerStatus").textContent =
      `Відтворюється: ${track.title}${shuffleMode ? " · Random" : ""}`;
  } catch (error) {
    document.getElementById("albumPlayerStatus").textContent =
      "Не вдалося почати відтворення. Натисни Play ще раз або перевір аудіофайл.";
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
    document.getElementById("albumPlayerStatus").textContent =
      `Для треку «${track.title}» ще не завантажено аудіофайл. Додай його в Django Admin.`;
    updatePlayerControls();
    return;
  }
  albumAudio.src = track.audio_url;
  albumAudio.load();
  document.getElementById("albumPlayerStatus").textContent = "Трек готовий до відтворення.";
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
    option.textContent = "Треки ще не додані";
    albumTrackSelect.appendChild(option);
    albumTrackSelect.disabled = true;
    selectedTrackIndex = -1;
    albumAudio.pause();
    albumAudio.removeAttribute("src");
    albumAudio.load();
    document.getElementById("currentTrackTitle").textContent = "Плейлист поки порожній";
    document.getElementById("albumPlayerStatus").textContent =
      "Для цього альбому треки ще не додано. Додай їх через Django Admin.";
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
      track.audio_url ? "" : "(аудіо ще не додано)"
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
  option.textContent = "Треки ще не додані";
  albumTrackSelect.appendChild(option);
  albumTrackSelect.disabled = true;
  document.getElementById("currentTrackTitle").textContent = "Вибери платівку";
  document.getElementById("albumPlayerStatus").textContent =
    "Відкрий пластинку з колекції, щоб переглянути її треки.";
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
  document.getElementById("albumPlayerStatus").textContent =
    "Усі треки з аудіо завершено. Натисни Play, щоб почати нове коло.";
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
    document.getElementById("albumPlayerStatus").textContent = shuffleMode
      ? "Random увімкнено: треки з аудіо відтворюються без повторів у цьому колі."
      : "Увімкнено звичайний порядок відтворення.";
  }
});
document.getElementById("toggleTrackMute").addEventListener("click", event => {
  albumAudio.muted = !albumAudio.muted;
  event.currentTarget.classList.toggle("is-muted", albumAudio.muted);
  event.currentTarget.setAttribute("aria-pressed", String(albumAudio.muted));
  event.currentTarget.setAttribute("aria-label", albumAudio.muted ? "Увімкнути звук" : "Вимкнути звук");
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
    document.getElementById("albumPlayerStatus").textContent =
      "Не вдалося завантажити аудіофайл. Перевір файл і спробуй ще раз.";
  }
  updatePlayerControls();
});

function renderCollection() {
  const grid = document.getElementById("albumGrid");
  const preserveKey = selectedAlbumKey;
  grid.innerHTML = "";
  displayedCollection = [...state.collection, ...serverRewards];
  displayedCollection.forEach((album, index) => {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "album-card";
    card.setAttribute("aria-label", `Обрати альбом: ${album.name}`);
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
    document.getElementById("randomRecordName").textContent =
      "No records in your collection";
    document.getElementById("playRandomRecord").hidden = true;
  }
  if (displayedCollection.length) {
    const preservedIndex = displayedCollection.findIndex(album => collectionItemKey(album) === preserveKey);
    showAlbum(preservedIndex >= 0 ? preservedIndex : displayedCollection.length - 1);
  }
  else {
    selectedAlbumKey = null;
    document.getElementById("featuredAlbum").classList.add("is-empty");
    document.getElementById("featuredName").textContent = "альбом не обрано";
    document.getElementById("featuredArtist").textContent = "колекція порожня";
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
  ].filter(Boolean).join(" · ") || "Нагорода MusicStudy";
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
      displayedCollection.length === 1 ? "One record in your collection" : "Finding a record...";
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
    preview.innerHTML = `<img src="${state.diary.photo}" alt="Фото з щоденника">`;
  } else preview.textContent = "Немає фото";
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
document.querySelectorAll(".nav-item").forEach(el => el.classList.toggle("active", el.dataset.page === "home"));

document.getElementById("addTaskButton").addEventListener("click", () => document.getElementById("taskDialog").showModal());
document.getElementById("cancelTask").addEventListener("click", () => document.getElementById("taskDialog").close());
document.getElementById("taskForm").addEventListener("submit", event => {
  event.preventDefault();
  const name = document.getElementById("taskName").value.trim();
  if (!name) return;
  const submitButton = document.querySelector("#taskForm button[type=submit]");
  const xp = Number(document.getElementById("taskXp").value);
  submitButton.disabled = true;
  fetch(tasksApiUrl, {
    method: "POST",
    headers: {
      "X-CSRFToken": csrfToken,
      "Content-Type": "application/json",
      Accept: "application/json"
    },
    body: JSON.stringify({ name, xp })
  })
    .then(async response => {
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не вдалося створити завдання.");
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
  document.getElementById("saveDiary").textContent = "Saved!";
  setTimeout(() => document.getElementById("saveDiary").textContent = "Save entry", 900);
});

document.getElementById("inspireMe").addEventListener("click", () => {
  lastMotivationIndex = (lastMotivationIndex + 1) % motivationQuotes.length;
  const quote = motivationQuotes[lastMotivationIndex];
  document.getElementById("motivationQuote").textContent = quote.text;
  const attribution = document.getElementById("motivationAttribution");
  attribution.replaceChildren();
  attribution.append(`${quote.artist} · `);
  const source = document.createElement("a");
  source.href = quote.url;
  source.target = "_blank";
  source.rel = "noopener noreferrer";
  source.textContent = quote.source;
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
  event.currentTarget.textContent = musicChatPanel.hidden ? "Відкрити AI-чат" : "Згорнути чат";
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
  musicChatStatus.textContent = "Музичний помічник готує добірку…";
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
    if (!response.ok) throw new Error(result.error || "Не вдалося отримати відповідь.");
    if (typeof result.reply !== "string" || !result.reply.trim()) {
      throw new Error("Помічник повернув порожню відповідь.");
    }
    musicChatHistory = [...requestMessages, { role: "assistant", content: result.reply }].slice(-12);
    appendMusicChatMessage("assistant", result.reply);
    musicChatStatus.textContent = "";
  } catch (error) {
    musicChatStatus.textContent = error.message || "Сталася помилка. Спробуй ще раз.";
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
  packSoundToggle.textContent = packSoundEnabled ? "🔊 Звук увімкнено" : "🔇 Звук вимкнено";
  packSoundToggle.setAttribute("aria-pressed", String(packSoundEnabled));
}

renderPackSoundToggle();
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

const initialPage = window.location.hash.replace("#", "");
if (document.getElementById(initialPage)) navigate(initialPage);
else navigate("home");
renderAll();
loadProgress().catch(error => {
  alert(`Не вдалося завантажити прогрес з акаунта: ${error.message}`);
});
loadShop();
loadUserRewards().catch(error => {
  document.getElementById("featuredArtist").textContent = `Не вдалося завантажити колекцію: ${error.message}`;
});
loadHomePhoto().catch(error => {
  showHomePhotoError(`Не вдалося завантажити фото з сервера: ${error.message}`);
});
