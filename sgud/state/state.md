# w-ftp 狀態(現況)

> 只記現況,不寫過程.本檔於 2026-11-17 建立,目前只記錄已盤點之項目,其餘功能現況尚未整理.

## 本機端檔案列舉之層數限制(`levelLimit`)

- **現況**:`ftpSyncToLocal`、`ftpSyncToRemote` 之 `opt.levelLimit` 非正整數(`ispint` 判定為否)時視為不限層數(內部以 `null` 表示),經 `ftpTreeFilesInLocalAndRemote` 分兩端列舉:
  - 遠端:`ftpTreeFolder` 自行遞迴,`null` 為不限(`src/ftpTreeFolder.mjs`),未經 wsemi.
  - 本機:呼叫 wsemi `fsTreeFolder`.wsemi 1.9.80 起該函數之第 2 參數為 opt 物件,未給 `opt.levelLimit` 即窮舉全部層級,給數字拋錯;故不限層數(`null`)時傳 `{}`、有限層數時傳 `{ levelLimit }`(`src/ftpTreeFilesInLocalAndRemote.mjs` 之 `optLocal`,規則 R-LV-01).
- **測試**:`test/unit-ftp-tree-files-local.test.mjs`(本機列舉之各 `levelLimit` 輸入與邊界值、`ftpSyncToRemote`／`ftpSyncToLocal` 之本機端接線,遠端以替身)、`test/api-ftp-sync-multilevel.test.mjs`(真實 `WFtp` 經假 FTP 伺服器之 3 層同步與再同步無差異).
- **超出 wsemi 有效範圍之 `levelLimit`**(`Infinity`、大於 `4294967295` 之數、字串 `'0x10'`;`ispint` 皆回 `true`):wsemi 1.9.80 起視為未給而窮舉,本機端不限層數,遠端對 `Infinity` 與極大值亦實質不限,兩端一致(舊版取 1 層而不一致之缺口已因此消失,見 `sgud/feedback/feedback.md` 第 1 列之承接列).`'0x10'` 遠端以 `level <= '0x10'` 比較而限 16 層,與本機不限層數仍有差異,屬極端輸入,未另處理.
- **最近一次驗證**:2026-11-26(本機 Windows、wsemi 1.9.80):全套 94 案,93 通過、1 略過.

## 下載(`download`、`syncToLocal`;FTP 與 SFTP)

- **現況**:規則 R-DL-01～R-DL-14 皆已實作(見 `sgud/rule/rulebook.md`;需求出處:使用端 Gitea #214、#416):先寫暫存區、傳輸成功且大小相符才移至目標、失敗保留舊檔;`timeLimit` 生效(兩協定含 stat 階段),逾時銷毀本次所用之連線、下一個操作自動重新連線;SFTP 之 `syncToLocal` 轉交 opt;`opt.onTrace` 事件;暫存區崩潰殘留清理;移動遇占用有界重試.預設 `timeLimit` 仍為 60000 毫秒、預設暫存區 `./_wftpDownloadTemp`.
- **SFTP 之傳輸**(晚於 1.0.120):以 ssh2 並行讀取(`CoreSFTP` 之 `sftpGetFile`,不用 `fastGet`);失敗之 `err.code` 為伺服器之狀態碼(數字)或 Node 之錯誤代碼,傳輸中斷線為 `Error`(`ftpDownload: transfer failed (<code>)`,與上傳及 FTP 同句型;晚於 1.0.123);遠端檔傳輸中變短、或查詢時與開檔後之大小不同者以大小不符拒絕(不等遠端關檔之回應);就緒時通道已結束者該次連線失敗(`CLOSED`);指向檔案之連結可下載;伺服器只結束 SFTP 通道者視為斷線並關閉該連線(各操作皆同).
- **測試**:`test/unit-download-via-temp.test.mjs`(共用流程之單元測試,傳輸以替身、逾時與重試間隔以假時鐘)、`test/api-sftp-download-temp.test.mjs`、`test/api-ftp-download-temp.test.mjs`(真實 `WFtp` 經假伺服器之接線案)、`test/api-sftp-download-code.test.mjs`(SFTP 傳輸之各結束路徑與錯誤代碼);夾具 `test/lib/dlTestKit.mjs`、`fakeSftpServer`(`hooks.READ`、`OPEN`、`FSTAT`、`CLOSE`、`STAT`、`statSize`、`attrs`;各攔截之 `chan` 可只結束 SFTP 通道)、`fakeFtpServer`(`hooks.RETR`).
- **已知缺口**:跨磁碟之實機驗證須兩磁碟(本機單碟時該案略過);`syncToLocal` 遇第一個失敗即停(語意不改);SFTP 傳輸之自動測試只用假伺服器;真實之 OpenSSH `sftp-server` 於 2026-12-26 以人工腳本實測(0～200,000,000 位元組內容相同、傳輸中斷線、傳輸中變短、中文檔名),其他廠牌之伺服器未實測.
- **最近一次驗證**:2026-12-26(本機 Windows、wsemi 1.9.127,SFTP 傳輸之改動):受影響之測試檔 31 個逐檔執行,663 通過、0 失敗、2 pending(跨磁碟案、posix 檔名案,皆因本機環境略過);新增之 `api-sftp-download-code` 連跑 20 次無偶發;外審後之改動另經變異 8 項全殺;全套 1,373 通過、0 失敗、2 pending;變異 49 項殺 48、等價 1;下游 w-dwdata-ftp(446 通過)、w-dwdata-tweqmp(190 通過)以本版試跑無紅.其餘見下節〈連線生命週期〉.

## 上傳(`upload`、`syncToRemote`;FTP 與 SFTP)

- **現況**:規則 R-UL-01～R-UL-08 皆已實作(見 `sgud/rule/rulebook.md`;需求出處:使用端 Gitea #214 §4 第 6 項):遠端同資料夾暫存名、大小核對後改名(SFTP posix-rename,不支援或被拒時退回 rename 與非原子交換)、失敗刪暫存且舊目標不動、各階段 `timeLimit` 到時銷毀連線並重連清理(重新連線改經 `connKeeper`)、FTP 串流讀本機檔且不再改變工作目錄、SFTP 改自寫並行寫入(不用 `fastPut`)、SFTP `syncToRemote` 轉交 opt、`upload` 第 4 參數 `onTrace`.
- **測試**:`test/unit-upload-via-temp.test.mjs`(共用流程,傳輸端替身、逾時以假時鐘)、`test/api-sftp-upload-temp.test.mjs`、`test/api-ftp-upload-temp.test.mjs`(真實 `WFtp` 經假伺服器)、`test/api-upload-stall-exit.test.mjs`(逾時後子行程自行退出);夾具 `test/lib/ulTestKit.mjs`、`clientUploadFlow.mjs`、`fakeSftpServer`(寫入、改名、posix-rename 擴充、`hooks.WRITE/RENAME/REMOVE/AUTH`)、`fakeFtpServer`(逐段寫入之 STOR、RNFR/RNTO/DELE、`hooks.STOR/CMD`、`renameOverwrite`).
- **已知缺口**:崩潰或無法重連之遠端暫存名不自動清理;目標權限與符號連結不保留;FTP 之 `SIZE` 不支援者上傳一律失敗;真實 FTP 伺服器未實測(本機只有假伺服器;SFTP 於第 658 項另以 Git 內附之 OpenSSH `sftp-server` 實測 8 情境,第 708 項之連線生命週期僅以假伺服器驗證).
- **最近一次驗證**:2026-11-28(本機 Windows、Node 24.22、wsemi 1.9.83):全套 203 案,202 通過、1 略過(實機跨磁碟案,本機單碟);上傳四檔(103 案)連跑 10 次皆通過;變異 47 項全殺;建置冒煙(輸出至暫存)之 UMD 兩協定上傳成功;已含於 1.0.84.

## 連線生命週期、逾時、重新連線與路徑(FTP 與 SFTP)

- **現況**:規則 R-CN-01～R-CN-06 皆已實作(見 `sgud/rule/rulebook.md`;排程第 708 項,已含於 1.0.84):`conn` 就緒才 resolve 且連線錯誤以固定訊息 reject(不中止行程);所有公開操作之 `timeLimit` 生效且到時銷毀本次所用之連線;FTP 停用 jsftp 隱式重連、重新連線時還原工作資料夾(取得絕對路徑者只切換一次,否則依序重放;無法還原即須重新 `conn`);SFTP `cwd`/`pwd` 可用(由本套件保存工作資料夾);`mkdir`、`upload`、`syncToRemote` 之絕對路徑與含 `..`、`.` 起首名稱之路徑寫到正確位置;`conn` 等公開操作接受 `opt.onTrace`(`connect`、`reconnect`、`timeout`).
- **測試**:`test/api-ftp-conn.test.mjs`、`test/api-sftp-conn.test.mjs`、`test/api-conn-exit.test.mjs`(子行程:不中止、可退出)、`test/unit-conn-keeper.test.mjs`、`test/unit-sep-tree-folders.test.mjs`;夾具 `test/lib/connTestKit.mjs`、`clientConnFlow.mjs`、`fakeFtpServer`(`home`、`greeting`、`keepData`、`dropControls`、`hooks.GREET/CMD`,CWD/MKD/PWD 比照真實伺服器)、`fakeSftpServer`(`home`、`dropClients`、`hooks.OPENDIR/READDIR/REALPATH/MKDIR/AUTH`).
- **已知缺口**:含換行或結尾空白之 FTP 路徑受 jsftp 指令串接影響(改版前即如此);FTP `STAT` 列表含 `.`、`..` 之伺服器於同步列舉行為未改;`conn` 重複呼叫時前一條存活之連線不關閉(改版前即如此);(下載之 `cbProcess` 拋錯中止行程之缺口已於排程第 951 項補上保護,見〈必填遠端路徑、SIZE 回覆…〉節);真實 FTP／SFTP 伺服器未實測.
- **下游**:下游自有套件之測試(沙箱複本,指向本庫改前與改後之 `src`)結果相同(87 通過、3 失敗,3 案改前即敗,與本庫改動無關).
- **最近一次驗證**:2026-11-28(本機 Windows、Node 24.22、wsemi 1.9.83):全套 308 案,307 通過、1 略過(實機跨磁碟案,本機單碟);連線、下載、上傳相關測試檔連跑 8 輪(定稿碼,各 217 通過、1 略過)與先前 12 輪皆無失敗;變異 62 項殺 61;`.jsdoc` 實跑無 ERROR;eslint 0;建置冒煙(輸出至暫存)之 UMD 兩協定 conn、cwd、上傳、下載、連不上皆如預期;已含於 1.0.84.

## 送上伺服器之字串檢查(控制字元與首尾空白;FTP 與 SFTP)

- **現況**:規則 R-ARG-01～R-ARG-06 皆已實作(見 `sgud/rule/rulebook.md`;排程第 716 項與接續輪,已含於 1.0.84):FTP 之遠端路徑、帳號、密碼與 `syncToRemote` 由本機檔名組出之路徑含控制字元(U+0000～U+001F、U+007F)者於送出前 reject;FTP 遠端路徑首尾空白、建資料夾操作之資料夾段結尾空白、本機名稱任一段結尾空白者亦 reject;jsftp 指令送出點另擋含控制字元之指令;SFTP 之遠端路徑含 NUL 者於送出前 reject;單一擁有者 `src/chkRemoteArg.mjs`.
- **測試**:`test/api-ftp-arg-ctl.test.mjs`、`test/api-ftp-arg-trim.test.mjs`、`test/api-sftp-arg-nul.test.mjs`、`test/unit-remote-arg-check.test.mjs`、`test/unit-remote-arg-entries.test.mjs`(AST 盤點守門,掃描器 `test/lib/scanRemoteSinks.mjs`);夾具 `fakeFtpServer`(`opt.anyLineEnd`)、`fakeSftpServer`(`reqs`).
- **已知缺口**:呼叫端給定之本機路徑不在本檢查;真實 FTP 伺服器未實測(SFTP 之 NUL 處置以本機 OpenSSH `sftp-server` 實測);帳號密碼之首尾空白不檢.
- **下游**:下游自有套件之測試(沙箱複本,指向本庫改前與改後之 `src`)皆通過.盤點結果:使用端由設定傳入之帳號、密碼、資料夾若帶尾端換行(改版前被 jsftp 修剪而可用)改為 reject;資料夾設定首尾帶空白者改為 reject;以遠端列舉之名稱組路徑者,含控制字元之名稱改為 reject.

## 伺服器回報之名稱成為路徑(`syncToLocal`、`syncToRemote`;FTP 與 SFTP)

- **現況**:規則 R-SN-01～R-SN-04、R-FS-01、R-MSG-01 皆已實作(見 `sgud/rule/rulebook.md`;排程第 716 項接續輪已含於 1.0.84;第 728 項之改用已含於 1.0.85,依賴 wsemi 1.9.86):`syncToLocal` 對 `../`、絕對路徑、磁碟代號、UNC 與 Windows 無法原樣儲存之名稱(含 `< > " \| ? *` 與控制字元 U+0001～U+001F)、各平台含反斜線之名稱、僅大小寫不同之兩檔,整次以固定訊息 reject,任何寫檔前(名稱判定經 wsemi `isFileName`、落點經 `isPathInside`);`syncToRemote` 只拒非單一名稱(本地 `isEntry`,遠端名稱可含反斜線等);本機資料夾判定經 wsemi `fsIsFolder`(掛載點型目錄連結不算資料夾);失敗訊息不回顯輸入值;單一擁有者 `src/chkServerName.mjs`.
- **測試**:`test/unit-server-name.test.mjs`、`test/api-sync-server-names.test.mjs`、`test/api-error-echo.test.mjs`、`test/unit-error-messages.test.mjs`(AST 盤點守門);夾具 `fakeFtpServer`、`fakeSftpServer`(`hooks.RESOLVE`、`READDIR` 之 `reply` 可指定目錄與大小).
- **已知缺口**:指向檔案之連結照跟隨(指向資料夾之連結與懸空連結已改為整批 reject,見後述第 1326 項)、8.3 短名、macOS 大小寫衝突未處理(帳本〈已知限制〉);非 Windows 之平台只實測純函式(以 `platform` 參數),未於實機跑整合案;含 Windows 禁用字元之名稱為整次 reject 而非逐檔略過(是否改逐檔失敗待裁示).
- **下游**:下游自有套件之測試(沙箱複本,指向本庫已發布版與目前 `src`)皆 101 通過.該下游若自行以列舉名稱組本機路徑,本庫之檢查涵蓋不到(README 已寫使用端須自行檢查).
- **最近一次驗證**:2026-11-29(本機 Windows 11、Node 24.22.1、wsemi 1.9.86):全套 897 案,896 通過、1 略過(實機跨磁碟案,本機單碟);修前紅與變異(第 728 項 19 個植入全殺;第 716 項 123 個)見規則帳本;eslint 0、`.jsdoc` 實跑無 ERROR、建置冒煙(輸出至暫存)之 UMD 兩協定正常同步與上傳、敵意名稱拒絕如預期;已含於 1.0.85.

## 時間欄位與日期處理(排程第 846、866 項)

- **現況**:規則 R-TM-01～R-TM-03、R-MLST-01 皆已實作(見 `sgud/rule/rulebook.md`).第 846 項已含於 1.0.96;第 866 項(2026-12-04)已含於 1.0.97:`src/timeField.mjs` 之本機時間字串改經 wsemi `date2str`,`src` 不再匯入 `dayjs`(`./dist` 亦不再內嵌),wsemi 依賴下限 `^1.9.98`;歷史偏移(非 15 分倍數,多為 1972 年以前)之字串改為所指時刻正確,現今時間之輸出不變;`listMs2time` 取本機欄位仍以 getter 轉寫(wsemi 無對應函數,帳本 R-TM-01).`MLST` `modify` 不經本機時間,無法解析之時間值(含 SFTP 缺時間屬性)一律 `''`;`MLST` 事實解析集中於 `src/parseMlst.mjs`(RFC 3659).README〈Breaking changes〉已列(Version 1.0.97);`./dist` 已以既有建置腳本重建.
- **測試**:`test/unit-time-field.test.mjs`(子行程夾具 `test/lib/runTimeField.mjs`)、`test/unit-parse-mlst.test.mjs`、`test/api-time-fields.test.mjs`(子行程夾具 `test/lib/clientTimeFields.mjs`)、`test/api-mlst-facts.test.mjs`.
- **已知缺口**:見規則帳本該節〈已知限制〉.`api-ftp-upload-temp`「以串流讀本機檔」之偶發逾時已修(續用上傳改傳小檔;斷言與 `timeLimit` 未動).
- **最近一次驗證**:2026-12-04(本機 Windows、Node 24.22.1、wsemi 1.9.98,第 866 項):變異 14 項全殺;改前改後對拍差異只在歷史偏移;eslint 0、`.jsdoc` 實跑無 ERROR;打包檔於乾淨目錄安裝驗證通過;全套 1003 案,1002 通過、1 略過(實機跨磁碟案,本機單碟),0 失敗.

## 單次呼叫 opt 之讀取(`getOptReader`;FTP 與 SFTP)

- **現況**:規則 R-OPT-01 已實作(見 `sgud/rule/rulebook.md`;依賴 wsemi 1.9.91 以上):所有公開操作之單次呼叫 opt 經 wsemi `getOptReader(...).read(鍵)` 讀取——`onTrace` 經 `downloadViaTemp.traceOf`、下載之 `fdDownloadTemp` 於 `downloadViaTemp`、兩協定 `syncToLocal`／`syncToRemote` 之 `levelLimit`、`forceOverwriteWhenSync`、`fdDownloadTemp`、`onTrace` 經 `downloadViaTemp.syncOptOf`(不再展開 opt,其他鍵不轉交).依 wsemi 1.9.91 與跨套件規格 V4 丙:opt 須為一般物件、只讀自有屬性;函數、陣列、類別實例、`Map`、自訂原型之物件與已撤銷之 Proxy 各鍵視為未給,某鍵讀取拋錯者該鍵視為未給,皆不拋錯;README〈Connection behavior〉之 Single call options 與 `WFtp.mjs` 各方法之 `opt.opt` JSDoc 已寫明.本庫只用 `.read`(單次呼叫之 `fdDownloadTemp` 例外,見下),無 `opt.debug` 警告出口.
- **建構設定與寫入目標(規則 R-OPT-02、R-OPT-03,排程第 795 項,2026-12-02 已實作,已含於 1.0.93)**:建構設定(`WFtp`、`CoreFTP`、`CoreSFTP`)經單一擁有者 `src/readConnOpt.mjs` 以 `getOptReader` 讀取:`hostname`、`username`、`password`、`transportation`、`fdDownloadTemp` 為 `rd.strict`(給了而無效即拋固定訊息;opt 非一般物件或不可讀者拋 `invalid opt: must be a readable object`;存取器拋錯拋該鍵之固定訊息),`port`、`timeLimit` 以 `rd.read` 沿用改前判準.`opt.fdDownloadTemp` 為寫入目標,建構、`download`、`syncToLocal` 三層給了而無效(非字串、空字串、含 NUL、讀取拋錯)即拒、不改用預設,先於建本機資料夾與任何指令;`download`、`syncToLocal` 因此對非一般物件之 opt 拒收(其餘入口仍視為未給).`transportation` 之 `undefined`、`null` 皆為未給而取 `'FTP'`(依規格 V5,主控 2026-12-02 裁定;改前 `null` 拋錯,列 README〈Breaking changes〉),給了其他無效值照舊拋錯.
- **測試**:`test/unit-download-via-temp.test.mjs` 之 `opt讀取(經wsemi getOptReader, 規則R-OPT-01)` 6 案(單鍵讀取拋錯、原始值 opt、非一般物件 opt 與一般物件對照、接線〔描述子陷阱之鍵集合與 get/has/ownKeys 陷阱 0 次,不依讀取時點〕、src 掃描〔含同步之 4 個呼叫點〕);`test/api-sync-opt-read.test.mjs` 4 案(同步之 4 個呼叫點,真實 WFtp 經假伺服器).第 795 項新增 `test/unit-conn-opt.test.mjs` 26 案(建構設定)、`test/api-write-target-opt.test.mjs` 10 案(兩協定之 `download`、`syncToLocal` 與其餘入口)、`test/api-transportation-default.test.mjs` 3 案(`transportation` 為 undefined、null、鍵不存在時走 FTP 協定);改寫 `unit-download-via-temp`(`readFdTemp`、`fdTempOfCall`、`syncOptOf` 與三案之拒絕語意)、`api-sync-opt-read`(`syncToLocal` 拒收)、`api-sftp-download-temp`(`fdDownloadTemp之層級`);夾具輔助 `sentSince`(`test/lib/connTestKit.mjs`).
- **已知缺口**:`ftpDownload` 對單次呼叫之 `fdDownloadTemp` 於入口(先於建本機資料夾)與使用處(`downloadViaTemp`)各檢測一次,存取器於兩次讀取回不同值時兩次皆為已檢測之值,但非只讀一次;`port`、`timeLimit` 無效時不提示(本庫無 `opt.debug` 警告出口).
- **最近一次驗證**:2026-12-02(本機 Windows、Node 24.22、wsemi 1.9.93,第 795 項):全套 945 案,944 通過、1 略過(實機跨磁碟案,本機單碟),0 失敗(最末輪,含 `transportation: null` 改為未給;前一輪為 940 案 939 通過);定稿碼連跑 5 次全套皆同,另於複製之另一工作目錄(無 `.git`、`tmp` 下)跑 1 次亦同,`unit-conn-opt`、`api-transportation-default`、`api-error-echo` 連跑 20 次皆通過;`transportation: null` 之新增與改動案修前(補拒在)54 案中 5 紅;變異全部 32 項(含 `transportation` 相關 6 項)31 被殺、1 等價;eslint 0;`.jsdoc` 與 UMD 建置冒煙於前一輪實跑(本輪只刪 3 行判斷,未重做);已含於 1.0.93.
- **前次驗證**:2026-12-01(第 800 項):全套 901 案,900 通過、1 略過,0 失敗;受影響兩檔連跑 10 次皆 34 通過;變異 15 項全被殺.

## 必填遠端路徑、SIZE 回覆、進度回調與暫存清理(排程第 951 項及其續輪 951b;自有套件盤查之同步漏給遠端路徑缺陷與數項小缺陷)

- **現況**:規則 R-ARG-07、R-DL-09、R-DL-10、R-DL-11、R-LV-02 已實作,R-DL-05、R-DL-06 改經 wsemi(見 `sgud/rule/rulebook.md`;已含於 1.0.100,該項未改 wsemi 下限).續輪 951b 依主控裁示,把必填路徑(含 `mkdir`)改為兩協定一致之嚴格形,並把進度回調之保護擴及非同步 rejection 與上傳端、同步包裝層:
  - **必填遠端路徑**(中1/FT1、FT2):`syncToLocal`、`syncToRemote` 之 `fdRemote`,`cwd`、`stat`、`isFile`、`isFolder` 之 `fpRemote` 非非空字串(未給、`null`、空字串、數字、陣列、含 `toString` 之物件、`String` 包裝物件)即於入口以固定訊息 reject(`<op>: invalid <名>: must be a non-empty string`,不回顯值),先於任何連線、指令與本機資料夾建立(`chkRemoteArg` 之 `ftpPathReq`、`ftpPathDirsReq`、`sftpReq`),兩協定一致、不轉字串(951b 起;951 時 FTP 仍轉字串一次);`mkdir`(兩協定)之 `fpRemote` 同為必填之嚴格檢查(951b 起;原回 `ok` 而不做事);SFTP `cwd` 之訊息改為與他入口同格式;`ftpTreeFolder`、`ftpTreeFilesInLocalAndRemote` 另有縱深防禦(其中落點核對因而於合法輸入下不可達,見帳本〈已知限制〉).AST 守門期望表(R-ARG-05)已同步.
  - **FTP 之 SIZE 回覆**(FT3):`statOn` 以 `iseint(v, { min: 0 })` 判定,非非負整數視為取不到大小(`size` 0、`rsize.err` 固定字串),`download` 因而拒絕且不傳輸.
  - **`download` 之 `fpLocal`**(FT4):經 wsemi `chkPath`,含 NUL 先於建資料夾與連線即拒.
  - **進度回調 `cbProcess` 之拋錯與 rejection**(N5/FT19;951b 擴及上傳):下載(兩協定)、上傳(兩協定)與 `syncToLocal`/`syncToRemote` 之包裝層共 6 個呼叫點,皆經 `src/callUserCb.mjs` 單一入口呼叫:同步拋錯與回傳之 rejected promise(async 函數拋錯、`Promise.reject`、thenable 之 `then` 拋錯或取 `then` 拋錯)一律忽略,不使傳輸中斷、不使行程因未處理之 rejection 而中止;不轉出回調之回傳值.`callUserCb` 為本套件自寫,wsemi 若公開同類函數即改用(見 `sgud/feedback/feedback.md` 第 31 列,承接第 29 列).`test/unit-call-user-cb.test.mjs` 以 AST 守門:`src` 內不得直接呼叫 `cbProcess`,各檔經 `callUserCb` 之站點數釘住.
  - **暫存區殘留清理與改名重試**(FT6、FT7):存活判定經 `isPidAlive`(其前以 `iseint` 擋無效行程 id,無效者視為存在),改名占用重試經 `pmRetry`;行為不變.
  - **本機相對路徑之分隔字元**(FT18):只在 Windows 把反斜線換成 `/`(`rel2remote`);posix 實檔案案於 Windows 略過(pending).
- **測試**:`test/api-sync-required-path.test.mjs`、`test/unit-sync-required-path.test.mjs`、`test/api-ftp-size-reply.test.mjs`、`test/api-download-fplocal-nul.test.mjs`、`test/api-download-cb-throw.test.mjs`(子行程夾具 `test/lib/clientDlCbThrow.mjs`)、`test/unit-download-temp-guards.test.mjs`、`test/unit-local-rpath.test.mjs`;951b 新增 `test/api-cb-async-reject.test.mjs`(子行程夾具 `test/lib/clientCbAsync.mjs`;下載、上傳、兩同步入口各兩協定、多種 rejection 形態)、`test/unit-call-user-cb.test.mjs`(單元與接線守門);改動 `test/unit-remote-arg-entries.test.mjs`(期望表;`mkdir` 列期望 `ftpPathDirsReq`/`sftpReq`)、`test/unit-server-name.test.mjs`(落點核對 3 案改驗必填檢查)、`test/api-sftp-conn.test.mjs`(SFTP `cwd` 訊息)、`test/api-ftp-arg-ctl.test.mjs`(非字串之路徑值改釘嚴格拒收;`ls` 仍轉字串).
- **已知缺口與待辦**:(`ls` 之參數與連線憑證轉字串、`api-sftp-upload-temp` 偶發失敗、FT5、FT10～FT13 已於後述第 1326 等項處理;偶發失敗之根因為兩個上傳共用連線、事件迴圈負載使兩計時器是否同輪到期不定,屬測試次序相依,非產品缺陷)FT8、FT9、FT14～FT17 為 D 類不動;`api-ftp-conn`、`api-sftp-conn`、`api-sftp-download-temp` 等長耗時檔未納入變異檢查之測試選取(以其他受影響檔涵蓋).
- **最近一次驗證**:2026-12-06(本機 Windows 11、Node 24.22.1、wsemi 1.9.104,第 951 項):全套 1075 案,1073 通過、2 略過(跨磁碟案;posix 反斜線檔名案),0 失敗;連跑 5 次與複製目錄 1 次皆同,新增 7 檔連跑 20 次皆通過;修前紅 52 案(定稿測試對改前 `src` 鏡像);`mutcheck` 81/81 殺(第 1 輪 78、補案後第 2 輪)、自選接線變異 10/10 殺;eslint 0、`.jsdoc` 實跑(輸出至暫存)無 ERROR、建置冒煙(輸出至暫存)之 UMD 兩協定漏給 `fdRemote` 被拒、合法同步、下載回調拋錯與 NUL `fpLocal` 皆如預期;外審 1 位(Go 方案 deepseek)5 條中 2 條屬實已改、2 條部分屬實、1 條誤報;已含於 1.0.100.
- **951b 驗證**(2026-12-06,同環境):全套 1109 案,1107 通過、2 略過(同上兩案),0 失敗;連跑 5 次、複製配置(`--parallel`)1 次皆同,最後一版 `src` 凍結後再跑;另有首輪 1 次偶發失敗(見已知缺口);聚焦 6 檔連跑 20 次皆 246/0/0;修前紅 34 案(定稿測試 258 案對改前 `src` 鏡像:`api-sync-required-path`、`unit-sync-required-path`、`api-ftp-arg-ctl`、`api-cb-async-reject`、`unit-call-user-cb` 等);`mutcheck` 先 `--rerun` 上輪輸出 26/26 殺,全跑第 1 輪 81/83(存活 2 為 `callUserCb` 之多餘守衛等價變異,已簡化原式)、定稿 75/75 殺;自選接線變異 15/15 殺;eslint 0.

## SFTP 函式庫 `ssh2-sftp-client` 13 與伺服器名稱之路徑穿越盤點(排程第 1004 項)

- **現況**:依賴 `ssh2-sftp-client` `^13.0.1`(ES 模組,`engines` Node ≥22.12.0).`src` 未因升版改動;建置之 UMD 於載入時 `require()` 該函式庫,故消費端之 Node 須能 `require()` ES 模組,函式庫宣告之支援下限為 22.12(只用 FTP 者亦然),README〈Installation〉與〈Breaking changes〉已寫(Version 1.0.103).規則 R-DEP-01、R-DEP-02(依賴函式庫內部行為之各點與升版核對法)見規則帳本.上游修補之 `downloadDir()` 本套件未呼叫;伺服器名稱成為本機路徑之各站點皆已防(R-SN).
- **測試**:`test/api-sync-server-names.test.mjs` 含磁碟相對、僅磁碟代號、UNC 兩種寫法之檔名,以及絕對路徑、反斜線、磁碟相對、UNC 之資料夾名(兩協定).
- **已知缺口**:Node 22.12.x 之 `ExperimentalWarning` 未實測(本機只有 Node 24);`package.json` 未設 `engines`(舊版 Node 安裝時 npm 仍就該函式庫之 `engines` 發 `EBADENGINE` 警告);下游自有套件之發布檔亦於載入時 `require` 同一函式庫,連動發布後有同樣之 Node 版本要求.Windows 上本機既有檔與遠端檔僅大小寫不同時 `syncToLocal` 會下載覆蓋(帳本〈已知限制〉,改版前既有行為).
- **最近一次驗證**:2026-12-08(本機 Windows 11、Node 24.22.1、npm 12.1.0):定稿全套 2 次皆 1125 案、1123 通過、2 略過(跨磁碟案;posix 反斜線檔名案)、0 失敗;鏡像根植入缺陷使新增案轉紅;UMD(建置至暫存者,及現有未重建之 `dist/`)以 `require`、`import` 載入並對本機 SFTP 夾具實際上傳下載成功;已含於 1.0.103.

## 本機來源含連結、錯誤輸出固定訊息、SFTP 自動重新連線、`ls` 參數與 wsemi 函數(排程第 1326、1146、964、1050、715 項)

- **現況**(已含於 1.0.111;相關規則 R-LK-01、R-FS-01、R-FS-02、R-MSG-01、R-MSG-02、R-CN-03～R-CN-05、R-ARG-01～R-ARG-07、R-DL-04、R-TM-02,見 `sgud/rule/rulebook.md`):
  - **連結**:`fdLocal` 內指向資料夾之連結與懸空連結(含掛載點型)使 `syncToRemote`、`syncToLocal` 整批以固定訊息 reject(不傳輸、不寫出 `fdLocal` 之外);連結辨識經 wsemi `fsTreeFolder` 之 `linkKind`(排程第 1366 項,晚於 1.0.113,收拒與訊息不變);指向檔案之連結照跟隨(`upload` 亦同);本機資料夾建不出時於送出前以固定訊息 reject(`syncToLocal`、`download`).
  - **錯誤**:伺服器、函式庫與本機檔案系統之錯誤一律為固定訊息之 `Error`(帶 `code` 與 `errOrigin`),單一擁有者 `src/genOpErr.mjs`.
  - **SFTP 重新連線**:伺服器關閉連線後,下一個操作自動重連並重放工作資料夾(經 `connKeeper`;與 FTP 一致),不必重新 `conn`.
  - **`ls`**:只收非空之原始字串或不給(`undefined`、`null` 視為 `'.'`);連線憑證給了而非字串即拒.
  - **wsemi**:`genErr`(FT10)、`genTmpFilePath`(FT11,含檔名清洗;Windows 上含 `<>"|?*`、控制字元之目標檔名於傳輸前 reject,`:` 依舊傳輸後於移動時失敗)、`fsIsFolder` 之 `followLink`(FT12)、`timeTZ2ms`(FT13).1146⑫ 之 `rd.strictPath` 已於下節第 1355 項改用.
- **測試**:`api-local-links`(連結與本機資料夾,輔助 `test/lib/linkTestKit.mjs`)、`api-error-code`、`api-ls-remote-arg`、`api-sftp-conn`(重新連線)、`unit-download-via-temp`(暫存檔名)及既有各檔.
- **已知缺口**:本機無法建立檔案／資料夾之符號連結(`EPERM`),以 junction 與掛載點型目錄連結代替;非 Windows 之行為(`a\u007f`、`:` 等檔名)只經分支斷言,未於實機跑;下游套件之部分測試仍斷言舊訊息(本套件不改他套件).
- **最近一次驗證**:2026-12-18(本機 Windows、wsemi 1.9.116):全套 1204 案,1202 通過、2 略過(跨磁碟案;posix 反斜線檔名案)、0 失敗;`api-sftp-conn`、`api-sftp-upload-temp` 各於加壓下連跑 20 次 0 失敗;機械變異抽樣 202(候選 449),存活與逾時 91 列皆已補案、轉殺或證明等價;eslint 0;已含於 1.0.111.
- **連結辨識改用 `linkKind` 之驗證**:2026-12-19(第 1366 項;本機 Windows、wsemi 1.9.117):改前改後連結行為表 39 情境 78 格相同(真實檔案／資料夾符號連結建不出,以替身代);全套 1259 案,1257 通過、2 略過、0 失敗,連跑 3 次;改動行之變異 11 個與自訂變異 3 個全殺;eslint 0.本機列舉耗時增加(1000 夾＋1000 檔中位數 352 → 510 ms).

## 上傳核對錯誤、`quit` 回傳、`rd.strictPath` 與測試之 TIME_WAIT(排程第 1355 項)

- **現況**(已含於 1.0.113;規則 R-DL-09、R-UL-02、R-MSG-02、R-MSG-03、R-OPT-01、R-OPT-03):
  - `fdDownloadTemp`(建構、`download`、`syncToLocal`)經 `rd.strictPath`:空字串或非字串 `invalid opt.fdDownloadTemp: must be a non-empty string`,含 NUL `... must not contain a NUL character`.`upload` 之 `fpLocal` 比照 `download` 經 wsemi `chkPath`(只有含 NUL 時訊息不同);`fdLocal`(同步)為資料夾狀態檢查,不比照.
  - 上傳之傳輸後步驟(大小核對、本機檔改變、改名、清理)與 `TYPE I` 失敗一律為帶 `code`、`errOrigin` 之 `Error`;仍為固定字串者只有 `fpRemote is not a file path`、逾時與連線狀態訊息.
  - `quit` 兩協定 resolve `'ok'`(不含伺服器原文).
  - 假伺服器有 `abort()`(RST),各測試清理時先呼叫以免留下 TIME_WAIT:全套峰值 1096 → 429.
- **測試**:`test/unit-upload-via-temp.test.mjs`、`test/api-ftp-upload-temp.test.mjs`(含 `TYPE I` 中斷案)、`test/api-sftp-upload-temp.test.mjs`、`test/api-ftp-flow.test.mjs`(伺服器回覆含帳密樣式原文而回傳仍為 `'ok'`)、`test/api-error-echo.test.mjs`(`upload` 之 `fpLocal` 含 NUL)、`test/unit-conn-opt.test.mjs`、`test/unit-download-via-temp.test.mjs`、`test/api-write-target-opt.test.mjs`、`test/api-sftp-download-temp.test.mjs`.
- **已知缺口**:下載端之固定字串錯誤(大小不符等)尚未改為 `Error`(不在本項範圍).
- **下游**(2026-12-19,使用端套件之複本以本版與 1.0.112 各跑其全套):只有「結束時 quit 之伺服器回覆文字遮帳密」一案轉紅(該案預期回覆原文出現於其日誌);期望值改 `'ok'` 後全綠.使用端之該案、README 與規則帳本中 quit 回覆遮罩之敘述由使用端調整.
- **最近一次驗證**:2026-12-19(本機 Windows、wsemi 1.9.117):全套 1217 案,1215 通過、2 略過、0 失敗,連跑 3 次;eslint(`src`、`test`)0;改動行之變異 193 個,首輪殺 168、存活 25,補案後重跑殺 21,餘 4 個為等價.

## 上傳交換與還原之既有缺陷(排程第 1355 項續輪)

- **現況**(已含於 1.0.113;規則 R-UL-01、R-UL-02、R-UL-03):
  - 交換中途失敗之還原只在**確認**目標不存在時改回舊檔;刪舊檔暫名另要求本次 `.part` 已確認不存在,無法確認一律保留並於訊息寫明(他人寫入等長檔不再導致舊檔被刪).
  - 「確認不存在」:SFTP 依 ssh2 原始 `STAT` 狀態碼 2;FTP 依 `SIZE` 550 且 `SIZE`、`MLST` 之回覆皆非拒查語意(判準見帳本 R-UL-03).
  - SFTP 上傳之查詢經 `statRaw`(保留伺服器狀態碼;回覆未帶大小為「查不到大小」而非大小不符).
  - FTP `TYPE I` 於傳輸前(prepare 階段)送出,被拒即不送 `STOR`.
  - `fpRemote` 非檔案路徑者於取得連線之前 reject(`uploadViaTemp.chkTarget`).
- **測試**:`test/unit-upload-via-temp.test.mjs`、`test/api-ftp-upload-temp.test.mjs`、`test/api-sftp-upload-temp.test.mjs`;送出站點盤點 `test/unit-remote-arg-entries.test.mjs`(掃描器之中介函數清單含 `statRaw`).
- **已知缺口**:FTP 以泛稱或他語言拒查之伺服器視為不存在;SFTP 上傳以外之操作仍經函式庫之 `stat`(一般失敗顯示為 `ENOENT`).
- **下游**(2026-12-19,使用端套件之複本換上本版之 `src` 跑其全套):只有上節之 quit 回覆一案轉紅,期望值改 `'ok'` 後 264 通過、4 略過;使用端未呼叫 `upload`,本節之改變不另有受影響站點.
- **最近一次驗證**:2026-12-19(本機 Windows、wsemi 1.9.117):全套 1258 案,1256 通過、2 略過、0 失敗,連跑 3 次;eslint(`src`、`test`)0;改動行之變異 215 個,首輪殺 173、存活 42,補案後轉殺 34,餘 8 個為等價.

## 暫存名基底截短改經 wsemi `strleft`(第 1370 項下游)

- **現況**:`downloadViaTemp.tempStem`(下載暫存區、跨磁碟暫存名、上傳暫存名共用)之截短經 wsemi `strleft` 之 `opt.byUtf8Bytes`,不自寫截短迴圈;暫存名之逐值結果不變(規則 R-DL-04、R-UL-01).晚於 1.0.115 之改動,依賴 wsemi `^1.9.118`.
- **測試**:`test/unit-download-via-temp.test.mjs` 之 `暫存名基底截短(tempStem)…` 案(與改版前之逐碼點算法逐值對拍).
- **最近一次驗證**:2026-12-19(本機 Windows、wsemi 1.9.118):全套 1260 案,1258 通過、2 略過、0 失敗,連跑 2 次;eslint(`src`、`test`)0;改動行之機械變異 5 個全殺.

## SFTP 主機金鑰核對與 FTP 列舉之 451

- **現況**:規則 R-CN-07、R-LS-01 皆已實作(見 `sgud/rule/rulebook.md`);晚於 1.0.119 之改動.
  - 建構設定 `hostFingerprint`(OpenSSH 格式之指紋字串或其非空陣列):首次連線與自動重新連線皆於送出帳號密碼前核對,不符以固定訊息 `host key fingerprint mismatch` 拒絕;給了而無效或連線方式不是 SFTP 者建構即拋錯;未給者不核對,照舊連線.
  - `onTrace` 之 `hostKey` 事件(僅 SFTP)帶實際協商之主機金鑰指紋與是否已核對,供使用者取得要填之值.
  - FTP `ls`、`syncToLocal`、`syncToRemote`:`LIST` 之最終回應為錯誤碼(400 以上)者一律拒絕,只有 jsftp 於清單為空時自行造出者為空資料夾;以數據連線列舉時待伺服器之最終回應才完成.
- **測試**:`test/unit-host-key.test.mjs`、`test/api-sftp-host-key.test.mjs`、`test/api-ftp-ls-451.test.mjs`、`test/unit-conn-opt.test.mjs` 之 `hostFingerprint` 案;夾具 `fakeSftpServer`(`opt.hostKey`、`genHostKey`、回傳之 `fingerprint` 與 `auths`)、`fakeFtpServer`(`LIST` 與 `hooks.LIST`)、`connTestKit` 之 `switchProxy`(同一位址換接另一台伺服器).
- **已知缺口**:
  - 上傳中途斷線後為清理暫存檔而重新連線時,指紋不符只反映為上傳錯誤之「暫存檔未清除」後綴與 `reconnect` 之 `ok: false`,下一個操作才回固定訊息(README〈SFTP host key〉).
  - 真實 FTP／SFTP 伺服器未實測(只以假伺服器).
- **最近一次驗證**:2026-12-24(本機 Windows、wsemi 1.9.125):受影響之測試檔逐檔執行,0 失敗;全套未跑;變異 32 項全殺.

## FTP 操作依序執行、列表核對、無 `MLST` 之伺服器與斷線之錯誤(fp1893,2026-12-30)

- **現況**(晚於 1.0.123):規則 R-CN-08(同一 FTP 實例之操作逐一執行;SFTP 不排隊)、R-LS-02～R-LS-04、R-MLST-02、R-SN-05、R-SN-06、R-DL-13、R-DL-14、R-UL-09、R-LV-03、R-MSG-04 皆已實作,R-CN-04 改為只還原一次;行為改變見 README〈Breaking changes〉之「Versions after 1.0.123」.
- **測試**:`api-ftp-queue`、`api-ftp-no-mlst`、`api-ftp-listing`、`unit-parse-listing`、`api-transfer-loss`、`api-sftp-folder-kind`、`api-ftp-cwd-replay`、`api-download-fplocal-name`、`unit-sync-scale`、`unit-catch-assign`;夾具新增 `fakeFtpServer` 之 `replyRaw`(逐段送出回覆)與 `fakeSftpServer` 之 `READDIR` 可帶 `longname`、`attrs`、`STAT` 之 `fail(code)` 可指定狀態碼.
- **已知缺口**:遠端含指向資料夾之連結時,`syncToLocal` 於傳輸途中拒絕(2026-12-30 主控裁定維持,載於 README);指向檔案之連結每次重新傳輸(README〈Links on the server〉).不支援 `SIZE` 之伺服器,下載與上傳仍拒絕.SFTP 之列舉中逐字相同之檔名重複出現者不合併.真實 FTP 伺服器未實測(只以假伺服器).
- **最近一次驗證**:2026-12-30,Windows,全套 1,523 通過、0 失敗、2 略過(跨磁碟、僅 POSIX 者依環境略過).

## `conn` 含登入、`syncToRemote` 建立遠端資料夾、本機路徑以呼叫當時為準(ft2054,2026-12-31)

- **現況**(晚於 1.0.124):R-CN-01(FTP 之 `conn` 於登入成功後才完成)、R-CN-04(`cwd` 之 `PWD` 逾時即拒絕)、R-CN-08⑤(上傳之本機檔輪到時才查;`mkdir` 無事可做者仍排隊並查連線)、R-LS-04(`fdRemote` 確認不存在者由上傳建立)、R-FS-03(9 個收本機路徑之站點皆於呼叫當時定案)皆已實作;行為改變見 README〈Breaking changes〉之「Versions after 1.0.124」.
- **測試**:新增 `api-conn-login`、`api-sync-remote-missing`、`api-local-path-at-call`(子行程夾具 `test/lib/clientChdir.mjs`);增案於 `api-ftp-queue`、`api-ftp-cwd-replay`.夾具新增 `fakeFtpServer` 之 `hooks.LOGIN`(攔截 USER、PASS)、`fakeSftpServer` 之 `OPENDIR` 可 `fail(code)`、`STAT` 可由 `name` 分辨 `LSTAT`.
- 兩協定之 `mkdir` 於沒有要建立之資料夾時皆取得連線(回饋 #46);FTP `ls`、`syncToLocal` 之路徑以 `/` 結尾者與不加者同一結果(回饋 #47);大小寫衝突之比對鍵改用 wsemi `foldFileName`(須 1.9.134 以上).
- **已知缺口**:真實伺服器未實測(只以假伺服器).
- **最近一次驗證**:2027-01-01 全套 `npm test` 1710 passing、2 pending、0 failing;`eslint`(`src`、`test`)、README 格式、使用端資訊、行尾四項檢查通過.機械變異檢查兩組共 281 項:首輪存活 22 項,16 項由新增或既有案判殺,6 項為等價.各條改回舊寫法 16 項:14 項轉紅,另 2 項(SFTP 兩個同步之本機資料夾)為等價——本機於首次等待之前即列完.
