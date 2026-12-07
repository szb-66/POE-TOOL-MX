(function () {
  "use strict";

  const config = window.POETOOL_SITE_CONFIG || {};

  // Apply config values (version, installer name, checksum command, release URLs, ICP & MPS filing records)
  if (config.version) {
    const versionBadge = document.getElementById("versionBadge");
    if (versionBadge) {
      versionBadge.textContent = `${config.version} 最新版`;
    }

    const plainVersion = String(config.version).replace(/^v/i, "");
    const installerName = `PoE-CN-Helper-${plainVersion}-win-x64-setup.exe`;
    const installerEl = document.getElementById("installerFileName");
    if (installerEl) {
      installerEl.textContent = installerName;
    }

    const checksumCmd = `Get-FileHash .\\${installerName} -Algorithm SHA256`;
    const checksumCode = document.getElementById("checksumCode");
    if (checksumCode) {
      checksumCode.textContent = checksumCmd;
    }
    const copyChecksumBtn = document.getElementById("copyChecksumBtn");
    if (copyChecksumBtn) {
      copyChecksumBtn.setAttribute("data-copy", checksumCmd);
    }
  }

  if (config.cnbReleasesUrl) {
    ["headerDownloadLink", "heroCnbLink"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.href = config.cnbReleasesUrl;
    });
  }

  if (config.githubReleasesUrl) {
    const el = document.getElementById("heroGithubLink");
    if (el) el.href = config.githubReleasesUrl;
  }

  if (config.icpRecord && config.icpRecord.label) {
    const icpLink = document.getElementById("icpLink");
    if (icpLink) {
      icpLink.textContent = config.icpRecord.label;
      if (config.icpRecord.url) icpLink.href = config.icpRecord.url;
    }
  }

  if (config.mpsRecord && config.mpsRecord.code && config.mpsRecord.label) {
    const mpsSep = document.getElementById("mpsSep");
    const mpsLink = document.getElementById("mpsLink");
    const mpsText = document.getElementById("mpsText");
    if (mpsSep && mpsLink && mpsText) {
      mpsText.textContent = config.mpsRecord.label;
      mpsLink.href = `https://beian.mps.gov.cn/#/query/webSearch?code=${encodeURIComponent(config.mpsRecord.code)}`;
      mpsSep.classList.remove("is-hidden");
      mpsLink.classList.remove("is-hidden");
    }
  }

  // Mobile navigation toggle
  const navToggle = document.getElementById("navToggle");
  const mainNav = document.getElementById("mainNav");
  if (navToggle && mainNav) {
    navToggle.addEventListener("click", () => {
      const isOpen = mainNav.classList.toggle("is-open");
      navToggle.setAttribute("aria-expanded", String(isOpen));
    });
    mainNav.querySelectorAll("a").forEach((link) => {
      link.addEventListener("click", () => {
        mainNav.classList.remove("is-open");
        navToggle.setAttribute("aria-expanded", "false");
      });
    });
  }

  // Hero screenshot tab switcher
  const heroPreviewImg = document.getElementById("heroPreviewImg");
  const heroStageTitle = document.getElementById("heroStageTitle");
  const heroStageIndex = document.getElementById("heroStageIndex");
  const heroStageDesc = document.getElementById("heroStageDesc");
  const heroPreviewBtn = document.getElementById("heroPreviewBtn");
  const switchTabs = document.querySelectorAll(".switch-tab");

  switchTabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      const src = tab.getAttribute("data-src");
      const title = tab.getAttribute("data-title");
      const desc = tab.getAttribute("data-desc");
      const index = tab.getAttribute("data-index");
      const alt = tab.getAttribute("data-alt");
      if (!src || !heroPreviewImg) return;

      heroPreviewImg.src = src;
      if (alt) heroPreviewImg.alt = alt;
      if (title && heroStageTitle) heroStageTitle.textContent = title;
      if (desc && heroStageDesc) heroStageDesc.textContent = desc;
      if (index && heroStageIndex) heroStageIndex.textContent = `实机截图 ${index}`;

      switchTabs.forEach((btn) => {
        const active = btn === tab;
        btn.classList.toggle("is-active", active);
        btn.setAttribute("aria-selected", String(active));
      });
    });
  });

  // SmartScreen guide link opens FAQ item before scrolling
  const smartscreenFaqLink = document.getElementById("smartscreenFaqLink");
  const smartscreenFaqItem = document.getElementById("faq-smartscreen");
  if (smartscreenFaqLink && smartscreenFaqItem) {
    smartscreenFaqLink.addEventListener("click", () => {
      smartscreenFaqItem.open = true;
    });
  }

  // Lightbox modal
  const lightbox = document.getElementById("lightbox");
  const lightboxImg = document.getElementById("lightboxImg");
  const lightboxCaption = document.getElementById("lightboxCaption");
  const lightboxClose = document.getElementById("lightboxClose");
  const lightboxBackdrop = document.getElementById("lightboxBackdrop");

  function openLightbox(src, caption) {
    if (!lightbox || !lightboxImg) return;
    lightboxImg.src = src;
    lightboxImg.alt = caption || "软件界面大图预览";
    if (lightboxCaption) lightboxCaption.textContent = caption || "";
    lightbox.hidden = false;
    document.body.classList.add("is-modal-open");
  }

  function closeLightbox() {
    if (!lightbox) return;
    lightbox.hidden = true;
    document.body.classList.remove("is-modal-open");
  }

  if (heroPreviewBtn && heroPreviewImg) {
    heroPreviewBtn.addEventListener("click", () => {
      const caption = heroStageTitle ? heroStageTitle.textContent : heroPreviewImg.alt;
      openLightbox(heroPreviewImg.getAttribute("src"), caption);
    });
  }

  document.querySelectorAll(".gallery-trigger").forEach((btn) => {
    btn.addEventListener("click", () => {
      const src = btn.getAttribute("data-zoom-src");
      const caption = btn.getAttribute("data-zoom-caption");
      if (src) openLightbox(src, caption);
    });
  });

  if (lightboxClose) lightboxClose.addEventListener("click", closeLightbox);
  if (lightboxBackdrop) lightboxBackdrop.addEventListener("click", closeLightbox);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && lightbox && !lightbox.hidden) {
      closeLightbox();
    }
  });

  // Copy checksum command button
  const copyBtn = document.getElementById("copyChecksumBtn");
  if (copyBtn) {
    copyBtn.addEventListener("click", async () => {
      const text = copyBtn.getAttribute("data-copy");
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
        const original = copyBtn.textContent;
        copyBtn.textContent = "已复制";
        window.setTimeout(() => {
          copyBtn.textContent = original;
        }, 1600);
      } catch (_err) {
        copyBtn.textContent = "请手动复制";
      }
    });
  }
})();
