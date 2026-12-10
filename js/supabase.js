// Client tối giản cho Supabase (Auth email + mật khẩu, PostgREST, Edge Functions) — khớp SupabaseClient.swift v1.13.
// Không cần thư viện ngoài; dùng khoá publishable qua header `apikey` và JWT người dùng qua `Authorization`.

const SESSION_KEY = "vocab.supabase.session";

export class APIError extends Error {
  constructor(type, status, body) {
    super(APIError.describe(type, status, body));
    this.type = type;
    this.status = status;
    this.body = body;
  }

  static describe(type, status, body = "") {
    if (type === "noSession") return "Bạn cần đăng nhập lại";
    if (body.includes("invalid_credentials")) return "Sai email hoặc mật khẩu";
    if (body.includes("user_already_exists")) return "Email này đã có tài khoản, hãy đăng nhập";
    if (body.includes("email_not_confirmed")) return "Bạn cần bấm link xác nhận trong email trước";
    if (body.includes("weak_password")) return "Mật khẩu quá yếu (tối thiểu 6 ký tự)";
    return `Lỗi máy chủ ${status}: ${body.slice(0, 200)}`;
  }

  get isPermanentClientError() {
    return (
      this.type === "http" &&
      this.status >= 400 &&
      this.status < 500 &&
      ![401, 403, 408, 429].includes(this.status)
    );
  }
}

export class SupabaseClient {
  constructor(baseURL, anonKey) {
    this.baseURL = baseURL.replace(/\/+$/, "");
    this.anonKey = anonKey;
    this.session = null;
    this._refreshPromise = null;
    try {
      const raw = localStorage.getItem(SESSION_KEY);
      if (raw) this.session = JSON.parse(raw);
    } catch {
      this.session = null;
    }
  }

  _persist() {
    try {
      if (this.session) localStorage.setItem(SESSION_KEY, JSON.stringify(this.session));
      else localStorage.removeItem(SESSION_KEY);
    } catch {
      // Bỏ qua nếu trình duyệt chặn storage
    }
  }

  _storeSession(r) {
    if (!r?.access_token || !r?.refresh_token || !r?.user?.id) {
      throw new Error("missing_session_fields");
    }
    this.session = {
      accessToken: r.access_token,
      refreshToken: r.refresh_token,
      expiresAt: Date.now() + (r.expires_in ?? 3600) * 1000,
      userId: r.user.id,
      email: r.user.email ?? null,
    };
    this._persist();
  }

  async signIn(email, password) {
    const data = await this.send("POST", "auth/v1/token", {
      query: { grant_type: "password" },
      body: { email, password },
      auth: false,
    });
    this._storeSession(data);
  }

  async signUp(email, password) {
    const data = await this.send("POST", "auth/v1/signup", {
      body: { email, password },
      auth: false,
    });
    try {
      this._storeSession(data);
      return true;
    } catch {
      return false;
    }
  }

  signOut() {
    this.session = null;
    this._refreshPromise = null;
    this._persist();
  }

  // Gom mọi lời gọi làm mới token đồng thời vào 1 promise duy nhất để tránh xoay vòng refresh token gây đăng xuất.
  refreshSession() {
    if (this._refreshPromise) return this._refreshPromise;
    const refresh = this.session?.refreshToken;
    if (!refresh) return Promise.reject(new APIError("noSession", 401, ""));
    let p;
    p = (async () => {
      try {
        const data = await this.send("POST", "auth/v1/token", {
          query: { grant_type: "refresh_token" },
          body: { refresh_token: refresh },
          auth: false,
        });
        this._storeSession(data);
      } catch (err) {
        if (err instanceof APIError && err.type === "http" && err.status >= 400 && err.status < 500) {
          this.session = null;
          this._persist();
          throw new APIError("noSession", 401, "");
        }
        throw err;
      }
    })().finally(() => {
      if (this._refreshPromise === p) this._refreshPromise = null;
    });
    this._refreshPromise = p;
    return p;
  }

  async accessToken() {
    if (!this.session) throw new APIError("noSession", 401, "");
    if (this.session.expiresAt - Date.now() < 60_000) {
      await this.refreshSession();
    }
    if (!this.session?.accessToken) throw new APIError("noSession", 401, "");
    return this.session.accessToken;
  }

  async select(table, query = {}) {
    return (await this.send("GET", `rest/v1/${table}`, { query })) || [];
  }

  // Phân trang từng 1.000 dòng (Supabase giới hạn tối đa 1.000 dòng/lần đọc).
  async selectAll(table, query = {}, pageSize = 1000) {
    const rows = [];
    while (true) {
      const page = await this.select(table, {
        ...query,
        limit: String(pageSize),
        offset: String(rows.length),
      });
      rows.push(...page);
      if (page.length < pageSize) return rows;
    }
  }

  async insert(table, rows) {
    await this.send("POST", `rest/v1/${table}`, {
      query: { on_conflict: "id" },
      body: rows,
      prefer: "resolution=ignore-duplicates,return=minimal",
    });
  }

  async update(table, id, values) {
    await this.send("PATCH", `rest/v1/${table}`, {
      query: { id: `eq.${String(id).toLowerCase()}` },
      body: values,
      prefer: "return=minimal",
    });
  }

  async rpc(fn, params) {
    await this.send("POST", `rest/v1/rpc/${fn}`, {
      body: params,
      prefer: "return=minimal",
    });
  }

  async invoke(fn, body, timeoutMs = 20_000) {
    return this.send("POST", `functions/v1/${fn}`, { body, timeoutMs });
  }

  async send(method, path, { query = null, body = null, prefer = null, auth = true, timeoutMs = 30_000, retried = false } = {}) {
    let url = `${this.baseURL}/${path.replace(/^\/+/, "")}`;
    if (query) {
      const qs = Object.entries(query)
        .filter(([, v]) => v !== undefined && v !== null)
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
        .join("&");
      if (qs) url += `?${qs}`;
    }
    const headers = {
      apikey: this.anonKey,
      "Content-Type": "application/json",
    };
    if (auth) {
      headers.Authorization = `Bearer ${await this.accessToken()}`;
    }
    if (prefer) headers.Prefer = prefer;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res;
    try {
      res = await fetch(url, {
        method,
        headers,
        body: body !== null ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
    } catch (err) {
      if (err?.name === "AbortError") throw new Error("Hết thời gian chờ máy chủ");
      throw new Error("Không kết nối được mạng");
    } finally {
      clearTimeout(timer);
    }

    if (res.status === 401 && auth && !retried) {
      await this.refreshSession();
      return this.send(method, path, { query, body, prefer, auth, timeoutMs, retried: true });
    }

    const text = await res.text();
    if (!res.ok) throw new APIError("http", res.status, text);
    if (!text) return null;
    return JSON.parse(text);
  }
}
