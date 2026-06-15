import cors from "cors";
import express from "express";

const HOST = String(process.env.HOST || "0.0.0.0").trim() || "0.0.0.0";
const PORT = clampInteger(process.env.PORT, 3000, 1, 65535);
const REQUEST_TIMEOUT_MS = clampInteger(process.env.REQUEST_TIMEOUT_MS, 10000, 2000, 30000);
const URBAN_STRIFE_STATUS_CACHE_TTL_MS = clampInteger(process.env.URBAN_STRIFE_STATUS_CACHE_TTL_MS, 60000, 1000, 300000);

const URBAN_STRIFE_STEAM_APP_ID = 710230;
const URBAN_STRIFE_STEAM_URL = "https://store.steampowered.com/app/710230/Urban_Strife/";
const URBAN_STRIFE_SITE_URL = "https://www.urbanstrifegame.com/";
const URBAN_STRIFE_STEAM_DISCUSSIONS_URL = "https://steamcommunity.com/app/710230/discussions/";
const URBAN_STRIFE_STEAM_WORKSHOP_URL = "https://steamcommunity.com/app/710230/workshop/";
const URBAN_STRIFE_STEAM_NEWS_URL = "https://store.steampowered.com/news/app/710230";
const URBAN_STRIFE_YOUTUBE_URL = "https://www.youtube.com/channel/UCIrmrTOFlHOjSFljU7f9eqA";

const app = express();
const responseCache = new Map();

app.disable("x-powered-by");
app.use(cors());
app.use(express.json());

function clampInteger(value, fallback, min, max) {
  const parsed = Number.parseInt(String(value ?? ""), 10);

  if (!Number.isFinite(parsed)) {
    return fallback;
  }

  return Math.min(max, Math.max(min, parsed));
}

function normalizeOptionalInteger(value, min, max) {
  if (value === undefined || value === null || value === "") {
    return null;
  }

  const parsed = Number.parseInt(String(value), 10);

  if (!Number.isFinite(parsed)) {
    return null;
  }

  return Math.min(max, Math.max(min, parsed));
}

function sanitizeDisplayText(value, maxLength = 240) {
  return String(value || "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

function getCachedPayload(key, ttlMs) {
  const cached = responseCache.get(key);

  if (!cached) {
    return null;
  }

  if (Date.now() - cached.createdAt > ttlMs) {
    responseCache.delete(key);
    return null;
  }

  return cached.payload;
}

function setCachedPayload(key, payload) {
  responseCache.set(key, {
    payload,
    createdAt: Date.now()
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchPageStatus(url, sourceLabel) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      method: "GET",
      headers: {
        "User-Agent": "falloutfanatics-urban-strife-api/1.0",
        Accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8"
      },
      redirect: "follow",
      signal: controller.signal
    });

    return {
      ok: response.ok,
      status: response.status,
      url: response.url || url
    };
  } catch (error) {
    if (error?.name === "AbortError") {
      throw new Error(`${sourceLabel} request timed out`);
    }

    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function fetchSteamCurrentPlayers(appId = URBAN_STRIFE_STEAM_APP_ID) {
  let lastError = null;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      let payload;

      try {
        const response = await fetch(
          `https://api.steampowered.com/ISteamUserStats/GetNumberOfCurrentPlayers/v1/?appid=${appId}`,
          {
            redirect: "follow",
            signal: controller.signal
          }
        );

        if (!response.ok) {
          throw new Error(`Steam current players API returned HTTP ${response.status}`);
        }

        payload = await response.json();
      } finally {
        clearTimeout(timeoutId);
      }

      return normalizeOptionalInteger(payload?.response?.player_count, 0, 50000000);
    } catch (error) {
      lastError = error;

      if (attempt < 1) {
        await sleep(350);
      }
    }
  }

  throw lastError || new Error("Steam current players API request failed.");
}

function getStateFromStatus(ok, hasValue = true) {
  if (ok === true && hasValue) {
    return "online";
  }

  if (ok === false) {
    return "offline";
  }

  return "unknown";
}

function toHttpValueLabel(statusCode) {
  return statusCode ? `HTTP ${statusCode}` : "—";
}

async function getUrbanStrifeStatusPayload() {
  const cacheKey = "urban-strife:status";
  const cached = getCachedPayload(cacheKey, URBAN_STRIFE_STATUS_CACHE_TTL_MS);

  if (cached?.items && Array.isArray(cached.items)) {
    return {
      ...cached,
      cached: true
    };
  }

  const [
    steamPlayersResult,
    steamStorePageResult,
    sitePageResult,
    discussionsPageResult,
    workshopPageResult,
    newsPageResult,
    youtubePageResult
  ] = await Promise.allSettled([
    fetchSteamCurrentPlayers(),
    fetchPageStatus(URBAN_STRIFE_STEAM_URL, "Urban Strife Steam store page"),
    fetchPageStatus(URBAN_STRIFE_SITE_URL, "Urban Strife official site"),
    fetchPageStatus(URBAN_STRIFE_STEAM_DISCUSSIONS_URL, "Urban Strife Steam discussions page"),
    fetchPageStatus(URBAN_STRIFE_STEAM_WORKSHOP_URL, "Urban Strife Steam workshop page"),
    fetchPageStatus(URBAN_STRIFE_STEAM_NEWS_URL, "Urban Strife Steam news page"),
    fetchPageStatus(URBAN_STRIFE_YOUTUBE_URL, "Urban Strife YouTube page")
  ]);

  const steamPlayers = steamPlayersResult.status === "fulfilled" ? steamPlayersResult.value : null;
  const steamPlayersError = steamPlayersResult.status === "rejected"
    ? sanitizeDisplayText(steamPlayersResult.reason?.message || "Steam players request failed.", 180)
    : "";

  const steamStorePage = steamStorePageResult.status === "fulfilled" ? steamStorePageResult.value : null;
  const steamStorePageError = steamStorePageResult.status === "rejected"
    ? sanitizeDisplayText(steamStorePageResult.reason?.message || "Steam store request failed.", 180)
    : "";

  const sitePage = sitePageResult.status === "fulfilled" ? sitePageResult.value : null;
  const sitePageError = sitePageResult.status === "rejected"
    ? sanitizeDisplayText(sitePageResult.reason?.message || "Official site request failed.", 180)
    : "";

  const discussionsPage = discussionsPageResult.status === "fulfilled" ? discussionsPageResult.value : null;
  const discussionsPageError = discussionsPageResult.status === "rejected"
    ? sanitizeDisplayText(discussionsPageResult.reason?.message || "Steam discussions request failed.", 180)
    : "";

  const workshopPage = workshopPageResult.status === "fulfilled" ? workshopPageResult.value : null;
  const workshopPageError = workshopPageResult.status === "rejected"
    ? sanitizeDisplayText(workshopPageResult.reason?.message || "Steam workshop request failed.", 180)
    : "";

  const newsPage = newsPageResult.status === "fulfilled" ? newsPageResult.value : null;
  const newsPageError = newsPageResult.status === "rejected"
    ? sanitizeDisplayText(newsPageResult.reason?.message || "Steam news request failed.", 180)
    : "";

  const youtubePage = youtubePageResult.status === "fulfilled" ? youtubePageResult.value : null;
  const youtubePageError = youtubePageResult.status === "rejected"
    ? sanitizeDisplayText(youtubePageResult.reason?.message || "YouTube page request failed.", 180)
    : "";

  const items = [
    {
      key: "steam-players",
      kind: "players",
      name: "Steam онлайн",
      sourceLabel: "Steam",
      status: getStateFromStatus(steamPlayers !== null, steamPlayers !== null),
      value: steamPlayers,
      valueLabel: steamPlayers !== null ? String(steamPlayers) : "—",
      httpStatus: null,
      url: URBAN_STRIFE_STEAM_URL,
      title: "Urban Strife on Steam",
      description: "Текущий онлайн Urban Strife в Steam. Это число игроков в PC Steam, а не какой-либо общий онлайн по всем платформам.",
      note: steamPlayersError ? "Steam временно не отдал число игроков." : "Число игроков получено из официального Steam current players API."
    },
    {
      key: "steam-store",
      kind: "store",
      name: "Страница Steam",
      sourceLabel: "Steam Store",
      status: getStateFromStatus(Boolean(steamStorePage?.ok)),
      value: steamStorePage?.status ?? null,
      valueLabel: toHttpValueLabel(steamStorePage?.status ?? null),
      httpStatus: steamStorePage?.status ?? null,
      url: steamStorePage?.url || URBAN_STRIFE_STEAM_URL,
      title: "Urban Strife on Steam",
      description: "Основная страница Urban Strife в Steam с описанием игры, системными требованиями, отзывами и обновлениями.",
      note: steamStorePageError ? "Страница Steam временно не ответила." : (steamStorePage?.ok ? "Страница Steam доступна." : "Страница Steam сейчас не подтвердила корректный ответ.")
    },
    {
      key: "official-site",
      kind: "site",
      name: "Официальный сайт",
      sourceLabel: "Urban Strife",
      status: getStateFromStatus(Boolean(sitePage?.ok)),
      value: sitePage?.status ?? null,
      valueLabel: toHttpValueLabel(sitePage?.status ?? null),
      httpStatus: sitePage?.status ?? null,
      url: sitePage?.url || URBAN_STRIFE_SITE_URL,
      title: "Urban Strife official site",
      description: "Официальный сайт Urban Strife с основной информацией по игре, страницами проекта и ключевыми ссылками.",
      note: sitePageError ? "Официальный сайт временно не ответил." : (sitePage?.ok ? "Официальный сайт доступен." : "Официальный сайт сейчас не подтвердил корректный ответ.")
    },
    {
      key: "steam-discussions",
      kind: "community",
      name: "Обсуждения Steam",
      sourceLabel: "Steam Community",
      status: getStateFromStatus(Boolean(discussionsPage?.ok)),
      value: discussionsPage?.status ?? null,
      valueLabel: toHttpValueLabel(discussionsPage?.status ?? null),
      httpStatus: discussionsPage?.status ?? null,
      url: discussionsPage?.url || URBAN_STRIFE_STEAM_DISCUSSIONS_URL,
      title: "Steam Community :: Urban Strife Discussions",
      description: "Раздел обсуждений Urban Strife в Steam Community с вопросами, ответами и обратной связью от игроков.",
      note: discussionsPageError ? "Обсуждения Steam временно не ответили." : (discussionsPage?.ok ? "Раздел обсуждений Steam доступен." : "Обсуждения Steam сейчас не подтвердили корректный ответ.")
    },
    {
      key: "steam-workshop",
      kind: "community",
      name: "Steam Workshop",
      sourceLabel: "Workshop",
      status: getStateFromStatus(Boolean(workshopPage?.ok)),
      value: workshopPage?.status ?? null,
      valueLabel: toHttpValueLabel(workshopPage?.status ?? null),
      httpStatus: workshopPage?.status ?? null,
      url: workshopPage?.url || URBAN_STRIFE_STEAM_WORKSHOP_URL,
      title: "Steam Workshop :: Urban Strife",
      description: "Мастерская Steam для Urban Strife с пользовательскими материалами и будущими модификациями, если они публикуются сообществом.",
      note: workshopPageError ? "Workshop временно не ответил." : (workshopPage?.ok ? "Steam Workshop доступен." : "Steam Workshop сейчас не подтвердил корректный ответ.")
    },
    {
      key: "steam-devblog",
      kind: "news",
      name: "Steam Devblog",
      sourceLabel: "Steam News",
      status: getStateFromStatus(Boolean(newsPage?.ok)),
      value: newsPage?.status ?? null,
      valueLabel: toHttpValueLabel(newsPage?.status ?? null),
      httpStatus: newsPage?.status ?? null,
      url: newsPage?.url || URBAN_STRIFE_STEAM_NEWS_URL,
      title: "Urban Strife News",
      description: "Новости и дневники разработки Urban Strife в официальной ленте Steam.",
      note: newsPageError ? "Лента новостей Steam временно не ответила." : (newsPage?.ok ? "Лента новостей Steam доступна." : "Лента новостей Steam сейчас не подтвердила корректный ответ.")
    },
    {
      key: "youtube-page",
      kind: "media",
      name: "YouTube",
      sourceLabel: "YouTube",
      status: getStateFromStatus(Boolean(youtubePage?.ok)),
      value: youtubePage?.status ?? null,
      valueLabel: toHttpValueLabel(youtubePage?.status ?? null),
      httpStatus: youtubePage?.status ?? null,
      url: youtubePage?.url || URBAN_STRIFE_YOUTUBE_URL,
      title: "Urban Strife on YouTube",
      description: "Официальный YouTube-канал Urban Strife с трейлерами, девлогами и роликами по игре.",
      note: youtubePageError ? "YouTube временно не ответил." : (youtubePage?.ok ? "YouTube доступен." : "YouTube сейчас не подтвердил корректный ответ.")
    }
  ];

  const availableCount = items.filter((item) => item.status === "online").length;
  const offlineCount = items.filter((item) => item.status === "offline").length;
  const unknownCount = items.length - availableCount - offlineCount;
  const overallStatus = offlineCount > 0 ? "degraded" : availableCount > 0 ? "online" : "unknown";

  const payload = {
    service: "falloutfanatics-urban-strife-api",
    source: "public-pages-and-steam",
    fetchedAt: new Date().toISOString(),
    cached: false,
    summary: {
      signalCount: items.length,
      availableCount,
      offlineCount,
      unknownCount,
      steamPlayers,
      overallStatus
    },
    disclaimer: "Urban Strife — одиночная тактическая постапокалиптическая RPG с упором на выживание. Эта страница показывает реальный Steam онлайн и доступность ключевых публичных страниц по игре.",
    items
  };

  setCachedPayload(cacheKey, payload);
  return payload;
}

app.get("/", (_req, res) => {
  res.type("text/plain").send("FalloutFanatics Urban Strife API is running.");
});

app.get("/health", (_req, res) => {
  res.json({
    ok: true,
    service: "falloutfanatics-urban-strife-api",
    fetchedAt: new Date().toISOString()
  });
});

app.get("/api/urban-strife-status", async (_req, res) => {
  try {
    const payload = await getUrbanStrifeStatusPayload();
    res.json(payload);
  } catch (error) {
    res.status(502).json({
      ok: false,
      error: "URBAN_STRIFE_STATUS_FETCH_FAILED",
      message: error?.message || "Unable to build Urban Strife status payload.",
      fetchedAt: new Date().toISOString()
    });
  }
});

app.use((_req, res) => {
  res.status(404).json({
    ok: false,
    error: "NOT_FOUND"
  });
});

app.listen(PORT, HOST, () => {
  console.log(`Urban Strife API listening on http://${HOST}:${PORT}`);
});
