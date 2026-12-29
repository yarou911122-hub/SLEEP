# 睡眠門診個案管理系統 V2.7.5

醫護端操作原型（僅限虛構資料），採用 Node.js、原生 HTML/CSS/JavaScript 和 Neon PostgreSQL。

## 這版更新

- V2.7.5：個案詳細資料的基本資料、回診安排、LINE 聯繫進度標頭改為低彩度灰綠底、左側深綠細線與加粗標題；維持緊湊版面，歷史紀錄、操作流程及資料庫不變。

- V2.7.4：個案結案前如有未完成的回診或待辦，顯示數量並要求人工勾選確認，既有回診、待辦、資料完全保留。新增或修改回診時檢查同一個案、同日期、同時間的未取消回診；允許已取消時段重新預約、不同個案同時看診及既有歷史紀錄。前後端皆執行防呆檢核，不更改資料庫結構。

- V2.7.3：首頁預設顯示全部未完成待辦，標明逾期、今日到期、尚未到期；已暫停的表單待辦保留原資訊並排在一般待辦之後。LINE 聯繫進度仍保留五個作業項目，表單通知與確認暫停，舊表單紀錄僅供查閱。API 亦阻止一般表單異動，資料庫結構維持不變。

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
V2.7.2 啟動後自動為既有 10 張資料表、76 個欄位加入中文 COMMENT 註解；不改英文名稱、欄位類型、記錄或 schema_version。既有說明保留，重複啟動不重寫已完成的註解。
`GET /healthz` 為健康檢查，`GET /readyz` 額外檢查既有資料庫結構是否可讀，回傳版本、連線狀態及中文註解完成數量，不包含個案資料。

## 本機開發

`npm ci`，建立個人的 .env 並指向獨立測試資料庫，執行 `npm start`。
`node --test tests/*.test.js` 執行單元與模擬 API 測試；不會寫入正式 Neon。
目前 35 項測試通過。實際部署狀態以 Render 和 /readyz 為準。

本系統仍是原型，不應輸入真實醫療資料；正式身分驗證、角色權限、備份、稽核與院方安全評估需另行完成。


## 中文資料字典

所有中文表名與欄名說明集中於 `database-comments.js`。English identifiers remain unchanged.

| 英文資料表 | 中文用途 |
| --- | --- |
| cases | 個案基本資料 |
| visits | 回診紀錄 |
| records | 諮詢與追蹤紀錄 |
| assessments | 評估表單紀錄（人工通知及確認） |
| tasks | 工作待辦 |
| line_contacts | LINE 人工聯繫紀錄 |
| audit_logs | 系統操作紀錄 |
| users | 使用者帳號及驗證資料 |
| sleep_clinic_demo_state | 系統狀態及額外個案中繼資料 |
| clinic_backup_v1 | 首次遷移前的舊版快照（非即時備份） |

在 Neon SQL Editor 執行以下僅查詢結構的 SQL，即可查看資料表及欄位中文註解，不會讀取個案資料：

```sql
SELECT c.relname AS "資料表", obj_description(c.oid, 'pg_class') AS "資料表中文說明",
       a.attname AS "欄位", col_description(c.oid, a.attnum) AS "欄位中文說明"
FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid
WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
  AND a.attnum > 0 AND NOT a.attisdropped
ORDER BY c.relname, a.attnum;
```
