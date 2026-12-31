# 規則帳本

本檔為套件設計與開發階段之規則帳本(藍圖),為要求程式碼須長成什麼樣,或由規格產出之測試(項目/說明/流程)有哪些,包含軸、單一擁有者、已知限制、破壞性變更紀錄,以及對應是哪些測試檔案或指令等,由agent自行編列、擴充與維護.當前已做到哪些記於`sgud/state/state.md`.過長時依類型拆為`rulebook_<類型>.md`,本檔只留索引.

## 分冊索引

2026-12-26 起依類型分冊(只搬移,條號、節號、標題與內容不變).他處所引之「rulebook.md 之某條」依下表找到所在之檔.新增規則時編號續用、寫入所屬分冊,並更新本表.

| 檔 | 內容 | 條號或節 |
|---|---|---|
| `rulebook.md`(本檔) | 總說明、時間欄位與日期處理(R-TM、R-MLST)、失敗訊息不回顯輸入值(R-MSG)、變更紀錄 | 〈時間欄位與日期處理〉、〈失敗訊息不回顯輸入值〉、〈變更紀錄〉 |
| `rulebook_transfer.md` | 本機端列舉層數(R-LV)、下載(R-DL)、上傳(R-UL)〔2026-12-30 續拆:R-LS 移至 `rulebook_listing.md`〕 | 〈本機端檔案列舉之層數〉、〈下載〉、〈上傳〉 |
| `rulebook_listing.md` | FTP 列舉之解析與結果(R-LS)、不支援 MLST 之伺服器(R-MLST-02)、列舉結果之同名與不能送回之名稱(R-SN-05、R-SN-06) | 〈列舉之解析、同名與種類〉、〈FTP 列舉之結果〉 |
| `rulebook_path.md` | 送上伺服器之字串(R-ARG)、伺服器回報之名稱成為路徑(R-SN、R-LK)、本機路徑(R-FS) | 〈送上伺服器之字串檢查〉、〈伺服器回報之名稱成為路徑〉 |
| `rulebook_conn.md` | 連線生命週期與逾時(R-CN)、SFTP 函式庫依賴(R-DEP)、單次呼叫 opt 與建構設定之讀取(R-OPT) | 〈連線生命週期、逾時、重新連線與路徑〉、〈SFTP 函式庫之載入與內部行為依賴〉、〈單次呼叫 opt 與建構設定之讀取〉 |

## 時間欄位與日期處理(FTP 與 SFTP)

需求出處:使用者 2026-12-03 裁示(排程第 846 項:日期處理優先用 wsemi 之日期函數;`dayjs` 由 wsemi 統一提供,見跨套件規格〈自有套件之共用依賴宣告〉二);2026-12-04 主控裁定(第 846 項補輪):無法解析之時間值一律回 `''`、`MLST` 事實依 RFC 3659 解析;排程第 866 項(2026-12-04,wsemi 1.9.98 提供 `date2str`):本機時間字串改經 wsemi,不再直接匯入 `dayjs`.本庫無曆法運算;時間處理只有回傳欄位之字串化.單一擁有者:`src/timeField.mjs`(`ms2time`、`listMs2time`、`modify2time`);`MLST` 事實解析之單一擁有者:`src/parseMlst.mjs`.

| 規則 | 內容 | 站點全集與盤點 | 測試 |
|---|---|---|---|
| R-TM-01 時間欄位之格式與無法解析 | `ls`、`stat` 回傳之 FTP `mtime`、SFTP `atime`／`mtime` 為該時刻之主機本機時間字串 `YYYY-MM-DDTHH:mm:ss±HH:mm`,一律由 wsemi `date2str` 產出:偏移取最接近之整分(不是 15 分),時刻欄位依該偏移換算,故字串所指時刻即該時刻(至秒);**無法解析者一律 `''`**(無 `modify`、非 `time-val`、欄位超出範圍、SFTP 伺服器未回報時間屬性、列表時刻解析不出、轉本機後年份超出 0000～9999);只有有限數字可交給 `date2str`(它另收數字字串與 `Date` 物件,本庫之 `ms2time`、`listMs2time` 一律以 `Number.isFinite` 擋下).FTP 之 `ls` 取伺服器列表時刻視為格林威治時間:`listMs2time` 以本機 getter 取回 `parse-listing` 解析出之本機欄位、以 `setUTCFullYear`／`setUTCHours` 寫成 UTC 時刻(**只轉寫欄位,無曆法運算**;屬函數歸屬規格之自寫例外——wsemi 無「取本機時鐘欄位」之函數,`date2str` 之欄位依整分偏移換算、於含秒之歷史偏移與列表字串差至多 30 秒,不得用於此;見 `feedback.md` 第 27 列),欄位之本機年份超出 0000～9999 者回 `''` | `git grep -nE "ms2time\(\|listMs2time\(\|modify2time\(" -- src`(2026-12-04:`timeField` 之定義 3 與內部呼叫 2;`CoreFTP` 之 `ftpLs`(`listMs2time`)1、`statOn`(`modify2time`)1;`CoreSFTP` 之 `ftpLs`、`statOn`(`ms2time`)各 2);`git grep -nE "date2str\(" -- src` 應只有 `timeField.mjs` 之 `ms2time` 1 處;`git grep -nE "setUTC\|getFullYear\|getHours" -- src` 應只在 `timeField.mjs` 之 `listMs2time` | `test/unit-time-field.test.mjs`(含 6 個偏移非 15 分倍數之時區子行程,以 `getTimezoneOffset` 斷言歷史偏移生效)、`test/api-time-fields.test.mjs`(真實 `WFtp` 經假 FTP／SFTP 伺服器,6 個時區各以子行程 `env.TZ` 指定並斷言生效,含地方平時之 `MLST` 與列表時刻;SFTP 缺屬性以 `fakeSftpServer` 之 `hooks.attrs` 模擬) |
| R-TM-02 `MLST` 之 `modify` 為 UTC | `modify`(RFC 3659 `time-val`:14 位數字,可接小數秒)逐欄組成 `…+00:00`,經 wsemi `timeTZ2ms` 轉為毫秒(無效回 `null`),**不得經主機本機時間**(否則落在本機夏令空窗、整日跳過之時刻偏移,年份 0000～0099 對映為 19xx);秒值 `60` 只於 `23:59` 之閏秒有效,視為次一秒.組字串自寫(只是把 `time-val` 之欄位寫成 ISO 形式,無曆法運算;`timeTZ2offset` 是換固定偏移,不取本機時間,不適用) | `git grep -n "timeTZ2ms(" -- src` 應只在 `timeField.mjs`(1 處,`modify2time`) | 同上.修前紅(上一輪版本對本輪測試):轉本機年份 10000 之 3 時區案、無法解析案、SFTP 缺屬性案、`MLST` 事實 5 案紅;單元兩檔載入失敗(模組不存在).變異(2026-12-04,鏡像根單點植入,跑 4 個本輪測試檔)27 項,26 被殺、1 等價(多放行 12 位值時秒欄為 `undefined`,`istimeTZ` 拒收;隨機 20 萬筆 0 差).有效值對拍上一輪版本(6 時區):`ls`、`stat` 各 32 萬筆與 SFTP 6 萬筆 0 差.2026-12-18 由 `istimeTZ`+`Date.parse` 改用 `timeTZ2ms`,22742 值 × 7 時區逐值相同 |
| R-TM-03 `dayjs` 不自行宣告、`src` 不匯入 | `package.json` 之 `dependencies`、`devDependencies` 不列 `dayjs`;`src` 不得匯入 `dayjs`(第 866 項起;時間字串一律經 wsemi `date2str`),日期之曆法運算一律用 wsemi 函數,不自寫;wsemi 依賴下限 `^1.9.98`(`date2str` 起始版本) | `git grep -nE "\"dayjs\"" -- package.json` 應為 0 處;`git grep -n "dayjs" -- src` 應為 0 處 | 乾淨目錄安裝打包檔之驗證(2026-12-04,第 866 項,解析守門):`dist`(不再內嵌 `dayjs`)與 `src` 兩進入點於兩時區輸出相同;移除乾淨目錄之 `dayjs` 後再跑結果相同 |
| R-MLST-01 事實解析依 RFC 3659 | 資料列為 `SP [facts] SP pathname`;只取 facts 部分(結束於第一個「; 」),狀態列(帶回覆碼者)與 pathname 不當事實;寬容資料列帶回覆碼前綴與無前導空白;事實名稱與 `type` 值不分大小寫,位置不拘;同名事實重複而值相同取該值、**值不同視為缺**;`isFolder`=`type` 為 `dir`、`isFile`=`type` 為 `file`(`cdir`、`pdir`、`OS.…` 皆非) | `git grep -n "parseMlst(" -- src` 應為 `CoreFTP.mjs` 5 處(`hasFolder`、`isNotFolder`、`statOn`、上傳 adapter 之 `isFile` 與 `look`)與定義 1;`git grep -nE "indexOf\('type=" -- src` 應為 0 | `test/unit-parse-mlst.test.mjs`(22 案)、`test/api-mlst-facts.test.mjs`(3 個呼叫點與 `isFile`／`isFolder`／`download`,真實 `WFtp` 經假伺服器) |

第 866 項之盤點:改前(`dayjs`)對改後之對拍(19 時區子行程 × 隨機時刻、偏移轉換點、年份邊界、非法值;偏移獨立取自 `Intl` 之 `longOffset`):`ms2time` 396124 筆、`listMs2time` 342000 筆、`modify2time` 285152 筆;差異**只出現於輸出時刻之偏移非 15 分整倍數**者(改前 `dayjs` 之捨入缺陷),改後非空輸出所指時刻恆為理想時刻(至秒;`listMs2time` 之理想時刻 = 列表毫秒數 + 其本機偏移);對拍工具以 5 種植入錯誤自驗皆判出.變異 14 項全殺(含退回「取 `date2str` 前 19 字元」之寫法).修前紅:定稿測試對改前 `timeField.mjs` 之鏡像 15 紅、16 通過.

已知限制(不修):FTP `ls` 之時刻由 `parse-listing` 以主機本機時間解析列表字串,落在本機夏令空窗或整日跳過之列表時刻已偏移、不存在之日期進位、年份 `0000` 解為 `2000`,本庫取不回原字串;偏移含秒之歷史時期,年份 `0000` 邊界之取捨依 `date2str` 之整分偏移欄位(差不到 1 分鐘);`lodash-es` 於嚴格隔離之安裝佈局(非扁平 `node_modules`)下不在本套件可解析範圍.

## 失敗訊息不回顯輸入值

| 規則 | 內容 | 站點全集與盤點 | 測試 |
|---|---|---|---|
| R-MSG-01 固定訊息 | 依 dspec〈輸入參數之檢測機制〉V19、V20:輸入無效用 `invalid <名稱>: must be <種類>`(建構設定 `opt.hostname`/`opt.username`/`opt.password`、`opt.transportation`、`download`/`upload` 之 `fpRemote`/`fpLocal`),狀態類訊息只帶操作名與參數名(`ftpDownload: fpRemote is not a file` 等),不帶路徑與傳入值;伺服器回應與傳輸錯誤依 R-MSG-02 | src 內含空白之樣板字串只可內插程式常數與觀測值:`unit-error-messages` 之 `allowed` 清單 | `unit-error-messages`(含掃描器自測)、`api-error-echo` |
| R-MSG-02 伺服器回應與傳輸錯誤 | 需求出處:排程第 715 項(dspec〈輸入參數之檢測機制〉V20⑥、〈診斷輸出與遮罩〉D3).伺服器回應、SFTP／FTP 函式庫與本機檔案系統之錯誤以 `Error` 拒絕:`message` 為固定詞彙 `<操作>: <原因> (<code>)<後綴>`(`the server request failed`、`transfer failed`、`can not create the folder of fpRemote`,上傳另有傳輸後各步之原因,見 R-UL-02;傳輸類後綴 `, fpLocal is not changed`／`, fpRemote is not changed`),不帶路徑與伺服器原文;`code` 保留原值(FTP 回應碼、SFTP 狀態碼為數字,其餘為固定詞彙代碼字串,取不到 `UNKNOWN`);原錯誤置 `errOrigin`(經 wsemi `maskDiagErr` 遮密碼與 `帳號:密碼` 組合;單獨出現之帳號不遮);本套件自組之字串訊息原樣;`stat` 之 `{ err }` 仍帶伺服器原文(文件載明欄位,憑證遮罩).下載與上傳之傳輸直接用 ssh2(R-DL-12、R-UL-06),`code` 為伺服器之狀態碼或 Node 之錯誤代碼.傳輸中斷線者,兩協定之下載與上傳同形:`<操作>: transfer failed (<連線死因>), <目標> is not changed` 之 `Error`(連線於傳輸開始前中斷者仍為 R-CN-03 之固定字串).注意:經 ssh2-sftp-client 者(如 `list`、`mkdir`)無代碼之錯誤成為 `ERR_GENERIC_CLIENT`;其 `fastGet` 只取錯誤之文字重組,傳輸失敗之代碼一律成為 `ERR_GENERIC_CLIENT`,不得用於下載 | 單一擁有者 `src/genOpErr.mjs`(兩 Core 各建 1 個 `toOpErr`).站點:兩 Core 之 `mapErr`、下載傳輸之 `.catch`、上傳 adapter 之 `prepare`／`put`,FTP `ftpQuit` 之回應分支,兩 Core 之 `statOn`(轉 `errOrigin` 字串).盤點:`git grep -nE "genOpErr\(" -- src` 為兩 Core 各 1 處加定義;新增傳輸或伺服器呼叫之站點須經 `mapErr`(`req`／`reqOn`)或同法轉換;上傳流程之 `uploadViaTemp` 以參數 `toOpErr` 取得同一轉換函數(R-UL-02) | `test/api-error-code.test.mjs`、`api-error-echo`、三個上傳測試檔 |
| R-MSG-03 回傳值不含伺服器原文 | 需求出處:排程第 1355 項.伺服器回應之原文(可含帳號等任意文字)只出現於 `errOrigin`(經遮罩)與 `stat` 之 `{ err }`(文件載明欄位,遮罩),不得成為成功之回傳值:兩協定 `quit` 一律 resolve `'ok'`(改前 FTP 回 jsftp 之回應物件 `{ code, text, isMark, isError }`);`conn`、`ls`、`mkdir`、`cwd`、`upload`、`download`、同步之回傳值為本套件組出之值或解析後之資料,`pwd` 依協定為伺服器回覆之路徑資料 | `git grep -nE "quit', \(err\)" -- src` 應為 `CoreFTP.mjs` 1 處(`ftpQuit` 之回呼不取回應物件);兩協定 `ftpQuit` 之每個 resolve 分支為字串 `'ok'` | `api-ftp-flow`(伺服器回覆含帳密樣式原文者回傳值仍為 `'ok'`)、`api-ftp-conn`、`api-sftp-conn` |
| R-MSG-04 成敗不以錯誤值判斷 | 不得以 `.catch((err) => { errX = err })` 後之 `errX !== null` 判斷成敗:失敗值為 `null`、`undefined` 時會當成成功.改以 `.then` 之兩個分支、`{ ok, err }` 或旗標表示.站點可證明失敗值必為物件者(先經 `isReply` 或同等判斷)列於守門之允許表 | `unit-catch-assign` 以 AST 掃描全 `src`;允許 2 處:`CoreFTP` 之 `errSize`、`uploadViaTemp` 之 `errRename` | `unit-catch-assign`、`api-transfer-loss`(失敗值為 `null`、`undefined`) |

## 變更紀錄

| 日期 | 項 | 內容 | 行為改變 |
|---|---|---|---|
| 2026-12-31 | 外部審查所指之缺陷(第二批)、`syncToRemote` 之遠端資料夾不存在(回饋 #44) | 新增 R-FS-03;R-LS-04 增列舉被拒時之確認與判定表;R-CN-01(FTP 之 `conn` 含登入)、R-CN-04(`cwd` 之 `PWD` 逾時)、R-CN-08⑤(上傳之本機檔輪到時才查、`mkdir` 無事可做者仍排隊)、R-UL-07、R-FS-01、R-MLST-02、R-DEP-02 隨之更新.修前紅:新增案對改前 `src` 為 50 案紅,其餘為行為不變之對照;其後補之 9 案(`fdRemote` 以 `/` 結尾、上層清單不列出無權限之資料夾)另對補修前之版本驗,3 案紅 | 有,列 README〈Breaking changes〉之「Versions after 1.0.124」 |
| 2026-12-30 | 外部審查所指之缺陷 | 新增 R-CN-08、R-DL-13、R-DL-14、R-UL-09、R-LV-03、R-MSG-04 與分冊 `rulebook_listing.md`(R-LS-02～R-LS-04、R-MLST-02、R-SN-05、R-SN-06);R-CN-02、R-CN-04、R-CN-06、R-DEP-02、R-DL-09、R-DL-12、R-ARG-03、R-ARG-06、R-MLST-01、R-MSG-02 隨之更新.修前紅:定稿之 10 支新測試 145 案對改前 `src` 為 107 案紅,其餘為行為不變之對照 | 有,列 README〈Breaking changes〉:FTP 之操作依序執行、下載中斷線改為 `Error`、支援無 MLST 之伺服器、解析不出或同名之列舉改為拒絕等 |
| 2026-12-26 | SFTP 下載失敗之代碼(issue #416) | 新增 R-DL-12(`sftpGetFile` 取代 `fastGet`);R-CN-03(只結束 SFTP 通道者同斷線並銷毀連線)、R-DL-01、R-DL-03、R-DL-11、R-DEP-02、R-MSG-02 隨之更新.修前紅:定稿之 `api-sftp-download-code` 54 案對改前 `src` 為 38 案紅,其餘 16 案為改前即正確之對照;外審後補 6 案(開檔時變長又縮回、查詢後開檔前變長、關檔不獲回應、遲到之取狀態回應、就緒時通道已結束、傳輸端回報之大小);變異(鏡像單點植入)49 項殺 48,餘 1 項等價(`isfun(cbProcess)`:`callUserCb` 對非函數本就不呼叫) | 有,列 README〈Breaking changes〉:下載失敗之 `err.code` 由 `ERR_GENERIC_CLIENT` 改為狀態碼或 Node 之錯誤代碼;傳輸中斷線改為固定字串;遠端檔變短者立即以大小不符拒絕(改前待逾時);指向檔案之連結可下載;只結束 SFTP 通道者視為斷線 |
| 2026-12-24 | SFTP 主機金鑰核對、FTP 列舉之 451 | 新增 R-CN-07(`opt.hostFingerprint`、`hostKey` 事件;`src/hostKey.mjs`)與 R-LS-01(`guardList`);R-CN-03、R-DEP-02、R-OPT-02 隨之更新.修前紅:改前之 `CoreFTP` 跑 `api-ftp-ls-451` 20 案中 16 案紅(其後補其他錯誤碼與併發監聽 17 案,只拒 451 之版本 17 案皆紅),改前之 `CoreSFTP` 與 `connKeeper` 跑 `api-sftp-host-key` 9 案全紅,兩者各跑 `unit-conn-opt` 皆 4 案紅;變異(鏡像單點植入)32 項全殺 | 有,列 README〈Breaking changes〉:以錯誤碼結束之列舉改為拒絕(改前回空清單或部分清單,同步當成空資料夾);以數據連線列舉時待最終回應才完成;SFTP 多一個 `hostKey` 事件;`hostFingerprint` 給了而無效或非 SFTP 者建構拋錯.未給 `hostFingerprint` 者連線行為照舊 |
| 2026-12-19 | 第 1370 項下游 | R-DL-04、R-UL-01:`tempStem` 之逐碼點截短迴圈改經 wsemi `strleft` 之 `opt.byUtf8Bytes`(1.9.118 起);原「至少保留 1 碼點」之分支到不了(上限 149、150,單一碼位至多 4 位元組),隨之刪除 | 無(呼叫端範圍內新舊逐值相同) |
