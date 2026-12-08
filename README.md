# 台股當沖即時目標價儀表板 (`twse-daytrade-dashboard`)

專為台股盤中當沖與目標價監控打造的全端 TypeScript 暗色交易終端，開箱即內建台股 Tick-Accurate 盤中模擬引擎，並完整整合 **富果 Fugle MarketData v1.0**（REST + WebSocket）即時行情。

## 核心功能
- **雙模式即時行情切換**：
  - **模擬盤中 DEMO（預設）**：免 API Key，內建 8+ 檔指標台股（`2330`、`2317`、`2454`、`2603`、`2382`、`3231`、`2303`、`3017`），支援 1x / 2x / 5x 倍速、暫停／重設與單鍵「模擬觸發目標價」。
  - **富果即時 LIVE（Fugle MarketData v1.0）**：於「設定 / 富果 API」輸入 API Key（或啟動時設定 `FUGLE_API_KEY` 環境變數），金鑰**僅存於後端記憶體、不寫入磁碟、不回傳明文**；自動管理 Free 方案 5 檔 WebSocket `aggregates` 訂閱插槽，超額個股自動切換至節流 REST 輪詢。
- **多組目標價與邊緣觸發警示**：
  - 支援做多進場、放空進場、停利目標、停損價位、突破壓力、跌破支撐、自訂警示。
  - 自動依 **TWSE 六級升降單位（Tick Size）** 對齊加減檔位，即時顯示距離（元 / % / 檔數）、逼近條與漲跌停越界提醒。
  - 觸發時同步推送浮動 Toast、Web Audio 警示音（可靜音）、列表閃爍與可確認／重啟（Re-arm）的警示紀錄。
- **盤中走勢圖與最佳五檔**：SVG 即時分時價 + VWAP 均價線 + 水平目標價標註線；最佳五檔委買／委賣量價比、市價單（`price === 0`）標註與目標價檔位高亮。
- **當沖損益試算 & v6 風控守門員**：整張（1,000 股）做多／放空淨損益、券商折數與最低 20 元手續費、當沖 0.15% / 一般 0.30% 證交稅切換、損益兩平價、淨風報比（Net R:R）與 v6 紀律檢查。
- **盤前觀察清單匯入／匯出**：直接相容 `twse-premarket-brief` 的 `watchlist_YYYY-MM-DD.json` 格式。

## 快速啟動

```bash
cd /home/antigravity/twse-daytrade-dashboard
npm install
npm run build

# 啟動伺服器（預設 PORT=3001，可選填 FUGLE_API_KEY）
PORT=3001 npm run start
```

## 測試驗證

```bash
# 單元與整合測試（86 項）
npm test

# 端對端測試（Tiers 1–4 共 150 項）
/home/antigravity/.venv/bin/python e2e/run_e2e.py --all
```
