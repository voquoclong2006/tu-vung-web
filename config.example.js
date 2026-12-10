// Copy file này thành web/config.js rồi điền URL + khoá publishable (giống Supabase.plist).
// Không commit web/config.js. Nếu thiếu file này, web chạy chế độ demo (hoặc tự nhập URL/key ở màn hình đăng nhập).
window.VOCAB_CONFIG = {
  supabaseUrl: "https://xxxxxxxx.supabase.co",
  supabaseAnonKey: "",
};
