(function () {
  "use strict";

  const DEFAULT_CNB_RELEASES_URL = "https://cnb.cool/Auto-Tool-MX/POE-TOOL-MX/-/releases";
  const DEFAULT_CNB_DOWNLOAD_BASE_URL = "https://cnb.cool/Auto-Tool-MX/POE-TOOL-MX/-/releases/download";
  const DEFAULT_GITHUB_ALL_RELEASES_URL = "https://github.com/szb-66/POE-TOOL-MX/releases";
  const DEFAULT_LATEST_YML_URL = "/latest.yml";
  const MAX_CHANGELOG_ITEMS = 10;
  const LATEST_YML_TIMEOUT_MS = 5000;
  const LATEST_YML_MAX_BYTES = 262144;
  const SAFE_VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
  const SAFE_INSTALLER_PATH_RE = /^PoE-CN-Helper-[0-9A-Za-z._-]+-setup\.exe$/;
  const SAFE_CNB_DOWNLOAD_PATH_RE =
    /^\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/-\/releases\/download\/v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?\/PoE-CN-Helper-[0-9A-Za-z._-]+-setup\.exe$/;
  const SAFE_BILIBILI_HOSTS = new Set(["space.bilibili.com", "www.bilibili.com", "bilibili.com"]);
  const SITE_PING_URL = "/v1/site-ping";
  const SITE_ANALYTICS_ALLOWED_HOSTS = Object.freeze(["poetool.cn", "www.poetool.cn"]);
  const SITE_ANALYTICS_ALLOWED_HOST_SET = new Set(SITE_ANALYTICS_ALLOWED_HOSTS);
  const SITE_ANALYTICS_ACTION_KEYS = Object.freeze([
    "download_cnb_header",
    "download_cnb_hero",
    "download_cnb_vault",
    "download_github_release",
    "open_cnb_releases_page",
    "copy_sha256",
    "click_bilibili_header",
    "click_bilibili_footer",
    "click_github_repo"
  ]);
  const SITE_ANALYTICS_ACTION_KEY_SET = new Set(SITE_ANALYTICS_ACTION_KEYS);
  const SITE_ANALYTICS_THROTTLE_MS = 1500;
  const MAX_PAGE_PATH_LENGTH = 200;
  const MAX_REFERRER_LENGTH = 512;
  const MAX_UTM_LENGTH = 100;

  function stripMatchingQuotes(raw) {
    const trimmed = String(raw || "").trim();
    if (trimmed.length >= 2) {
      const first = trimmed[0];
      const last = trimmed[trimmed.length - 1];
      if ((first === "\"" && last === "\"") || (first === "'" && last === "'")) {
        return trimmed.slice(1, -1);
      }
    }
    return trimmed;
  }

  function isSafeVersion(version) {
    return typeof version === "string" && SAFE_VERSION_RE.test(version);
  }

  function isSafeInstallerPath(installerPath) {
    return (
      typeof installerPath === "string" &&
      SAFE_INSTALLER_PATH_RE.test(installerPath) &&
      !installerPath.includes("..")
    );
  }

  function isSafeCnbDownloadUrl(rawUrl) {
    if (typeof rawUrl !== "string" || !rawUrl) return false;
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== "https:") return false;
      if (parsed.hostname.toLowerCase() !== "cnb.cool") return false;
      if (parsed.port || parsed.username || parsed.password || parsed.search || parsed.hash) return false;
      if (parsed.pathname.includes("..")) return false;
      return SAFE_CNB_DOWNLOAD_PATH_RE.test(parsed.pathname);
    } catch (_e) {
      return false;
    }
  }

  function isSafeBilibiliUrl(rawUrl) {
    if (typeof rawUrl !== "string") return false;
    if (/[\r\n\u0000-\u001f]/.test(rawUrl)) return false;
    const trimmed = rawUrl.trim();
    if (!trimmed || /\s/.test(trimmed) || trimmed.includes("..")) return false;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "https:") return false;
      if (parsed.port || parsed.username || parsed.password) return false;
      if (!SAFE_BILIBILI_HOSTS.has(parsed.hostname.toLowerCase())) return false;
      if (parsed.pathname.includes("..")) return false;
      return parsed.pathname.length > 1;
    } catch (_e) {
      return false;
    }
  }

  function applyBilibiliLinks(siteConfig, doc) {
    const cfg = siteConfig || {};
    if (!doc || typeof cfg.bilibiliUrl !== "string") return false;
    const candidate = cfg.bilibiliUrl.trim();
    if (!isSafeBilibiliUrl(candidate)) return false;

    const links = doc.querySelectorAll("[data-bilibili-link]");
    links.forEach((el) => {
      el.setAttribute("href", candidate);
      el.setAttribute("target", "_blank");
      el.setAttribute("rel", "noopener noreferrer");
    });
    return links.length > 0;
  }

  function resolveCnbDownloadBaseUrl(siteConfig) {
    const cfg = siteConfig || {};
    if (typeof cfg.cnbDownloadBaseUrl === "string" && cfg.cnbDownloadBaseUrl.trim()) {
      return cfg.cnbDownloadBaseUrl.trim().replace(/\/+$/, "");
    }
    if (typeof cfg.cnbReleasesUrl === "string" && cfg.cnbReleasesUrl.trim()) {
      return `${cfg.cnbReleasesUrl.trim().replace(/\/+$/, "")}/download`;
    }
    return DEFAULT_CNB_DOWNLOAD_BASE_URL;
  }

  function buildCnbDownloadUrl(version, installerPath, siteConfig) {
    if (!isSafeVersion(version) || !isSafeInstallerPath(installerPath)) return null;
    const baseUrl = resolveCnbDownloadBaseUrl(siteConfig);
    const candidate = `${baseUrl}/v${version}/${installerPath}`;
    return isSafeCnbDownloadUrl(candidate) ? candidate : null;
  }

  function parseLatestYml(yamlText) {
    if (typeof yamlText !== "string" || yamlText.length === 0 || yamlText.length > LATEST_YML_MAX_BYTES) {
      return null;
    }

    const lines = yamlText.replace(/\r\n?/g, "\n").split("\n");
    let version = null;
    let installerPath = null;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line || /^\s/.test(line) || line.startsWith("#")) continue;

      const versionMatch = line.match(/^version:\s*(.+?)\s*$/);
      if (versionMatch) {
        if (version !== null) return null;
        version = stripMatchingQuotes(versionMatch[1]);
        continue;
      }

      const pathMatch = line.match(/^path:\s*(.+?)\s*$/);
      if (pathMatch) {
        if (installerPath !== null) return null;
        installerPath = stripMatchingQuotes(pathMatch[1]);
      }
    }

    if (!isSafeVersion(version) || !isSafeInstallerPath(installerPath)) {
      return null;
    }

    return { version, path: installerPath };
  }

  function resolveLatestYmlRequestUrl(siteConfig) {
    const cfg = siteConfig || {};
    const raw = typeof cfg.cnbLatestYmlUrl === "string" ? cfg.cnbLatestYmlUrl.trim() : "";
    const target = raw || DEFAULT_LATEST_YML_URL;
    if (target.startsWith("/") && !target.startsWith("//")) {
      return target;
    }
    try {
      const baseOrigin =
        typeof window !== "undefined" && window.location && window.location.origin && window.location.origin !== "null"
          ? window.location.origin
          : "";
      if (!baseOrigin) return null;
      const parsed = new URL(target, baseOrigin);
      if (parsed.origin !== baseOrigin) return null;
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
      return parsed.href;
    } catch (_e) {
      return null;
    }
  }

  function resolveStaticRelease(siteConfig) {
    const cfg = siteConfig || {};
    const plainVer = String(cfg.version || "").trim().replace(/^v/i, "");
    if (!isSafeVersion(plainVer)) return null;
    const installerPath = `PoE-CN-Helper-${plainVer}-win-x64-setup.exe`;
    const explicitUrl = typeof cfg.cnbDirectDownloadUrl === "string" ? cfg.cnbDirectDownloadUrl.trim() : "";
    const downloadUrl = isSafeCnbDownloadUrl(explicitUrl)
      ? explicitUrl
      : buildCnbDownloadUrl(plainVer, installerPath, cfg);
    if (!downloadUrl) return null;
    return { version: plainVer, path: installerPath, downloadUrl };
  }

  function applyReleaseMetadata(release, doc) {
    if (!release || !doc) return false;
    if (!isSafeVersion(release.version) || !isSafeInstallerPath(release.path)) return false;
    if (!isSafeCnbDownloadUrl(release.downloadUrl)) return false;

    const versionTag = `v${release.version}`;
    const checksumCmd = `Get-FileHash .\\${release.path} -Algorithm SHA256`;

    doc.querySelectorAll("[data-cnb-download-link]").forEach((el) => {
      el.setAttribute("href", release.downloadUrl);
      if (typeof el.removeAttribute === "function") {
        el.removeAttribute("target");
      }
    });
    doc.querySelectorAll("[data-config-version]").forEach((el) => {
      el.textContent = versionTag;
    });
    const installerEl = doc.getElementById("installerFileName");
    if (installerEl) installerEl.textContent = release.path;
    const checksumCode = doc.getElementById("checksumCode");
    if (checksumCode) checksumCode.textContent = checksumCmd;
    const copyBtn = doc.getElementById("copyChecksumBtn");
    if (copyBtn) copyBtn.setAttribute("data-copy", checksumCmd);

    return true;
  }

  async function syncLatestRelease(options) {
    const opts = options || {};
    const siteConfig = opts.siteConfig || (typeof window !== "undefined" ? window.POETOOL_SITE_CONFIG : null) || {};
    const doc = opts.doc || (typeof document !== "undefined" ? document : null);
    const fetchImpl = opts.fetchImpl || (typeof fetch === "function" ? fetch.bind(globalThis) : null);
    const timeoutMs =
      typeof opts.timeoutMs === "number" && opts.timeoutMs > 0 ? opts.timeoutMs : LATEST_YML_TIMEOUT_MS;

    if (!doc || typeof fetchImpl !== "function") return null;

    const requestUrl = resolveLatestYmlRequestUrl(siteConfig);
    if (!requestUrl) return null;

    const controller = typeof AbortController === "function" ? new AbortController() : null;
    let timerId = null;
    if (controller) {
      timerId = setTimeout(() => {
        try {
          controller.abort();
        } catch (_e) {
          // ignore abort errors
        }
      }, timeoutMs);
    }

    try {
      const fetchOptions = {
        method: "GET",
        cache: "no-cache",
        credentials: "same-origin"
      };
      if (controller) fetchOptions.signal = controller.signal;

      const response = await fetchImpl(requestUrl, fetchOptions);
      if (!response || !response.ok) return null;

      const yamlText = await response.text();
      const parsed = parseLatestYml(yamlText);
      if (!parsed) return null;

      const downloadUrl = buildCnbDownloadUrl(parsed.version, parsed.path, siteConfig);
      if (!downloadUrl) return null;

      const nextRelease = {
        version: parsed.version,
        path: parsed.path,
        downloadUrl
      };
      if (!applyReleaseMetadata(nextRelease, doc)) return null;
      return nextRelease;
    } catch (_e) {
      return null;
    } finally {
      if (timerId !== null) clearTimeout(timerId);
    }
  }

  function sanitizeAnalyticsText(raw, maxLen) {
    if (typeof raw !== "string") return "";
    const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, "").trim();
    if (!cleaned) return "";
    return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
  }

  function normalizeAppVersion(rawVersion) {
    const plain = String(rawVersion || "").trim().replace(/^v/i, "");
    return isSafeVersion(plain) ? plain : "";
  }

  function normalizePagePath(rawPath) {
    const cleaned = sanitizeAnalyticsText(rawPath, MAX_PAGE_PATH_LENGTH);
    if (!cleaned) return "/";
    return cleaned.startsWith("/") ? cleaned : `/${cleaned}`;
  }

  function parseUtmParams(search) {
    const result = { utmSource: "", utmMedium: "", utmCampaign: "" };
    if (typeof search !== "string" || !search) return result;
    try {
      let params = null;
      if (typeof URLSearchParams === "function") {
        params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
      } else if (typeof URL === "function") {
        params = new URL(`https://poetool.cn/${search.startsWith("?") ? search : `?${search}`}`).searchParams;
      }
      if (params) {
        result.utmSource = sanitizeAnalyticsText(params.get("utm_source"), MAX_UTM_LENGTH);
        result.utmMedium = sanitizeAnalyticsText(params.get("utm_medium"), MAX_UTM_LENGTH);
        result.utmCampaign = sanitizeAnalyticsText(params.get("utm_campaign"), MAX_UTM_LENGTH);
      }
    } catch (_e) {
      // ignore malformed query strings
    }
    return result;
  }

  function isAnalyticsEnabled(options) {
    try {
      const opts = options || {};
      const loc = opts.location;
      const nav = opts.navigator;
      if (!loc || typeof loc.hostname !== "string") return false;
      const host = loc.hostname.trim().toLowerCase();
      if (!SITE_ANALYTICS_ALLOWED_HOST_SET.has(host)) return false;
      if (nav && nav.webdriver === true) return false;
      return true;
    } catch (_e) {
      return false;
    }
  }

  function buildAnalyticsPayload(options) {
    const opts = options || {};
    const type = opts.type;
    if (type !== "pageview" && type !== "action") return null;

    const utm = parseUtmParams(opts.search || "");
    const payload = {
      type,
      pagePath: normalizePagePath(opts.pagePath),
      appVersion: normalizeAppVersion(opts.appVersion),
      referrer: sanitizeAnalyticsText(opts.referrer, MAX_REFERRER_LENGTH),
      utmSource: utm.utmSource,
      utmMedium: utm.utmMedium,
      utmCampaign: utm.utmCampaign
    };

    if (type === "action") {
      if (typeof opts.actionKey !== "string" || !SITE_ANALYTICS_ACTION_KEY_SET.has(opts.actionKey)) {
        return null;
      }
      payload.actionKey = opts.actionKey;
    }

    return payload;
  }

  function sendAnalyticsPayload(payload, options) {
    if (!payload) return false;
    const opts = options || {};
    const endpoint = typeof opts.endpoint === "string" && opts.endpoint ? opts.endpoint : SITE_PING_URL;
    const nav = opts.navigator;
    const fetchImpl = opts.fetchImpl;
    const BlobCtor =
      typeof opts.BlobCtor === "function"
        ? opts.BlobCtor
        : typeof Blob === "function"
          ? Blob
          : null;

    let body = "";
    try {
      body = JSON.stringify(payload);
    } catch (_e) {
      return false;
    }

    if (nav && typeof nav.sendBeacon === "function" && typeof BlobCtor === "function") {
      try {
        const blob = new BlobCtor([body], { type: "application/json" });
        if (nav.sendBeacon(endpoint, blob) === true) {
          return true;
        }
      } catch (_e) {
        // fallback to fetch below
      }
    }

    if (typeof fetchImpl === "function") {
      try {
        const pending = fetchImpl(endpoint, {
          method: "POST",
          keepalive: true,
          headers: { "Content-Type": "application/json" },
          body
        });
        if (pending && typeof pending.catch === "function") {
          pending.catch(() => {});
        }
        return true;
      } catch (_e) {
        return false;
      }
    }

    return false;
  }

  function createSiteAnalyticsTracker(options) {
    const opts = options || {};
    const siteConfig = opts.siteConfig || {};
    const loc = opts.location || null;
    const nav = opts.navigator || null;
    const doc = opts.doc || null;
    const fetchImpl = opts.fetchImpl || null;
    const BlobCtor = opts.BlobCtor;
    const endpoint = typeof opts.endpoint === "string" && opts.endpoint ? opts.endpoint : SITE_PING_URL;
    const throttleMs =
      typeof opts.throttleMs === "number" && opts.throttleMs >= 0
        ? opts.throttleMs
        : SITE_ANALYTICS_THROTTLE_MS;
    const now = typeof opts.now === "function" ? opts.now : () => Date.now();

    let currentAppVersion = normalizeAppVersion(siteConfig.version);
    let pageviewSent = false;
    const lastActionSentAt = new Map();
    const boundElements = typeof WeakSet === "function" ? new WeakSet() : null;

    function getAppVersion() {
      return currentAppVersion;
    }

    function setAppVersion(nextVersion) {
      const normalized = normalizeAppVersion(nextVersion);
      if (normalized) {
        currentAppVersion = normalized;
      }
      return currentAppVersion;
    }

    function isEnabled() {
      return isAnalyticsEnabled({ location: loc, navigator: nav });
    }

    function getContext() {
      return {
        pagePath: loc ? loc.pathname : "/",
        search: loc ? loc.search : "",
        referrer: doc ? doc.referrer : "",
        appVersion: currentAppVersion
      };
    }

    function trackPageview() {
      if (pageviewSent || !isEnabled()) return false;
      const payload = buildAnalyticsPayload({
        type: "pageview",
        ...getContext()
      });
      if (!payload) return false;
      pageviewSent = true;
      return sendAnalyticsPayload(payload, {
        endpoint,
        navigator: nav,
        fetchImpl,
        BlobCtor
      });
    }

    function trackAction(actionKey) {
      if (!isEnabled()) return false;
      if (typeof actionKey !== "string" || !SITE_ANALYTICS_ACTION_KEY_SET.has(actionKey)) {
        return false;
      }

      const ts = now();
      const prevTs = lastActionSentAt.get(actionKey);
      if (typeof prevTs === "number" && ts - prevTs < throttleMs) {
        return false;
      }

      const payload = buildAnalyticsPayload({
        type: "action",
        actionKey,
        ...getContext()
      });
      if (!payload) return false;

      lastActionSentAt.set(actionKey, ts);
      return sendAnalyticsPayload(payload, {
        endpoint,
        navigator: nav,
        fetchImpl,
        BlobCtor
      });
    }

    function bindDocument(targetDoc) {
      const activeDoc = targetDoc || doc;
      if (!activeDoc || typeof activeDoc.querySelectorAll !== "function") return 0;
      const elements = activeDoc.querySelectorAll("[data-site-action]");
      let boundCount = 0;

      elements.forEach((el) => {
        if (!el || typeof el.getAttribute !== "function" || typeof el.addEventListener !== "function") {
          return;
        }
        const actionKey = el.getAttribute("data-site-action");
        if (!SITE_ANALYTICS_ACTION_KEY_SET.has(actionKey)) return;
        if (boundElements && boundElements.has(el)) return;
        if (boundElements) boundElements.add(el);

        el.addEventListener(
          "click",
          () => {
            try {
              trackAction(actionKey);
            } catch (_e) {
              // never interrupt download, navigation, or copy interactions
            }
          },
          { passive: true }
        );
        boundCount += 1;
      });

      return boundCount;
    }

    return {
      isEnabled,
      getAppVersion,
      setAppVersion,
      trackPageview,
      trackAction,
      bindDocument
    };
  }

  function enforceChangelogLimit(doc, maxItems = MAX_CHANGELOG_ITEMS) {
    if (!doc || typeof doc.querySelectorAll !== "function") return 0;
    const limit = Number.isInteger(maxItems) && maxItems > 0 ? maxItems : MAX_CHANGELOG_ITEMS;
    const items = Array.from(doc.querySelectorAll("#changelog .timeline .timeline-item"));
    let trimmed = 0;
    for (let i = limit; i < items.length; i++) {
      const item = items[i];
      if (!item) continue;
      if (typeof item.remove === "function") {
        item.remove();
      } else if (typeof item.setAttribute === "function") {
        item.setAttribute("hidden", "");
      }
      trimmed += 1;
    }
    return trimmed;
  }

  const releaseUtils = Object.freeze({
    SAFE_VERSION_RE,
    SAFE_INSTALLER_PATH_RE,
    LATEST_YML_TIMEOUT_MS,
    MAX_CHANGELOG_ITEMS,
    DEFAULT_GITHUB_ALL_RELEASES_URL,
    parseLatestYml,
    isSafeCnbDownloadUrl,
    isSafeBilibiliUrl,
    buildCnbDownloadUrl,
    resolveStaticRelease,
    resolveLatestYmlRequestUrl,
    applyReleaseMetadata,
    applyBilibiliLinks,
    enforceChangelogLimit,
    syncLatestRelease
  });

  const analyticsUtils = Object.freeze({
    SITE_PING_URL,
    SITE_ANALYTICS_ALLOWED_HOSTS,
    SITE_ANALYTICS_ACTION_KEYS,
    SITE_ANALYTICS_THROTTLE_MS,
    normalizeAppVersion,
    normalizePagePath,
    parseUtmParams,
    isAnalyticsEnabled,
    buildAnalyticsPayload,
    sendAnalyticsPayload,
    createSiteAnalyticsTracker
  });

  if (typeof globalThis !== "undefined") {
    globalThis.__POE_WEBSITE_RELEASE_UTILS = releaseUtils;
    globalThis.__POE_WEBSITE_ANALYTICS_UTILS = analyticsUtils;
  }

  if (typeof window === "undefined" || typeof document === "undefined") {
    return;
  }

  const config = window.POETOOL_SITE_CONFIG || {};
  const i18n = window.POETOOL_I18N || null;
  let currentLang = i18n
    ? i18n.resolveInitialLang({
        search: window.location ? window.location.search : "",
        navigator: window.navigator
      })
    : "zh-CN";
  let rerenderShowcase = null;
  let resetCopyButtonLabel = null;

  function t(key, fallback) {
    if (i18n && typeof i18n.getText === "function") {
      const value = i18n.getText(currentLang, key);
      if (value) return value;
    }
    return fallback || "";
  }

  function setLanguage(nextLang, options) {
    const opts = options || {};
    const normalized = i18n && typeof i18n.normalizeLang === "function"
      ? i18n.normalizeLang(nextLang) || i18n.DEFAULT_LANG
      : nextLang === "en"
        ? "en"
        : "zh-CN";
    currentLang = normalized;
    if (i18n && typeof i18n.applyTranslationsToDocument === "function") {
      i18n.applyTranslationsToDocument(currentLang, document);
    }
    if (typeof rerenderShowcase === "function") {
      rerenderShowcase();
    }
    if (typeof resetCopyButtonLabel === "function") {
      resetCopyButtonLabel();
    }
    if (opts.syncUrl && i18n && typeof i18n.syncLangToUrl === "function") {
      i18n.syncLangToUrl(currentLang, {
        location: window.location,
        history: window.history
      });
    }
    return currentLang;
  }

  function initLanguageSwitcher() {
    if (!i18n) return;
    setLanguage(currentLang, { syncUrl: false });
    document.querySelectorAll("[data-lang-option]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const targetLang = btn.getAttribute("data-lang-option");
        setLanguage(targetLang, { syncUrl: true });
      });
    });
  }

  window.__POE_SET_LANGUAGE = function (lang, syncUrl) {
    return setLanguage(lang, { syncUrl: Boolean(syncUrl) });
  };
  window.__POE_GET_LANGUAGE = function () {
    return currentLang;
  };
  const reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  const coarsePointerQuery = window.matchMedia("(pointer: coarse)");
  let isReducedMotion = reducedMotionQuery.matches;
  const isTouchDevice = coarsePointerQuery.matches || "ontouchstart" in window;

  if (typeof reducedMotionQuery.addEventListener === "function") {
    reducedMotionQuery.addEventListener("change", (e) => {
      isReducedMotion = e.matches;
    });
  }

  /* ========================================================================
     1. 站点配置注入与最新版本自动同步
     ======================================================================== */
  function applySiteConfig() {
    const staticRelease = resolveStaticRelease(config);
    if (staticRelease) {
      applyReleaseMetadata(staticRelease, document);
    }

    const cnbReleasesUrl = config.cnbReleasesUrl || DEFAULT_CNB_RELEASES_URL;
    if (cnbReleasesUrl) {
      document.querySelectorAll("[data-cnb-link]").forEach((el) => { el.href = cnbReleasesUrl; });
    }
    if (config.githubReleasesUrl) {
      document.querySelectorAll("[data-github-release-link]").forEach((el) => { el.href = config.githubReleasesUrl; });
    }
    const githubAllReleasesUrl = config.githubAllReleasesUrl || DEFAULT_GITHUB_ALL_RELEASES_URL;
    if (githubAllReleasesUrl) {
      document.querySelectorAll("[data-github-all-releases-link]").forEach((el) => {
        el.href = githubAllReleasesUrl;
        el.setAttribute("target", "_blank");
        el.setAttribute("rel", "noopener noreferrer");
      });
    }
    if (config.githubRepoUrl) {
      document.querySelectorAll("[data-github-repo-link]").forEach((el) => { el.href = config.githubRepoUrl; });
    }
    enforceChangelogLimit(document, MAX_CHANGELOG_ITEMS);
    applyBilibiliLinks(config, document);
    if (config.licenseUrl) {
      document.querySelectorAll("[data-license-link]").forEach((el) => { el.href = config.licenseUrl; });
    }
    if (config.icpRecord && config.icpRecord.label) {
      const icpLink = document.getElementById("icpLink");
      if (icpLink) {
        icpLink.textContent = config.icpRecord.label;
        if (config.icpRecord.url) icpLink.href = config.icpRecord.url;
      }
    }
    if (config.mpsRecord && config.mpsRecord.code && config.mpsRecord.label) {
      const mpsLink = document.getElementById("mpsLink");
      const mpsText = document.getElementById("mpsText");
      if (mpsLink && mpsText) {
        mpsText.textContent = config.mpsRecord.label;
        mpsLink.href = `https://beian.mps.gov.cn/#/query/webSearch?code=${encodeURIComponent(config.mpsRecord.code)}`;
      }
    }
  }

  /* ========================================================================
     2. Toast 提示
     ======================================================================== */
  const toastEl = document.getElementById("toastBanner");
  let toastTimer = null;
  function showToast(msg) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.add("is-show");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toastEl.classList.remove("is-show"), 2200);
  }

  /* ========================================================================
     3. 统一 60fps 动效引擎：多层视差 + 鼠标火光 + 滚动浮动道具 + 分区视差 + 粒子
     ======================================================================== */
  function initCinematicEngine() {
    const layers = Array.from(document.querySelectorAll(".p-layer"));
    const torch = document.getElementById("cursorTorch");
    const floatingRelicsWrap = document.getElementById("floatingRelics");
    const relics = Array.from(document.querySelectorAll(".relic-orb"));
    const featuresBg = document.getElementById("featuresBgLayer");
    const canvas = document.getElementById("heroParticles");
    const ctx = canvas ? canvas.getContext("2d") : null;

    // 归一化指针目标 (-1 ~ 1) 与插值当前值
    let targetNx = 0;
    let targetNy = 0;
    let curNx = 0;
    let curNy = 0;
    let targetPx = window.innerWidth * 0.5;
    let targetPy = window.innerHeight * 0.4;
    let curPx = targetPx;
    let curPy = targetPy;
    let scrollY = window.scrollY;
    let rafId = null;

    // 暴露轻量调试接口供验收多帧截图精确定位鼠标（左/中/右）
    window.__POE_SET_PARALLAX = function (nx, ny) {
      targetNx = Math.max(-1, Math.min(1, nx));
      targetNy = Math.max(-1, Math.min(1, ny));
      curNx = targetNx;
      curNy = targetNy;
      curPx = (nx * 0.5 + 0.5) * window.innerWidth;
      curPy = (ny * 0.5 + 0.5) * window.innerHeight;
      if (torch) {
        torch.classList.add("is-active");
        torch.style.transform = `translate3d(${curPx}px, ${curPy}px, 0)`;
      }
      applyLayerTransforms();
    };

    if (!isTouchDevice) {
      window.addEventListener("pointermove", (e) => {
        if (isReducedMotion) return;
        targetNx = (e.clientX / window.innerWidth) * 2 - 1;
        targetNy = (e.clientY / window.innerHeight) * 2 - 1;
        targetPx = e.clientX;
        targetPy = e.clientY;
        if (torch && !torch.classList.contains("is-active")) {
          torch.classList.add("is-active");
        }
      }, { passive: true });
    } else if ("DeviceOrientationEvent" in window) {
      // 移动端可选陀螺仪轻视差
      window.addEventListener("deviceorientation", (e) => {
        if (isReducedMotion || e.gamma == null || e.beta == null) return;
        targetNx = Math.max(-1, Math.min(1, e.gamma / 30)) * 0.45;
        targetNy = Math.max(-1, Math.min(1, (e.beta - 45) / 30)) * 0.35;
      }, { passive: true });
    }

    window.addEventListener("scroll", () => {
      scrollY = window.scrollY;
    }, { passive: true });

    // 余烬与灰烬粒子
    let cWidth = 0;
    let cHeight = 0;
    let particles = [];

    function createParticle(isInitial) {
      const isEmber = Math.random() < 0.65;
      return {
        isEmber,
        x: Math.random() * cWidth,
        y: isInitial ? Math.random() * cHeight : isEmber ? cHeight + 12 : -12,
        size: isEmber ? 1.2 + Math.random() * 2.5 : 1.0 + Math.random() * 2.0,
        vx: (Math.random() - 0.42) * (isEmber ? 0.45 : 0.32),
        vy: isEmber ? -(0.38 + Math.random() * 0.95) : 0.24 + Math.random() * 0.5,
        alpha: isEmber ? 0.38 + Math.random() * 0.56 : 0.14 + Math.random() * 0.22,
        phase: Math.random() * Math.PI * 2,
        hue: isEmber ? (Math.random() < 0.55 ? "255, 134, 58" : "242, 210, 132") : "190, 182, 172"
      };
    }

    function resizeCanvas() {
      if (!canvas || !ctx) return;
      const rect = canvas.getBoundingClientRect();
      cWidth = rect.width || window.innerWidth;
      cHeight = rect.height || window.innerHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(cWidth * dpr);
      canvas.height = Math.floor(cHeight * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const isCompact = cWidth <= 560;
      const count = isCompact
        ? 18
        : Math.min(72, Math.max(28, Math.floor((cWidth * cHeight) / 26000)));
      particles = Array.from({ length: count }, () => createParticle(true));
      drawParticles(false);
    }

    function drawParticles(advance) {
      if (!ctx) return;
      ctx.clearRect(0, 0, cWidth, cHeight);
      const windX = curNx * 0.55;
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        if (advance) {
          p.phase += 0.026;
          p.x += p.vx + windX + Math.sin(p.phase) * 0.22;
          p.y += p.vy;
          if (p.isEmber && (p.y < -16 || p.x < -24 || p.x > cWidth + 24)) {
            particles[i] = createParticle(false);
            continue;
          }
          if (!p.isEmber && (p.y > cHeight + 16 || p.x < -24 || p.x > cWidth + 24)) {
            particles[i] = createParticle(false);
            continue;
          }
        }
        const flicker = 0.72 + Math.sin(p.phase * 1.6) * 0.28;
        const a = Math.max(0.05, Math.min(0.95, p.alpha * flicker));
        if (p.isEmber) {
          const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.size * 3.5);
          g.addColorStop(0, `rgba(${p.hue}, ${a})`);
          g.addColorStop(0.45, `rgba(${p.hue}, ${a * 0.45})`);
          g.addColorStop(1, `rgba(${p.hue}, 0)`);
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.size * 3.5, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillStyle = `rgba(${p.hue}, ${a})`;
          ctx.beginPath();
          ctx.ellipse(p.x, p.y, p.size * 1.3, p.size * 0.7, p.phase * 0.3, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    function applyLayerTransforms() {
      const vh = window.innerHeight || 900;
      const clampedHeroScroll = Math.min(scrollY, vh * 1.15);
      const isCompact = window.innerWidth <= 560;
      const scaleFactor = isTouchDevice || isCompact ? 0.25 : 1;

      for (let i = 0; i < layers.length; i++) {
        const el = layers[i];
        const dx = parseFloat(el.getAttribute("data-depth-x") || "0") * scaleFactor;
        const dy = parseFloat(el.getAttribute("data-depth-y") || "0") * scaleFactor;
        const sr = parseFloat(el.getAttribute("data-scroll-rate") || "0") * (isCompact ? 0.5 : 1);
        const tx = (-curNx * dx).toFixed(2);
        const ty = (-curNy * dy + clampedHeroScroll * sr).toFixed(2);
        el.style.transform = `translate3d(${tx}px, ${ty}px, 0)`;
      }

      if (featuresBg) {
        const offset = Math.max(-90, Math.min(90, (scrollY - vh) * 0.12));
        featuresBg.style.transform = `translate3d(0, ${offset.toFixed(1)}px, 0)`;
      }

      if (floatingRelicsWrap) {
        floatingRelicsWrap.classList.toggle("is-visible", scrollY > vh * 0.42);
      }

      for (let i = 0; i < relics.length; i++) {
        const orb = relics[i];
        const fs = parseFloat(orb.getAttribute("data-float-speed") || "0.12");
        const rs = parseFloat(orb.getAttribute("data-rotate-speed") || "0.05");
        const wave = Math.sin(scrollY * 0.0024 + i * 2.1) * 28;
        const drift = Math.max(-70, Math.min(70, -(scrollY - vh) * fs * 0.25));
        const y = wave + drift;
        const isPotion = orb.classList.contains("relic-orb--3");
        const rot = isPotion ? Math.sin(scrollY * 0.0032 + 0.6) * 9 : scrollY * rs;
        orb.style.transform = `translate3d(0, ${y.toFixed(1)}px, 0) rotate(${rot.toFixed(1)}deg)`;
      }
    }

    function frame() {
      if (isReducedMotion || document.hidden) {
        rafId = null;
        return;
      }

      // Lerp 平滑阻尼追踪
      curNx += (targetNx - curNx) * 0.085;
      curNy += (targetNy - curNy) * 0.085;
      curPx += (targetPx - curPx) * 0.12;
      curPy += (targetPy - curPy) * 0.12;

      if (torch && !isTouchDevice) {
        torch.style.transform = `translate3d(${curPx.toFixed(1)}px, ${curPy.toFixed(1)}px, 0)`;
      }

      applyLayerTransforms();
      if (scrollY < window.innerHeight * 1.25) {
        drawParticles(true);
      }

      rafId = window.requestAnimationFrame(frame);
    }

    resizeCanvas();
    if (!isReducedMotion) {
      rafId = window.requestAnimationFrame(frame);
    }

    window.addEventListener("resize", resizeCanvas);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && !isReducedMotion && !rafId) {
        rafId = window.requestAnimationFrame(frame);
      }
    });
  }

  /* ========================================================================
     4. 卡片 / 截图 3D 倾斜 + 高光随鼠标移动
     ======================================================================== */
  function initTiltCards() {
    if (isTouchDevice || isReducedMotion) return;

    document.querySelectorAll("[data-tilt]").forEach((card) => {
      const lift = card.dataset.tilt === "press" ? "" : " translateZ(6px)";
      card.addEventListener("pointermove", (e) => {
        if (isReducedMotion) return;
        const rect = card.getBoundingClientRect();
        const px = (e.clientX - rect.left) / rect.width;
        const py = (e.clientY - rect.top) / rect.height;
        const rotateY = (px - 0.5) * 9;
        const rotateX = (0.5 - py) * 7;
        card.style.transform = `perspective(960px) rotateX(${rotateX.toFixed(2)}deg) rotateY(${rotateY.toFixed(2)}deg)${lift}`;
        card.style.setProperty("--glare-x", `${(px * 100).toFixed(1)}%`);
        card.style.setProperty("--glare-y", `${(py * 100).toFixed(1)}%`);
      });

      card.addEventListener("pointerleave", () => {
        card.style.transform = "";
      });
    });
  }

  /* ========================================================================
     5. 导航、滚动进度条、电影感入场观察器与返回顶部
     ======================================================================== */
  function initScrollAndNav() {
    const header = document.getElementById("siteHeader");
    const progressBar = document.getElementById("scrollProgress");
    const backToTop = document.getElementById("backToTop");
    const navToggle = document.getElementById("navToggle");
    const mainNav = document.getElementById("mainNav");
    const navLinks = Array.from(document.querySelectorAll(".nav-link"));
    const sections = navLinks
      .map((l) => {
        const href = l.getAttribute("href");
        return href && href.startsWith("#") ? document.querySelector(href) : null;
      })
      .filter(Boolean);

    if (navToggle && mainNav) {
      navToggle.addEventListener("click", () => {
        const open = mainNav.classList.toggle("is-open");
        navToggle.setAttribute("aria-expanded", String(open));
      });
      navLinks.forEach((l) => {
        l.addEventListener("click", () => {
          mainNav.classList.remove("is-open");
          navToggle.setAttribute("aria-expanded", "false");
        });
      });
    }

    const onScroll = () => {
      const y = window.scrollY;
      const docH = document.documentElement.scrollHeight - window.innerHeight;
      const pct = docH > 0 ? Math.min(100, Math.max(0, (y / docH) * 100)) : 0;
      if (progressBar) progressBar.style.width = `${pct}%`;
      if (header) header.classList.toggle("is-scrolled", y > 28);
      if (backToTop) backToTop.classList.toggle("is-visible", y > 520);

      let activeId = "";
      const marker = y + 160;
      sections.forEach((s) => { if (s.offsetTop <= marker) activeId = `#${s.id}`; });
      navLinks.forEach((l) => l.classList.toggle("is-active", l.getAttribute("href") === activeId));
    };

    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    if (window.ResizeObserver) new ResizeObserver(onScroll).observe(document.body);

    if (backToTop) {
      backToTop.addEventListener("click", () => {
        window.scrollTo({ top: 0, behavior: isReducedMotion ? "auto" : "smooth" });
      });
    }

    const revealEls = document.querySelectorAll("[data-reveal]");
    if (isReducedMotion || !("IntersectionObserver" in window)) {
      revealEls.forEach((el) => el.classList.add("is-visible"));
    } else {
      const observer = new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            if (entry.isIntersecting) {
              entry.target.classList.add("is-visible");
              observer.unobserve(entry.target);
            }
          });
        },
        { threshold: 0.12, rootMargin: "0px 0px -40px 0px" }
      );
      revealEls.forEach((el) => observer.observe(el));
    }
  }

  /* ========================================================================
     6. 功能 Tab 切换 & 展示型悬停查价动态舞台
     ======================================================================== */
  function initFeatureTabs() {
    const tabs = Array.from(document.querySelectorAll(".feature-tab"));
    const panels = Array.from(document.querySelectorAll(".feature-panel"));

    const hover = window.matchMedia("(hover: hover) and (pointer: fine)");

    function bindSelection(button, select) {
      let timer;
      button.addEventListener("pointerenter", (event) => {
        if (hover.matches && event.pointerType === "mouse") timer = setTimeout(select, 140);
      });
      button.addEventListener("pointerleave", () => clearTimeout(timer));
      button.addEventListener("click", select);
    }

    function activate(index) {
      tabs.forEach((tab, i) => {
        const active = i === index;
        tab.tabIndex = active ? 0 : -1;
        tab.classList.toggle("is-active", active);
        tab.setAttribute("aria-selected", String(active));
        panels[i].classList.toggle("is-active", active);
      });
    }

    tabs.forEach((tab, index) => {
      bindSelection(tab, () => activate(index));
      tab.addEventListener("keydown", (event) => {
        const columns = getComputedStyle(tab.parentElement).gridTemplateColumns.split(" ").length;
        const targets = {
          ArrowRight: index + 1, ArrowLeft: index - 1,
          ArrowDown: index + columns, ArrowUp: index - columns,
          Home: 0, End: tabs.length - 1
        };
        if (!Object.hasOwn(targets, event.key)) return;
        event.preventDefault();
        const next = (targets[event.key] + tabs.length) % tabs.length;
        activate(next);
        tabs[next].focus();
      });
    });

    panels.forEach((panel) => {
      const points = panel.querySelectorAll("[data-shot]");
      const img = panel.querySelector("img");
      const caption = panel.querySelector(".preview-label [data-preview-caption]") || panel.querySelector(".preview-label span");
      points.forEach((point) => {
        function select() {
          if (point.getAttribute("aria-pressed") === "true") return;
          points.forEach((other) => other.setAttribute("aria-pressed", String(point === other)));
          img.src = point.dataset.shot;
          const nextCaption = point.getAttribute("data-caption") || point.dataset.caption || "";
          img.alt = caption.textContent = nextCaption;
          if (!isReducedMotion) img.animate([{opacity: 0}, {opacity: 1}], 320);
        }
        bindSelection(point, select);
        point.addEventListener("focus", select);
      });
    });
  }

  const SHOWCASE_DATA = {
    mageblood: {
      rarity: "unique",
      name: "魔血",
      base: "重革腰带",
      meta: "需求 等级 44 · 物品等级 85",
      implicit: "+35 力量",
      mods: [
        "+48 敏捷",
        "+24% 火焰抗性 · +25% 冰霜抗性",
        "最左侧 4 个魔法功能药剂持续生效"
      ],
      flavour: "“在鲜血沸腾的瞬息间，凡人亦能俯瞰神明。”",
      price: "138 D – 152 D",
      match: "在线挂单 43 条",
      rows: [
        { price: "138 D", seller: "Exile_Kalandra", age: "2 分钟前" },
        { price: "142 D", seller: "WraeclastForge", age: "6 分钟前" },
        { price: "146 D", seller: "OriathTrader", age: "11 分钟前" },
        { price: "150 D", seller: "SirusSlayer99", age: "18 分钟前" }
      ]
    },
    spinebow: {
      rarity: "rare",
      name: "灾厄断弦",
      base: "脊弓",
      meta: "品质 +20% · 6 连 · 总 DPS 1,286 · 物等 86",
      implicit: "弓类攻击发射 1 支额外箭矢（附魔）",
      mods: [
        { text: "附加 148 - 279 基础火焰伤害（破裂 T1）", fractured: true },
        "附加 136 - 262 基础冰霜伤害（T1）",
        "附加 28 - 498 基础闪电伤害（T1）",
        "攻击速度提高 16% · 暴击率提高 32%"
      ],
      flavour: "自动预选高权重词缀，实时换算 D/C 汇率",
      price: "51 D – 59 D",
      match: "在线挂单 11 条",
      rows: [
        { price: "52 D", seller: "Deadeye_Tornado", age: "1 分钟前" },
        { price: "55 D", seller: "BowCraft_CN", age: "5 分钟前" },
        { price: "57 D", seller: "AtlasRunner", age: "9 分钟前" },
        { price: "61 D", seller: "EleHitMaster", age: "14 分钟前" }
      ]
    },
    awakened: {
      rarity: "gem",
      name: "觉醒：多重打击（辅助）",
      base: "技能辅助宝石",
      meta: "等级 5（满级）· 品质 +20% · 未腐化",
      implicit: "被辅助的技能额外重复 3 次",
      mods: [
        "近战攻击速度总降 10%",
        "首次重复造成 22% 更多伤害",
        "二次重复造成 44% 更多伤害"
      ],
      flavour: "精准区分觉醒宝石等级、品质与腐化状态",
      price: "58 D – 65 D",
      match: "在线挂单 19 条",
      rows: [
        { price: "58 D", seller: "GemLeveler", age: "3 分钟前" },
        { price: "60 D", seller: "MavenFarmer", age: "8 分钟前" },
        { price: "62 D", seller: "StrikeBuild", age: "15 分钟前" },
        { price: "64 D", seller: "CrimsonTemple", age: "22 分钟前" }
      ]
    }
  };

  function initShowcase() {
    const cards = Array.from(document.querySelectorAll("[data-showcase]"));
    const tooltip = document.getElementById("showcaseTooltip");
    const tooltipInner = document.getElementById("showcaseTooltipInner");
    const priceEl = document.getElementById("showcasePrice");
    const metaEl = document.getElementById("showcaseMeta");
    const rowsEl = document.getElementById("showcaseRows");
    if (!cards.length || !tooltip || !tooltipInner) return;

    let activeKey = "mageblood";

    function getActiveShowcaseMap() {
      if (i18n && typeof i18n.getShowcaseData === "function") {
        return i18n.getShowcaseData(currentLang);
      }
      return SHOWCASE_DATA;
    }

    function render(key, animateSweep) {
      const dataMap = getActiveShowcaseMap();
      const item = dataMap[key];
      if (!item) return;
      activeKey = key;

      cards.forEach((c) => c.classList.toggle("is-active", c.getAttribute("data-showcase") === key));
      tooltip.setAttribute("data-rarity", item.rarity);

      const modsHtml = item.mods
        .map((m) =>
          typeof m === "string"
            ? `<div class="poe-mod-line">${m}</div>`
            : `<div class="${m.fractured ? "poe-mod-fractured" : "poe-mod-line"}">${m.text}</div>`
        )
        .join("");

      tooltipInner.innerHTML = `
        <div class="poe-tip-header">
          <div class="poe-tip-name">${item.name}</div>
          <div class="poe-tip-base">${item.base}</div>
        </div>
        <div class="poe-tip-section"><span class="poe-prop-val">${item.meta}</span></div>
        <div class="poe-tip-section"><div class="poe-mod-line">${item.implicit}</div></div>
        <div class="poe-tip-section">${modsHtml}</div>
        <div class="poe-tip-section"><div class="poe-flavour">${item.flavour}</div></div>
      `;

      if (priceEl) {
        priceEl.innerHTML = `<img src="assets/currency/divine-orb.png" alt=""><span>${item.price}</span>`;
      }
      if (metaEl) metaEl.textContent = item.match;
      if (rowsEl) {
        rowsEl.innerHTML = item.rows
          .map(
            (r) => `
              <div class="po-listing-row">
                <span class="po-price-cell"><img src="assets/currency/divine-orb.png" alt="">${r.price}</span>
                <span class="po-seller">${r.seller}</span>
                <span class="po-age">${r.age}</span>
              </div>
            `
          )
          .join("");
      }

      if (animateSweep && !isReducedMotion) {
        tooltip.classList.remove("is-sweeping");
        void tooltip.offsetWidth;
        tooltip.classList.add("is-sweeping");
      }
    }

    rerenderShowcase = () => render(activeKey, false);

    cards.forEach((card) => {
      const key = card.getAttribute("data-showcase");
      card.addEventListener("mouseenter", () => render(key, true));
      card.addEventListener("click", () => render(key, true));
      card.addEventListener("focus", () => render(key, false));
    });

    render("mageblood", false);
  }

  /* ========================================================================
     7. 时间线、FAQ 联动、校验复制与大图灯箱
     ======================================================================== */
  function initExtras() {
    document.querySelectorAll(".timeline-toggle").forEach((btn) => {
      btn.addEventListener("click", () => {
        const card = btn.closest(".timeline-card");
        if (!card) return;
        const open = card.classList.toggle("is-open");
        btn.setAttribute("aria-expanded", String(open));
        card.querySelector(".timeline-body").inert = !open;
      });
    });

    const smartLink = document.getElementById("smartscreenGuideLink");
    const smartFaq = document.getElementById("faq-smartscreen");
    if (smartLink && smartFaq) {
      smartLink.addEventListener("click", () => { smartFaq.open = true; });
    }

    const copyBtn = document.getElementById("copyChecksumBtn");
    let copyResetTimer = null;
    if (copyBtn) {
      resetCopyButtonLabel = () => {
        if (copyResetTimer !== null) {
          window.clearTimeout(copyResetTimer);
          copyResetTimer = null;
        }
        copyBtn.textContent = t("download.copyBtn", "复制 SHA-256 校验命令");
      };
      copyBtn.addEventListener("click", async () => {
        const cmd = copyBtn.getAttribute("data-copy") || "";
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(cmd);
          }
          copyBtn.textContent = t("download.copiedBtn", "已复制");
          showToast(t("download.copiedToast", "SHA-256 校验命令已复制"));
          window.clearTimeout(copyResetTimer);
          copyResetTimer = window.setTimeout(() => {
            copyResetTimer = null;
            copyBtn.textContent = t("download.copyBtn", "复制 SHA-256 校验命令");
          }, 1800);
        } catch (_e) {
          showToast(t("download.copyFallbackToast", "请手动选中命令行复制"));
        }
      });
    }

    const lightbox = document.getElementById("lightbox");
    const lightboxImg = document.getElementById("lightboxImg");
    const lightboxCaption = document.getElementById("lightboxCaption");
    const lightboxClose = document.getElementById("lightboxClose");
    const lightboxBackdrop = document.getElementById("lightboxBackdrop");

    const scale = lightbox.querySelector(".lightbox-scale");
    scale.addEventListener("click", () => {
      scale.setAttribute("aria-pressed", String(scale.getAttribute("aria-pressed") !== "true"));
    });
    document.querySelectorAll(".preview").forEach((button) => {
      button.addEventListener("click", () => {
        const img = button.querySelector("img");
        lightboxImg.src = img.src;
        lightboxImg.alt = lightboxCaption.textContent = img.alt;
        scale.setAttribute("aria-pressed", "false");
        lightbox.showModal();
        document.body.classList.add("is-modal-open");
      });
    });
    lightboxClose.addEventListener("click", () => lightbox.close());
    lightboxBackdrop.addEventListener("click", () => lightbox.close());
    lightbox.addEventListener("close", () => document.body.classList.remove("is-modal-open"));
  }

  applySiteConfig();
  initLanguageSwitcher();
  let siteAnalytics = null;
  try {
    siteAnalytics = createSiteAnalyticsTracker({
      siteConfig: config,
      doc: document,
      location: window.location,
      navigator: window.navigator,
      fetchImpl: typeof window.fetch === "function" ? window.fetch.bind(window) : undefined,
      BlobCtor: typeof window.Blob === "function" ? window.Blob : undefined
    });
    siteAnalytics.bindDocument(document);
    siteAnalytics.trackPageview();
  } catch (_e) {
    siteAnalytics = null;
  }
  window.__POE_LATEST_SYNC_PROMISE = syncLatestRelease({ siteConfig: config, doc: document }).then((nextRelease) => {
    try {
      if (siteAnalytics && nextRelease && nextRelease.version) {
        siteAnalytics.setAppVersion(nextRelease.version);
      }
    } catch (_e) {
      // ignore analytics version update errors
    }
    return nextRelease;
  });
  initCinematicEngine();
  initTiltCards();
  initScrollAndNav();
  initFeatureTabs();
  initShowcase();
  initExtras();
})();
