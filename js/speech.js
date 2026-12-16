// Phát âm tiếng Anh (Web Speech API) và hiệu ứng pháo giấy (Canvas).

export const Speech = {
  _voice: null,

  _pickVoice() {
    if (typeof speechSynthesis === "undefined") return null;
    const voices = speechSynthesis.getVoices();
    if (!voices.length) return null;
    // Ưu tiên giọng en-US tự nhiên trên macOS/Chrome/Safari
    return (
      voices.find((v) => /Samantha|Ava|Allison|Google US English/i.test(v.name) && v.lang.startsWith("en-US")) ||
      voices.find((v) => v.lang === "en-US") ||
      voices.find((v) => v.lang.startsWith("en")) ||
      null
    );
  },

  say(text) {
    if (!text || typeof speechSynthesis === "undefined") return;
    try {
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = "en-US";
      u.rate = 0.92;
      const v = this._pickVoice();
      if (v) u.voice = v;
      speechSynthesis.speak(u);
    } catch {
      // Bỏ qua nếu trình duyệt chặn phát âm trước tương tác
    }
  },
};

export function burstConfetti() {
  let canvas = document.getElementById("confetti-canvas");
  if (!canvas) {
    canvas = document.createElement("canvas");
    canvas.id = "confetti-canvas";
    document.body.appendChild(canvas);
  }
  const dpr = window.devicePixelRatio || 1;
  const w = window.innerWidth;
  const h = window.innerHeight;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const cs = getComputedStyle(document.documentElement);
  const accent = cs.getPropertyValue("--accent").trim() || "#fc734d";
  const accentHi = cs.getPropertyValue("--accent-hi").trim() || "#ff8c6b";
  const baseSoft = cs.getPropertyValue("--base-2-soft").trim() || "#4e80ee";
  const textCol = cs.getPropertyValue("--text").trim() || "#f8fafc";
  const correct = cs.getPropertyValue("--correct").trim() || "#34d399";
  const colors = [accent, accentHi, baseSoft, textCol, correct];
  const particles = Array.from({ length: 95 }, () => ({
    x: w * (0.28 + Math.random() * 0.44),
    y: h * 0.32,
    vx: (Math.random() - 0.5) * 620,
    vy: -(380 + Math.random() * 620),
    color: colors[Math.floor(Math.random() * colors.length)],
    size: 7 + Math.random() * 6,
    spin: (Math.random() - 0.5) * 16,
    round: Math.random() < 0.25,
  }));

  const start = performance.now();
  const duration = 2000;
  const runId = (canvas._runId = (canvas._runId || 0) + 1);

  function frame(now) {
    if (canvas._runId !== runId) return;
    const t = (now - start) / 1000;
    ctx.clearRect(0, 0, w, h);
    if (t * 1000 >= duration) return;
    for (const p of particles) {
      const x = p.x + p.vx * t;
      const y = p.y + p.vy * t + 0.5 * 1150 * t * t;
      ctx.save();
      ctx.globalAlpha = Math.max(0, 1 - (t * 1000) / duration);
      ctx.translate(x, y);
      ctx.rotate(p.spin * t);
      ctx.fillStyle = p.color;
      if (p.round) {
        ctx.beginPath();
        ctx.arc(0, 0, p.size / 3, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
      }
      ctx.restore();
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
