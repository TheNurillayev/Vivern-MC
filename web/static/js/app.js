// Vivern MC - Mini App Client Logic
(function () {
  const tg = window.Telegram?.WebApp;
  let currentUser = null;
  let authToken = null;
  let originalFile = null;
  let specialFile = null;
  let isVideoModeActive = false;
  let selectedVideoPhotos = [];
  let hostVideoFile = null;

  function syncTelegramSafeArea() {
    const safeTop = Number(tg?.safeAreaInset?.top || 0);
    const contentTop = Number(tg?.contentSafeAreaInset?.top || 0);
    let totalTop = safeTop + contentTop;
    if (tg?.isFullscreen && totalTop < 48) {
      totalTop = 52;
    }
    document.documentElement.style.setProperty("--app-tg-top", totalTop > 0 ? `${totalTop}px` : "0px");
  }

  if (tg) {
    tg.ready();
    tg.expand();
    if (tg.setHeaderColor) tg.setHeaderColor("#0f111a");
    if (tg.setBackgroundColor) tg.setBackgroundColor("#0f111a");
    syncTelegramSafeArea();
    if (typeof tg.onEvent === "function") {
      try {
        tg.onEvent("safeAreaChanged", syncTelegramSafeArea);
        tg.onEvent("contentSafeAreaChanged", syncTelegramSafeArea);
        tg.onEvent("fullscreenChanged", syncTelegramSafeArea);
        tg.onEvent("viewportChanged", syncTelegramSafeArea);
      } catch (e) {}
    }
  }

  function escapeHtml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  async function fetchSafeJson(url, options = {}) {
    let res;
    try {
      res = await fetch(url, options);
    } catch (netErr) {
      if (netErr && netErr.name === "AbortError") {
        throw new Error("So'rov vaqti tugadi. Internet tezligini tekshirib qayta urinib ko'ring.");
      }
      throw new Error("Server bilan aloqa uzildi. Internetni tekshirib qayta urinib ko'ring.");
    }
    const text = await res.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch (e) {
      data = { detail: text || res.statusText || "Server xatosi" };
    }
    if (!res.ok) {
      throw new Error(data?.detail || res.statusText || "Xatolik yuz berdi");
    }
    return data;
  }

  async function initAuth() {
    const rawInitData = tg?.initData || "test_user_8449563084";
    try {
      const data = await fetchSafeJson("/api/auth/telegram", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ init_data: rawInitData }),
      });

      currentUser = data.user;
      authToken = data.token;
      sessionStorage.setItem("vivern_token", authToken);
      sessionStorage.setItem("vivern_user", JSON.stringify(currentUser));

      renderUserProfile();
      if (window.VivernSeasons) {
        const enabled = currentUser.seasonal_effects_enabled !== undefined
          ? Boolean(currentUser.seasonal_effects_enabled)
          : undefined;
        window.VivernSeasons.init(enabled);
      }
    } catch (err) {
      console.error("Auth error:", err);
      showGlobalError("Kirishda xatolik: " + err.message);
    }
  }

  async function refreshUserInfo() {
    try {
      const activeToken = authToken || sessionStorage.getItem("vivern_token");
      if (!activeToken) return;
      const res = await fetch("/api/auth/me", {
        headers: { "Authorization": `Bearer ${activeToken}` }
      });
      if (res.ok) {
        const u = await res.json();
        if (u && u.id) {
          currentUser = u;
          sessionStorage.setItem("vivern_user", JSON.stringify(currentUser));
          renderUserProfile();
        }
      }
    } catch (e) {}
  }

  function showGlobalError(msg) {
    const errBox = document.getElementById("global-error");
    if (errBox) {
      errBox.textContent = msg;
      errBox.classList.remove("hidden");
    }
  }

  function renderUserProfile() {
    if (!currentUser) return;

    const nameEl = document.getElementById("user-name");
    const trialEl = document.getElementById("trial-badge");
    const adminTab = document.getElementById("tab-admin");
    const orderPriceEl = document.getElementById("order-price-label");

    if (nameEl) {
      nameEl.textContent = currentUser.first_name || "Foydalanuvchi";
    }

    const totalAllowed = 3 + (currentUser.extra_trials || 0);
    const remaining = Math.max(0, totalAllowed - (currentUser.trial_count || 0));
    const isPaused = Boolean(currentUser.save_trials);
    const userCoins = currentUser.coins || 0;

    if (trialEl) {
      if (isPaused) {
        trialEl.textContent = `⏸️ Saqlangan (${remaining} ta)`;
      } else if (remaining > 0) {
        trialEl.textContent = `${remaining} ta bepul`;
      } else {
        trialEl.textContent = `${userCoins} Tanga`;
      }
    }

    // Clean Service Price Display (Images 1 & 2)
    if (orderPriceEl) {
      if (!isPaused && remaining > 0) {
        orderPriceEl.innerHTML = '<span style="color:var(--accent-emerald); font-weight:700;">Bepul</span>';
      } else {
        const cost = isVideoModeActive ? 20 : 10;
        orderPriceEl.innerHTML = `<span style="color:var(--accent-gold); font-weight:700;">${cost} Tanga</span>`;
      }
    }

    if (currentUser.is_admin && adminTab) {
      adminTab.classList.remove("hidden");
    }

    // Populate Account Page details (Images 4 & 5)
    const accName = document.getElementById("acc-name");
    const accUsername = document.getElementById("acc-username");
    const accCoins = document.getElementById("acc-coins-status");
    const accTrial = document.getElementById("acc-trial-status");
    const accTrialIcon = document.getElementById("acc-trial-icon");
    const accAvatar = document.getElementById("acc-avatar");
    const fullName = `${currentUser.first_name || ""} ${currentUser.last_name || ""}`.trim() || "Foydalanuvchi";

    if (accName) accName.textContent = fullName;
    if (accUsername) accUsername.textContent = currentUser.username ? `@${currentUser.username}` : `ID: ${currentUser.id}`;
    if (accCoins) accCoins.textContent = `${userCoins} Tanga`;

    // Dynamic icon: ⚡ when active, 🔋 when paused/inactive (Image 5)
    if (accTrialIcon) {
      accTrialIcon.textContent = isPaused ? "🔋" : "⚡";
    }

    if (accTrial) {
      accTrial.textContent = remaining > 0 ? `${remaining} ta bepul` : "Tugagan (Pullik rejim)";
    }
    if (accAvatar) {
      if (currentUser.avatar_url) {
        accAvatar.style.backgroundImage = `url("${currentUser.avatar_url}")`;
        accAvatar.textContent = "";
      } else {
        accAvatar.style.backgroundImage = "none";
        accAvatar.textContent = "👤";
      }
    }
    const accTotalOrders = document.getElementById("acc-total-orders");
    if (accTotalOrders && typeof currentUser.completed_orders_count === "number") {
      accTotalOrders.textContent = `${currentUser.completed_orders_count} ta`;
    }
    updateHistoryLimitIndicators();
  }

  const MAX_AUDIO_HISTORY = 10;
  const MAX_VIDEO_HISTORY = 5;

  function getActiveHistoryCounts() {
    const audioCnt = Number(currentUser?.active_audio_orders_count || 0);
    const videoCnt = Number(currentUser?.active_video_orders_count || 0);
    const audioMax = Number(currentUser?.max_audio_orders || MAX_AUDIO_HISTORY);
    const videoMax = Number(currentUser?.max_video_orders || MAX_VIDEO_HISTORY);
    return { audioCnt, videoCnt, audioMax, videoMax };
  }

  function updateHistoryLimitIndicators(overrideAudio = null, overrideVideo = null) {
    const counts = getActiveHistoryCounts();
    const aCnt = typeof overrideAudio === "number" ? overrideAudio : counts.audioCnt;
    const vCnt = typeof overrideVideo === "number" ? overrideVideo : counts.videoCnt;

    const audioPill = document.getElementById("orders-limit-audio-badge");
    const videoPill = document.getElementById("orders-limit-video-badge");
    const captionEl = document.getElementById("orders-limit-caption");
    if (audioPill) {
      audioPill.textContent = `🎵 Audio: ${aCnt}/${counts.audioMax}`;
      audioPill.classList.toggle("limit-pill--full", aCnt >= counts.audioMax);
    }
    if (videoPill) {
      videoPill.textContent = `🎬 Video: ${vCnt}/${counts.videoMax}`;
      videoPill.classList.toggle("limit-pill--full", vCnt >= counts.videoMax);
    }
    if (captionEl) {
      if (aCnt >= counts.audioMax || vCnt >= counts.videoMax) {
        const fullParts = [];
        if (aCnt >= counts.audioMax) fullParts.push(`Audio (${aCnt}/${counts.audioMax})`);
        if (vCnt >= counts.videoMax) fullParts.push(`Video (${vCnt}/${counts.videoMax})`);
        captionEl.innerHTML = `<span style="color:#fca5a5;">⚠️ ${fullParts.join(" va ")} limiti to'lgan — yangi yaratish uchun birortasini o'chiring.</span>`;
      } else {
        captionEl.textContent = `ℹ️ Saqlash limiti: ko'pi bilan ${counts.audioMax} ta audio va ${counts.videoMax} ta video tabrik.`;
      }
    }

    const warnBox = document.getElementById("history-limit-warning");
    const warnText = document.getElementById("history-limit-warning-text");
    if (warnBox && warnText && currentUser) {
      const isFull = isVideoModeActive ? (vCnt >= counts.videoMax) : (aCnt >= counts.audioMax);
      if (isFull) {
        warnBox.classList.remove("hidden");
        warnText.textContent = isVideoModeActive
          ? `⚠️ Tarix bo'limida ko'pi bilan ${counts.videoMax} ta video tabrik saqlash mumkin (${vCnt}/${counts.videoMax}). Yangi video yaratish uchun avval Tarixdan birortasini o'chiring.`
          : `⚠️ Tarix bo'limida ko'pi bilan ${counts.audioMax} ta audio tabrik saqlash mumkin (${aCnt}/${counts.audioMax}). Yangi audio yaratish uchun avval Tarixdan birortasini o'chiring.`;
      } else {
        warnBox.classList.add("hidden");
      }
    }
  }

  window.toggleProfileEditMenu = function (e) {
    if (e) e.stopPropagation();
    const menu = document.getElementById("profile-edit-menu");
    if (menu) menu.classList.toggle("hidden");
  };

  document.addEventListener("click", (e) => {
    const menu = document.getElementById("profile-edit-menu");
    if (menu && !menu.classList.contains("hidden")) {
      if (!e.target.closest("#profile-edit-menu") && !e.target.closest(".btn-profile-action") && !e.target.closest(".btn-profile-edit")) {
        menu.classList.add("hidden");
      }
    }
  });

  window.openFullProfilePhoto = function () {
    const menu = document.getElementById("profile-edit-menu");
    if (menu) menu.classList.add("hidden");

    if (!currentUser || !currentUser.avatar_url) {
      alert("Siz hali profil rasmi yuklamagansiz. 📷 Rasmni o'zgartirish orqali rasm yuklashingiz mumkin.");
      return;
    }
    const modal = document.getElementById("modal-view-photo");
    const img = document.getElementById("view-photo-img");
    if (img) img.src = currentUser.avatar_url;
    if (modal) modal.classList.remove("hidden");
  };

  window.closeViewPhotoModal = function () {
    const modal = document.getElementById("modal-view-photo");
    if (modal) modal.classList.add("hidden");
  };

  window.openChangeNameModal = function () {
    const menu = document.getElementById("profile-edit-menu");
    if (menu) menu.classList.add("hidden");

    const modal = document.getElementById("modal-change-name");
    const input = document.getElementById("input-change-name");
    if (input) {
      input.value = (currentUser?.first_name || "").trim();
      setTimeout(() => {
        input.focus();
        input.select();
      }, 60);
    }
    if (modal) modal.classList.remove("hidden");
  };

  window.closeChangeNameModal = function () {
    const modal = document.getElementById("modal-change-name");
    if (modal) modal.classList.add("hidden");
  };

  window.submitChangeName = async function () {
    const input = document.getElementById("input-change-name");
    const newName = input.value.trim();
    if (!newName) {
      alert("Iltimos, ismingizni kiriting!");
      return;
    }

    try {
      const activeToken = authToken || sessionStorage.getItem("vivern_token");
      const res = await fetch("/api/auth/profile/name", {
        method: "PATCH",
        headers: {
          "Authorization": `Bearer ${activeToken}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ first_name: newName })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Ismni o'zgartirib bo'lmadi");

      currentUser.first_name = data.first_name;
      renderUserProfile();
      closeChangeNameModal();
      if (window.Telegram?.WebApp?.showPopup) {
        window.Telegram.WebApp.showPopup({
          title: "Muvaffaqiyatli",
          message: "Ismingiz muvaffaqiyatli saqlandi!",
          buttons: [{ type: "ok" }]
        });
      } else {
        alert("✅ Ismingiz muvaffaqiyatli saqlandi!");
      }
    } catch (err) {
      alert("Xatolik: " + err.message);
    }
  };

  window.triggerProfilePhotoUpload = function () {
    const menu = document.getElementById("profile-edit-menu");
    if (menu) menu.classList.add("hidden");
    const input = document.getElementById("input-profile-photo");
    if (input) input.click();
  };

  window.handleProfilePhotoSelected = async function (event) {
    const file = event.target.files[0];
    if (!file) return;

    if (file.size > 10 * 1024 * 1024) {
      alert("Rasm hajmi 10MB dan oshmasligi kerak!");
      return;
    }

    const accAvatar = document.getElementById("acc-avatar");
    // Instant local preview
    const previewUrl = URL.createObjectURL(file);
    if (accAvatar) {
      accAvatar.style.backgroundImage = `url("${previewUrl}")`;
      accAvatar.textContent = "";
    }

    const formData = new FormData();
    formData.append("file", file);

    try {
      const activeToken = authToken || sessionStorage.getItem("vivern_token");
      const res = await fetch("/api/auth/profile/photo", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${activeToken}`
        },
        body: formData
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Rasmni yuklab bo'lmadi");

      currentUser.avatar_url = data.avatar_url;
      if (accAvatar) {
        accAvatar.style.backgroundImage = `url("${data.avatar_url}")`;
        accAvatar.textContent = "";
      }
      if (window.Telegram?.WebApp?.showPopup) {
        window.Telegram.WebApp.showPopup({
          title: "Muvaffaqiyatli",
          message: "Profil rasmingiz muvaffaqiyatli saqlandi!",
          buttons: [{ type: "ok" }]
        });
      } else {
        alert("✅ Profil rasmingiz muvaffaqiyatli saqlandi!");
      }
    } catch (err) {
      alert("Xatolik: " + err.message);
      renderUserProfile();
    } finally {
      event.target.value = "";
    }
  };

  // Modal: Gifts (Image 2)
  window.openUserGiftsModal = async function () {
    const modal = document.getElementById("modal-user-gifts");
    const container = document.getElementById("user-gifts-content");
    if (modal) modal.classList.remove("hidden");
    if (!container) return;

    container.innerHTML = '<div style="text-align:center; padding: 25px;"><div class="spinner"></div><div style="margin-top:10px; color:var(--text-muted); font-size:0.85rem;">Sovg\'alar yuklanmoqda...</div></div>';

    try {
      const activeToken = authToken || sessionStorage.getItem("vivern_token");
      const res = await fetch("/api/auth/profile/gifts", {
        headers: { "Authorization": `Bearer ${activeToken}` }
      });
      const gifts = await res.json();

      if (!Array.isArray(gifts) || gifts.length === 0) {
        container.innerHTML = `
          <div style="text-align: center; padding: 25px 15px; color: var(--text-muted);">
            <div style="font-size: 2.8rem; margin-bottom: 8px;">🎁</div>
            <div style="font-weight: 600; font-size: 0.95rem; color: #fff;">Hozircha sovg'alar yo'q</div>
            <div style="font-size: 0.8rem; margin-top: 6px; line-height: 1.5;">
              Administrator faol foydalanuvchilarga bepul urinishlar va maxsus sovg'alar taqdim etadi. Sovg'a berilganda bu yerda ko'rinadi! 🎉
            </div>
          </div>
        `;
        return;
      }

      container.innerHTML = gifts.map(g => `
        <div style="background: rgba(245, 158, 11, 0.08); border: 1px solid rgba(245, 158, 11, 0.25); border-radius: 12px; padding: 12px 14px; margin-bottom: 10px;">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px;">
            <b style="color: var(--accent-gold); font-size: 0.92rem;">${escapeHtml(g.title)}</b>
            <span style="font-size: 0.72rem; color: var(--text-muted);">${g.created_at}</span>
          </div>
          <div style="font-size: 0.82rem; color: #e2e8f0; margin-bottom: 4px;">
            ✨ +${g.trials_given} ta bepul urinish
          </div>
          ${g.message ? `<div style="font-size: 0.76rem; color: var(--text-muted); font-style: italic;">"${escapeHtml(g.message)}"</div>` : ''}
        </div>
      `).join("");
    } catch (e) {
      container.innerHTML = `<div style="color:var(--danger-color); font-size:0.85rem; padding:15px; text-align:center;">Sovg'alarni yuklashda xatolik yuz berdi.</div>`;
    }
  };

  window.closeUserGiftsModal = function () {
    const modal = document.getElementById("modal-user-gifts");
    if (modal) modal.classList.add("hidden");
  };

  // Modal: Settings (Image 1 & 2)
  window.openUserSettingsModal = function () {
    const modal = document.getElementById("modal-user-settings");
    const notifToggle = document.getElementById("setting-toggle-notifs");
    if (notifToggle) {
      const stored = localStorage.getItem("vivern_notifications_enabled");
      notifToggle.checked = stored === null ? true : stored === "true";
    }
    const themeToggle = document.getElementById("setting-toggle-theme");
    if (themeToggle) {
      const currentTheme = localStorage.getItem("vivern_theme") || "dark";
      themeToggle.checked = currentTheme === "light";
    }
    const seasonalToggle = document.getElementById("setting-toggle-seasonal");
    if (seasonalToggle) {
      const userVal = currentUser && typeof currentUser.seasonal_effects_enabled === "boolean"
        ? currentUser.seasonal_effects_enabled
        : (localStorage.getItem("vivern_seasonal_enabled") !== "false");
      seasonalToggle.checked = userVal;
    }
    if (modal) modal.classList.remove("hidden");
  };

  window.closeUserSettingsModal = function () {
    const modal = document.getElementById("modal-user-settings");
    if (modal) modal.classList.add("hidden");
  };

  window.toggleNotificationsSetting = function (e) {
    localStorage.setItem("vivern_notifications_enabled", e.target.checked);
  };

  window.toggleSeasonalSetting = async function (e) {
    const enabled = Boolean(e.target.checked);
    localStorage.setItem("vivern_seasonal_enabled", String(enabled));
    if (currentUser) currentUser.seasonal_effects_enabled = enabled;
    if (window.VivernSeasons) {
      window.VivernSeasons.setUserEnabled(enabled);
    }
    try {
      const activeToken = authToken || sessionStorage.getItem("vivern_token");
      if (activeToken) {
        await fetch("/api/auth/profile/toggle-seasonal", {
          method: "PATCH",
          headers: {
            "Authorization": `Bearer ${activeToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ enabled })
        });
      }
    } catch (err) {
      console.warn("Could not sync seasonal setting:", err);
    }
  };

  // Day mode / Night mode (Image 1)
  window.toggleThemeSetting = function (e) {
    const isLight = e.target.checked;
    applyTheme(isLight ? "light" : "dark");
  };

  function applyTheme(theme) {
    localStorage.setItem("vivern_theme", theme);
    if (theme === "light") {
      document.body.classList.add("light-theme");
    } else {
      document.body.classList.remove("light-theme");
    }
    const themeToggle = document.getElementById("setting-toggle-theme");
    if (themeToggle) themeToggle.checked = (theme === "light");

    if (window.Telegram?.WebApp) {
      try {
        const bg = theme === "light" ? "#f3f5f9" : "#0f111a";
        window.Telegram.WebApp.setHeaderColor(bg);
        window.Telegram.WebApp.setBackgroundColor(bg);
        if (window.Telegram.WebApp.HapticFeedback) {
          window.Telegram.WebApp.HapticFeedback.impactOccurred("light");
        }
      } catch (err) {}
    }
  }

  function initTheme() {
    const saved = localStorage.getItem("vivern_theme");
    if (saved) {
      applyTheme(saved);
    } else if (window.Telegram?.WebApp?.colorScheme === "light") {
      applyTheme("light");
    } else {
      applyTheme("dark");
    }
  }
  initTheme();

  // Modal: Trial Balance (Image 3)
  window.openTrialBalanceModal = function () {
    const modal = document.getElementById("modal-trial-balance");
    updateTrialModalContent();
    if (modal) modal.classList.remove("hidden");
  };

  window.closeTrialBalanceModal = function () {
    const modal = document.getElementById("modal-trial-balance");
    if (modal) modal.classList.add("hidden");
  };

  function updateTrialModalContent() {
    if (!currentUser) return;
    const totalAllowed = 3 + (currentUser.extra_trials || 0);
    const remaining = Math.max(0, totalAllowed - (currentUser.trial_count || 0));
    const countEl = document.getElementById("modal-trial-count-display");
    const badgeEl = document.getElementById("trial-save-mode-badge");
    const btnEl = document.getElementById("btn-toggle-save-trials");

    if (countEl) {
      countEl.textContent = `${remaining} ta bepul`;
    }

    if (currentUser.save_trials) {
      if (badgeEl) {
        badgeEl.innerHTML = "⏸️ <b>Tejalmoqda</b> (Keyingi buyurtmalar uchun saqlab qo'yilgan)";
        badgeEl.style.borderColor = "rgba(245, 158, 11, 0.5)";
        badgeEl.style.color = "var(--accent-gold)";
      }
      if (btnEl) {
        btnEl.textContent = "▶️ Bepul urinishlarni faollashtirish";
        btnEl.className = "btn btn-primary";
      }
    } else {
      if (badgeEl) {
        badgeEl.innerHTML = "🟢 <b>Faol</b> (Buyurtma berganda bepul urinish ishlatiladi)";
        badgeEl.style.borderColor = "rgba(16, 185, 129, 0.5)";
        badgeEl.style.color = "var(--accent-emerald)";
      }
      if (btnEl) {
        btnEl.textContent = "⏸️ Bepul urinishlarni saqlab qo'yish (Tejash)";
        btnEl.className = "btn btn-secondary";
      }
    }
  }

  window.toggleSaveTrialsAction = async function () {
    const btn = document.getElementById("btn-toggle-save-trials");
    if (btn) btn.disabled = true;

    try {
      const activeToken = authToken || sessionStorage.getItem("vivern_token");
      const res = await fetch("/api/auth/profile/toggle-save-trials", {
        method: "PATCH",
        headers: { "Authorization": `Bearer ${activeToken}` }
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Holatni o'zgartirib bo'lmadi");

      currentUser.save_trials = data.save_trials;
      updateTrialModalContent();
      renderUserProfile();
    } catch (err) {
      alert("Xatolik: " + err.message);
    } finally {
      if (btn) btn.disabled = false;
    }
  };

  // Modal: Price Explanation (Image 3)
  window.openPriceExplanationModal = function () {
    const modal = document.getElementById("modal-price-explanation");
    if (modal) modal.classList.remove("hidden");
  };

  window.closePriceExplanationModal = function () {
    const modal = document.getElementById("modal-price-explanation");
    if (modal) modal.classList.add("hidden");
  };

  // Selected coin package state
  let selectedCoinPackage = { coins: 10, price: 5000, name: "10 Tanga" };

  // Modal: Coin Balance & Top-up (Images 1, 4 & 5)
  window.openCoinBalanceModal = function () {
    const modal = document.getElementById("modal-coin-balance");
    const countEl = document.getElementById("modal-coin-count");
    if (countEl) {
      countEl.innerHTML = `<span>${currentUser?.coins || 0} Tanga</span> <span class="v-coin-emblem" style="width:26px; height:26px;"><svg viewBox="0 0 24 24" width="26" height="26"><circle cx="12" cy="12" r="11" fill="url(#vCoinGoldGrad)" stroke="#fef3c7" stroke-width="0.8"/><circle cx="12" cy="12" r="8.8" fill="url(#vCoinInnerGrad)" stroke="#fde68a" stroke-width="0.7" stroke-dasharray="2 1.2"/><path d="M7.8 7.5 L10.5 15.6 C10.8 16.5 11.4 17 12 17 C12.6 17 13.2 16.5 13.5 15.6 L16.2 7.5 C16.5 6.8 15.9 6.2 15.2 6.2 C14.7 6.2 14.3 6.6 14.1 7.1 L12 13.3 L9.9 7.1 C9.7 6.6 9.3 6.2 8.8 6.2 C8.1 6.2 7.5 6.8 7.8 7.5 Z" fill="#fff"/></svg></span>`;
    }
    if (modal) modal.classList.remove("hidden");
  };

  window.closeCoinBalanceModal = function () {
    const modal = document.getElementById("modal-coin-balance");
    if (modal) modal.classList.add("hidden");
  };

  window.toggleOtherPackages = function () {
    const container = document.getElementById("container-other-packages");
    const arrow = document.getElementById("other-packages-arrow");
    const label = document.getElementById("other-packages-label");
    if (!container) return;

    const isHidden = container.classList.contains("hidden");
    if (isHidden) {
      container.classList.remove("hidden");
      if (arrow) arrow.textContent = "▲";
      if (label) label.innerHTML = "<span>📦</span> Boshqa tariflarni yashirish";
    } else {
      container.classList.add("hidden");
      if (arrow) arrow.textContent = "▼";
      if (label) label.innerHTML = "<span>📦</span> Boshqa tariflar (30, 50, 100 Tanga)";
    }
  };

  window.selectCoinPackage = function (coins, price, name, el) {
    selectedCoinPackage = { coins, price, name };
    document.querySelectorAll(".coin-pkg-card").forEach(c => c.classList.remove("selected"));
    if (el) el.classList.add("selected");

    const selectEl = document.getElementById("receipt-package-select");
    if (selectEl) selectEl.value = String(coins);
  };

  window.onReceiptDropdownChange = function (selectEl) {
    const opt = selectEl.options[selectEl.selectedIndex];
    const coins = parseInt(opt.value, 10);
    const price = parseInt(opt.getAttribute("data-price"), 10);
    const name = opt.getAttribute("data-name");
    selectedCoinPackage = { coins, price, name };

    document.querySelectorAll(".coin-pkg-card").forEach(c => c.classList.remove("selected"));
    const card = document.getElementById("pkg-" + coins);
    if (card) {
      card.classList.add("selected");
      if (coins > 10) {
        const container = document.getElementById("container-other-packages");
        if (container && container.classList.contains("hidden")) {
          toggleOtherPackages();
        }
      }
    }
  };

  window.copyCardNumber = function () {
    const cardNum = "4097830011461668";
    const copyBtn = document.getElementById("btn-copy-card");
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(cardNum).then(() => {
        if (copyBtn) {
          copyBtn.textContent = "✅ Nusxalandi";
          setTimeout(() => copyBtn.textContent = "📋 Nusxa", 3000);
        }
      }).catch(() => {
        prompt("Karta raqami:", cardNum);
      });
    } else {
      prompt("Karta raqami:", cardNum);
    }
  };

  // Receipt File Attachment & Submission (Image 2 - Item 3)
  let attachedReceiptFile = null;

  window.openReceiptChoiceModal = function () {
    const modal = document.getElementById("modal-receipt-choice");
    if (modal) modal.classList.remove("hidden");
  };

  window.closeReceiptChoiceModal = function () {
    const modal = document.getElementById("modal-receipt-choice");
    if (modal) modal.classList.add("hidden");
  };

  window.triggerReceiptInput = function (type) {
    closeReceiptChoiceModal();
    if (type === "gallery") {
      document.getElementById("input-receipt-gallery")?.click();
    } else if (type === "document") {
      document.getElementById("input-receipt-document")?.click();
    }
  };

  window.handleReceiptSelected = function (e) {
    const file = e.target.files[0];
    if (!file) return;
    attachedReceiptFile = file;

    document.getElementById("receipt-upload-box")?.classList.add("hidden");
    const badge = document.getElementById("receipt-file-badge");
    if (badge) badge.classList.remove("hidden");

    const nameEl = document.getElementById("receipt-file-name");
    const sizeEl = document.getElementById("receipt-file-size");
    if (nameEl) nameEl.textContent = file.name;
    if (sizeEl) {
      const sizeKb = (file.size / 1024).toFixed(0);
      sizeEl.textContent = sizeKb > 1024 ? (sizeKb / 1024).toFixed(1) + " MB" : sizeKb + " KB";
    }

    // Light up submit button
    const btn = document.getElementById("btn-submit-receipt-final");
    if (btn) {
      btn.disabled = false;
      btn.style.opacity = "1";
      btn.style.cursor = "pointer";
      btn.style.boxShadow = "0 4px 15px rgba(245, 158, 11, 0.4)";
    }
  };

  window.removeReceiptFile = function () {
    attachedReceiptFile = null;
    const galInput = document.getElementById("input-receipt-gallery");
    const docInput = document.getElementById("input-receipt-document");
    if (galInput) galInput.value = "";
    if (docInput) docInput.value = "";

    document.getElementById("receipt-file-badge")?.classList.add("hidden");
    document.getElementById("receipt-upload-box")?.classList.remove("hidden");

    const btn = document.getElementById("btn-submit-receipt-final");
    if (btn) {
      btn.disabled = true;
      btn.style.opacity = "0.45";
      btn.style.cursor = "not-allowed";
      btn.style.boxShadow = "none";
    }
  };

  window.submitReceiptToAdmin = async function () {
    if (!attachedReceiptFile) {
      alert("Iltimos, avval to'lov cheki faylini yuklang!");
      return;
    }

    const btn = document.getElementById("btn-submit-receipt-final");
    if (btn) {
      btn.disabled = true;
      btn.textContent = "⏳ Chek yuborilmoqda...";
    }

    try {
      const activeToken = authToken || sessionStorage.getItem("vivern_token");
      const formData = new FormData();
      formData.append("file", attachedReceiptFile);
      formData.append("package_name", selectedCoinPackage.name);
      formData.append("coins", selectedCoinPackage.coins);
      formData.append("amount_som", selectedCoinPackage.price);

      const data = await fetchSafeJson("/api/auth/coins/submit-receipt", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${activeToken}`
        },
        body: formData
      });

      alert("✅ To'lov chekingiz muvaffaqiyatli adminga yetkazildi!\n\nAdministrator tekshirib, hisobingizga " + selectedCoinPackage.coins + " ta tangani tez orada qo'shib beradi.");
      removeReceiptFile();
      closeCoinBalanceModal();
    } catch (err) {
      alert("Xatolik: " + err.message);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = "🚀 Yuborish";
      }
    }
  };

  // Modal: Completed Orders List (Minimal: Title & Date Only - Item 1)
  window.openCompletedOrdersModal = async function () {
    const modal = document.getElementById("modal-completed-orders-list");
    const content = document.getElementById("completed-orders-modal-content");
    if (modal) modal.classList.remove("hidden");
    if (!content) return;

    content.innerHTML = '<div style="text-align: center; padding: 25px; color: var(--text-muted);"><div class="spinner"></div><div style="margin-top: 8px; font-size: 0.82rem;">Buyurtmalar yuklanmoqda...</div></div>';

    try {
      const activeToken = authToken || sessionStorage.getItem("vivern_token");
      const orders = await fetchSafeJson("/api/orders/my?include_deleted=true", {
        headers: { "Authorization": `Bearer ${activeToken}` }
      });

      const completed = orders.filter(o => o.status === "completed");
      const accTotalEl = document.getElementById("acc-total-orders");
      if (accTotalEl) accTotalEl.textContent = `${completed.length} ta`;

      if (completed.length === 0) {
        content.innerHTML = `
          <div style="text-align: center; padding: 30px 15px; color: var(--text-muted);">
            <div style="font-size: 2.5rem; margin-bottom: 8px;">📋</div>
            <div style="font-weight: 600; color: var(--text-main);">Hozircha tayyorlangan buyurtmalar yo'q</div>
            <div style="font-size: 0.8rem; margin-top: 4px;">Birinchi audio yoki video tabrikingizni yarating!</div>
          </div>
        `;
        return;
      }

      content.innerHTML = `
        <div style="display: flex; flex-direction: column; gap: 8px;">
          ${completed.map((o) => {
            const typeIcon = o.is_video_mode ? "🎬" : "🎵";
            const defaultPrefix = o.is_video_mode ? "Video" : "Audio";
            const title = o.audio_title && o.audio_title.trim()
              ? escapeHtml(o.audio_title)
              : `${defaultPrefix} #${o.id.substring(0, 8)}`;
            const dateStr = o.completed_at ? new Date(o.completed_at).toLocaleString("uz-UZ", {
              year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit"
            }) : (o.created_at ? new Date(o.created_at).toLocaleString("uz-UZ", {
              year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit"
            }) : "Noma'lum");

            return `
              <div style="background: rgba(128, 128, 128, 0.08); border: 1px solid var(--border-color); border-radius: 12px; padding: 12px 14px; display: flex; justify-content: space-between; align-items: center;">
                <div style="min-width: 0; flex: 1;">
                  <div style="font-weight: 700; font-size: 0.92rem; color: var(--text-main); text-overflow: ellipsis; overflow: hidden; white-space: nowrap;">
                    ${typeIcon} ${title}
                  </div>
                  <div style="font-size: 0.75rem; color: var(--text-muted); margin-top: 3px;">
                    📅 ${dateStr}
                  </div>
                </div>
                <div style="flex-shrink: 0; margin-left: 10px;">
                  <span style="font-size: 0.72rem; padding: 3px 8px; border-radius: 6px; background: rgba(16, 185, 129, 0.15); color: var(--accent-emerald); font-weight: 600;">✓ Tayyor</span>
                </div>
              </div>
            `;
          }).join("")}
        </div>
      `;
    } catch (e) {
      content.innerHTML = `<div style="color: var(--danger-color); padding: 15px; text-align: center; font-size: 0.85rem;">Buyurtmalarni yuklashda xatolik yuz berdi.</div>`;
    }
  };

  window.closeCompletedOrdersModal = function () {
    const modal = document.getElementById("modal-completed-orders-list");
    if (modal) modal.classList.add("hidden");
  };

  window.switchTab = function (tabId) {
    document.querySelectorAll(".tab-content").forEach((el) => el.classList.add("hidden"));
    document.querySelectorAll(".tab-btn").forEach((el) => el.classList.remove("active"));

    const target = document.getElementById("page-" + tabId);
    const btn = document.getElementById("tab-" + tabId);

    if (target) target.classList.remove("hidden");
    if (btn) btn.classList.add("active");

    if (tabId === "orders") {
      loadOrders();
    }
  };

  // Shared staged upload session & robust sequential Android/iOS stream uploader
  const getActiveToken = () => authToken || sessionStorage.getItem("vivern_token");
  let activeDraft = null; // { draftId, chunkSize, promise, jobs: {} }
  const slotGen = { original_recording: 0, special_music: 0, host_video: 0 };

  async function ensureDraftSession(forceNew = false) {
    if (!forceNew && activeDraft && activeDraft.draftId) {
      return activeDraft;
    }
    if (!forceNew && activeDraft && activeDraft.promise) {
      return activeDraft.promise;
    }
    const state = { draftId: null, chunkSize: 1572864, promise: null, jobs: {} };
    activeDraft = state;
    state.promise = (async () => {
      if (!getActiveToken()) {
        await initAuth();
      }
      const attemptInit = async (reauthTried) => {
        const ctrl = new AbortController();
        const tid = setTimeout(() => ctrl.abort(), 30000);
        let res;
        try {
          res = await fetch("/api/orders/uploads/init", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Authorization": `Bearer ${getActiveToken()}`
            },
            body: JSON.stringify({ is_video_mode: Boolean(isVideoModeActive) }),
            signal: ctrl.signal
          });
        } catch (e) {
          clearTimeout(tid);
          if (e && e.name === "AbortError") {
            throw new Error("Server javob berish vaqti tugadi. Qayta urinib ko'ring.");
          }
          throw new Error("Server bilan aloqa uzildi. Internetni tekshirib qayta urinib ko'ring.");
        }
        clearTimeout(tid);
        if (res.status === 401 && !reauthTried) {
          await initAuth();
          return attemptInit(true);
        }
        const txt = await res.text();
        let payload = null;
        try { payload = JSON.parse(txt); } catch (e) { payload = { detail: txt || res.statusText }; }
        if (!res.ok) {
          throw new Error(payload?.detail || "Yuklash sessiyasini boshlab bo'lmadi");
        }
        state.draftId = payload.draft_id;
        state.chunkSize = payload.chunk_size || 1572864;
        return state;
      };
      try {
        return await attemptInit(false);
      } catch (err) {
        if (activeDraft === state) activeDraft = null;
        throw err;
      }
    })();
    return state.promise;
  }

  function readFileViaFileReader(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (reader.result && reader.result.byteLength > 0) {
          resolve(reader.result);
        } else {
          reject(new Error("Bo'sh fayl (0 bayt)"));
        }
      };
      reader.onerror = () => reject(reader.error || new Error("FileReader xatosi"));
      reader.readAsArrayBuffer(file);
    });
  }

  async function uploadSingleChunk(draftId, fieldName, fileIndex, chunkIndex, totalChunks, isFinal, filename, chunkBlob, friendlyLabel) {
    const maxAttempts = 4;
    let reauthed = false;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const fd = new FormData();
      fd.append("field_name", fieldName);
      fd.append("file_index", String(fileIndex));
      fd.append("chunk_index", String(chunkIndex));
      fd.append("total_chunks", String(totalChunks));
      fd.append("is_final", isFinal ? "true" : "false");
      fd.append("filename", filename || "upload.bin");
      fd.append("chunk", chunkBlob, filename || "chunk.bin");

      const ctrl = new AbortController();
      const tid = setTimeout(() => ctrl.abort(), 45000);
      try {
        const res = await fetch(`/api/orders/uploads/${draftId}/chunk`, {
          method: "POST",
          headers: { "Authorization": `Bearer ${getActiveToken()}` },
          body: fd,
          signal: ctrl.signal
        });
        clearTimeout(tid);

        if (res.status === 401 && !reauthed) {
          reauthed = true;
          await initAuth();
          continue;
        }
        if (res.status === 404) {
          const expErr = new Error("Yuklash sessiyasi muddati tugadi.");
          expErr.draftExpired = true;
          throw expErr;
        }

        const txt = await res.text();
        let data = null;
        try { data = JSON.parse(txt); } catch (e) { data = { detail: txt || res.statusText }; }

        if (res.ok) return data;

        if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
          throw new Error(data?.detail || `Yuklashda xatolik (${res.status})`);
        }
      } catch (err) {
        clearTimeout(tid);
        if (err && err.draftExpired) throw err;
        if (err && err.message && !["Failed to fetch", "Load failed"].includes(err.message) && err.name !== "AbortError") {
          if (!/network|fetch|abort|timeout/i.test(err.message)) {
            throw err;
          }
        }
      }

      if (attempt < maxAttempts - 1) {
        await new Promise((r) => setTimeout(r, 700 * Math.pow(2, attempt)));
      }
    }
    throw new Error(`Internet aloqasi uzildi yoki beqaror (${friendlyLabel}). Iltimos, aloqani tekshirib qayta urinib ko'ring.`);
  }

  async function uploadFileRobustToDraft(draftId, chunkSize, fieldName, fileIndex, file, friendlyLabel, isStaleFn, onChunkDone) {
    const fileName = file.name || `${fieldName}.bin`;
    const fileSize = Math.max(0, file.size || 0);
    const estChunks = Math.max(1, Math.ceil(Math.max(1, fileSize) / chunkSize));

    const sendBufferInChunks = async (ab) => {
      const total = Math.max(1, Math.ceil(ab.byteLength / chunkSize));
      let uploaded = 0;
      for (let i = 0; i < total; i++) {
        if (isStaleFn && isStaleFn()) return;
        const start = i * chunkSize;
        const end = Math.min(ab.byteLength, start + chunkSize);
        const partBlob = new Blob([ab.slice(start, end)], { type: "application/octet-stream" });
        await uploadSingleChunk(draftId, fieldName, fileIndex, i, total, i === total - 1, fileName, partBlob, friendlyLabel);
        uploaded += (end - start);
        if (onChunkDone) onChunkDone(end - start, uploaded, ab.byteLength, i + 1, total);
      }
    };

    // Strategy 1: Sequential ReadableStream (bypasses Android random-access slice/content URI bugs)
    let streamBytesSent = 0;
    let streamChunkIdx = 0;
    if (typeof file.stream === "function") {
      try {
        const reader = file.stream().getReader();
        const pendingParts = [];
        let pendingLen = 0;

        const takeBytes = (n) => {
          const out = new Uint8Array(n);
          let offset = 0;
          while (offset < n && pendingParts.length > 0) {
            const head = pendingParts[0];
            const need = n - offset;
            if (head.byteLength <= need) {
              out.set(head, offset);
              offset += head.byteLength;
              pendingParts.shift();
            } else {
              out.set(head.subarray(0, need), offset);
              pendingParts[0] = head.subarray(need);
              offset += need;
            }
          }
          pendingLen -= n;
          return out;
        };

        while (true) {
          if (isStaleFn && isStaleFn()) {
            try { await reader.cancel(); } catch (e) {}
            return;
          }
          const { value, done } = await reader.read();
          if (value && value.byteLength > 0) {
            pendingParts.push(value);
            pendingLen += value.byteLength;
            while (pendingLen > chunkSize) {
              if (isStaleFn && isStaleFn()) {
                try { await reader.cancel(); } catch (e) {}
                return;
              }
              const chunkBytes = takeBytes(chunkSize);
              const dynTotal = Math.min(250, Math.max(estChunks, streamChunkIdx + 2));
              const blob = new Blob([chunkBytes], { type: "application/octet-stream" });
              await uploadSingleChunk(draftId, fieldName, fileIndex, streamChunkIdx, dynTotal, false, fileName, blob, friendlyLabel);
              streamBytesSent += chunkBytes.byteLength;
              streamChunkIdx++;
              if (onChunkDone) onChunkDone(chunkBytes.byteLength, streamBytesSent, Math.max(fileSize, streamBytesSent + pendingLen), streamChunkIdx, dynTotal);
            }
          }
          if (done) {
            if (pendingLen > 0) {
              const lastBytes = takeBytes(pendingLen);
              const finalTotal = streamChunkIdx + 1;
              const blob = new Blob([lastBytes], { type: "application/octet-stream" });
              await uploadSingleChunk(draftId, fieldName, fileIndex, streamChunkIdx, finalTotal, true, fileName, blob, friendlyLabel);
              streamBytesSent += lastBytes.byteLength;
              if (onChunkDone) onChunkDone(lastBytes.byteLength, streamBytesSent, streamBytesSent, finalTotal, finalTotal);
              return;
            }
            if (streamChunkIdx === 0) {
              throw new Error("Empty stream (0 bytes)");
            }
            return;
          }
        }
      } catch (streamErr) {
        if (streamBytesSent > 0 || (streamErr && (streamErr.draftExpired || /Internet aloqasi|Yuklashda xatolik/i.test(streamErr.message)))) {
          throw streamErr;
        }
      }
    }

    // Strategy 2: Random-access slice loop
    if (fileSize > 0 && typeof file.slice === "function") {
      let sliceBytesSent = 0;
      try {
        const total = Math.max(1, Math.ceil(fileSize / chunkSize));
        for (let i = 0; i < total; i++) {
          if (isStaleFn && isStaleFn()) return;
          const start = i * chunkSize;
          const end = Math.min(fileSize, start + chunkSize);
          const ab = await file.slice(start, end).arrayBuffer();
          if (!ab || ab.byteLength === 0) {
            throw new Error("0-byte slice returned");
          }
          const partBlob = new Blob([ab], { type: "application/octet-stream" });
          await uploadSingleChunk(draftId, fieldName, fileIndex, i, total, i === total - 1, fileName, partBlob, friendlyLabel);
          sliceBytesSent += ab.byteLength;
          if (onChunkDone) onChunkDone(ab.byteLength, sliceBytesSent, fileSize, i + 1, total);
        }
        return;
      } catch (sliceErr) {
        if (sliceBytesSent > 0 || (sliceErr && (sliceErr.draftExpired || /Internet aloqasi|Yuklashda xatolik/i.test(sliceErr.message)))) {
          throw sliceErr;
        }
      }
    }

    // Strategy 3: Full FileReader fallback (<= 45 MB) for Android MediaStore URIs that forbid slice/stream
    if (fileSize <= 45 * 1024 * 1024) {
      try {
        const ab = await readFileViaFileReader(file);
        await sendBufferInChunks(ab);
        return;
      } catch (frErr) {
        if (frErr && (frErr.draftExpired || /Internet aloqasi|Yuklashda xatolik/i.test(frErr.message))) {
          throw frErr;
        }
      }
    }

    throw new Error(`Tanlangan "${friendlyLabel}" (${fileName}) qurilmadan o'qib bo'lmadi. Iltimos, shu faylni qaytadan tanlang.`);
  }

  function startBackgroundPrestage(fieldName, file, badgeId, friendlyLabel) {
    const gen = ++slotGen[fieldName];
    const badgeEl = badgeId ? document.getElementById(badgeId) : null;
    if (badgeEl) {
      badgeEl.style.color = "var(--accent-gold)";
      badgeEl.textContent = "⏳ Tayyorlanmoqda...";
    }

    const job = {
      gen,
      file,
      done: false,
      failed: null,
      bytesUploaded: 0,
      totalBytes: file.size || 1,
      onProgressHook: null,
      promise: null,
    };

    const runJob = async () => {
      try {
        const draft = await ensureDraftSession(false);
        if (slotGen[fieldName] !== gen) return;
        draft.jobs[fieldName] = job;
        await uploadFileRobustToDraft(
          draft.draftId,
          draft.chunkSize,
          fieldName,
          0,
          file,
          friendlyLabel,
          () => slotGen[fieldName] !== gen,
          (delta, doneBytes, totalBytes) => {
            job.bytesUploaded = doneBytes;
            job.totalBytes = Math.max(job.totalBytes, totalBytes || 1);
            const pct = Math.min(99, Math.round((doneBytes / job.totalBytes) * 100));
            if (badgeEl && slotGen[fieldName] === gen) {
              badgeEl.style.color = "var(--accent-gold)";
              badgeEl.textContent = `⏳ ${pct}%`;
            }
            if (typeof job.onProgressHook === "function") {
              job.onProgressHook(delta, doneBytes, job.totalBytes);
            }
          }
        );
        if (slotGen[fieldName] === gen) {
          job.done = true;
          job.failed = null;
          if (badgeEl) {
            badgeEl.style.color = "var(--accent-emerald)";
            badgeEl.textContent = "✓ Yuklandi";
          }
        }
      } catch (err) {
        if (err && err.draftExpired) {
          activeDraft = null;
        }
        if (slotGen[fieldName] === gen) {
          job.failed = err?.message || "Yuklab bo'lmadi";
          if (badgeEl) {
            badgeEl.style.color = "var(--accent-gold)";
            badgeEl.textContent = "✓ Tanlandi";
          }
        }
        throw err;
      }
    };

    job.promise = runJob();
    // Prevent unhandled rejection noise during quiet background pre-staging; submitAudioOrder inspects job.promise
    job.promise.catch(() => {});
    if (activeDraft) {
      activeDraft.jobs[fieldName] = job;
    }
    return job;
  }

  // Setup file listeners
  let activeOrigPreviewUrl = null;
  function setupUploadInputs() {
    const origInput = document.getElementById("input-original");
    const specInput = document.getElementById("input-special");
    const maxAudioBytes = 50 * 1024 * 1024;

    if (origInput) {
      origInput.addEventListener("change", (e) => {
        const file = e.target.files?.[0];
        if (file) {
          if (file.size > maxAudioBytes) {
            alert("Telefon suhbati audiosi hajmi 50MB dan oshmasligi kerak!");
            e.target.value = "";
            return;
          }
          originalFile = file;
          document.getElementById("filename-original").textContent = `${file.name} (${(file.size / (1024*1024)).toFixed(1)} MB)`;
          document.getElementById("file-info-original").classList.remove("hidden");

          // Setup in-app audio preview player
          const audioEl = document.getElementById("audio-preview-original");
          const playerCont = document.getElementById("player-container");
          if (audioEl && playerCont) {
            if (activeOrigPreviewUrl) {
              try { URL.revokeObjectURL(activeOrigPreviewUrl); } catch (err) {}
            }
            activeOrigPreviewUrl = URL.createObjectURL(file);
            audioEl.src = activeOrigPreviewUrl;
            playerCont.classList.remove("hidden");
            const timingInputs = document.getElementById("timing-inputs");
            if (timingInputs) timingInputs.classList.remove("hidden");
            const chevron = document.getElementById("timing-chevron");
            if (chevron) chevron.textContent = "(Ixtiyoriy) ▲";

            audioEl.ontimeupdate = () => {
              const m = Math.floor(audioEl.currentTime / 60);
              const s = Math.floor(audioEl.currentTime % 60);
              const disp = document.getElementById("player-time-display");
              if (disp) disp.textContent = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
            };
          }
          e.target.value = "";
          startBackgroundPrestage("original_recording", file, "status-badge-original", "Suhbat audiosi");
        }
      });
    }

    if (specInput) {
      specInput.addEventListener("change", (e) => {
        const file = e.target.files?.[0];
        if (file) {
          if (file.size > maxAudioBytes) {
            alert("Maxsus musiqa fayli hajmi 50MB dan oshmasligi kerak!");
            e.target.value = "";
            return;
          }
          specialFile = file;
          document.getElementById("filename-special").textContent = `${file.name} (${(file.size / (1024*1024)).toFixed(1)} MB)`;
          document.getElementById("file-info-special").classList.remove("hidden");
          e.target.value = "";
          startBackgroundPrestage("special_music", file, "status-badge-special", "Maxsus musiqa");
        }
      });
    }
  }

  window.markCurrentTimeToWishesStart = function () {
    const audioEl = document.getElementById("audio-preview-original");
    if (!audioEl || isNaN(audioEl.currentTime)) return;
    const m = Math.floor(audioEl.currentTime / 60);
    const s = Math.floor(audioEl.currentTime % 60);
    const val = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    const input = document.getElementById("input-wishes-start");
    if (input) {
      input.value = val;
      input.style.borderColor = "var(--accent-gold)";
    }
  };

  window.markCurrentTimeToWishesEnd = function () {
    const audioEl = document.getElementById("audio-preview-original");
    if (!audioEl || isNaN(audioEl.currentTime)) return;
    const m = Math.floor(audioEl.currentTime / 60);
    const s = Math.floor(audioEl.currentTime % 60);
    const val = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    const input = document.getElementById("input-wishes-end");
    if (input) {
      input.value = val;
      input.style.borderColor = "var(--accent-purple)";
    }
  };

  // Extra settings & tabs controls
  let currentBgPreviewAudio = null;
  let currentPlayingCategory = null;
  let libraryOptionsLoaded = false;

  window.toggleExtraSettings = function () {
    const el = document.getElementById("extra-settings-content");
    const chevron = document.getElementById("extra-settings-chevron");
    if (!el) return;
    if (el.classList.contains("hidden")) {
      el.classList.remove("hidden");
      if (chevron) chevron.textContent = "(Ixtiyoriy) ▲";
      if (!libraryOptionsLoaded) {
        loadLibraryMusicOptions();
      }
    } else {
      el.classList.add("hidden");
      if (chevron) chevron.textContent = "(Ixtiyoriy) ▼";
      if (currentBgPreviewAudio) {
        currentBgPreviewAudio.pause();
        currentPlayingCategory = null;
        document.querySelectorAll("[id^='btn-preview-']").forEach(b => b.textContent = "▶️");
      }
    }
  };
  window.toggleTimingSettings = window.toggleExtraSettings;

  window.switchExtraTab = function (tabName) {
    const btnTiming = document.getElementById("tab-btn-timing");
    const btnBg = document.getElementById("tab-btn-bgmusic");
    const subTiming = document.getElementById("subtab-timing");
    const subBg = document.getElementById("subtab-bgmusic");

    if (tabName === "timing") {
      if (btnTiming) {
        btnTiming.style.background = "var(--accent-purple)";
        btnTiming.style.color = "#fff";
      }
      if (btnBg) {
        btnBg.style.background = "transparent";
        btnBg.style.color = "var(--text-muted)";
      }
      if (subTiming) subTiming.classList.remove("hidden");
      if (subBg) subBg.classList.add("hidden");
      if (currentBgPreviewAudio) {
        currentBgPreviewAudio.pause();
        currentPlayingCategory = null;
        document.querySelectorAll("[id^='btn-preview-']").forEach(b => b.textContent = "▶️");
      }
    } else {
      if (btnBg) {
        btnBg.style.background = "var(--accent-purple)";
        btnBg.style.color = "#fff";
      }
      if (btnTiming) {
        btnTiming.style.background = "transparent";
        btnTiming.style.color = "var(--text-muted)";
      }
      if (subBg) subBg.classList.remove("hidden");
      if (subTiming) subTiming.classList.add("hidden");
      const origAudio = document.getElementById("audio-preview-original");
      if (origAudio) origAudio.pause();
      if (!libraryOptionsLoaded) {
        loadLibraryMusicOptions();
      }
    }
  };

  async function loadLibraryMusicOptions() {
    try {
      const res = await fetch("/api/orders/library-options");
      if (!res.ok) return;
      const data = await res.json();
      libraryOptionsLoaded = true;

      populateBgSelect("select-starter-music", data.starter || []);
      populateBgSelect("select-wishes-music", data.wishes || []);
      populateBgSelect("select-ending-music", data.call_ending || []);
    } catch (e) {
      console.warn("Could not load library options:", e);
    }
  }

  function populateBgSelect(selectId, tracks) {
    const select = document.getElementById(selectId);
    if (!select) return;
    select.innerHTML = "";
    if (!tracks || tracks.length === 0) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "Standart musiqa";
      select.appendChild(opt);
      return;
    }
    tracks.forEach(t => {
      const opt = document.createElement("option");
      opt.value = t.id;
      const durMin = Math.floor((t.duration_seconds || 0) / 60);
      const durSec = Math.floor((t.duration_seconds || 0) % 60);
      const durStr = `${durMin}:${durSec < 10 ? "0" : ""}${durSec}`;
      opt.textContent = `${t.title} (${durStr})${t.is_active ? " ⭐ (Asosiy)" : ""}`;
      if (t.is_active) opt.selected = true;
      opt.dataset.previewUrl = t.preview_url;
      select.appendChild(opt);
    });
  }

  window.togglePlayBgPreview = function (category) {
    const selectId = category === "starter" ? "select-starter-music" : (category === "wishes" ? "select-wishes-music" : "select-ending-music");
    const btnId = `btn-preview-${category}`;
    const select = document.getElementById(selectId);
    const btn = document.getElementById(btnId);
    if (!select || !btn) return;

    const selectedOpt = select.options[select.selectedIndex];
    const previewUrl = selectedOpt?.dataset?.previewUrl;
    if (!previewUrl) return;

    if (currentBgPreviewAudio && currentPlayingCategory === category && !currentBgPreviewAudio.paused) {
      currentBgPreviewAudio.pause();
      btn.textContent = "▶️";
      currentPlayingCategory = null;
      return;
    }

    if (currentBgPreviewAudio) {
      currentBgPreviewAudio.pause();
      document.querySelectorAll("[id^='btn-preview-']").forEach(b => b.textContent = "▶️");
    }

    const origAudio = document.getElementById("audio-preview-original");
    if (origAudio) origAudio.pause();

    currentBgPreviewAudio = new Audio(previewUrl);
    currentPlayingCategory = category;
    btn.textContent = "⏸️";

    currentBgPreviewAudio.play().catch(e => {
      console.warn("Audio play error:", e);
      btn.textContent = "▶️";
      currentPlayingCategory = null;
    });

    currentBgPreviewAudio.onended = function () {
      btn.textContent = "▶️";
      currentPlayingCategory = null;
    };

    currentBgPreviewAudio.onpause = function () {
      btn.textContent = "▶️";
    };
  };

  window.onBgMusicSelectChange = function (category) {
    if (currentPlayingCategory === category && currentBgPreviewAudio) {
      currentBgPreviewAudio.pause();
      currentPlayingCategory = null;
      const btn = document.getElementById(`btn-preview-${category}`);
      if (btn) btn.textContent = "▶️";
    }
  };

  /* -------------------------------------------------------------
     Video Mode UI & Handlers
     ------------------------------------------------------------- */
  window.toggleVideoMode = function () {
    isVideoModeActive = !isVideoModeActive;
    const toggleBtn = document.getElementById("btn-toggle-video-mode");
    const videoSection = document.getElementById("card-video-mode-section");
    const submitBtn = document.getElementById("btn-submit-order");
    const orderPriceEl = document.getElementById("order-price-label");

    if (toggleBtn) {
      toggleBtn.classList.toggle("active", isVideoModeActive);
    }
    if (videoSection) {
      if (isVideoModeActive) {
        videoSection.classList.remove("hidden");
      } else {
        videoSection.classList.add("hidden");
      }
    }
    if (submitBtn) {
      submitBtn.innerHTML = isVideoModeActive ? "🎬 Video Tabrik Yaratish" : "🚀 Professional Audio Tayyorlash";
    }

    if (orderPriceEl && currentUser) {
      const totalAllowed = 3 + (currentUser.extra_trials || 0);
      const remaining = Math.max(0, totalAllowed - (currentUser.trial_count || 0));
      const isPaused = Boolean(currentUser.save_trials);
      if (!isPaused && remaining > 0) {
        orderPriceEl.innerHTML = '<span style="color:var(--accent-emerald); font-weight:700;">Bepul</span>';
      } else {
        const cost = isVideoModeActive ? 20 : 10;
        orderPriceEl.innerHTML = `<span style="color:var(--accent-gold); font-weight:700;">${cost} Tanga</span>`;
      }
    }
    updateHistoryLimitIndicators();
  };

  let activePhotoThumbUrls = [];
  let nextPhotoUid = 1;
  let photoBatchGen = 0;
  let activePhotoPrestagePromise = null;
  let activePhotoProgressHook = null;

  async function readFileToMemoryBuffer(file) {
    if (typeof file.arrayBuffer === "function") {
      try {
        const ab = await file.arrayBuffer();
        if (ab && ab.byteLength > 0) return ab;
      } catch (e) {}
    }
    return await readFileViaFileReader(file);
  }

  async function decodeImageFromBlob(memBlob) {
    if (typeof createImageBitmap === "function") {
      try {
        const bmp = await createImageBitmap(memBlob);
        if (bmp && bmp.width > 0 && bmp.height > 0) {
          return {
            width: bmp.width,
            height: bmp.height,
            drawable: bmp,
            close: () => { try { bmp.close(); } catch (e) {} }
          };
        }
        try { bmp.close(); } catch (e) {}
      } catch (e) {}
    }
    return await new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(memBlob);
      img.onload = () => {
        resolve({
          width: img.naturalWidth || img.width,
          height: img.naturalHeight || img.height,
          drawable: img,
          close: () => { try { URL.revokeObjectURL(url); } catch (e) {} }
        });
      };
      img.onerror = () => {
        try { URL.revokeObjectURL(url); } catch (e) {}
        reject(new Error("Rasm dekod qilinmadi"));
      };
      img.src = url;
    });
  }

  function makeTinyThumbDataUrl(drawable, srcW, srcH) {
    const thumbSize = 120;
    const scale = Math.max(thumbSize / srcW, thumbSize / srcH);
    const drawW = Math.round(srcW * scale);
    const drawH = Math.round(srcH * scale);
    const dx = Math.round((thumbSize - drawW) / 2);
    const dy = Math.round((thumbSize - drawH) / 2);

    const canvas = document.createElement("canvas");
    canvas.width = thumbSize;
    canvas.height = thumbSize;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(drawable, dx, dy, drawW, drawH);
    return canvas.toDataURL("image/jpeg", 0.74);
  }

  async function preparePhotoEntry(rawFile) {
    const buf = await readFileToMemoryBuffer(rawFile);
    if (!buf || buf.byteLength <= 0) {
      throw new Error("Bo'sh fayl");
    }
    const mime = rawFile.type || "image/jpeg";
    const memBlob = new Blob([buf], { type: mime });
    const decoded = await decodeImageFromBlob(memBlob);

    try {
      const srcW = decoded.width;
      const srcH = decoded.height;
      const thumbUrl = makeTinyThumbDataUrl(decoded.drawable, srcW, srcH);

      const maxDim = 1440;
      const origName = rawFile.name || "photo.jpg";
      const isStandardImg = /^image\/(jpeg|jpg|png|webp)$/i.test(mime) || /\.(jpe?g|png|webp)$/i.test(origName);
      let finalFile = null;

      if (srcW > maxDim || srcH > maxDim || buf.byteLength > 450 * 1024 || !isStandardImg) {
        let w = srcW;
        let h = srcH;
        if (w > maxDim || h > maxDim) {
          if (w > h) {
            h = Math.max(1, Math.round((h * maxDim) / w));
            w = maxDim;
          } else {
            w = Math.max(1, Math.round((w * maxDim) / h));
            h = maxDim;
          }
        }
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(decoded.drawable, 0, 0, w, h);

        const blob = await new Promise((res) => canvas.toBlob(res, "image/jpeg", 0.88));
        if (blob && blob.size > 0 && (blob.size < buf.byteLength || !isStandardImg || srcW > maxDim || srcH > maxDim)) {
          const cleanName = origName.replace(/\.[^.]+$/, "") + ".jpg";
          finalFile = new File([blob], cleanName, { type: "image/jpeg" });
        }
      }

      if (!finalFile) {
        finalFile = new File([buf], origName, { type: mime });
      }

      return {
        uid: nextPhotoUid++,
        slot: -1,
        origName,
        origSize: rawFile.size || buf.byteLength,
        file: finalFile,
        thumbUrl,
        stageState: "pending",
        stageError: null,
        stageBytes: 0,
        stagedDraftId: null,
        batchGen: photoBatchGen,
      };
    } finally {
      decoded.close();
    }
  }

  function allocatePhotoSlot() {
    const used = new Set(selectedVideoPhotos.map((p) => p.slot));
    for (let s = 0; s < 70; s++) {
      if (!used.has(s)) return s;
    }
    return Math.min(69, selectedVideoPhotos.length);
  }

  function updatePhotoTileBadge(entry) {
    const badge = document.getElementById(`thumb-stage-${entry.uid}`);
    if (!badge) return;
    badge.className = "thumb-stage-badge";
    if (entry.stageState === "done") {
      badge.classList.add("thumb-stage-badge--done");
      badge.textContent = "✓";
    } else if (entry.stageState === "uploading") {
      badge.textContent = "⏳";
    } else if (entry.stageState === "error") {
      badge.classList.add("thumb-stage-badge--err");
      badge.textContent = "!";
    } else {
      badge.textContent = "";
    }
  }

  function updatePhotosStatusLine() {
    const statusText = document.getElementById("video-photos-status-text");
    if (!statusText) return;
    const count = selectedVideoPhotos.length;
    if (count < 10) {
      statusText.innerHTML = `<span style="color:#ef4444;">⚠️ Yana kamida ${10 - count} ta rasm qo'shing (${count}/10)</span>`;
      return;
    }
    const doneCount = selectedVideoPhotos.filter((p) => p.stageState === "done").length;
    const uploadingCount = selectedVideoPhotos.filter((p) => p.stageState === "uploading").length;
    if (doneCount === count) {
      statusText.innerHTML = `<span style="color:var(--accent-emerald);">✅ ${count} ta rasm tayyor va serverga yuklandi</span>`;
    } else if (uploadingCount > 0 || doneCount > 0) {
      statusText.innerHTML = `<span style="color:var(--accent-gold);">⏳ ${count} ta rasm tayyor (${doneCount}/${count} yuklandi...)</span>`;
    } else {
      statusText.innerHTML = `<span style="color:var(--accent-emerald);">✅ ${count} ta rasm tayyor (har 4s, 3-rasmda effekt)</span>`;
    }
  }

  async function startPhotosBackgroundPrestage(opts = {}) {
    const { retryErrors = false, isUserSubmit = false } = opts;
    if (!isUserSubmit && (!isVideoModeActive || (currentUser && getActiveHistoryCounts().videoCnt >= getActiveHistoryCounts().videoMax))) {
      return;
    }

    if (activePhotoPrestagePromise) {
      await activePhotoPrestagePromise.catch(() => {});
    }

    const genAtStart = photoBatchGen;
    const runner = async () => {
      let draft;
      try {
        draft = await ensureDraftSession(false);
      } catch (err) {
        if (isUserSubmit) throw err;
        return;
      }

      const workList = selectedVideoPhotos.filter((entry) => {
        if (entry.stagedDraftId !== draft.draftId && entry.stageState === "done") {
          entry.stageState = "pending";
          entry.stageBytes = 0;
        }
        if (entry.stageState === "done") return false;
        if (entry.stageState === "error" && !retryErrors) return false;
        return entry.stageState !== "uploading";
      });

      if (workList.length === 0) return;

      let cursor = 0;
      const concurrency = Math.min(4, workList.length);
      const workers = Array.from({ length: concurrency }, async () => {
        while (true) {
          if (photoBatchGen !== genAtStart) return;
          const idx = cursor++;
          if (idx >= workList.length) break;
          const entry = workList[idx];
          if (!selectedVideoPhotos.includes(entry)) continue;

          entry.stageState = "uploading";
          entry.stageError = null;
          entry.stageBytes = 0;
          entry.stagedDraftId = draft.draftId;
          updatePhotoTileBadge(entry);
          updatePhotosStatusLine();

          try {
            const file = entry.file;
            if (file.size <= (draft.chunkSize || 1572864)) {
              await uploadSingleChunk(
                draft.draftId,
                "video_photo",
                entry.slot,
                0,
                1,
                true,
                file.name || `photo_${entry.slot}.jpg`,
                file,
                `Rasm #${entry.slot + 1}`
              );
              entry.stageBytes = file.size || 1;
              if (typeof activePhotoProgressHook === "function") {
                activePhotoProgressHook(entry.stageBytes, entry);
              }
            } else {
              await uploadFileRobustToDraft(
                draft.draftId,
                draft.chunkSize || 1572864,
                "video_photo",
                entry.slot,
                file,
                `Rasm #${entry.slot + 1}`,
                () => photoBatchGen !== genAtStart || !selectedVideoPhotos.includes(entry),
                (delta) => {
                  entry.stageBytes += delta;
                  if (typeof activePhotoProgressHook === "function") {
                    activePhotoProgressHook(delta, entry);
                  }
                }
              );
            }

            if (photoBatchGen === genAtStart && selectedVideoPhotos.includes(entry)) {
              entry.stageState = "done";
              entry.stageError = null;
              updatePhotoTileBadge(entry);
              updatePhotosStatusLine();
            }
          } catch (err) {
            if (err && err.draftExpired) {
              activeDraft = null;
              selectedVideoPhotos.forEach((p) => {
                p.stageState = "pending";
                p.stageBytes = 0;
                p.stagedDraftId = null;
              });
              if (isUserSubmit) throw err;
              return;
            }
            if (selectedVideoPhotos.includes(entry)) {
              entry.stageState = "error";
              entry.stageError = err?.message || "Yuklashda xatolik";
              updatePhotoTileBadge(entry);
              updatePhotosStatusLine();
            }
            if (isUserSubmit) throw err;
          }
        }
      });

      await Promise.all(workers);
    };

    const p = runner();
    activePhotoPrestagePromise = p;
    try {
      await p;
    } finally {
      if (activePhotoPrestagePromise === p) {
        activePhotoPrestagePromise = null;
      }
    }
  }

  window.handleVideoPhotosSelected = async function (e) {
    const rawFiles = Array.from(e.target.files || []);
    e.target.value = "";
    if (!rawFiles.length) return;

    const candidates = [];
    for (const f of rawFiles) {
      const dupInCurrent = selectedVideoPhotos.some(
        (p) => p.origName === f.name && Math.abs((p.origSize || 0) - (f.size || 0)) < 100
      );
      const dupInBatch = candidates.some(
        (c) => c.name === f.name && Math.abs((c.size || 0) - (f.size || 0)) < 100
      );
      if (!dupInCurrent && !dupInBatch && selectedVideoPhotos.length + candidates.length < 70) {
        candidates.push(f);
      }
    }
    if (!candidates.length) return;

    const prevContainer = document.getElementById("video-photos-preview-container");
    const statusText = document.getElementById("video-photos-status-text");
    if (prevContainer) prevContainer.classList.remove("hidden");
    if (statusText) {
      statusText.innerHTML = `<span style="color:var(--accent-gold);">⏳ ${candidates.length} ta rasm tezlashtirilmoqda...</span>`;
    }

    const genAtPick = photoBatchGen;
    const results = new Array(candidates.length).fill(null);
    const failedNames = [];
    let cursor = 0;
    const decodeWorkers = Math.min(4, candidates.length);

    await Promise.all(
      Array.from({ length: decodeWorkers }, async () => {
        while (true) {
          if (photoBatchGen !== genAtPick) return;
          const idx = cursor++;
          if (idx >= candidates.length) break;
          const f = candidates[idx];
          try {
            const entry = await preparePhotoEntry(f);
            results[idx] = entry;
          } catch (err) {
            failedNames.push(f.name || `Rasm ${idx + 1}`);
          }
        }
      })
    );

    if (photoBatchGen !== genAtPick) return;

    for (const entry of results) {
      if (entry && selectedVideoPhotos.length < 70) {
        entry.slot = allocatePhotoSlot();
        selectedVideoPhotos.push(entry);
      }
    }

    renderVideoPhotosGallery();
    if (failedNames.length > 0) {
      const previewList = failedNames.slice(0, 5).join(", ");
      const extraNote = failedNames.length > 5 ? ` va yana ${failedNames.length - 5} ta` : "";
      alert(`⚠️ Quyidagi ${failedNames.length} ta rasm o'qilmadi yoki formati mos kelmadi: ${previewList}${extraNote}`);
    }

    if (selectedVideoPhotos.length > 0) {
      startPhotosBackgroundPrestage({ retryErrors: false, isUserSubmit: false }).catch(() => {});
    }
  };

  window.removeSelectedPhoto = function (idx) {
    selectedVideoPhotos.splice(idx, 1);
    renderVideoPhotosGallery();
  };

  window.clearSelectedPhotos = function () {
    photoBatchGen++;
    selectedVideoPhotos = [];
    const input = document.getElementById("input-video-photos");
    if (input) input.value = "";
    renderVideoPhotosGallery();
  };

  function renderVideoPhotosGallery() {
    const countBadge = document.getElementById("photo-counter-badge");
    const prevContainer = document.getElementById("video-photos-preview-container");
    const grid = document.getElementById("video-photos-grid");

    if (!countBadge || !prevContainer || !grid) return;

    for (const oldUrl of activePhotoThumbUrls) {
      try { URL.revokeObjectURL(oldUrl); } catch (e) {}
    }
    activePhotoThumbUrls = [];

    const count = selectedVideoPhotos.length;
    countBadge.textContent = `${count} / 70 ta`;

    if (count === 0) {
      prevContainer.classList.add("hidden");
      grid.innerHTML = "";
      return;
    }

    prevContainer.classList.remove("hidden");
    updatePhotosStatusLine();

    grid.innerHTML = selectedVideoPhotos.map((entry, idx) => {
      let src = entry.thumbUrl || "";
      if (!src && entry.file) {
        src = URL.createObjectURL(entry.file);
        activePhotoThumbUrls.push(src);
      }
      const badgeCls = entry.stageState === "done"
        ? "thumb-stage-badge thumb-stage-badge--done"
        : (entry.stageState === "error" ? "thumb-stage-badge thumb-stage-badge--err" : "thumb-stage-badge");
      const badgeTxt = entry.stageState === "done"
        ? "✓"
        : (entry.stageState === "uploading" ? "⏳" : (entry.stageState === "error" ? "!" : ""));

      return `
        <div class="photo-thumb-item" title="${escapeHtml(entry.origName || 'Rasm')}">
          <img src="${src}" alt="Rasm ${idx + 1}" onerror="this.style.display='none'; if(this.nextElementSibling) this.nextElementSibling.style.display='flex';">
          <div class="photo-thumb-fallback"><span>🖼️</span><span>${idx + 1}</span></div>
          <span id="thumb-stage-${entry.uid}" class="${badgeCls}">${badgeTxt}</span>
          <div class="thumb-del" onclick="removeSelectedPhoto(${idx})" title="O'chirish">×</div>
        </div>
      `;
    }).join("");
  }

  window.handleHostVideoSelected = function (e) {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 100 * 1024 * 1024) {
      alert("Boshlovchi videosi hajmi 100MB dan oshmasligi kerak!");
      e.target.value = "";
      return;
    }

    hostVideoFile = file;
    const info = document.getElementById("file-info-host-video");
    const nameSpan = document.getElementById("filename-host-video");
    if (info && nameSpan) {
      nameSpan.textContent = `${file.name} (${(file.size / (1024*1024)).toFixed(1)} MB)`;
      info.classList.remove("hidden");
    }
    e.target.value = "";
    startBackgroundPrestage("host_video", file, "status-badge-host-video", "Reklama videosi");
  };

  // Confirmation Modal controls
  window.openConfirmModal = function () {
    if (!originalFile) {
      alert("Iltimos, telefon suhbati audiosini tanlang!");
      return;
    }
    if (!specialFile) {
      alert("Iltimos, sevimli musiqa faylini tanlang!");
      return;
    }

    if (isVideoModeActive) {
      if (selectedVideoPhotos.length < 10) {
        alert("Video tabrik yaratish uchun kamida 10 ta rasm yuklashingiz kerak! Hozir: " + selectedVideoPhotos.length + " ta tanlangan.");
        return;
      }
      if (!hostVideoFile) {
        alert("Iltimos, boshlovchining reklama videosini yuklang!");
        return;
      }
    }

    const { audioCnt, videoCnt, audioMax, videoMax } = getActiveHistoryCounts();
    if (isVideoModeActive && videoCnt >= videoMax) {
      alert(`⚠️ Buyurtmalar tarixida ko'pi bilan ${videoMax} ta video tabrik saqlash mumkin (${videoCnt}/${videoMax}).\n\nYangi video tabrik yaratish uchun avval 'Tarix' bo'limidan birortasini o'chiring!`);
      switchTab("orders");
      return;
    }
    if (!isVideoModeActive && audioCnt >= audioMax) {
      alert(`⚠️ Buyurtmalar tarixida ko'pi bilan ${audioMax} ta audio tabrik saqlash mumkin (${audioCnt}/${audioMax}).\n\nYangi audio tabrik yaratish uchun avval 'Tarix' bo'limidan birortasini o'chiring!`);
      switchTab("orders");
      return;
    }

    const totalAllowed = 3 + (currentUser?.extra_trials || 0);
    const remaining = Math.max(0, totalAllowed - (currentUser?.trial_count || 0));
    const isPaused = Boolean(currentUser?.save_trials);
    const hasFreeTrial = (!isPaused) && (remaining > 0);
    const userCoins = currentUser?.coins || 0;
    const requiredCoins = isVideoModeActive ? 20 : 10;

    if (!hasFreeTrial && userCoins < requiredCoins) {
      openCoinBalanceModal();
      alert(`⚠️ Buyurtma berish uchun hisobingizda kamida ${requiredCoins} ta tanga bo'lishi kerak.\n\nSizning balansingiz: ${userCoins} ta tanga. Iltimos, hisobingizni to'ldiring!`);
      return;
    }

    const modalDesc = document.querySelector("#modal-confirm div[style*='color: var(--text-muted)']");
    if (modalDesc) {
      const modeText = isVideoModeActive ? "audio va video tabrik montaji (rasmlar va reklama videosi)" : "audio montaj";
      if (hasFreeTrial) {
        modalDesc.innerHTML = `Tanlangan fayllar asosida professional ${modeText} boshlansinmi?<br><b style="color:var(--accent-emerald);">Narxi: Bepul (Sinov hisobidan)</b>`;
      } else {
        modalDesc.innerHTML = `Tanlangan fayllar asosida professional ${modeText} boshlansinmi?<br><b style="color:var(--accent-gold);">Narxi: ${requiredCoins} Tanga (Balansingizdan sarflanadi)</b>`;
      }
    }

    const modal = document.getElementById("modal-confirm");
    if (modal) modal.classList.remove("hidden");
  };

  window.closeConfirmModal = function () {
    const modal = document.getElementById("modal-confirm");
    if (modal) modal.classList.add("hidden");
  };

  window.proceedSubmitAudioOrder = async function () {
    closeConfirmModal();
    await submitAudioOrder();
  };

  function parseTimeStringToSeconds(str) {
    if (!str || !str.trim()) return null;
    str = str.trim();
    if (str.includes(":")) {
      const parts = str.split(":");
      const m = parseFloat(parts[0]) || 0;
      const s = parseFloat(parts[1]) || 0;
      return m * 60 + s;
    }
    const val = parseFloat(str);
    return isNaN(val) ? null : val;
  }

  window.submitAudioOrder = async function () {
    if (!originalFile) {
      alert("Iltimos, telefon suhbati audiosini tanlang!");
      return;
    }
    if (!specialFile) {
      alert("Iltimos, sevimli musiqa faylini tanlang!");
      return;
    }

    if (isVideoModeActive) {
      if (selectedVideoPhotos.length < 10) {
        alert("Video tabrik yaratish uchun kamida 10 ta rasm yuklashingiz kerak! Hozir: " + selectedVideoPhotos.length + " ta tanlangan.");
        return;
      }
      if (!hostVideoFile) {
        alert("Iltimos, boshlovchining reklama videosini yuklang!");
        return;
      }
    }

    const btn = document.getElementById("btn-submit-order");
    const progressContainer = document.getElementById("upload-progress-container");
    const progressText = document.getElementById("upload-progress-text");
    const progressFill = document.getElementById("upload-progress-fill");

    const setProgress = (pct, msg) => {
      const clamped = Math.max(0, Math.min(100, Math.round(pct)));
      if (progressFill) progressFill.style.width = `${clamped}%`;
      if (progressText && msg) progressText.textContent = msg;
    };

    btn.disabled = true;
    btn.style.opacity = "0.5";
    progressContainer.classList.remove("hidden");
    setProgress(4, isVideoModeActive
      ? "Fayllar (audio, rasmlar, video) tayyorlanmoqda..."
      : "Fayllar tayyorlanmoqda...");

    const audioTitleInput = document.getElementById("input-audio-title")?.value?.trim();
    const wStartInput = document.getElementById("input-wishes-start")?.value;
    const wEndInput = document.getElementById("input-wishes-end")?.value;
    const wStart = parseTimeStringToSeconds(wStartInput);
    const wEnd = parseTimeStringToSeconds(wEndInput);
    const starterTrack = document.getElementById("select-starter-music")?.value;
    const wishesTrack = document.getElementById("select-wishes-music")?.value;
    const endingTrack = document.getElementById("select-ending-music")?.value;
    const hostPos = document.querySelector('input[name="host_video_pos"]:checked')?.value || "intro";

    if (currentBgPreviewAudio) {
      currentBgPreviewAudio.pause();
      currentPlayingCategory = null;
      document.querySelectorAll("[id^='btn-preview-']").forEach(b => b.textContent = "▶️");
    }

    try {
      await refreshUserInfo();
      const { audioCnt, videoCnt, audioMax, videoMax } = getActiveHistoryCounts();
      if (isVideoModeActive && videoCnt >= videoMax) {
        throw new Error(`Buyurtmalar tarixida ko'pi bilan ${videoMax} ta video tabrik saqlash mumkin (${videoCnt}/${videoMax}). Avval 'Tarix' bo'limidan birortasini o'chiring.`);
      }
      if (!isVideoModeActive && audioCnt >= audioMax) {
        throw new Error(`Buyurtmalar tarixida ko'pi bilan ${audioMax} ta audio tabrik saqlash mumkin (${audioCnt}/${audioMax}). Avval 'Tarix' bo'limidan birortasini o'chiring.`);
      }

      const draft = await ensureDraftSession(false);
      const draftId = draft.draftId;
      const chunkSize = draft.chunkSize || 1572864;

      const photosToSend = isVideoModeActive ? selectedVideoPhotos.slice(0, 70) : [];
      const totalBytes = Math.max(
        1,
        (originalFile.size || 1) +
        (specialFile.size || 1) +
        (isVideoModeActive
          ? photosToSend.reduce((acc, p) => acc + (p.file?.size || 1), 0) + (hostVideoFile?.size || 1)
          : 0)
      );

      let photosUploadedBytes = isVideoModeActive
        ? photosToSend.reduce((acc, p) => (
            (p.stageState === "done" && p.stagedDraftId === draftId) ? acc + (p.file?.size || p.stageBytes || 1) : acc
          ), 0)
        : 0;

      const computeProgressPct = () => {
        const jOrig = draft.jobs?.original_recording;
        const jSpec = draft.jobs?.special_music;
        const jHost = draft.jobs?.host_video;
        const origB = (jOrig && jOrig.file === originalFile) ? (jOrig.done ? (originalFile.size || jOrig.bytesUploaded) : jOrig.bytesUploaded) : 0;
        const specB = (jSpec && jSpec.file === specialFile) ? (jSpec.done ? (specialFile.size || jSpec.bytesUploaded) : jSpec.bytesUploaded) : 0;
        const hostB = (isVideoModeActive && jHost && jHost.file === hostVideoFile) ? (jHost.done ? (hostVideoFile.size || jHost.bytesUploaded) : jHost.bytesUploaded) : 0;
        const doneSum = origB + specB + photosUploadedBytes + hostB;
        return Math.min(94, Math.max(4, Math.round((doneSum / totalBytes) * 94)));
      };

      const ensureFieldStaged = async (fieldName, file, badgeId, friendlyLabel) => {
        let job = draft.jobs?.[fieldName];
        if (!job || job.file !== file) {
          job = startBackgroundPrestage(fieldName, file, badgeId, friendlyLabel);
        }
        job.onProgressHook = () => {
          const pct = computeProgressPct();
          setProgress(pct, `${pct}% — ${friendlyLabel} yuklanmoqda...`);
        };
        if (!job.done) {
          if (job.failed) {
            job = startBackgroundPrestage(fieldName, file, badgeId, friendlyLabel);
            job.onProgressHook = () => {
              const pct = computeProgressPct();
              setProgress(pct, `${pct}% — ${friendlyLabel} yuklanmoqda...`);
            };
          }
          await job.promise;
          if (!job.done && job.failed) {
            throw new Error(job.failed);
          }
        }
        const pct = computeProgressPct();
        setProgress(pct, `${pct}% — ${friendlyLabel} tayyor`);
      };

      // 1 & 2. Audio files (await or run eager pre-staged uploads)
      await ensureFieldStaged("original_recording", originalFile, "status-badge-original", "Suhbat audiosi");
      await ensureFieldStaged("special_music", specialFile, "status-badge-special", "Maxsus musiqa");

      // 3. Video Mode: Photos (4 concurrent pre-staged / direct uploads) + Host promo video
      if (isVideoModeActive) {
        activePhotoProgressHook = (delta) => {
          photosUploadedBytes += delta;
          const pct = computeProgressPct();
          const doneCnt = photosToSend.filter((p) => p.stageState === "done").length;
          setProgress(pct, `${pct}% — Rasmlar (${Math.min(doneCnt + 1, photosToSend.length)}/${photosToSend.length}) yuklanmoqda...`);
        };
        try {
          await startPhotosBackgroundPrestage({ retryErrors: true, isUserSubmit: true });
          const remainingPhotos = photosToSend.filter((p) => p.stageState !== "done");
          if (remainingPhotos.length > 0) {
            await startPhotosBackgroundPrestage({ retryErrors: true, isUserSubmit: true });
          }
        } finally {
          activePhotoProgressHook = null;
        }

        const stillFailed = photosToSend.find((p) => p.stageState !== "done");
        if (stillFailed) {
          throw new Error(stillFailed.stageError || `"${stillFailed.origName}" rasmini yuklab bo'lmadi. Iltimos, qayta urinib ko'ring.`);
        }

        if (hostVideoFile) {
          await ensureFieldStaged("host_video", hostVideoFile, "status-badge-host-video", "Reklama videosi");
        }
      }

      // 4. Finalize staged order on server with latest form metadata & exact kept photo slot order
      setProgress(96, "96% — Fayllar tekshirilmoqda va navbatga qo'yilmoqda...");
      const finalizeCtrl = new AbortController();
      const finalizeTid = setTimeout(() => finalizeCtrl.abort(), 90000);
      await fetchSafeJson(`/api/orders/uploads/${draftId}/finalize`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${getActiveToken()}`
        },
        body: JSON.stringify({
          is_video_mode: Boolean(isVideoModeActive),
          audio_title: audioTitleInput || null,
          host_video_position: isVideoModeActive ? hostPos : "intro",
          custom_wishes_start_seconds: wStart,
          custom_call_ending_seconds: wEnd,
          custom_starter_track_id: starterTrack || null,
          custom_wishes_track_id: wishesTrack || null,
          custom_ending_track_id: endingTrack || null,
          photo_slots: isVideoModeActive ? photosToSend.map((p) => p.slot) : null,
        }),
        signal: finalizeCtrl.signal
      }).finally(() => clearTimeout(finalizeTid));

      setProgress(100, "100% — Buyurtma qabul qilindi!");
      activeDraft = null;

      // Reset inputs & status badges
      originalFile = null;
      specialFile = null;
      ["status-badge-original", "status-badge-special", "status-badge-host-video"].forEach((bid) => {
        const b = document.getElementById(bid);
        if (b) {
          b.style.color = "var(--accent-emerald)";
          b.textContent = "✓ Tanlandi";
        }
      });
      document.getElementById("file-info-original").classList.add("hidden");
      document.getElementById("file-info-special").classList.add("hidden");
      const audioEl = document.getElementById("audio-preview-original");
      if (audioEl) {
        audioEl.pause();
        audioEl.removeAttribute("src");
      }
      if (activeOrigPreviewUrl) {
        try { URL.revokeObjectURL(activeOrigPreviewUrl); } catch (e) {}
        activeOrigPreviewUrl = null;
      }
      const playerCont = document.getElementById("player-container");
      if (playerCont) playerCont.classList.add("hidden");
      const wStartEl = document.getElementById("input-wishes-start");
      const wEndEl = document.getElementById("input-wishes-end");
      if (wStartEl) wStartEl.value = "";
      if (wEndEl) wEndEl.value = "";
      document.getElementById("input-original").value = "";
      document.getElementById("input-special").value = "";
      if (document.getElementById("input-audio-title")) document.getElementById("input-audio-title").value = "";
      if (document.getElementById("input-wishes-start")) document.getElementById("input-wishes-start").value = "";
      if (document.getElementById("input-wishes-end")) document.getElementById("input-wishes-end").value = "";

      // Reset Video Mode inputs
      photoBatchGen++;
      selectedVideoPhotos = [];
      hostVideoFile = null;
      renderVideoPhotosGallery();
      const hostInfo = document.getElementById("file-info-host-video");
      if (hostInfo) hostInfo.classList.add("hidden");
      const hostInput = document.getElementById("input-host-video");
      if (hostInput) hostInput.value = "";
      const photosInput = document.getElementById("input-video-photos");
      if (photosInput) photosInput.value = "";

      // Deduct coins locally & refresh
      const totalAllowed = 3 + (currentUser?.extra_trials || 0);
      const remaining = Math.max(0, totalAllowed - (currentUser?.trial_count || 0));
      const isPaused = Boolean(currentUser?.save_trials);
      const hasFreeTrial = (!isPaused) && (remaining > 0);

      if (!hasFreeTrial) {
        const cost = isVideoModeActive ? 20 : 10;
        currentUser.coins = Math.max(0, (currentUser.coins || 0) - cost);
      }
      renderUserProfile();
      refreshUserInfo();

      // Switch to orders history
      switchTab("orders");
    } catch (err) {
      if (err && /Yuklash sessiyasi topilmadi|muddati tugadi/i.test(err.message || "")) {
        activeDraft = null;
      }
      const msg = (err && err.message && !/^Failed to fetch$/i.test(err.message))
        ? err.message
        : "Internet aloqasi uzildi. Iltimos, qayta urinib ko'ring.";
      alert("Xatolik: " + msg);
    } finally {
      btn.disabled = false;
      btn.style.opacity = "1";
      progressContainer.classList.add("hidden");
      setProgress(0, "");
    }
  };

  window.downloadOrderAudio = async function (orderId, btnEl, orderTitle = "") {
    const origHtml = btnEl ? btnEl.innerHTML : "";
    if (btnEl) {
      btnEl.innerHTML = "⏳ Yuklanmoqda...";
      btnEl.disabled = true;
      setTimeout(() => {
        if (btnEl && btnEl.disabled) {
          btnEl.innerHTML = origHtml;
          btnEl.disabled = false;
        }
      }, 2000);
    }
    const cleanTitle = (orderTitle && orderTitle.trim())
      ? orderTitle.trim().replace(/[^\w\s-]/g, '').replace(/[-\s]+/g, '_')
      : "";
    const fileName = cleanTitle ? `${cleanTitle}.mp3` : `Vivern_MC_${orderId.substring(0, 8)}.mp3`;
    const dlUrl = `/api/orders/${orderId}/download`;
    const fullUrl = new URL(dlUrl, window.location.origin).href;

    try {
      const headRes = await fetch(fullUrl, { method: "HEAD" });
      if (!headRes.ok) {
        alert("Kechirasiz, ushbu buyurtmaning audio fayli server xotirasida topilmadi (tozalangan bo'lishi mumkin).");
        return;
      }
    } catch (e) {}

    // Telegram Mini App: openLink directly triggers phone browser native file download
    if (window.Telegram?.WebApp?.openLink) {
      try {
        window.Telegram.WebApp.openLink(fullUrl);
        return;
      } catch (e) {
        console.warn("Telegram openLink fallback:", e);
      }
    }

    // Direct Blob Fetch & Download for standard desktop / mobile browsers
    try {
      const res = await fetch(fullUrl);
      if (!res.ok) throw new Error("Faylni yuklab bo'lmadi");
      const blob = await res.blob();
      const blobUrl = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.style.display = "none";
      a.href = blobUrl;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        window.URL.revokeObjectURL(blobUrl);
        if (a.parentNode) a.parentNode.removeChild(a);
      }, 1500);
    } catch (err) {
      window.location.href = fullUrl;
    } finally {
      if (btnEl) {
        btnEl.innerHTML = origHtml;
        btnEl.disabled = false;
      }
    }
  };

  window.downloadOrderVideo = async function (orderId, btnEl, orderTitle = "") {
    const origHtml = btnEl ? btnEl.innerHTML : "";
    if (btnEl) {
      btnEl.innerHTML = "⏳ Yuklanmoqda...";
      btnEl.disabled = true;
      setTimeout(() => {
        if (btnEl && btnEl.disabled) {
          btnEl.innerHTML = origHtml;
          btnEl.disabled = false;
        }
      }, 2000);
    }
    const cleanTitle = (orderTitle && orderTitle.trim())
      ? orderTitle.trim().replace(/[^\w\s-]/g, '').replace(/[-\s]+/g, '_')
      : "";
    const fileName = cleanTitle ? `${cleanTitle}.mp4` : `Vivern_MC_Video_${orderId.substring(0, 8)}.mp4`;
    const dlUrl = `/api/orders/${orderId}/download-video`;
    const fullUrl = new URL(dlUrl, window.location.origin).href;

    try {
      const headRes = await fetch(fullUrl, { method: "HEAD" });
      if (!headRes.ok) {
        alert("Kechirasiz, ushbu buyurtmaning video fayli server xotirasida topilmadi.");
        return;
      }
    } catch (e) {}

    // Telegram Mini App: openLink directly triggers phone browser native video download
    if (window.Telegram?.WebApp?.openLink) {
      try {
        window.Telegram.WebApp.openLink(fullUrl);
        return;
      } catch (e) {
        console.warn("Telegram openLink fallback:", e);
      }
    }

    // Direct Blob Fetch & Download for standard desktop / mobile browsers
    try {
      const res = await fetch(fullUrl);
      if (!res.ok) throw new Error("Videoni yuklab bo'lmadi");
      const blob = await res.blob();
      const blobUrl = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.style.display = "none";
      a.href = blobUrl;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        window.URL.revokeObjectURL(blobUrl);
        if (a.parentNode) a.parentNode.removeChild(a);
      }, 2000);
    } catch (e) {
      console.warn("Direct blob video download fallback", e);
      window.location.href = fullUrl;
    } finally {
      if (btnEl) {
        btnEl.innerHTML = origHtml;
        btnEl.disabled = false;
      }
    }
  };

  /* -------------------------------------------------------------
     Open Fully (Responsive Desktop/Tablet/Mobile Fullscreen Toggle)
     ------------------------------------------------------------- */
  function syncOpenFullyUI() {
    const isFull = document.body.classList.contains("open-fully");
    const btn = document.getElementById("btn-open-fully");
    if (btn) {
      btn.classList.toggle("active", isFull);
      const lbl = btn.querySelector(".of-label");
      const ico = btn.querySelector(".of-icon");
      if (lbl) lbl.textContent = isFull ? "Normal" : "Open fully";
      if (ico) ico.textContent = isFull ? "🗗" : "⛶";
    }
  }

  window.toggleOpenFully = function () {
    const willOpenFull = !document.body.classList.contains("open-fully");
    document.body.classList.toggle("open-fully", willOpenFull);
    localStorage.setItem("vivern_open_fully", willOpenFull ? "1" : "0");
    syncOpenFullyUI();

    if (window.Telegram?.WebApp) {
      try {
        if (window.Telegram.WebApp.expand) window.Telegram.WebApp.expand();
        if (willOpenFull && window.Telegram.WebApp.requestFullscreen) {
          window.Telegram.WebApp.requestFullscreen();
        } else if (!willOpenFull && window.Telegram.WebApp.exitFullscreen) {
          window.Telegram.WebApp.exitFullscreen();
        }
      } catch (e) {}
    } else {
      try {
        if (willOpenFull && document.documentElement.requestFullscreen && !document.fullscreenElement) {
          document.documentElement.requestFullscreen().catch(() => {});
        } else if (!willOpenFull && document.fullscreenElement && document.exitFullscreen) {
          document.exitFullscreen().catch(() => {});
        }
      } catch (e) {}
    }
    setTimeout(syncTelegramSafeArea, 100);
    if (window.VivernSeasons && typeof window.VivernSeasons.resize === "function") {
      setTimeout(() => window.VivernSeasons.resize(), 140);
    }
  };

  /* -------------------------------------------------------------
     Custom Inline Video Player + Fullscreen Lightbox Modal (Image 1)
     ------------------------------------------------------------- */
  function formatMediaTime(sec) {
    if (!sec || isNaN(sec) || !isFinite(sec)) return "0:00";
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${s < 10 ? "0" : ""}${s}`;
  }

  window.toggleInlineVideoPlay = function (orderId) {
    const vid = document.getElementById(`video-player-${orderId}`);
    if (!vid) return;
    if (vid.paused) {
      document.querySelectorAll("video[id^='video-player-']").forEach((v) => {
        if (v !== vid && !v.paused) {
          v.pause();
          const oid = v.id.replace("video-player-", "");
          updateInlinePlayIcons(oid, false);
        }
      });
      vid.play().then(() => updateInlinePlayIcons(orderId, true)).catch(() => {});
    } else {
      vid.pause();
      updateInlinePlayIcons(orderId, false);
    }
  };

  function updateInlinePlayIcons(orderId, isPlaying) {
    const centerBtn = document.getElementById(`vplay-center-${orderId}`);
    const barBtn = document.getElementById(`vbtn-play-${orderId}`);
    if (centerBtn) centerBtn.style.display = isPlaying ? "none" : "flex";
    if (barBtn) barBtn.textContent = isPlaying ? "⏸" : "▶";
  }

  window.onInlineVideoMeta = function (orderId) {
    const vid = document.getElementById(`video-player-${orderId}`);
    const timeEl = document.getElementById(`vtime-${orderId}`);
    if (vid && timeEl) {
      timeEl.textContent = `${formatMediaTime(vid.currentTime)} / ${formatMediaTime(vid.duration)}`;
    }
  };

  window.onInlineVideoTimeUpdate = function (orderId) {
    const vid = document.getElementById(`video-player-${orderId}`);
    const seekEl = document.getElementById(`vseek-${orderId}`);
    const timeEl = document.getElementById(`vtime-${orderId}`);
    if (!vid) return;
    if (seekEl && vid.duration > 0) {
      seekEl.value = String(Math.round((vid.currentTime / vid.duration) * 1000));
    }
    if (timeEl) {
      timeEl.textContent = `${formatMediaTime(vid.currentTime)} / ${formatMediaTime(vid.duration)}`;
    }
    updateInlinePlayIcons(orderId, !vid.paused);
  };

  window.onInlineVideoEnded = function (orderId) {
    updateInlinePlayIcons(orderId, false);
  };

  window.onInlineVideoSeek = function (orderId, rangeVal) {
    const vid = document.getElementById(`video-player-${orderId}`);
    if (vid && vid.duration > 0) {
      vid.currentTime = (parseFloat(rangeVal) / 1000) * vid.duration;
    }
  };

  window.toggleInlineVideoMute = function (orderId) {
    const vid = document.getElementById(`video-player-${orderId}`);
    const btn = document.getElementById(`vmute-${orderId}`);
    if (!vid) return;
    vid.muted = !vid.muted;
    if (btn) btn.textContent = vid.muted ? "🔇" : "🔊";
  };

  let fsActiveOrderId = null;

  window.openVideoFullscreenModal = function (orderId, orderTitle = "") {
    const inlineVid = document.getElementById(`video-player-${orderId}`);
    const modal = document.getElementById("modal-video-fullscreen");
    const fsVid = document.getElementById("fullscreen-video-el");
    const fsTitle = document.getElementById("fs-video-title");
    const fsDlBtn = document.getElementById("btn-fs-download");
    if (!modal || !fsVid) return;

    fsActiveOrderId = orderId;
    const startSec = inlineVid ? (inlineVid.currentTime || 0) : 0;
    if (inlineVid && !inlineVid.paused) {
      inlineVid.pause();
      updateInlinePlayIcons(orderId, false);
    }

    if (fsTitle) {
      fsTitle.textContent = (orderTitle && orderTitle.trim()) ? `🎬 ${orderTitle}` : `🎬 Buyurtma #${orderId.substring(0, 8)}`;
    }
    if (fsDlBtn) {
      fsDlBtn.onclick = () => window.downloadOrderVideo(orderId, fsDlBtn, orderTitle);
    }

    const srcUrl = `/api/orders/${orderId}/stream-video`;
    fsVid.src = srcUrl;
    fsVid.onloadedmetadata = () => {
      if (startSec > 0 && fsVid.duration > startSec) {
        fsVid.currentTime = startSec;
      }
      fsVid.play().catch(() => {});
    };
    modal.classList.remove("hidden");
    document.body.style.overflow = "hidden";
    fsVid.play().catch(() => {});

    if (window.Telegram?.WebApp?.expand) {
      try { window.Telegram.WebApp.expand(); } catch (e) {}
    }
  };

  window.closeVideoFullscreenModal = function () {
    const modal = document.getElementById("modal-video-fullscreen");
    const fsVid = document.getElementById("fullscreen-video-el");
    if (fsVid) {
      const endSec = fsVid.currentTime || 0;
      if (fsActiveOrderId) {
        const inlineVid = document.getElementById(`video-player-${fsActiveOrderId}`);
        if (inlineVid && endSec > 0 && isFinite(inlineVid.duration)) {
          try { inlineVid.currentTime = Math.min(endSec, inlineVid.duration); } catch (e) {}
        }
      }
      fsVid.pause();
      fsVid.removeAttribute("src");
      fsVid.load();
    }
    if (modal) modal.classList.add("hidden");
    document.body.style.overflow = "";
    fsActiveOrderId = null;
  };

  let orderPendingDelete = null;

  window.promptDeleteOrder = function (orderId) {
    orderPendingDelete = orderId;
    const modal = document.getElementById("modal-delete-order");
    if (modal) modal.classList.remove("hidden");
  };

  window.closeDeleteOrderModal = function () {
    orderPendingDelete = null;
    const modal = document.getElementById("modal-delete-order");
    if (modal) modal.classList.add("hidden");
  };

  window.confirmDeleteOrder = async function () {
    if (!orderPendingDelete) return;
    const btn = document.getElementById("btn-confirm-delete-order");
    const origText = btn ? btn.textContent : "O'chirish";
    if (btn) {
      btn.disabled = true;
      btn.textContent = "O'chirilmoqda...";
    }

    try {
      const activeToken = authToken || sessionStorage.getItem("vivern_token");
      const res = await fetch(`/api/orders/${orderPendingDelete}`, {
        method: "DELETE",
        headers: { "Authorization": `Bearer ${activeToken}` }
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Buyurtmani o'chirib bo'lmadi");

      closeDeleteOrderModal();
      await loadOrders(false);
      await refreshUserInfo();
    } catch (err) {
      alert("Xatolik: " + err.message);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = origText;
      }
    }
  };

  const expandedOrderIds = new Set();

  window.toggleOrderActionButtons = function (orderId) {
    const row = document.getElementById(`order-actions-${orderId}`);
    if (!row) return;
    if (row.style.display === "none" || !row.style.display) {
      row.style.display = "flex";
      expandedOrderIds.add(orderId);
    } else {
      row.style.display = "none";
      expandedOrderIds.delete(orderId);
    }
  };

  let pollTimer = null;
  let lastActiveCount = 0;
  window.loadOrders = async function (isAutoPoll = false) {
    if (pollTimer) clearTimeout(pollTimer);
    const listEl = document.getElementById("orders-list");
    if (!listEl) return;

    if (!isAutoPoll) {
      listEl.innerHTML = '<div style="text-align:center; padding: 25px;"><div class="spinner"></div><div style="margin-top:10px; color:var(--text-muted); font-size:0.85rem;">Buyurtmalar yangilanmoqda...</div></div>';
    }

    try {
      const activeToken = authToken || sessionStorage.getItem("vivern_token");
      const res = await fetch("/api/orders/my", {
        headers: { "Authorization": `Bearer ${activeToken}` }
      });
      if (!res.ok) throw new Error("Buyurtmalarni yuklab bo'lmadi");
      const orders = await res.json();

      const activeNonFailed = orders.filter((o) => !["failed", "cancelled"].includes(o.status));
      const liveAudioCnt = activeNonFailed.filter((o) => !o.is_video_mode).length;
      const liveVideoCnt = activeNonFailed.filter((o) => o.is_video_mode).length;
      if (currentUser) {
        currentUser.active_audio_orders_count = liveAudioCnt;
        currentUser.active_video_orders_count = liveVideoCnt;
      }
      updateHistoryLimitIndicators(liveAudioCnt, liveVideoCnt);

      if (orders.length === 0) {
        listEl.innerHTML = `
          <div style="text-align: center; padding: 40px 20px; color: var(--text-muted);">
            <div style="font-size: 2.5rem; margin-bottom: 8px;">📭</div>
            <div style="font-weight: 600;">Hozircha buyurtmalar yo'q</div>
            <div style="font-size: 0.8rem; margin-top: 4px;">Birinchi audio montajingizni yarating!</div>
          </div>
        `;
        return;
      }

      let hasActiveOrders = false;
      let activeCount = 0;

      listEl.innerHTML = orders.map((o) => {
        let statusBadge = '<span class="badge-tag" style="background:var(--accent-blue);">Kutilmoqda</span>';
        if (o.status === "completed") {
          statusBadge = '<span class="badge-tag" style="background:var(--accent-emerald);">✓ Tayyor</span>';
        } else if (o.status === "failed") {
          statusBadge = '<span class="badge-tag" style="background:var(--danger-color);">Xatolik</span>';
        } else if (!["completed", "failed", "cancelled"].includes(o.status)) {
          hasActiveOrders = true;
          activeCount++;
          let stageText = "Tayyorlanmoqda...";
          if (o.status === "transcribing") stageText = "🎙️ Suhbat tahlil qilinmoqda...";
          else if (o.status === "analysing") stageText = "🧠 Tilaklar aniqlanmoqda...";
          else if (o.status === "rendering") {
            stageText = o.is_video_mode ? "🎬 Video montaj (effektlar)..." : "⚡ Ovoz montaj qilinmoqda...";
          }
          statusBadge = `<span class="badge-tag" style="background:var(--accent-gold); color:#111;">${stageText}</span>`;
        }

        const dateStr = new Date(o.created_at).toLocaleString("uz-UZ", {
          month: "short", day: "numeric", hour: "2-digit", minute: "2-digit"
        });

        const streamAudioUrl = `/api/orders/${o.id}/stream-audio`;
        const streamVideoUrl = `/api/orders/${o.id}/stream-video`;
        const isActionsOpen = expandedOrderIds.has(o.id);

        return `
          <div class="card" style="margin-bottom: 12px; padding: 16px;">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
              <div>
                ${o.audio_title ? `
                  <div style="font-weight: 700; font-size: 0.95rem; color: var(--accent-gold); margin-bottom: 2px;">
                    🏷️ ${escapeHtml(o.audio_title)}
                  </div>
                ` : ''}
                <div style="display: flex; align-items: center; gap: 6px;">
                  <span style="font-weight: 600; font-size: 0.88rem; color: var(--text-main);">Buyurtma #${o.id.substring(0, 8)}</span>
                  ${o.is_video_mode ? `
                    <span class="badge" style="background: rgba(236, 72, 153, 0.2); color: #f472b6; border: 1px solid rgba(236, 72, 153, 0.4); font-size: 0.68rem; padding: 1px 6px; border-radius: 5px; font-weight: 600;">🎬 Video</span>
                  ` : ''}
                </div>
                <div style="font-size: 0.75rem; color: var(--text-muted);">${dateStr}</div>
              </div>
              ${o.status === "completed" ? `
                <button type="button" class="btn-order-pencil" onclick="toggleOrderActionButtons('${o.id}')" title="Amallar (Yuklab olish / O'chirish)">
                  <svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2.3" fill="none" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"></path>
                  </svg>
                </button>
              ` : statusBadge}
            </div>
            <div style="font-size: 0.82rem; color: var(--text-muted); margin-bottom: 10px; width: 100%; overflow: hidden;">
              <div class="order-text-row">
                📞 Suhbat: <b style="color: var(--text-main);">${escapeHtml(o.original_recording_name)}</b>
              </div>
              <div class="order-text-row" style="margin-top: 3px;">
                🎶 Musiqa: <b style="color: var(--text-main);">${escapeHtml(o.special_music_name)}</b>
              </div>
            </div>
            ${o.status === "completed" ? `
              <div style="margin-top: 10px;">
                ${o.is_video_mode ? `
                  <div style="margin-bottom: 10px; text-align: center;">
                    ${o.has_video ? `
                      <div class="vivern-video-wrap">
                        <video id="video-player-${o.id}" src="${streamVideoUrl}" playsinline webkit-playsinline preload="metadata" onclick="toggleInlineVideoPlay('${o.id}')" onloadedmetadata="onInlineVideoMeta('${o.id}')" ontimeupdate="onInlineVideoTimeUpdate('${o.id}')" onended="onInlineVideoEnded('${o.id}')" style="width: 100%; height: 100%; object-fit: contain; display: block; background: #000;"></video>
                        <button type="button" id="vplay-center-${o.id}" class="vivern-video-center-play" onclick="toggleInlineVideoPlay('${o.id}')" title="Videoni ko'rish">
                          <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" style="margin-left:2px;">
                            <path d="M8 5v14l11-7z"/>
                          </svg>
                        </button>
                        <div class="vivern-video-controls" onclick="event.stopPropagation()">
                          <input type="range" id="vseek-${o.id}" class="vivern-video-seek" min="0" max="1000" value="0" oninput="onInlineVideoSeek('${o.id}', this.value)">
                          <div class="vivern-video-btn-row">
                            <button type="button" id="vbtn-play-${o.id}" class="vivern-vbtn" onclick="toggleInlineVideoPlay('${o.id}')" title="Ijro etish / To'xtatish">▶</button>
                            <span id="vtime-${o.id}" class="vivern-video-time">0:00 / ${formatMediaTime(o.output_video_duration || o.output_audio_duration || 0)}</span>
                            <button type="button" id="vmute-${o.id}" class="vivern-vbtn" onclick="toggleInlineVideoMute('${o.id}')" title="Ovozni o'chirish/yoqish">🔊</button>
                            <button type="button" class="vivern-vbtn" onclick="openVideoFullscreenModal('${o.id}', '${escapeHtml(o.audio_title || '')}')" title="To'liq ekranda ochish" style="background: rgba(236, 72, 153, 0.35);">
                              <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" stroke-width="2.3" fill="none" stroke-linecap="round" stroke-linejoin="round">
                                <path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/>
                              </svg>
                            </button>
                          </div>
                        </div>
                      </div>
                    ` : `
                      <div style="padding: 12px; border-radius: 10px; background: rgba(239, 68, 68, 0.08); border: 1px solid rgba(239, 68, 68, 0.25); color: var(--text-muted); font-size: 0.78rem;">
                        🎬 Video fayl server xotirasida saqlanish muddati tugagan yoki topilmadi.
                      </div>
                    `}
                  </div>
                ` : ''}
                <audio controls preload="metadata" src="${streamAudioUrl}" style="width:100%; height:36px;"></audio>
                <div style="display: flex; justify-content: space-between; align-items: center; margin-top: 8px; margin-bottom: 4px;">
                  <span style="font-size: 0.75rem; color: var(--accent-emerald);">
                    ${o.delivered_to_telegram ? '✓ Telegram botingizga ham yuborildi' : (o.is_video_mode ? '📲 Mini App orqali videoni yuklab oling' : '✓ Tayyorlandi')}
                  </span>
                  <span class="badge-tag" style="background:var(--accent-emerald); font-size:0.75rem; font-weight:600; padding:2px 8px; border-radius:8px;">
                    ✓ Tayyor
                  </span>
                </div>
                <div id="order-actions-${o.id}" class="order-action-buttons-row" style="display: ${isActionsOpen ? 'flex' : 'none'}; justify-content: space-between; align-items: center; margin-top: 10px; gap: 8px; flex-wrap: wrap;">
                  ${o.is_video_mode ? (o.has_video ? `
                    <button type="button" onclick="downloadOrderVideo('${o.id}', this, '${escapeHtml(o.audio_title || '')}')" class="btn" style="flex: 1.4; min-width: 130px; padding: 9px 12px; font-size: 0.82rem; font-weight: 700; border-radius: 10px; background: linear-gradient(135deg, #ec4899, #be185d); border: none; color: #fff; cursor: pointer; text-align: center; box-shadow: 0 4px 12px rgba(236, 72, 153, 0.35);">
                      🎬 Video Yuklash
                    </button>
                  ` : '') : `
                    <button type="button" onclick="downloadOrderAudio('${o.id}', this, '${escapeHtml(o.audio_title || '')}')" class="btn" style="flex: 1.4; min-width: 125px; padding: 9px 10px; font-size: 0.82rem; font-weight: 600; border-radius: 10px; background: rgba(59, 130, 246, 0.2); border: 1px solid rgba(59, 130, 246, 0.5); color: #93c5fd; cursor: pointer; text-align: center;">
                      ⬇️ Audioni yuklash
                    </button>
                  `}
                  <button type="button" onclick="promptDeleteOrder('${o.id}')" class="btn" style="flex: 1; min-width: 85px; padding: 9px 10px; font-size: 0.82rem; font-weight: 600; border-radius: 10px; background: rgba(239, 68, 68, 0.15); border: 1px solid rgba(239, 68, 68, 0.4); color: #fca5a5; cursor: pointer; text-align: center;">
                    🗑️ O'chirish
                  </button>
                </div>
              </div>
            ` : `
              <div style="display: flex; justify-content: flex-end; margin-top: 8px;">
                <button type="button" onclick="promptDeleteOrder('${o.id}')" class="btn btn-secondary" style="width: auto; padding: 5px 12px; font-size: 0.78rem; border-radius: 8px; background: rgba(239, 68, 68, 0.15); border: 1px solid rgba(239, 68, 68, 0.4); color: #fca5a5; cursor: pointer;">
                  🗑️ O'chirish
                </button>
              </div>
            `}
            ${!["completed", "failed", "cancelled"].includes(o.status) ? `
              <div style="font-size: 0.75rem; color: var(--accent-gold); margin-top: 6px; display:flex; align-items:center; gap:6px;">
                <span class="spinner" style="width:14px; height:14px; border-width:2px;"></span>
                <span>${o.is_video_mode ? "Video tabrik yaratilmoqda, sahifani yangilash shart emas..." : "Serverda qayta ishlanmoqda, sahifani yangilash shart emas..."}</span>
              </div>
            ` : ""}
            ${o.error_message ? `<div style="color:var(--danger-color); font-size:0.75rem; margin-top:6px;">${o.error_message}</div>` : ""}
          </div>
        `;
      }).join("");

      if (lastActiveCount > activeCount) {
        refreshUserInfo();
      }
      lastActiveCount = activeCount;

      // If any order is still processing, poll again in 2 seconds
      if (hasActiveOrders) {
        pollTimer = setTimeout(() => {
          loadOrders(true);
        }, 2000);
      }
    } catch (err) {
      if (!isAutoPoll) {
        listEl.innerHTML = `<div style="color:var(--danger-color); text-align:center; padding:20px;">${escapeHtml(err.message)}</div>`;
      } else {
        // Silently retry auto-polling after brief pause so polling doesn't die on temporary network blips
        pollTimer = setTimeout(() => {
          loadOrders(true);
        }, 3000);
      }
    }
  };

  document.addEventListener("DOMContentLoaded", () => {
    initTheme();
    syncTelegramSafeArea();
    if (localStorage.getItem("vivern_open_fully") === "1") {
      document.body.classList.add("open-fully");
    }
    syncOpenFullyUI();
    initAuth();
    setupUploadInputs();
    loadLibraryMusicOptions();
  });
})();
