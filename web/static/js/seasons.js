// Vivern MC - Seasonal Ambient Background Engine (Spring, Summer, Autumn, Winter)
(function () {
  const MONTH_SEASON_MAP = {
    3: "spring", 4: "spring", 5: "spring",
    6: "summer", 7: "summer", 8: "summer",
    9: "autumn", 10: "autumn", 11: "autumn",
    12: "winter", 1: "winter", 2: "winter"
  };

  let canvas = null;
  let ctx = null;
  let rafId = null;
  let width = 0;
  let height = 0;
  let dpr = 1;
  let particles = [];
  let droplets = [];
  let activeSeason = "off";
  let serverSeason = "auto";
  let serverEnabled = true;
  let userEnabled = true;
  let animTime = 0;

  function isLightTheme() {
    return document.body.classList.contains("light-theme");
  }

  function getTashkentMonth() {
    const now = new Date();
    const utcMs = now.getTime() + now.getTimezoneOffset() * 60000;
    const tashkent = new Date(utcMs + 5 * 3600000);
    return tashkent.getMonth() + 1;
  }

  function ensureCanvas() {
    if (!canvas) {
      canvas = document.getElementById("vivern-season-canvas");
      if (!canvas) {
        canvas = document.createElement("canvas");
        canvas.id = "vivern-season-canvas";
        canvas.setAttribute("aria-hidden", "true");
        canvas.style.cssText =
          "position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:40;transition:opacity 0.5s ease;";
        document.body.prepend(canvas);
      }
      ctx = canvas.getContext("2d");
      resizeCanvas();
      window.addEventListener("resize", resizeCanvas);
    }
  }

  function resizeCanvas() {
    if (!canvas) return;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function rand(min, max) {
    return min + Math.random() * (max - min);
  }

  function buildParticles(season) {
    particles = [];
    droplets = [];
    if (!width || !height) resizeCanvas();

    if (season === "spring") {
      // Mart, Aprel, May: Flowers (blossoms) + a few green leaves + gentle breeze
      const count = 26;
      for (let i = 0; i < count; i++) {
        const isLeaf = i % 4 === 0; // ~25% green leaves, ~75% blossoms
        particles.push({
          kind: isLeaf ? "leaf" : "flower",
          x: rand(-20, width + 20),
          y: rand(-height, height),
          size: isLeaf ? rand(5.5, 8.5) : rand(6, 10),
          vy: rand(0.55, 1.25),
          vx: rand(0.35, 0.9),
          phase: rand(0, Math.PI * 2),
          spin: rand(0, Math.PI * 2),
          vSpin: rand(-0.025, 0.025),
          alpha: rand(0.45, 0.78),
          hueVariant: Math.random()
        });
      }
    } else if (season === "summer") {
      // Iyun, Iyul, Avgust: Sunny rays & warm golden motes
      const count = 28;
      for (let i = 0; i < count; i++) {
        particles.push({
          kind: "mote",
          x: rand(0, width),
          y: rand(0, height),
          size: rand(1.6, 4.2),
          vy: rand(-0.35, -0.1),
          vx: rand(-0.2, 0.25),
          phase: rand(0, Math.PI * 2),
          alpha: rand(0.25, 0.65),
          twinkleSpeed: rand(0.02, 0.05)
        });
      }
    } else if (season === "autumn") {
      // Sentyabr, Oktyabr, Noyabr: Rain & wind + occasional wind-swept autumn leaf
      const rainCount = 52;
      for (let i = 0; i < rainCount; i++) {
        particles.push({
          kind: "rain",
          x: rand(-60, width + 60),
          y: rand(-height, height),
          len: rand(14, 26),
          vy: rand(8.5, 13.5),
          vx: rand(-2.8, -1.8),
          alpha: rand(0.18, 0.42),
          width: rand(0.9, 1.5)
        });
      }
      // Subtle wind-swept leaves
      for (let j = 0; j < 7; j++) {
        particles.push({
          kind: "autumnLeaf",
          x: rand(-20, width + 40),
          y: rand(-height, height),
          size: rand(5.5, 8.5),
          vy: rand(1.1, 2.0),
          vx: rand(-2.2, -1.1),
          spin: rand(0, Math.PI * 2),
          vSpin: rand(0.02, 0.05),
          phase: rand(0, Math.PI * 2),
          alpha: rand(0.42, 0.68)
        });
      }
    } else if (season === "winter") {
      // Dekabr, Yanvar, Fevral: Gentle drifting snow
      const snowCount = 42;
      for (let i = 0; i < snowCount; i++) {
        const isFlake = i % 5 === 0;
        particles.push({
          kind: isFlake ? "crystal" : "snow",
          x: rand(0, width),
          y: rand(-height, height),
          size: isFlake ? rand(4.5, 7) : rand(1.8, 4.2),
          vy: rand(0.55, 1.5),
          swayAmp: rand(0.3, 0.9),
          swayFreq: rand(0.012, 0.026),
          phase: rand(0, Math.PI * 2),
          spin: rand(0, Math.PI),
          vSpin: rand(-0.012, 0.012),
          alpha: rand(0.38, 0.78)
        });
      }
    }
  }

  function drawFlower(p, light) {
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.spin);
    ctx.globalAlpha = p.alpha;
    const petalColor =
      p.hueVariant > 0.45
        ? (light ? "#f472b6" : "#f9a8d4")
        : (light ? "#fb7185" : "#fbcfe8");
    const coreColor = light ? "#f59e0b" : "#fde68a";

    const r = p.size * 0.55;
    for (let k = 0; k < 5; k++) {
      ctx.save();
      ctx.rotate((Math.PI * 2 * k) / 5);
      ctx.beginPath();
      ctx.ellipse(0, -r * 0.85, r * 0.52, r * 0.82, 0, 0, Math.PI * 2);
      ctx.fillStyle = petalColor;
      ctx.fill();
      ctx.restore();
    }
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.34, 0, Math.PI * 2);
    ctx.fillStyle = coreColor;
    ctx.fill();
    ctx.restore();
  }

  function drawLeaf(p, fillCol, veinCol) {
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.spin);
    ctx.globalAlpha = p.alpha;
    const s = p.size;
    ctx.beginPath();
    ctx.moveTo(0, -s);
    ctx.quadraticCurveTo(s * 0.85, -s * 0.2, 0, s);
    ctx.quadraticCurveTo(-s * 0.85, -s * 0.2, 0, -s);
    ctx.fillStyle = fillCol;
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(0, -s * 0.75);
    ctx.lineTo(0, s * 0.75);
    ctx.strokeStyle = veinCol;
    ctx.lineWidth = 0.8;
    ctx.stroke();
    ctx.restore();
  }

  function drawSnowflakeCrystal(p, light) {
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.spin);
    ctx.globalAlpha = p.alpha;
    const col = light ? "rgba(59, 130, 246, 0.72)" : "rgba(224, 242, 254, 0.9)";
    ctx.strokeStyle = col;
    ctx.lineWidth = 1.1;
    const r = p.size;
    for (let i = 0; i < 3; i++) {
      ctx.save();
      ctx.rotate((Math.PI / 3) * i);
      ctx.beginPath();
      ctx.moveTo(-r, 0);
      ctx.lineTo(r, 0);
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
  }

  function drawSummerAtmosphere(light) {
    // Warm radial sun glow in top-right corner
    const sunX = width * 0.88;
    const sunY = height * 0.08;
    const pulse = 1 + 0.08 * Math.sin(animTime * 0.015);
    const radius = Math.max(width, height) * 0.45 * pulse;

    const grad = ctx.createRadialGradient(sunX, sunY, 4, sunX, sunY, radius);
    if (light) {
      grad.addColorStop(0, "rgba(251, 191, 36, 0.28)");
      grad.addColorStop(0.45, "rgba(245, 158, 11, 0.10)");
      grad.addColorStop(1, "rgba(251, 191, 36, 0)");
    } else {
      grad.addColorStop(0, "rgba(251, 191, 36, 0.20)");
      grad.addColorStop(0.4, "rgba(245, 158, 11, 0.07)");
      grad.addColorStop(1, "rgba(251, 191, 36, 0)");
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    // Subtle soft sunbeams
    ctx.save();
    ctx.translate(sunX, sunY);
    for (let b = 0; b < 4; b++) {
      const ang = 2.15 + b * 0.22 + 0.03 * Math.sin(animTime * 0.01 + b);
      ctx.save();
      ctx.rotate(ang);
      const beamGrad = ctx.createLinearGradient(0, 0, radius * 1.1, 0);
      beamGrad.addColorStop(0, light ? "rgba(251, 191, 36, 0.14)" : "rgba(253, 224, 71, 0.10)");
      beamGrad.addColorStop(1, "rgba(251, 191, 36, 0)");
      ctx.beginPath();
      ctx.moveTo(0, -10);
      ctx.lineTo(radius * 1.1, -55);
      ctx.lineTo(radius * 1.1, 55);
      ctx.lineTo(0, 10);
      ctx.closePath();
      ctx.fillStyle = beamGrad;
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
  }

  function step() {
    if (!ctx || activeSeason === "off") return;
    if (document.hidden) {
      rafId = requestAnimationFrame(step);
      return;
    }

    animTime += 1;
    ctx.clearRect(0, 0, width, height);
    const light = isLightTheme();

    if (activeSeason === "spring") {
      const breeze = Math.sin(animTime * 0.018) * 0.45 + 0.35;
      for (const p of particles) {
        p.x += p.vx + breeze + Math.sin(animTime * 0.025 + p.phase) * 0.4;
        p.y += p.vy;
        p.spin += p.vSpin;

        if (p.y > height + 20) {
          p.y = -20;
          p.x = rand(-40, width * 0.9);
        }
        if (p.x > width + 30) {
          p.x = -20;
        }

        if (p.kind === "flower") {
          drawFlower(p, light);
        } else {
          drawLeaf(
            p,
            light ? "#16a34a" : "#4ade80",
            light ? "rgba(255,255,255,0.45)" : "rgba(6,78,59,0.5)"
          );
        }
      }
    } else if (activeSeason === "summer") {
      drawSummerAtmosphere(light);
      for (const p of particles) {
        p.x += p.vx + Math.sin(animTime * 0.02 + p.phase) * 0.18;
        p.y += p.vy;
        if (p.y < -10) {
          p.y = height + 10;
          p.x = rand(0, width);
        }
        if (p.x < -10) p.x = width + 10;
        if (p.x > width + 10) p.x = -10;

        const twinkle = 0.55 + 0.45 * Math.sin(animTime * p.twinkleSpeed + p.phase);
        ctx.save();
        ctx.globalAlpha = p.alpha * twinkle;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fillStyle = light ? "#d97706" : "#fde047";
        ctx.shadowColor = "#fbbf24";
        ctx.shadowBlur = 8;
        ctx.fill();
        ctx.restore();
      }
    } else if (activeSeason === "autumn") {
      // Wind-slanted rain + occasional splash + wind-blown autumn leaves
      const windGust = Math.sin(animTime * 0.022) * 0.65;
      for (const p of particles) {
        if (p.kind === "rain") {
          p.x += p.vx + windGust;
          p.y += p.vy;
          if (p.y > height + 20) {
            if (Math.random() < 0.25 && droplets.length < 18) {
              droplets.push({ x: p.x, y: height - rand(4, 18), r: 1, alpha: 0.4 });
            }
            p.y = -30;
            p.x = rand(0, width + 120);
          }
          if (p.x < -40) p.x = width + 40;

          ctx.save();
          ctx.globalAlpha = p.alpha;
          ctx.strokeStyle = light ? "rgba(71, 85, 105, 0.72)" : "rgba(186, 230, 253, 0.78)";
          ctx.lineWidth = p.width;
          ctx.beginPath();
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(p.x + (p.vx + windGust) * 1.4, p.y + p.len);
          ctx.stroke();
          ctx.restore();
        } else {
          // Wind-blown autumn leaf
          p.x += p.vx + windGust * 1.3;
          p.y += p.vy + Math.sin(animTime * 0.04 + p.phase) * 0.45;
          p.spin += p.vSpin;
          if (p.y > height + 20 || p.x < -30) {
            p.y = rand(-40, height * 0.5);
            p.x = width + 20;
          }
          drawLeaf(
            p,
            light ? "#c2410c" : "#f59e0b",
            "rgba(255,255,255,0.3)"
          );
        }
      }

      // Splash ripples
      for (let d = droplets.length - 1; d >= 0; d--) {
        const dr = droplets[d];
        dr.r += 0.45;
        dr.alpha -= 0.025;
        if (dr.alpha <= 0) {
          droplets.splice(d, 1);
          continue;
        }
        ctx.save();
        ctx.globalAlpha = dr.alpha;
        ctx.strokeStyle = light ? "rgba(71, 85, 105, 0.5)" : "rgba(186, 230, 253, 0.65)";
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.ellipse(dr.x, dr.y, dr.r * 1.8, dr.r * 0.5, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    } else if (activeSeason === "winter") {
      // Gentle winter snowfall
      for (const p of particles) {
        p.y += p.vy;
        p.x += Math.sin(animTime * p.swayFreq + p.phase) * p.swayAmp;
        p.spin += p.vSpin;

        if (p.y > height + 15) {
          p.y = -15;
          p.x = rand(0, width);
        }
        if (p.x < -15) p.x = width + 15;
        if (p.x > width + 15) p.x = -15;

        if (p.kind === "crystal") {
          drawSnowflakeCrystal(p, light);
        } else {
          ctx.save();
          ctx.globalAlpha = p.alpha;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
          ctx.fillStyle = light ? "rgba(148, 197, 255, 0.85)" : "rgba(255, 255, 255, 0.92)";
          ctx.shadowColor = light ? "rgba(59, 130, 246, 0.45)" : "rgba(224, 242, 254, 0.65)";
          ctx.shadowBlur = light ? 4 : 6;
          ctx.fill();
          ctx.restore();
        }
      }
    }

    rafId = requestAnimationFrame(step);
  }

  function applyEffectiveState() {
    let targetSeason = "off";
    if (serverEnabled && userEnabled) {
      if (serverSeason === "auto") {
        targetSeason = MONTH_SEASON_MAP[getTashkentMonth()] || "winter";
      } else if (["spring", "summer", "autumn", "winter"].includes(serverSeason)) {
        targetSeason = serverSeason;
      }
    }

    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      targetSeason = "off";
    }

    if (targetSeason === activeSeason && (targetSeason === "off" || rafId !== null)) {
      return;
    }

    activeSeason = targetSeason;
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }

    if (activeSeason === "off") {
      if (canvas && ctx) {
        ctx.clearRect(0, 0, width, height);
        canvas.style.opacity = "0";
      }
      return;
    }

    ensureCanvas();
    canvas.style.opacity = "1";
    buildParticles(activeSeason);
    rafId = requestAnimationFrame(step);
  }

  async function refreshConfig() {
    try {
      const res = await fetch("/api/auth/app-config");
      if (res.ok) {
        const cfg = await res.json();
        serverEnabled = Boolean(cfg.seasonal_enabled);
        serverSeason = cfg.seasonal_mode || "auto";
        applyEffectiveState();
        return cfg;
      }
    } catch (e) {
      console.warn("Could not load seasonal config:", e);
    }
    applyEffectiveState();
    return null;
  }

  window.VivernSeasons = {
    init(initialUserEnabled) {
      if (typeof initialUserEnabled === "boolean") {
        userEnabled = initialUserEnabled;
        localStorage.setItem("vivern_seasonal_enabled", String(userEnabled));
      } else {
        const stored = localStorage.getItem("vivern_seasonal_enabled");
        userEnabled = stored === null ? true : stored === "true";
      }
      refreshConfig();
    },
    setUserEnabled(enabled) {
      userEnabled = Boolean(enabled);
      localStorage.setItem("vivern_seasonal_enabled", String(userEnabled));
      applyEffectiveState();
    },
    setServerConfig(enabled, mode) {
      serverEnabled = Boolean(enabled);
      serverSeason = mode || "auto";
      applyEffectiveState();
    },
    getState() {
      return {
        activeSeason,
        serverSeason,
        serverEnabled,
        userEnabled
      };
    },
    refresh: refreshConfig
  };
})();
