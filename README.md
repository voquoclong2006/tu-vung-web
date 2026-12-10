# Từ Vựng · Bản Web cho máy tính

Bản Web tĩnh đồng bộ dữ liệu trực tiếp với app iOS "Từ Vựng" qua Supabase (Auth email + mật khẩu, bảng `words`/`attempts` có RLS, AI chấm nghĩa).

- **Link học online**: https://voquoclong2006.github.io/tu-vung-web/
- **Chạy cục bộ**: `./serve.sh` (mở `http://127.0.0.1:4173`)
- **Chạy kiểm thử logic**: `node --test test/core.test.mjs`

## Phím tắt máy tính
- `Enter`: Kiểm tra đáp án / sang câu tiếp theo
- `Space`: Lật thẻ trong "Học từ mới"
- `←` / `→`: Chuyển thẻ trước / sau
- `Alt+K`: Đánh dấu "Đã biết" · `Alt+Z`: Hoàn tác · `Alt+X`: Không nhớ · `Alt+R`: Đọc to
- `Esc`: Đóng màn hiện tại

## Cấu hình deploy
Repo không commit `config.js`. Workflow `.github/workflows/deploy-pages.yml` tự tạo `config.js` lúc deploy từ 2 GitHub Secrets: `SUPABASE_URL` và `SUPABASE_ANON_KEY` (khoá publishable).
