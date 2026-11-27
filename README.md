# LumiNote Pro v2.0 — ColorNote 付費版 × iOS 筆記 雲端旗艦版

結合 **ColorNote 付費版** 與 **iOS 筆記 (Apple Notes)** 頂尖體驗的跨裝置雲端筆記 PWA（Progressive Web App），零外部套件依賴，原生使用 Node.js 22+ 內建 `node:sqlite` 與 Web Crypto `AES-256-GCM`。

## 核心功能一覽

### 1. ColorNote 付費版精髓
- **9 色經典便利貼主題**：經典黃、珊瑚紅、暖陽橘、薄荷綠、天空藍、薰衣草、玫瑰粉、霧灰、純淨白（淺色 / 深色模式雙重 WCAG AA 對比度調校）
- **彩色便條牆（Grid View）** 與頂部一鍵顏色篩選列
- **拖曳待辦清單（Checklist Engine）**：完成進度條、Enter 快速新增、HTML5 拖曳排序、已完成自動沉底、一鍵取消勾選與清除已完成
- **互動式月曆視圖（Calendar View）**：依日期檢視與建立筆記，支援不重複 / 每日 / 每週 / 每月提醒通知

### 2. iOS 筆記極致排版與專業工具
- **經典三欄式桌面介面**（資料夾欄 / 時間分組列表 / 編輯器）與行動端流暢導覽堆疊
- **豐富排版列**：H1/H2/H3 標題、粗斜底刪、螢光筆、引言、程式碼區塊、**可編輯表格**
- **4 種紙張紋理**：純淨、橫線筆記紙、方格紙、點陣紙
- **Apple Pencil / 觸控手繪塗鴉畫板**（鋼筆、螢光筆、橡皮擦、復原）
- **🎙️ 語音轉文字筆記（Speech-to-Text）**：支援繁體中文 / English / 日本語，文字模式即時輸入段落，清單模式自動拆分為待辦項目
- **📷 iOS 文件掃描增強器**：支援手機拍照或選圖，內建黑白文件、灰階高對比、白板去黃、彩色原圖濾鏡 + 對比/亮度/90° 旋轉
- **📥 PDF / Markdown / TXT 智慧匯入**：純 JS 擷取 PDF 文字並完整保存 PDF 附件卡片，自動將 Markdown `- [ ]` 清單轉為 ColorNote 清單
- **🔗 共用協作與分享連結**：
  - 雲端伺服器公開檢視頁 `/s/:token`（含瀏覽計數、有效期限、撤銷連結與一鍵複製副本）
  - 免伺服器離線壓縮分享網址 `#share=...`（原生 `CompressionStream` Deflate 壓縮）
- **智慧 `#標籤` 自動歸類**、30 天最近刪除垃圾桶、封存、專注寫作模式、版本歷史時光機與 **AES-256-GCM 端對端筆記加密鎖定**

### 3. 五大雲端儲存與同步方案
1. **自架 SQLite 雲端同步伺服器**（內建 `/api/sync`，含 JWT 驗證、雙向增量同步、雙裝置衝突副本自動保留與 50 版雲端快照）
2. **Supabase PostgreSQL 雲端同步**（套用 `deploy/supabase-schema.sql`，含 Row-Level Security）
3. **Firebase Auth + Realtime Database 同步**（套用 `deploy/firebase-rules.json`）
4. **Google Drive 雲端硬碟同步**（瀏覽器端 REST v3 API + 伺服器端自動化備份腳本 `scripts/sync-gdrive.sh`）
5. **GitHub Gist 個人雲端** + AES-256 加密 JSON 完整備份還原

---

## 本機啟動與測試

```bash
# 需要 Node.js >= 22.5
npm start
# 預設監聽 http://localhost:3456

# 執行 11 項完整整合測試（Auth / Delta Sync / 衝突保留 / 版本還原 / 分享連結）
npm test
```

## 雲端一鍵部署

- **Render**：直接使用內建 `render.yaml` Blueprint 建立 Web Service（含 1GB SQLite 持久磁碟）
- **Fly.io**：執行 `fly launch`（已內建 `fly.toml` 與 `/app/data` 持久卷）
- **Railway**：匯入 GitHub Repo 自動偵測 `railway.json` 與 `Dockerfile`
- **Docker 自架**：
  ```bash
  docker build -t luminote-pro .
  docker run -d -p 3456:3456 -v luminote_data:/app/data -e JWT_SECRET="your-strong-secret" luminote-pro
  ```
