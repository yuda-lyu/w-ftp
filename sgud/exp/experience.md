# 累積經驗

本檔為執行工作時特有之累積經驗,留給後續之嘗試、執行與判斷,由agent自行編列、擴充與維護.過長時抽出舊者為`experience_<年月日>.md`,並於本檔註明何時抽出.

## wsemi 列舉函數之第 2 參數(2026-11-26,wsemi 1.9.80)

- `fsTreeFolder(fd, opt = {})`:第 2 參數由 `levelLimit` 改為 opt,`opt.levelLimit` 為有效正整數才限層,**未給即窮舉**;給數字(含舊寫法之 `4294967295`)拋 `invalid opt: must be an object`,故舊呼叫點漏改時測試會明顯轉紅,不會像 1.9.63~1.9.79 之 `null` 那樣靜默只列第 1 層.
- 重盤時「省略第 2 參數」之意義前後相反(舊為 1 層、新為窮舉);本庫之 `{}` 為本意窮舉,非舊式省略.
- 超出有效範圍之值(`Infinity`、`4294967296`、`1e10`、`'0x10'`)舊版取 1 層、新版視為未給而窮舉;本庫經 `ispint` 後這些值會流到 wsemi,本機端因此行為改變(改善,與 JSDoc 及遠端一致),以 `test/unit-ftp-tree-files-local.test.mjs` 之邊界值案守住.
- 變異驗證之鏡像根放 `./tmp/<任務名>/mirror-<id>/`(只複製 `src`、`test`、`package.json`),`node_modules` 由其上層解析至本庫根,無須目錄連結;錨點須恰出現 1 次否則報失敗.

## 下載暫存與逾時(2026-11-26)

- **FTP 之 `quit` 會排在未完成之 RETR 後面**:jsftp 控制連線依序處理指令,假伺服器之 RETR 攔截若停滯不回覆,其後 `quit` 要等到 `timeLimit` 才硬關閉;測試之停滯案放行後須回 `426` 結束該指令,否則 `afterEach` 之 `quit` 會多等一個 `timeLimit`(預設 60 秒).
- **SFTP 之 `fastGet` 無法中止**:逾時後背景傳輸仍續行,`quit` 斷線後其回呼可能永不來;故逾時當下即先刪暫存檔名(Windows 上開啟中之檔可刪),背景結束時只清不移,測試不等待「斷線後之傳輸結束」事件.若停滯於遠端 OPEN、逾時後才開啟本地檔,`fastGet` 會以 `'w'` 重建暫存檔名,此殘檔只由其結束時之清理或 24 小時殘留清理收掉.
- **FTP 取得資料 socket 後 jsftp 不再回報其錯誤**:數據連線中途正常關閉或被重置時 `download` 仍回完成,故完成與否一律以「寫入串流無錯誤關閉＋本地大小等於遠端大小」判定.
- **殘留清理之最短間隔以暫存區路徑為鍵、存於模組層**:同一測試檔內各案若共用同一暫存區,只有第一案會觸發清理(後續案收不到 `sweep` 事件);各案須各用不同之暫存區.
- **以 `mock.timers.enable({ apis: ['setTimeout'] })` 驗時間本身為規格者**(逾時門檻、重試間隔):只模擬 `setTimeout`,測試輔助之防懸置上限須用模組載入時保存之真實計時器;啟動被測物後須先確認其計時器已建立(以伺服器端訊號或傳輸函數被呼叫為同步點)再 `tick`.
- **ssh2 `utils.generateKeyPairSync('ed25519')` 偶發產出無法解析之私鑰**(實測 5000 次中 14 次,ssh2 1.17.0):`new Server` 即拋 `Malformed OpenSSH private key`;假 SFTP 伺服器之主機金鑰改為行程內只產一次並以 `utils.parseKey` 驗證.
- **FTP 之 `ftpStateTar` 於 `SIZE` 失敗時仍回 `size: 0`**(`cint('')`),頂層無 `err` 鍵,舊程式只用它做進度百分比而不受影響;加上大小核對後須另以 `rsize.err` 判定取不到大小並拒絕,否則任何非空檔皆被判為大小不符.
- **暫存檔名比目標檔名多約 20 個字元**,目標檔名接近 255 時會 `ENAMETOOLONG`(Windows NTFS 以 UTF-16 單位計、POSIX 以位元組計);基底以碼點截短至 150 位元組.
- **不必另設而被其他判斷涵蓋之檢查**(例:清殘檔時之「非本行程所有」被「行程已不存在」涵蓋,本行程必然存在)之變異必然存活且無法補案,應直接刪除該檢查而不是補測試.
- **Windows 上改名取代既有檔可能遇防毒占用**(`EPERM`/`EBUSY`/`EACCES`):移動採有界重試(共 5 次嘗試,間隔 200×次數毫秒),目標為資料夾時 `rename` 亦回 `EPERM`,須先判斷以免白等重試.

## 上傳暫存、核對、改名與逾時中止(2026-11-28;jsftp 2.1.3、ssh2 1.17.0、ssh2-sftp-client 12.1.1)

- **jsftp `put(stream)` 掛住**:`put` 對串流先掛 `'readable'` 監聽,串流進入暫停模式而 `pipe` 不流動(實測 5 秒 0 位元組);改用 `getPutSocket(stream, path, cb)`.數據 socket 由 jsftp 於收到 150 時以 `stream.pipe(socket)` 交出,覆寫該串流之 `pipe` 即可取得 socket 供逾時銷毀.
- **jsftp 之上傳回呼早於伺服器最終回應**:`getPutSocket` 於數據 socket 關閉即回呼,`226`/`4xx` 尚未到;若此時送下一指令,失敗回應會錯派給下一指令.須監聽 `'data'` 事件等最終回應;併發指令之回應以 `commandQueue[0].action` 分辨(150 標記使 STOR 移出佇列).
- **jsftp 控制連線關閉時不回呼進行中之指令**,`'error'` 事件無監聽者即使行程中止;銷毀後的 jsftp 物件再下指令會自行重建 socket 但舊佇列卡住,故中止後一律換新物件,新物件掛 `'error'` 空監聽,且非同步延續須固定「送出指令之連線」——遲到的舊連線錯誤曾銷毀了重新連線之新連線(測試抓到).
- **ssh2 `fastPut` 兩個坑**:本機檔傳輸中被截短時零長度寫入走 `nextTick` 回呼而重讀同一段,無限迴圈;連線關閉時 `onerror` 仍對已斷通道送 `close` 而永不回呼.上傳改自寫 `open`/`write`/`close`(64 並行、32 KiB),真 OpenSSH `sftp-server` 上吞吐與 `fastPut` 相當(100 MiB 約 8 秒,改前 7.5～10.6 秒).ssh2 `Client` 之 `'close'` 事件早於各通道收尾,「寫入於收尾之後」之案須等 `'close'` 後再 `setImmediate`.
- **ssh2-sftp-client 之路徑改寫**:`mkdir` 內 `normalizeRemotePath` 把 `.` 起首者一律當 `./`;`realpath('.')` 為 `/` 時組出 `//a/b`,Windows 之 `path.parse` 視為網路路徑、遞迴不收斂(假伺服器即重現).先以 `path.posix.join(realpath, 相對路徑)` 轉絕對路徑.
- **ssh2-sftp-client 之 `stat` 把 SFTP 一般失敗(code 4)亦報為不存在**:判斷「刪不掉是否因不存在」改用原始 `sftp.stat` 只認 code 2.
- **ssh2 之 `destroy()` 於 socket 不可寫(已 `end()`)時不作用**,須另銷毀 `client._sock`;主動銷毀時設 `endCalled` 免全域監聽印訊息,並清 `sftp` 使其後之指令立即失敗(否則送往死通道而永不回應).
- **本機有真 SFTP 實作可測**:Git for Windows 內附 `usr/lib/ssh/sftp-server.exe`,以 ssh2 伺服端之 `subsystem` 接其 stdin/stdout 即得真 OpenSSH 行為;`-P posix-rename`、`-P rename,posix-rename`、`-P remove`、`-R` 可模擬無擴充、不可改名、不可刪、唯讀之伺服器.
- **假伺服器之 STOR 須比照真實伺服器逐段寫檔**(收到指令即建立檔案);事後整檔寫入會在客戶端已刪除暫存後把它重建,使「無殘檔」斷言失準.
- **清理與還原邏輯之盲點由唯讀獨立複審抓到**(重連之新連線無 `'error'` 監聽、交換退路斷線不重連、quit 與重連交錯拋 TypeError):逾時/斷線/重連之交錯,自寫測試易只覆蓋「逾時」一路,須另列「斷線」與「quit」兩軸.

## 連線生命週期:逾時、隱式重連、conn 錯誤(2026-11-28;jsftp 2.1.3、ssh2-sftp-client 12.1.1、ssh2 1.17.0)

- **jsftp `execute` 於控制 socket 不可寫時自行重建連線**(重新登入、不重放 `cwd`,且上一條之指令佇列若有進行中指令則新連線永遠送不出);停用法:覆寫實例之 `execute`,socket 不可寫即以錯誤呼叫回調.`Jsftp` 建構即連線,`'data'` 事件含 220 歡迎訊息;`'error'` 無監聽者使行程中止.
- **ssh2-sftp-client `cwd()` 不收參數**(只回登入資料夾),`pwd` 方法不存在;原版 `ftp.cwd(x)` 在 SFTP 成功回傳卻不生效,是「寫到別處並回成功」之同形.其全域監聽預設寫 console(含主機訊息),建構子第 2 參數可傳靜默回調.
- **`endCalled=true` 銷毀 SFTP 連線後,進行中之 promise 可能永不結束**(`fastGet` 之回呼送往死通道);凡要使其結束者,須自掛連線死亡事件(`onDead`)以固定訊息 reject,且用 `setImmediate` 讓函式庫自身之錯誤先行(伺服器斷線時沿用原錯誤).
- **ssh2-sftp-client 之遞迴 `mkdir` 處理不了含 `..` 之路徑**(父層未建時對 `<父>/..` 建立而失敗);含 `..` 者改逐層 `stat`(跟隨連結)後建立,其餘沿用其遞迴(其 `exists` 用 `lstat`,逐層呼叫會把符號連結資料夾判為非資料夾).
- **字面正規化路徑(`posix.join/normalize`)與伺服器解析 `..` 不一定相同**(符號連結);工作資料夾解析只串接,`..` 交伺服器.
- **就緒等待與重連之競態只有唯讀獨立複審抓到**(嘗試期間另行 `conn`,回傳未就緒之新連線;上傳中止清空連線於未重放時即清;控制連線關閉不釋放數據 socket);自寫案偏重「逾時」,須另列「conn／quit 交錯」「僅控制連線關閉」兩軸.
- **下游測試是相容性金絲雀**:`conn` 失敗後 `quit` 由「成功」改「reject 未連線」會使下游兩案失敗;改連線生命週期前先 Grep 下游對 `quit`／訊息之斷言.沙箱複本跑法:複本放 `tmp/<任務>/ds`,以 `module.registerHooks` 把裸名匯入導向下游 `node_modules`、`w-ftp` 導向要驗之 `src`(`NODE_OPTIONS=--import=…`),改前改後各跑一次比對.
- **等價／備援之守門**:`reqLink` 之死連線檢查、下載取得 socket 前之 `onDead`、`guardExecute` 三者互為備援,單一變異存活屬正常;可觀察之判準是伺服器累計連線數(隱式重連會多出一條).
- **修正本身之缺陷由第二輪唯讀複審抓到**(收窄只審上一輪修改):一律 `release()` 會銷毀併發下載之數據 socket(jsftp 之 `_pasvSocket` 只記最後一個);共用之重新連線嘗試被某一等待者取消時波及他人;取消後未即清除 `pending`,緊接之要求併入已取消者;`quit` 收尾之取消須限定其所關閉之連線.這類時序以假連線之單元測試(閘門控制就緒)可決定性重現,比經假伺服器快且穩.

## 控制連線指令注入與 SFTP 之 NUL(2026-11-28,排程第 716 項;jsftp 2.1.3、ssh2 1.17.0)

- **jsftp 之指令組法**:`raw(名稱, 參數…)` 以空白串接後整串 `trim`(結尾之 CR/LF 因此被去掉而不成注入,檢查仍須拒絕),`list`/`retr`/`stor` 直接串字串經 `execute`(不 `trim`),登入之 `USER`/`PASS` 亦經 `execute`;指令名稱送出時為小寫(假伺服器紀錄為 `stat .` 而非 `STAT .`).非字串值(陣列、具 `toString` 之物件)被串接而同樣可注入,故檢查須先轉字串並送出轉換結果(物件之 `toString` 每次可回不同值).
- **全部指令之單一送出點是 `client.execute`**:包一層可擋住任何漏檢之路徑;行為測試以替換 `Jsftp.prototype.ls`(在原函數前串上注入段)模擬漏檢.
- **寬鬆行尾要由夾具提供**:假伺服器只認 CR LF 時,單獨 CR 或 LF 之注入看不出效果;`fakeFtpServer` 之 `anyLineEnd` 比照寬鬆之真實伺服器.「修前可注入」之證據取伺服器紀錄出現 `DELE` 且受害檔消失.
- **斷言「未送出任何指令」要有順序界線**:拒絕後立即斷言可能早於伺服器收到指令而假綠;拒絕後在同一控制連線做一次往返(`pwd`),再斷言期間之紀錄恰為 `['pwd']`.
- **OpenSSH `sftp-server` 收到含 NUL 之路徑即整個工作階段結束**(`process_*: parse: invalid format`,離開碼 255),且不支援伺服器端自動重連之本套件實例須再 `conn`;ssh2 客戶端以長度前綴原樣送出 NUL,不攔截.實測法:ssh2 伺服端之 `subsystem` 接 Git 內附 `sftp-server.exe`(見下節既有經驗).
- **入口檢查提早 reject 會改變「失敗後之實例狀態」**:conn 之檢查若在建立連線前直接拒絕,實例沒有任何目前連線,其後 `quit` 變成「未連線」錯誤,違反第 708 項「conn 失敗後 quit 照常完成」(下游依賴);須以 `keeper.refuse` 登記已死連線.由唯讀獨立複審抓到,自寫案只斷言了 conn 與其後之 `pwd`——新增的拒絕通道要逐一列「拒絕後各操作與 `quit` 之行為」.
- **原始碼盤點型掃描器之盲點多半是慣用寫法**:本庫 SFTP 以 `req(link, (c) => c.xxx(...))` 送出,回調參數名不在連線物件名單而掃不到;掃描器須把包裝函數之回調參數視為連線物件,並對每種盲點寫自測.
- **Write 工具把 `　` 類跳脫解碼成字元本身**:測試字串中之不可見字元以 `String.fromCharCode` 產生,否則 eslint `no-irregular-whitespace` 會擋(模板字串內)且內容不可見.

## 伺服器回報名稱成本機路徑、FTP 首尾空白(2026-11-28,排程第 716 項接續輪;Windows 11、Node 24.22)

- **同步工具之本機路徑穿越**:`path.resolve(本機目標, 伺服器名稱)` 對 `../x`、絕對路徑、`\\?\…` 直接寫到目標外且回成功;`download(fpRemote, fpLocal)` 之呼叫端自組本機路徑者(依 `ls` 名稱)同樣須自行檢查.判斷落點用 `path.relative`,不比字串前綴(`out-evil` 與 `out` 同前綴);另加名稱層檢查(落點層擋不住 `a/b` 子資料夾名與 Windows 之裝置名、尾端點).
- **Windows 名稱實測**:Node `fs` 以 `\\?\` 路徑寫入,**不修剪尾端點與空白**,`NUL`、`COM1` 建成一般檔;但 `cmd type a.txt.` 取到 `a.txt`、`type NUL` 取到裝置、`... ` 類讀不到——「寫得進」不等於「別的程式讀得到」.`q:s` 經 `path.resolve` 解析到他磁碟(`C:x` 同磁碟則解析在目標內);`a.txt:s1` 經暫存區改名失敗(ENOENT)但暫存區殘留以冒號前半為名之檔;`..\x`、`x\..\..\y` 為穿越.
- **NTFS 大小寫摺疊要實測**(對 BMP 全部單碼元建檔比對):逐字元轉**小寫**之鍵漏判 0;轉大寫漏判 54(`ᾳ`/`ᾼ` 類,完整大寫為兩字元)且誤併 `ı`/`i`、`ſ`/`s`、`µ`/`μ`、`ς`/`σ`.大寫表隨磁碟區而異,罕用字元仍可能不符.
- **列表解析之過濾**:parse-listing 對 unix 與 msdos 列濾除恰為 `.`、`..` 之名,但**符號連結列 `.. -> x` 於切分後得名稱 `..`**(濾除早於切分);它亦 `trim` 整列(名稱首尾空白消失),jsftp 另對名稱做 NFC.ssh2 `readdir` 濾除恰為 `.`、`..`,其餘(含 `.. `、空字串、含 `/`、NUL)原樣交出.
- **jsftp 之修剪只在 `raw`**(整串 `trim`):`mlst`/`size`/`rnto` 被修剪而 `retr`/`stor` 不被,故 `upload(f,'a.txt ')` 之暫存名(尾為 `.part`)寫入正常、改名落到 `a.txt`——覆蓋他檔且回成功.拒絕之界定用 `s !== s.trim()`(JS 之空白共 25 碼位,含 U+00A0、U+2028、U+3000、U+FEFF;U+0085、U+180E、U+200B 不在內).逐層建資料夾之操作另須擋資料夾段結尾(`MKD ./a ` 被修剪成 `./a`).
- **穿越測試之沙盒**:本機目標放沙盒第 4 層,敵意名稱(含絕對路徑)一律指向沙盒內,整個沙盒樹前後比對;修前紅以鏡像根(放 `tmp/` 下)跑,舊碼寫到任何地方都在沙盒內.跑前後另比對磁碟根與上層資料夾清單.
- **兩層檢查之落點層**須有只有它抓得到之案:以 `toString` 每次回不同字串之 `fdRemote`(組合時 `../..`、剝除時空字串)使名稱皆合格而路徑落在外,單元案直呼 `ftpTreeFilesInLocalAndRemote`.
- **Write 工具會把部分 `\uXXXX` 解碼**:正則裡之上標數字寫 `\xB9`,測試中之不可見字元寫 `\u{XXXX}`,寫入後以腳本盤點殘留之特殊碼位.

## opt 讀取收斂至 wsemi `getOptReader`(2026-11-27,wsemi 1.9.82)

- **只用 `.read` 之站點,`tag` 與 `opt.debug`、`opt.funLog` 皆不可由行為觀察**:`getOptReader` 之警告只在 `rd(key, def, check, …)` 檢測未過時才出,`.read(key)` 不檢測不警告;本庫(`downloadViaTemp`)只讀 `onTrace`、`fdDownloadTemp` 之原值,檢測交下游(`getTrace`、`resolveFdTemp`).故「接線」之行為證據取 `getOptReader` 於呼叫時必讀 `opt.debug` 一次(以 Proxy 記錄讀取之鍵,`debug` 非 true 時不讀 `funLog`),`tag` 只能以原始碼掃描釘住.
- **`traceOf` 外層之 `try/catch` 會遮掩 `onTrace` 站「改回直取」之變異**(直取拋錯被 `traceOf` 自己吞掉而回 `null`,行為與經讀取器同);要驗讀取拋錯視為未給,須以 `fdDownloadTemp` 站(外層無 `try/catch`)與非物件 opt(`undefined`、`null`)之案.
- **變異鏡像根放 repo 之 `./tmp/` 下即可解析上層 `node_modules`**(不必建目錄連結):測試以該鏡像根為工作目錄、mocha 以 repo 之絕對路徑啟動.

## wsemi 1.9.91 之 `getOptReader` 改制(2026-12-01,第 800 項)

- **以 Proxy 之 `get` 陷阱記錄讀取之鍵,於 wsemi 1.9.91 起失效**:`getOptReader` 改為每鍵只經一次 `Object.getOwnPropertyDescriptor` 讀取,Proxy 只觸發 `getOwnPropertyDescriptor` 陷阱(判型另觸發 `getPrototypeOf`),`get`、`has`、`ownKeys` 不被諮詢.接線證據改為「全程描述子陷阱之鍵集合」加「`get`/`has`/`ownKeys` 陷阱 0 次」(直取、lodash `get`、展開必經後者),不斷言讀取之時點(每鍵快取後,讀取時點隨 wsemi 實作而變).
- **鍵集合之 `debug` 只能證明「至少一站經讀取器」**:`traceOf` 與 `fdDownloadTemp` 站同一次下載內皆讀 opt,其中一站改為自寫之描述子讀取時,另一站仍讀 `debug`,鍵集合不變;該形狀由「非一般物件 opt」案(函數之自有屬性仍可被自寫讀取器讀到)與原始碼掃描殺死.
- **盤點「單次呼叫 opt」之站點要含展開(`{ ...opt }`)**:先前只盤 `getOptReader` 與自寫讀取器,漏了 Core 之同步以 `{ ...opt, ftpLs, ... }` 轉交、再由 lodash `get` 讀取;展開會複製函數之自有屬性、對已撤銷之 Proxy 拋 `TypeError`、對拋錯之存取器拋錯,與 V4 丙不一致.盤點指令加 `git grep -nE "\.\.\.opt(Call)?\b" -- src`.

## 名稱與落點判定改用 wsemi `isFileName`、`isPathInside`(2026-11-29,wsemi 1.9.86)

- **名稱層檢查提前,下游同一值之檢查案會改走上游訊息**:Windows 之控制字元名稱改由列舉時之名稱檢查拒絕後,原以 `U+0001` 驗「送出端控制字元檢查」之兩案(`api-ftp-arg-ctl`)轉紅;能同時通過名稱檢查且本機可建立之控制字元只有 `DEL`(U+007F),以它保留送出端之案(拿掉 `ftpLs`／`ftpDownload` 入口檢查仍會紅).改判定前先 Grep 測試內以同類輸入驗別道檢查之案.
- **`isFileName` 各平台一律拒反斜線,預設平台為執行端**:遠端(上傳方向)名稱不可用它——Linux 伺服器上之 `a\b`、`a:b` 合法.下載方向要「非 Windows 容許反斜線」者本庫不保留(派工定改用).
- **升相依本身之行為改變不在本庫 diff 內**:以「改前 `src`＋舊版 wsemi(`npm pack` 解到鏡像根之 `node_modules`)」對「改後 `src`＋新版」各跑同一探測,才看得出 `fsIsFolder`、`fsIsFile` 語意改變之可觀察影響(掛載點型連結、具名管道).掛載點型連結之探測,連結目標須放在**別的上層資料夾**:同一上層之目標第二道判定本不攔,新舊結果相同而誤以為沒改.清除時先以非遞迴 `rmdirSync` 拆連結.
- **Edit 工具剪掉錨點尾端空白**:以 `//fold, ` 這類結尾含空白之錨點取代會吃掉該空白;錨點結尾用非空白字元.

## 建構設定改經 `getOptReader`、`fdDownloadTemp` 比照寫入目標(2026-12-02,第 795 項)

- **同一個鍵有三層讀取站時一併改**:`fdDownloadTemp` 於建構設定、`download`、`syncToLocal` 各讀一次;只改建構層會使 `download(..., { fdDownloadTemp: '' })` 仍靜默改用實例層級,與「寫入目標給了而無效即拒」不一致.嚴格鍵所在之入口依 V4 丙自動拒收非一般物件之 opt,故拒收範圍是「讀嚴格鍵之入口」(建構、`download`、`syncToLocal`),`syncToRemote` 與其餘入口不讀暫存區、不拒,以 `syncOptOf(opt, op)` 之第 2 參數區分(未給 `op` 者維持 `rd.read`).
- **入口檢查與使用處檢測都用同一個嚴格函數**:`ftpDownload` 在建立本機資料夾前先查(`fdTempOfCall`),`downloadViaTemp` 於使用處再查一次;存取器於兩次讀取回不同值時,兩次都是已檢測之值,不會寫到無效路徑,代價是兩次讀取而非一次(不另傳遞入口之結果,免改 `downloadViaTemp` 之簽章與其單元測試).
- **`rd.strict` 把 `null` 視為未給**:改前 `transportation: null` 為無效(lodash `get` 之預設值只補 `undefined`),換成 `rd.strict('transportation', 'FTP', …)` 即使 `null` 改取 `FTP`.首輪因任務書〈不得改變〉列「本輪未列之 opt 鍵之處置」,於 `rd.strict` 之外加 `rd.read(key) === null` 補回拒絕;最末輪主控裁定依 V5 改為未給,補拒已移除,`api-error-echo` 之 `null` 案改為「不拋錯」並新增 `api-transportation-default`(真實 `WFtp` 經假 FTP 伺服器,證 `null` 走 FTP 協定而非只「不拋錯」).教訓:「不拋錯」不證明取到正確之預設,預設值之案須以可觀察之協定行為(伺服器收到 USER/PASS、`pwd` 回傳形狀)斷言.
- **讀取拋錯之存取器的處置因讀法而異**:`hostname`、`username`、`password`、`transportation`、`fdDownloadTemp` 以 `rd.strict` 拋該鍵之固定訊息(原先 lodash `get` 會把存取器之原錯誤原樣拋出,含其訊息);`port`、`timeLimit` 以 `rd.read` 得 `undefined` 而取預設(原先亦是原錯誤拋出).兩者皆屬訊息或處置改變,已列 README〈Breaking changes〉.
- **以 `pwd` 往返作「此前之指令皆已到伺服器」之順序界線時,SFTP 之 `pwd` 會送 `REALPATH '.'`**:FTP 為 `PWD` 指令;斷言「拒絕時未送任何東西」須扣除界線自身(`test/lib/connTestKit.mjs` 之 `sentSince`).
- **時間字串經本機時間往返再改偏移,於夏令空窗會錯**:把 UTC 時刻字串交給 `dayjs`(以本機時間解析)再附 `+00:00`,時刻落在本機空窗時進位一小時(Apia 整日跳過者偏一天),台北與 UTC 主機測不出;時區敏感之案須含有夏令時間與整日跳過之時區(紐約、倫敦、Lord_Howe 半小時、Apia),以子行程 `env.TZ` 指定並斷言 `getTimezoneOffset`(第 846 項,規則 R-TM-02).
- **V8 對 ISO 字串之越界日期自行進位、越界時分則回 Invalid Date**:`2024-02-30T…+00:00` 照常解析為 3 月 1 日;要區分「是否驗欄位範圍」之護欄案須用越界之時(如 25 時),用 2 月 30 日者對該變異為等價(第 846 項,變異 M13).
- **偶發逾時先量「被限時之操作」實際耗時,再以限速替身決定性重現**:「以串流讀本機檔」案之續用上傳(48 MiB、`timeLimit` 2000 毫秒)平時只要 0.15～0.25 秒,本機並行跑全套重現不出;在鏡像副本把假伺服器之收資料速度限到數 MB/s,即以同一訊息 `ftpUploadCore timeout[2000]` 失敗,改傳小檔後通過.被測的是「實例可續用」,續用資料量應與該案要驗的背壓脫鉤.
- **`dayjs(undefined)` 是「現在」**:把可能缺值之時間直接交給 `dayjs`,缺值會變成當下時刻而非失敗;格式化前先以 `Number.isFinite` 守門(SFTP 缺時間屬性時 ssh2-sftp-client 給 `NaN`).
- **`dayjs` 之 `Z` 偏移取整至 15 分鐘**:歷史時刻(台北 LMT +08:06 等)之字串與實際時刻差數分鐘;多時區案不要用 1972 年以前之時刻作期望值(只在 UTC 斷言年份 0050).
- **改完檔後用腳本核對換行,不靠 `grep -c $'\r$'`**:本輪一個測試檔於後續編輯後整檔變成 LF、另一檔有 3 行為 LF(`eslint --fix` 新產生之行),`grep -c` 於同一工作階段先後給出相反結果而不可靠;以 Node 逐行統計 CRLF／LF(`./tmp/ft795/eol.mjs`,不入庫)後以 Write 寫之腳本統一為 CRLF;原因(Edit 或 `--fix`)未釐清,只記觀察.

## 時間欄位改 wsemi `date2str`(2026-12-04,第 866 項,wsemi 1.9.98)

- **`date2str` 取最接近整分,不是取本機時鐘之真實欄位**:含秒之歷史偏移(如紐約 −04:56:02)下,字串之時刻欄位是「時刻加整分偏移」,與本機 getter 之欄位差至多 30 秒;需要本機時鐘欄位(如列表時刻視為 UTC)時**不可取其前 19 字元**——`Asia/Kathmandu` 列表 `Dec 31 1919 23:00`(當時 +05:41:16、次日改 +05:30)改前正確而該寫法差 16 秒(外審 sol 指出,改以 getter 轉寫欄位).
- **新舊對拍之判準要比「理想時刻」,不只比「差異是否落在缺陷處」**:初版只在列表時刻之偏移為 15 分倍數時要求新舊相同,換算後時刻偏移正常而來源含秒之回歸因此漏判;改以 `Intl` 偏移算理想時刻、要求改後輸出恰指之,並植入該回歸驗工具.
- **歷史偏移之時區測試以 `getTimezoneOffset` 斷言生效,不比時區名**:V8 對含秒之偏移截去秒(`Africa/Monrovia` 1970 年得 `44`),Node 之 ICU 把 `Asia/Kathmandu` 回報為 `Asia/Katmandu`;本節之「`dayjs` 偏移取整至 15 分鐘」(上節)於第 866 項後不再適用,1972 年以前之時刻可作期望值.

