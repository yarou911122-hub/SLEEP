# 睡眠門診個案管理系統 V2.7

醫護端操作原型（僅限虛構資料），採用 Node.js、原生 HTML/CSS/JavaScript 和 Neon PostgreSQL。

## 這版更新

- 工作首頁、個案管理、回診管理：保留三個日常操作頁面。
- 個案詳細資料單頁整合基本資料、回診安排、LINE 聯繫進度；歷史紀錄預設收合。
- 手動收案、查詢、回診日期與欄位防呆、人工聯繫、表單通知／人工確認及待辦同步。
- 日期及時鐘依 Asia/Taipei 自動更新，不重新載入表單。過去未完成的回診顯示已逾期。
- 既有資料、已刪除個案的可復原標記及資料庫欄位相容；新的個案詳細欄位沿用 JSONB metadata。
- 尚未串接 LINE API、院內系統及正式表單；不提供模擬問卷網址或自動發送。

## Render 部署

沿用現有服務的 GitHub 目錄 `sleep-clinic-v1`，Node.js >=20。
Build Command: `npm ci`；Start Command: `node server.js`（Render 自動注入環境變數）。
保留既有環境變數 `DATABASE_URL`、`ADMIN_PASSWORD`（正式環境需至少 16 字元）及原網站 URL 設定；勿將憑證提交至 GitHub。
既有 schema_version=2 時不執行資料遷移或重設。
`GET /healthz` 為健康檢查，`GET /readyz` 額外檢查既有資料庫結構是否可讀，回傳版本及連線狀態，不包含個案資料。

## 本機開發

`npm ci`，建立個人的 .env 並指向獨立測試資料庫，執行 `npm start`。
`node --test tests/*.test.js` 執行單元與模擬 API 測試；不會寫入正式 Neon。
目前 22 項測試通過。實際部署狀態以 Render 和 /readyz 為準。

本系統仍是原型，不應輸入真實醫療資料；正式身分驗證、角色權限、備份、稽核與院方安全評估需另行完成。
