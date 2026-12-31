# 規則帳本:列舉之解析與遠端項目之種類

本檔為 `rulebook.md` 之分冊,總說明與〈分冊索引〉見該檔.末節〈FTP 列舉之結果〉於 2026-12-30 自 `rulebook_transfer.md` 移入(同日於 R-LS-01 補入未回標記即結束之情形,其餘未改),其他各節為同日新增.

## 列舉之解析、同名與種類(FTP 與 SFTP)

需求出處:外部審查(2026-12-29),主控裁定.單一擁有者:列表文字之解析 `src/parseListing.mjs`;同名與名稱之判定 `src/chkServerName.mjs`;FTP 遠端路徑種類之查詢 `CoreFTP` 之 `askMlst`、`isFolderByCwd`、`kindByList`、`hasFolder`、`isNotFolder`.

| 規則 | 內容 | 站點全集與盤點 | 測試 |
|---|---|---|---|
| R-LS-02 FTP 列表逐列核對 | 每一列須為可解析之資料列或已知之非資料列(空列、總計列 `total N`、`.` 與 `..`、`STAT` 回覆之首末狀態列、裝置檔);有任一列解析不出即整份以固定訊息拒絕(`ftpLs: invalid listing from the server: must not contain lines that can not be parsed`),不得略過該列而回傳部分清單.各列欄位之解析用 jsftp 所附者,本套件只補其不收之寫法:權限欄後之 `.`、`+`、`@`,DOS 資料夾名以數字起首且含空白者.逐字相同之兩列為同一項目,只留一筆.控制連線以 UTF-8 解碼並跨分段接續(`openLink` 之 `setEncoding`;jsftp 逐段轉字串,多位元組字元被切開即壞) | `git grep --untracked -n "parseListing(" -- src`:`CoreFTP.mjs` 2 處(`kindByList`、`lsNow`)與定義 1;`git grep -n "setEncoding(" -- src` 為 `CoreFTP.mjs` 1 處;jsftp 之 `ls` 不得直接呼叫(`git grep -n "client.ls(" -- src` 應為 0) | `unit-parse-listing`、`api-ftp-listing`(兩種列舉方式;檔名於每一位元組處切開) |
| R-LS-03 SFTP 項目之種類 | 以伺服器回報之屬性 `mode` 判定,未帶種類位元者才看 `longname` 首字元(協定不規範 `longname` 之格式).ssh2-sftp-client 之 `list` 不帶 `mode`,故以 ssh2 `readdir` 列舉,回傳欄位與錯誤之形狀同該函式庫 | `git grep -n "readdir(" -- src/CoreSFTP.mjs` 為 `sftpList` 1 處;`git grep -n "client.list(" -- src/CoreSFTP.mjs` 應為 0 | `api-sftp-folder-kind` |
| R-LS-04 清單為空或列舉被拒時之確認 | ①**清單為空**(FTP):部分伺服器對不存在之資料夾亦回成功而無任何列.清單為空者再查一次:MLST 之 `type` 為 `file`,或 MLST(支援者)與 CWD 皆表示不存在,才以 `ftpLs: fdRemote is not a folder` 拒絕;不支援查詢、被拒查而無法確認者維持 `[]`.`syncToRemote` 之列舉不套(這類伺服器上,目標資料夾可尚不存在).②**`syncToRemote` 之 `fdRemote` 列舉被拒**(兩協定;2026-12-31,回饋 #44):伺服器以回應拒絕列舉者,另行確認該路徑確實不存在才視為空資料夾,由上傳逐層建立;查不出、無權限、為檔案、逾時或斷線者以原列舉之錯誤拒絕,訊息不變,不上傳任何檔.只套 `fdRemote` 本身,其子資料夾列舉失敗照舊拒絕;`ls`、`syncToLocal` 不套.確認之判準見下表;查詢前先去除路徑結尾之斜線(根目錄除外):FTP 以末段名稱查上層清單,SFTP 之 `lstat` 對以 `/` 結尾之路徑會跟隨連結.FTP 之 `isNone` 自己亦以去除結尾斜線後之末段判讀回覆(①②共用):末段為空字串時會把文字逐字拆開而認不出拒絕存取,`ls('./x/')` 即與 `ls('./x')` 不同.兩個同步皆不刪除對側多出之檔 | `lsNow` 之 `mustExist`:`ls` 與 `syncToLocal` 為 `true`,`syncToRemote` 為 `false`;`missingAsEmpty` 只有 `syncToRemote` 之 `fdRemote` 本身為 `true`(`syncLs` 之 `fdTarget`).確認函數兩協定各一 `isMissing`:`git grep -n "isMissing(" -- src` 為 `CoreFTP.mjs` 3 處(定義、遞迴、`lsNow`)與 `CoreSFTP.mjs` 2 處(定義、`lsTarget`) | ①`api-ftp-listing` 之〈清單為空〉;②`api-sync-remote-missing` |
| R-MLST-02 不支援 `MLST` 之伺服器 | 回 500、501、502、504(`codesNoCmd`)為不支援,記於該連線(`link.noMlst`)不再送;550 才是查無.種類改依序判定:有 `SIZE` 者為檔案;`CWD` 成功者為資料夾(先以 `PWD` 取得原工作資料夾,判定後切回,取不到者不送 `CWD`,切不回者放棄該連線使下一個操作重新連線);仍不能判定者列出上層資料夾.以 `SIZE` 或 `CWD` 之失敗判定不存在者依 `isNone`(550 且非拒查語意,同 R-UL-03).不得把[不支援]當成[不存在] | `git grep -n "ask('mlst'" -- src` 為 `askMlst` 1 處;`git grep -n "askMlst(" -- src`:`hasFolder`、`isNotFolder`、`isMissing`、`statOn`、上傳之 `isFile` 與 `look` 共 6 處加定義 1 | `api-ftp-no-mlst`(四種回應碼;不支援 `SIZE` 或 `PWD` 者;切不回、斷線、權限被拒) |
| R-SN-05 同一資料夾之同名 | 解析後同名之兩項(原始列不同;名稱於解析時修剪首尾空白並轉 NFC)使兩方向之同步於任何傳輸前整批拒絕(`<操作>: invalid names from the server: must not be the same within a folder`).只套 FTP:SFTP 之名稱原樣回報,伺服器重複列舉同一項者照舊 | `git grep -n "hasSameName(" -- src`:`CoreFTP.mjs` 之 `syncLs` 1 處加定義 1 | `unit-parse-listing`、`api-ftp-listing` |
| R-SN-06 不能送回伺服器之名稱 | `syncToLocal` 於列舉時即以下載入口之同一檢查函數(`chkRemoteArg.ftpPath`)判定每一項組出之遠端路徑,任一不符於下載任何檔之前整批拒絕(`ftpSyncToLocal: invalid name from the server: must not contain control characters`) | `git grep -n "checkRpathRemote" -- src`(`CoreFTP` 提供、`ftpSyncToLocal` 轉交、`ftpTreeFilesInLocalAndRemote` 呼叫) | `api-ftp-listing`、`api-ftp-arg-ctl` |

R-LS-04② 之判定表(列舉之回覆 × 實際情形;每格一案,見 `api-sync-remote-missing`):

| 列舉之回覆 | 不存在 | 無權限(查詢被拒,或文字不明) | 為檔案 | 確認所需之查詢失敗或逾時 |
|---|---|---|---|---|
| FTP `450`、`550`(查無、權限、文字不明)、`553` | 建立並上傳 | 拒絕 | 拒絕 | 拒絕 |
| SFTP 狀態碼 2、3、4 | 建立並上傳 | 拒絕(查得到而不能列舉者亦同) | 拒絕 | 拒絕 |
| 斷線 | 拒絕 | 拒絕 | 拒絕 | 拒絕 |

- 列舉之回覆不作判準:同一回應碼與文字,各伺服器用於不同情形,故一律另行查詢.
- FTP 之「確認不存在」須三者一致:MLST(支援者)與 CWD 之回應皆依 `isNone` 表示不存在,且上層資料夾之清單無此名稱(有些伺服器對無權限者回相同文字,只看回應分不出來).上層列不出者,上層亦須依同法確認不存在.四種伺服器(`STAT`、`LIST` 列舉 × 支援與不支援 MLST)同此.
- SFTP 以 ssh2 原始 `lstat` 之狀態碼 2 為準:不跟隨連結,故懸空之連結為存在;不經 ssh2-sftp-client 之 `stat`(該函式庫把一般失敗亦報為 `ENOENT`).

測試指令:`npx mocha --no-parallel test/unit-parse-listing.test.mjs test/api-ftp-listing.test.mjs test/api-ftp-no-mlst.test.mjs test/api-sftp-folder-kind.test.mjs test/api-sync-remote-missing.test.mjs --timeout 60000`.

已知限制(不修):列表之日期等格式超出 jsftp 所附解析者整份拒絕;伺服器列出之連結不跟隨,當成檔案處理——同步途中遇指向資料夾之連結者下載方向拒絕(其前之檔已下載),指向檔案之連結因列出之大小為連結本身之大小而每次重新下載(README〈Links on the server〉);伺服器以非 UTF-8 編碼回報之名稱以替代字元表示.

## FTP 列舉之結果(空資料夾、伺服器錯誤與最終回應)

| 規則 | 內容 | 站點全集與盤點 | 測試 |
|---|---|---|---|
| R-LS-01 空清單與錯誤碼 | 只有 jsftp 於清單為空時自行造出之錯誤(非 `Error` 之物件、`isMark` 為 `false`、固定文字起首)視為空資料夾,回空清單;伺服器對 `LIST` 之最終回應為錯誤碼(400 以上;含 451、425、426、550)者一律拒絕(`ftpLs: the server request failed (<回應碼>)`,`err.code` 為該碼),不論在傳輸開始前或後、數據連線先關或後關、已收到多少列;`STAT`、`PASV` 之 451 亦拒絕.jsftp 之 `list` 於數據連線關閉即回呼,早於 `LIST` 之最終回應,伺服器先回 150、關閉數據連線再回 451 時亦造出同一錯誤,單看錯誤形狀分不出來;故以 `guardList` 等最終回應抵達才判定(不送最終回應之伺服器依 `timeLimit` 逾時).遞迴列舉與兩個同步函數皆經 `lsNow`,同此.未回傳輸開始之標記(125、150)即以 226、250 結束者(如空資料夾),jsftp 當成非預期之回應而報錯,改為照樣等數據連線關閉後以所收內容(可為空)回傳.控制連線之 `data` 監聽每條連線只掛一個,分派給進行中之列舉(逐次掛上者,併發逾 10 個時 Node 印出 `MaxListenersExceededWarning`).傳輸開始後仍有其他指令待回應時,只認 `codesList` 所列之碼為 `LIST` 之最終回應,其餘碼歸該指令(該次列舉至多等到 `timeLimit`) | 單一擁有者 `CoreFTP` 之 `guardList`(`openLink` 內掛上 1 處)與 `isEmptyListing`;`git grep -nE "451" -- src/CoreFTP.mjs`:程式碼 2 處(`codesList`、`isEmptyListing`);拒絕於 `guardList` 之 `reply.code >= 400` 一處,`lsNow` 不得再以代碼吞錯 | `api-ftp-ls-451` |

依賴之 jsftp 2.1.3 內部行為(升版時逐處重核):`list` 經實例之 `getPasvSocket` 與 `execute` 送出 `list <路徑>`、於數據 socket 關閉時回呼、清單為空時之造錯文字;`commandQueue` 首項之 `callback` 為進行中之指令;`'data'` 事件先於佇列處理;收到 125、150 後即移出佇列並以 `ignoreCmdCode` 略過下一個 226(佇列空時不清除,故 `guardList` 於此時自行清為 `null`,否則其後未回標記即以 226 結束之列舉會停住).登入(R-CN-01)另依賴:`getFeatures(cb)` 送出 FEAT、SYST 而不登入;`auth(user, pass, cb)` 送出 USER、PASS、TYPE I,成功時設 `authenticated`,其後之指令即不再登入;實例之 `user`、`pass` 為建構時所給者.

測試指令:`npx mocha --no-parallel test/api-ftp-ls-451.test.mjs --timeout 60000`.
