// Hiệu ứng nhận diện bàn phím 3D nổi thoáng qua + Đèn nhịp nền + Flow glow + Phản hồi phím tắt
// Hoạt động gọn gàng trong màn Kiểm tra (Quiz) và Học từ mới (Learn), chỉ hình ảnh (không âm thanh).

const CODE_TO_LABEL = {
  Space: "Space",
  Enter: "↵ Enter",
  NumpadEnter: "↵ Enter",
  Backspace: "⌫",
  Delete: "Del",
  Escape: "Esc",
  Tab: "Tab",
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  ArrowDown: "↓",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backquote: "`",
};

// Vị trí ngang tương đối của phím vật lý trên bàn phím QWERTY (%) để đèn nhịp nền thở theo tay gõ
const LEFT_KEYS = new Set([
  "Backquote", "Digit1", "Digit2", "Digit3", "Digit4",
  "Tab", "KeyQ", "KeyW", "KeyE", "KeyR",
  "KeyA", "KeyS", "KeyD", "KeyF",
  "KeyZ", "KeyX", "KeyC", "KeyV", "Escape",
]);
const RIGHT_KEYS = new Set([
  "Digit7", "Digit8", "Digit9", "Digit0", "Minus", "Equal", "Backspace",
  "KeyU", "KeyI", "KeyO", "KeyP", "BracketLeft", "BracketRight", "Backslash",
  "KeyJ", "KeyK", "KeyL", "Semicolon", "Quote", "Enter", "NumpadEnter",
  "KeyM", "Comma", "Period", "Slash", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown",
]);

const MODIFIER_CODES = new Set([
  "ShiftLeft", "ShiftRight",
  "ControlLeft", "ControlRight",
  "AltLeft", "AltRight",
  "MetaLeft", "MetaRight",
  "CapsLock",
]);

function horizontalAnchorFor(code) {
  if (LEFT_KEYS.has(code)) return 36;
  if (RIGHT_KEYS.has(code)) return 64;
  return 50;
}

function printableLabelFromEvent(e) {
  if (CODE_TO_LABEL[e.code]) return CODE_TO_LABEL[e.code];
  // Ưu tiên ký tự hiển thị thực tế nếu không phải IME đang ghép dấu ("Process" / "Dead")
  if (e.key && e.key.length === 1 && !e.altKey && !e.ctrlKey && !e.metaKey) {
    return e.key === " " ? "Space" : e.key.toUpperCase();
  }
  // Fallback vật lý cho bộ gõ tiếng Việt Telex/VNI hoặc tổ hợp Alt trên macOS
  if (e.code?.startsWith("Key")) return e.code.slice(3);
  if (e.code?.startsWith("Digit")) return e.code.slice(5);
  if (e.code?.startsWith("Numpad") && e.code.length === 7) return e.code.slice(6);
  return null;
}

export class KeyboardFX {
  constructor() {
    this.enabled = true;
    this.active = false;
    this.context = "none"; // "none" | "quiz" | "learn"
    this.stageEl = null;
    this.trailEl = null;
    this.flowEl = null;
    this.pulseEl = null;
    this.timestamps = [];
    this.flow = 0;
    this.pulseLevel = 0;
    this.pulseX = 50;
    this.pulseStrong = false;
    this.rafId = null;
    this.lastFrame = 0;
    this.lastRepeatAt = 0;
    this.reducedMotion = false;
    this._onKeyDown = this._handleKeyDown.bind(this);
  }

  init() {
    this.pulseEl = document.getElementById("bg-keypulse");
    this.stageEl = document.getElementById("kfx-stage");
    if (this.stageEl) {
      this.stageEl.innerHTML = `
        <div class="kfx-flow-pill" id="kfx-flow-pill">
          <span class="kfx-bars"><i></i><i></i><i></i><i></i></span>
          <span class="kfx-flow-text">FLOW</span>
        </div>
        <div class="kfx-trail" id="kfx-trail"></div>
      `;
      this.flowEl = document.getElementById("kfx-flow-pill");
      this.trailEl = document.getElementById("kfx-trail");
    }
    this.reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches || false;
    window.addEventListener("keydown", this._onKeyDown, { capture: true });
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
    if (!this.enabled) this.reset();
    this._syncVisibility();
  }

  setContext(context) {
    // context: "none" | "quiz" | "learn"
    const nextActive = context === "quiz" || context === "learn";
    const changed = this.context !== context || this.active !== nextActive;
    this.context = context;
    this.active = nextActive;
    if (!nextActive && changed) this.reset();
    this._syncVisibility();
  }

  _syncVisibility() {
    if (!this.stageEl) return;
    const on = this.enabled && this.active;
    this.stageEl.classList.toggle("is-active", on);
    if (!on) {
      document.documentElement.style.setProperty("--flow", "0");
      if (this.pulseEl) {
        this.pulseEl.style.setProperty("--kfx-pulse", "0");
      }
    }
  }

  reset() {
    this.timestamps = [];
    this.flow = 0;
    this.pulseLevel = 0;
    this.pulseStrong = false;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.trailEl) this.trailEl.innerHTML = "";
    if (this.flowEl) this.flowEl.classList.remove("visible", "hot");
    document.documentElement.style.setProperty("--flow", "0");
    if (this.pulseEl) {
      this.pulseEl.style.setProperty("--kfx-pulse", "0");
      this.pulseEl.classList.remove("strong", "recoil");
    }
  }

  _handleKeyDown(e) {
    if (!this.enabled || !this.active) return;
    if (MODIFIER_CODES.has(e.code)) return;

    const now = performance.now();
    // Tiết chế khi giữ lì một phím (vd giữ Backspace)
    if (e.repeat) {
      if (now - this.lastRepeatAt < 95) return;
      this.lastRepeatAt = now;
    }

    const descriptor = this._classifyKey(e);
    if (!descriptor) return;

    // 1. Cập nhật Flow (tốc độ gõ) cho phím gõ chữ/số/Space/Backspace
    if (descriptor.countsForFlow) {
      this.timestamps.push(now);
      const cutoff = now - 2800;
      while (this.timestamps.length && this.timestamps[0] < cutoff) {
        this.timestamps.shift();
      }
    }

    // 2. Kích hoạt đèn nhịp nền theo vùng tay trái / giữa / phải
    this.pulseX = horizontalAnchorFor(e.code);
    this.pulseStrong = descriptor.kind === "enter" || descriptor.kind === "shortcut";
    this.pulseLevel = descriptor.kind === "enter" ? 1.0 : descriptor.kind === "shortcut" ? 0.85 : 0.52;
    if (this.pulseEl) {
      this.pulseEl.style.setProperty("--kfx-x", `${this.pulseX}%`);
      this.pulseEl.classList.toggle("strong", this.pulseStrong);
      this.pulseEl.classList.toggle("recoil", descriptor.kind === "backspace");
    }
    this._ensureLoop();

    // 3. Đẩy phím 3D nổi thoáng qua
    this._spawnKeycap(descriptor);

    // 4. Hiệu ứng đặc biệt trên thẻ / ô nhập / thanh phím tắt
    if (descriptor.kind === "enter") {
      this._triggerCardSweep();
      this._flashHintKbd("enter");
    } else if (descriptor.kind === "backspace") {
      this._triggerInputRecoil();
    } else if (descriptor.hintKey) {
      this._flashHintKbd(descriptor.hintKey);
      if (descriptor.sweepCard) this._triggerCardSweep();
    }
  }

  _classifyKey(e) {
    const isQuiz = this.context === "quiz";
    const isLearn = this.context === "learn";

    // Enter
    if (e.key === "Enter" || e.code === "Enter" || e.code === "NumpadEnter") {
      return {
        kind: "enter",
        keys: ["↵ Enter"],
        badge: isLearn ? "Lật thẻ" : null,
        hintKey: isLearn ? "space" : "enter",
        countsForFlow: false,
      };
    }

    // Escape
    if (e.key === "Escape" || e.code === "Escape") {
      return {
        kind: "shortcut",
        keys: ["Esc"],
        badge: "Đóng",
        hintKey: "esc",
        countsForFlow: false,
      };
    }

    // Backspace
    if (e.key === "Backspace" || e.code === "Backspace") {
      return {
        kind: "backspace",
        keys: ["⌫"],
        badge: null,
        hintKey: null,
        countsForFlow: true,
      };
    }

    // Phím tắt Alt+... trong Quiz
    if (isQuiz && e.altKey) {
      if (e.code === "KeyK") return { kind: "shortcut", keys: ["Alt", "K"], badge: "Đã biết", hintKey: "alt-k", countsForFlow: false };
      if (e.code === "KeyX") return { kind: "shortcut", keys: ["Alt", "X"], badge: "Không nhớ", hintKey: "alt-x", countsForFlow: false };
      if (e.code === "KeyR") return { kind: "shortcut", keys: ["Alt", "R"], badge: "Đọc to", hintKey: "alt-r", countsForFlow: false };
      if (e.code === "KeyZ") return { kind: "shortcut", keys: ["Alt", "Z"], badge: "Hoàn tác", hintKey: "alt-z", countsForFlow: false };
    }

    // Phím tắt trong màn Học từ mới (Learn)
    if (isLearn && !e.metaKey && !e.ctrlKey) {
      if (e.code === "Space") return { kind: "shortcut", keys: ["Space"], badge: "Lật thẻ", hintKey: "space", sweepCard: true, countsForFlow: false };
      if (e.key === "ArrowLeft") return { kind: "shortcut", keys: ["←"], badge: "Thẻ trước", hintKey: "left", countsForFlow: false };
      if (e.key === "ArrowRight") return { kind: "shortcut", keys: ["→"], badge: "Thẻ sau", hintKey: "right", countsForFlow: false };
      if (e.code === "KeyR") return { kind: "shortcut", keys: ["R"], badge: "Đọc từ", hintKey: "r", countsForFlow: false };
      if (e.code === "KeyE") return { kind: "shortcut", keys: ["E"], badge: "Đọc ví dụ", hintKey: "e", countsForFlow: false };
      if (e.code === "KeyK") return { kind: "shortcut", keys: ["K"], badge: "Đã biết", hintKey: "k", countsForFlow: false };
    }

    // Không chặn phím tắt trình duyệt Cmd/Ctrl
    if (e.metaKey || e.ctrlKey) return null;

    const lbl = printableLabelFromEvent(e);
    if (!lbl) return null;

    return {
      kind: "char",
      keys: [lbl],
      badge: null,
      hintKey: null,
      countsForFlow: true,
    };
  }

  _spawnKeycap({ kind, keys, badge }) {
    if (!this.trailEl) return;

    // Giới hạn tối đa 6 cụm phím đang nổi cùng lúc ở đáy trung tâm để luôn gọn, đối xứng
    while (this.trailEl.children.length >= 6) {
      this.trailEl.firstElementChild?.remove();
    }

    const item = document.createElement("div");
    const isHot = this.flow >= 0.45 && kind === "char";
    item.className = `kfx-entry kind-${kind}${isHot ? " is-flow" : ""}`;

    const capGroup = document.createElement("div");
    capGroup.className = "kfx-cap-group";

    keys.forEach((k, idx) => {
      if (idx > 0) {
        const plus = document.createElement("span");
        plus.className = "kfx-plus";
        plus.textContent = "+";
        capGroup.appendChild(plus);
      }
      const cap = document.createElement("span");
      cap.className = `kfx-cap${k.length > 2 ? " wide" : ""}`;
      cap.textContent = k;
      capGroup.appendChild(cap);
    });

    item.appendChild(capGroup);

    if (badge) {
      const tag = document.createElement("span");
      tag.className = "kfx-badge";
      tag.textContent = badge;
      item.appendChild(tag);
    }

    // Vòng sóng lan nhẹ cho Enter & phím tắt
    if ((kind === "enter" || kind === "shortcut") && !this.reducedMotion) {
      const ring = document.createElement("span");
      ring.className = "kfx-ring";
      item.appendChild(ring);
    }

    this.trailEl.appendChild(item);

    const ttl = kind === "shortcut" || kind === "enter" ? 1780 : kind === "backspace" ? 1380 : 1480;
    setTimeout(() => item.remove(), ttl + 80);
  }

  _triggerCardSweep() {
    if (this.reducedMotion) return;
    // Chờ 1 microtask phòng trường hợp Enter làm app render lại thẻ mới ngay lập tức
    requestAnimationFrame(() => {
      const card = document.querySelector(".flip-card");
      if (!card) return;
      card.classList.remove("kfx-sweep");
      // Force reflow để khởi động lại animation mượt ngay cả khi bấm Enter liên tiếp
      void card.offsetWidth;
      card.classList.add("kfx-sweep");
      clearTimeout(card._kfxSweepTimer);
      card._kfxSweepTimer = setTimeout(() => card.classList.remove("kfx-sweep"), 1020);
    });
  }

  _triggerInputRecoil() {
    if (this.reducedMotion) return;
    const inp = document.getElementById("quiz-answer-input");
    if (!inp) return;
    inp.classList.remove("kfx-recoil");
    void inp.offsetWidth;
    inp.classList.add("kfx-recoil");
    clearTimeout(inp._kfxRecoilTimer);
    inp._kfxRecoilTimer = setTimeout(() => inp.classList.remove("kfx-recoil"), 380);
  }

  _flashHintKbd(hintKey) {
    requestAnimationFrame(() => {
      const nodes = document.querySelectorAll(`[data-kfx-key="${hintKey}"]`);
      nodes.forEach((el) => {
        el.classList.remove("kfx-kbd-hit");
        void el.offsetWidth;
        el.classList.add("kfx-kbd-hit");
        clearTimeout(el._kfxHitTimer);
        el._kfxHitTimer = setTimeout(() => el.classList.remove("kfx-kbd-hit"), 720);
      });
    });
  }

  _ensureLoop() {
    if (this.rafId) return;
    this.lastFrame = performance.now();
    const tick = (now) => {
      const dt = Math.min(0.1, (now - this.lastFrame) / 1000);
      this.lastFrame = now;

      // Dọn các mốc thời gian cũ hơn 2.8 giây
      const cutoff = now - 2800;
      while (this.timestamps.length && this.timestamps[0] < cutoff) {
        this.timestamps.shift();
      }

      // Tính tốc độ gõ mục tiêu: 0 khi < 2 phím, đạt 1.0 khi >= 12 phím trong 2.8s
      const count = this.timestamps.length;
      const targetFlow = count <= 1 ? 0 : Math.min(1, (count - 1) / 11);

      // Nội suy mượt, chậm rãi hơn để ánh sáng thở êm thay vì chớp gắt
      const lerpRate = targetFlow > this.flow ? 4.2 : 1.4;
      this.flow += (targetFlow - this.flow) * Math.min(1, dt * lerpRate);
      if (this.flow < 0.005 && targetFlow === 0) this.flow = 0;

      // Hạ dần nhịp sáng nền chậm rãi
      this.pulseLevel = Math.max(0, this.pulseLevel - dt * (this.pulseStrong ? 1.15 : 1.55));
      if (this.pulseLevel === 0) this.pulseStrong = false;

      // Xuất biến CSS cho Flow glow + đèn nhịp nền
      document.documentElement.style.setProperty("--flow", this.flow.toFixed(3));
      if (this.pulseEl) {
        const combined = Math.min(1, this.pulseLevel + this.flow * 0.42);
        this.pulseEl.style.setProperty("--kfx-pulse", combined.toFixed(3));
      }
      if (this.flowEl) {
        this.flowEl.classList.toggle("visible", this.flow >= 0.24);
        this.flowEl.classList.toggle("hot", this.flow >= 0.65);
        this.flowEl.style.setProperty("--flow-local", this.flow.toFixed(3));
      }

      if (this.flow > 0 || this.pulseLevel > 0) {
        this.rafId = requestAnimationFrame(tick);
      } else {
        this.rafId = null;
      }
    };
    this.rafId = requestAnimationFrame(tick);
  }
}
