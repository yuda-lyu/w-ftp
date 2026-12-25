# 累積經驗

本檔為執行工作時特有之累積經驗,留給後續之嘗試、執行與判斷,由agent自行編列、擴充與維護.過長時抽出舊者為`experience_<年月日>.md`,並於本檔註明何時抽出.

## wsemi 列舉函數之第 2 參數(2026-11-26,wsemi 1.9.80)

- `fsTreeFolder(fd, opt = {})`:第 2 參數由 `levelLimit` 改為 opt,`opt.levelLimit` 為有效正整數才限層,**未給即窮舉**;給數字(含舊寫法之 `4294967295`)拋 `invalid opt: must be an object`,故舊呼叫點漏改時測試會明顯轉紅,不會像 1.9.63~1.9.79 之 `null` 那樣靜默只列第 1 層.
- 重盤時「省略第 2 參數」之意義前後相反(舊為 1 層、新為窮舉);本庫之 `{}` 為本意窮舉,非舊式省略.
- 超出有效範圍之值(`Infinity`、`4294967296`、`1e10`、`'0x10'`)舊版取 1 層、新版視為未給而窮舉;本庫經 `ispint` 後這些值會流到 wsemi,本機端因此行為改變(改善,與 JSDoc 及遠端一致),以 `test/unit-ftp-tree-files-local.test.mjs` 之邊界值案守住.
- 變異驗證之鏡像根放 `./tmp/<任務名>/mirror-<id>/`(只複製 `src`、`test`、`package.json`),`node_modules` 由其上層解析至本庫根,無須目錄連結;錨點須恰出現 1 次否則報失敗.

## 下載暫存與逾時(2026-11-26)

- **FTP 之 `quit` 會排在未完成之 RETR 後面**:jsftp 控制連線依序處理指令,假伺服器之 RETR 攔截若停滯不回覆,其後 `quit` 要等到 `timeLimit` 才硬關閉;測試之停滯案放行後須回 `426` 結束該指令,否則 `afterEach` 之 `quit` 會多等一個 `timeLimit`(預設 60 秒).
- **SFTP 之 `fastGet` 無法中止**:逾時後背景傳輸仍續行,`quit` 斷線後其回呼可能永不來;故逾時當下即先刪暫存檔名(Windows 上開啟中之檔可刪),背景結束時只清不移,測試不等待「斷線後之傳輸結束」事件.若停滯於遠端 OPEN、逾時後才開啟本地檔,`fastGet` 會以 `'w'` 重建暫存檔名,此殘檔只由其結束時之清理或 24 小時殘留清理收掉.(晚於 1.0.120 起下載不再用 `fastGet`,見〈SFTP 下載不用 `fastGet`〉;本條只留供他處再用 `fastGet` 時參考.)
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
- **`endCalled=true` 銷毀 SFTP 連線後,進行中之 promise 可能永不結束**(如 `fastGet`:回呼送往死通道);凡要使其結束者,須自掛連線死亡事件(`onDead`)以固定訊息 reject,且用 `setImmediate` 讓函式庫自身之錯誤先行(伺服器斷線時沿用原錯誤).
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

## 必填遠端路徑、SIZE 回覆、下載回調、暫存清理(2026-12-06,第 951 項,wsemi 1.9.104)

- **(951 當時之作法;951b 起已改為嚴格,見下節)「必填路徑」不能一律 `isestr`**:FTP 入口之非字串值(數字、陣列、具 `toString` 之物件)依 R-ARG-01 轉字串一次後檢查,`api-ftp-arg-ctl` 之〈非字串之路徑值〉6 案釘住(含 `syncToRemote(local, 2024)` 上傳至資料夾 `2024`);改成嚴格 `isestr` 首輪全套即 6 紅.改為「先轉字串再拒 `undefined`／`null`／空字串」(`ftpPathReq`),SFTP 之非字串本就不可用(`cwd` 改前即拒)故嚴格.**動手前先 Grep 測試內以非字串餵該入口之案**(本輪於全套首跑才發現,單看函數名 Grep 找不到).
- **同一規則換了檢查函數,AST 守門之期望表要一併改**:`unit-remote-arg-entries` 之 `want` 以檢查函數名比對,SFTP 列原本不帶函數名(一律 `sftp`);期望表加 `fn` 時要把 FTP 專屬之 `ftpPathDirs` 限定在 FTP 列(`m === 'ftp' ? 'ftpPathDirs' : undefined`),否則 SFTP 之 mkdir、upload 列誤紅.
- **縱深防禦會使既有之接線案失去可達性**:`ftpTreeFilesInLocalAndRemote` 之落點核對原以「toString 每次回不同字串之 fdRemote」驅動;入口與列舉模組皆拒非字串後,字串 fdRemote 於組合與剝除時恆相同,落點核對於合法輸入下不可達(`tmp` 下一次性腳本以 40000 筆含 `..`、`$&`、反斜線之隨機字串實測 0 次觸發).原 3 案改驗被必填檢查擋下,並於帳本〈已知限制〉載明該變異為等價.
- **wsemi `isPidAlive` 對無效 pid 回 `false`(判為已死)**,與改前自寫(`!(pid > 0)` 回存在、`process.kill` 對非 int32 拋 `ERR_INVALID_ARG_TYPE` 亦回存在)相反:直接換上會刪掉檔名帶 `0`、`2147483648`、超長數字之殘檔;須先 `iseint(pid, { min: 1, max: 2147483647 })` 擋下並回存在.上下界各需一案(上界 `2147483647` 於 Windows、posix 皆 `ESRCH`;下界 `1` 只在 Windows 為 `ESRCH`,posix 為 init,該案以 `process.platform` 限定).
- **`pmRetry` 取代自寫重試時事件與計時器之時序不變**:`onRetry` 於決定重試後、`delay` 之前同步呼叫,與改前「先發 `retry` 事件再 `await delay`」同序;wsemi `delay` 於呼叫時才取全域 `setTimeout`,`mock.timers` 假時鐘照常有效.`pmRetry` 不對最後一次嘗試呼叫 `shouldRetry`,原錯誤原樣外拋.
- **`iseint('-0')` 為真而 `Number('-0')` 得 `-0`**:改前 `cint('-0')` 得 `0`;`assert.strict.deepEqual` 以 `Object.is` 比對,`-0` 與 `0` 不等,故取 `Math.abs` 並加案(變異檢查之 `min: 0 → -1` 以 `213 -1` 之案殺).
- **兩協定下載之回調拋錯皆使行程中止**:FTP 於數據 socket 之 `'data'` 事件、SFTP 於 ssh2 `fastGet` 之 `step` 回調(兩者修前皆以子行程重現:離開碼非 0、stderr 有回調之錯誤);修法同上傳端 `try`/`catch`.(951 當時 async 回調之 rejection 兩端皆未處理,951b 已補,見下節.)
- **Write 工具產出之新檔為 LF,本庫為 CRLF**:新檔寫完以腳本統一為 CRLF(`tmp/ft951/eol.mjs` 一次性,不入庫);`Edit` 對既有 CRLF 檔保持 CRLF.
- **變異檢查選測試檔**:全套約 40 秒(平行)、序列約 162 秒;選與改動相關之 23 檔(基準 20 秒、739 案)跑 81 個變異約 6 分鐘;長耗時之 `api-ftp-conn`、`api-sftp-conn`、`api-sftp-download-temp` 不選.存活者為邊界值(`min: 0 → -1`、pid 上下界),補案後殺.

## 必填路徑改嚴格、`mkdir` 必填、進度回調之 rejection(2026-12-06,第 951 項續輪 951b,wsemi 1.9.104)

- **必填路徑之嚴格形(主控裁示,依 dspec S1)**:`syncToLocal`／`syncToRemote` 之 `fdRemote`、`cwd`／`stat`／`isFile`／`isFolder` 之 `fpRemote`、`mkdir` 之 `fpRemote`,兩協定一律「非空原始字串」,數字、陣列、含 `toString` 之物件、`String` 包裝物件皆於入口 reject(`chkRemoteArg` 內單一出口 `must`);不轉字串.範圍只含「必填」者:`ls` 之路徑(未給即當前資料夾)與連線憑證仍依 R-ARG-01 轉字串一次,測試釘住其差異(`ls(2024)` 送 `stat 2024`、`cwd(2024)` 拒收),屬需主控裁示之缺口.
- **被舊寬鬆行為釘住之測試由跑出來找,但先 Grep 縮小**:改嚴格後紅者全在 `api-ftp-arg-ctl`(非字串之路徑值、`mkdir` 陣列、`syncToRemote(…, 2024)`)與 `unit-remote-arg-entries`(`mkdir` 期望表);兩者皆以「非字串餵該入口」之字面 Grep 預判,與實跑相符.另 `api-sync-required-path` 之 `cwd` 重放案(被拒之 `cwd` 不得記入重新連線之重放清單;FTP 以 `srv.dropControls()` 後期望只重放 `['cwd dst','cwd dst']`)確認被拒者不進重放.
- **進度回調之 rejection 不只 4 個站點**:傳輸端 4 個(下載 FTP `'data'`、SFTP `step`;上傳 FTP `onSent`、SFTP `put` 回調)外,`ftpSyncToLocal`／`ftpSyncToRemote` 之包裝 `cb` 以 `if (isfun(cbProcess)) cbProcess(msg)` 把回調再包一層而吞掉其回傳之 promise——只改傳輸端時,經同步入口之 async 回調照樣 unhandled.以 AST 守門(`unit-call-user-cb`)逐檔釘住「`src` 不得直接呼叫 `cbProcess`、經 `callUserCb` 之站點各檔數」,新增站點漏接即紅.
- **unhandledRejection 須自行收集**:mocha 對案內之 unhandledRejection 不判失敗(只有 Node 預設之行程中止會在子行程中出現).單元測試以 `process.on('unhandledRejection')` 收集、讓出事件迴圈數輪、以 `Set` 去重(同一拒絕可能收到 2 次);整合測試以子行程(`test/lib/clientCbAsync.mjs`)跑完整傳輸,斷言子行程自行退出且離開碼 0、輸出不含子行程自印之 `UNHANDLED` 標記(夾具以 `process.on('unhandledRejection')` 印出)、檔案內容完整、回調仍被多次通知.
- **`callUserCb` 之寫法要點**:取 `then` 於 `try` 內(getter 可能拋錯);非原生 thenable(他套件 Promise 實作)須呼叫其 `then` 並給出處理函數,以 `Promise.resolve(r).then(null, () => {})` 接手(只認 `instanceof Promise` 之變異 W15 於首版測試存活,補「非原生 thenable 之 `then` 被呼叫並收到兩個函數」案後殺);回傳值不轉出.
- **多餘守衛產生之等價變異,簡化原式而非補案**:`callUserCb` 首版以 `r !== null && r !== undefined && isfun(r.then)` 判斷,`&&`→`||` 之 2 個變異因外層 `try`/`catch` 吞掉 `TypeError` 而不可區分(存活);處置為簡化成 `isfun(get(r, 'then'))`(`lodash-es/get` 對 `null`、`undefined`、一般值皆回 `undefined`),守衛與其運算子一併消失,第 2 輪全殺.
- **自選接線變異之陷阱**:mutcheck 不對賦值式呼叫與「換用相鄰函數」產生變異,另於鏡像根植入 15 個(各入口改回寬鬆檢查、各回調站點改回只擋同步拋錯、`callUserCb` 缺 rejection 處理)並跑相關 7 檔.取代文若以 `(` 起首(如 `((f, a) => {…})(cbProcess, …)`),無分號風格之原始碼會把它接到上一行而於執行時拋 `TypeError`,變異因崩潰而假「殺」;須以前導 `;` 起首並以「失敗之首案是否為預期斷言」核對(W8~W11 初版即因此假殺,重跑後為真殺).
- **`mutcheck --rerun` 之限制**:上輪 81 個變異中 55 個之變異行已不存在(`src` 已改),工具以 WARN 略過,只剩 26 個可確認「未退步」;故最後仍須對全部改動行全跑一輪.全跑 75 個變異約 9 分鐘(測試基準 29 秒),全程不得改任何檔.
- **偶發失敗之處置紀錄**:首輪全套 `api-sftp-upload-temp` 之「同一實例兩個上傳同時逾時」案失敗一次(第二個上傳以 ssh2 原錯誤「No response from server」reject,非模組之逾時訊息;ssh2 `cleanupRequests` 於通道關閉時對待處理之請求回此錯);該案不涉進度回調,單跑 3/3、其後全套 5 次與複製配置 1 次皆通過,疑為負載相依之競態,是否為既有未證,留待另案.

## 時間欄位改 wsemi `date2str`(2026-12-04,第 866 項,wsemi 1.9.98)

- **`date2str` 取最接近整分,不是取本機時鐘之真實欄位**:含秒之歷史偏移(如紐約 −04:56:02)下,字串之時刻欄位是「時刻加整分偏移」,與本機 getter 之欄位差至多 30 秒;需要本機時鐘欄位(如列表時刻視為 UTC)時**不可取其前 19 字元**——`Asia/Kathmandu` 列表 `Dec 31 1919 23:00`(當時 +05:41:16、次日改 +05:30)改前正確而該寫法差 16 秒(外審 sol 指出,改以 getter 轉寫欄位).
- **新舊對拍之判準要比「理想時刻」,不只比「差異是否落在缺陷處」**:初版只在列表時刻之偏移為 15 分倍數時要求新舊相同,換算後時刻偏移正常而來源含秒之回歸因此漏判;改以 `Intl` 偏移算理想時刻、要求改後輸出恰指之,並植入該回歸驗工具.
- **歷史偏移之時區測試以 `getTimezoneOffset` 斷言生效,不比時區名**:V8 對含秒之偏移截去秒(`Africa/Monrovia` 1970 年得 `44`),Node 之 ICU 把 `Asia/Kathmandu` 回報為 `Asia/Katmandu`;本節之「`dayjs` 偏移取整至 15 分鐘」(上節)於第 866 項後不再適用,1972 年以前之時刻可作期望值.

## `ssh2-sftp-client` 12.1.1 → 13.0.1(2026-12-08,排程第 1004 項;Node 24.22.1、npm 12.1.0)

- **兩版差異以發布包比對最省事**:`npm pack ssh2-sftp-client@12.1.1 --pack-destination ./tmp/<案名>/old` 解開後 `git diff --no-index` 對 `node_modules` 之新版;差異只有 CJS 改 ESM(`version` 改讀 package.json)、`fmtError` 去未用參數、`downloadDir` 之名稱與落點檢查、型別檔,本套件所用之方法與內部行為(帳本 R-DEP-02)未變.升版後未改任何程式,全套即與升版前同數字.
- **列「依賴函式庫內部行為之點」要從取用端之屬性鏈盤,不憑印象**:首版清單漏了 `client.client`(含 `_sock`)與 `client.sftp` 之直接呼叫,並把 `list` 與 `stat` 之回傳欄位混為一組(外審指出);以 `client.`、`link.client.`、`_sock`、`_extensions`、`sftp.` 逐一 Grep 取用端,再逐項對函式庫原始碼.
- **ESM 相依之影響範圍看「建置產物何時 `require`」**:UMD 於模組頂層 `require` 外部相依,不能 `require()` ES 模組之 Node 上,只用 FTP 者也在載入時失敗;不能只寫「SFTP 需要新版 Node」.本機只有新版 Node 時,以 `node --no-experimental-require-module` 重現該失敗(`ERR_REQUIRE_ESM`);Node 22.12.x 之 `ExperimentalWarning` 用此法驗不到.
- **UMD 冒煙要用建置出的檔,不是 `src`**:`require(esm)` 取得者為類別本身或 `{ default }`,由函式庫之匯出寫法決定(13.0.1 以 `'module.exports'` 匯出名使 `require` 直接回類別);以 `src` 跑之全套綠燈證不了這一步.依 `toolg` 之 external、globals 建到暫存夾,以 `require` 與 `import` 各載一次並對本機 SFTP 夾具實際傳輸.
- **只補測試而不改 `src` 之盤點輪,以鏡像根植入缺陷證明新案有鑑別力**:沒有修前紅可看;於 `./tmp/` 複製 `src`、`test`,分別關掉名稱判定、落點核對與兩者,新增案須在「兩者皆關」與「名稱判定關」時轉紅.只關落點核對 0 紅屬預期(縱深防禦,帳本已記).
- **敵意向量要想到「防護被植入缺陷拿掉時會寫去哪」**:磁碟相對之名稱(代號後接名稱)取沙盒所在磁碟之代號,解析仍落於本機目標資料夾內;絕對路徑向量指向沙盒內.UNC 向量解析後必在沙盒外,只靠「本機不存在該分享名」使寫入無處落地——這不是沙盒隔離,不得改用任何實際存在之分享.

## 本機連結、固定訊息、SFTP 自動重連、wsemi 函數(2026-12-18,排程第 1326 等項)

- **Windows 可建之連結種類**:`symlinkSync` 對檔案與資料夾皆 `EPERM`(無權限),`junction` 與掛載點型目錄連結(指向 `\\?\Volume{…}`)可建;Node 之 `lstat` 把掛載點型判為一般資料夾,判「是不是連結」要用 `Dirent`(`readdir` 之 `withFileTypes`)或 `fsIsFolder`/`realpath` 比對.
- **偶發失敗先找「哪個次序假設」**:兩個上傳共用一條連線,各自之逾時計時器是否同一輪到期取決於事件迴圈負載;先到者銷毀連線,另一個便以連線錯誤結束而非逾時.以固定扣法(第二個開檔後忙等至兩時限皆到)使次序確定,並另立一案釘住「先者銷毀、後者以連線錯誤結束」;**不放寬時限**.
- **`timeLimit` 涵蓋握手之測試步驟**:握手耗時隨機器負載而定,非該步驟要驗之事;以「fn 期間把等於 `TL` 之 `setTimeout` 延長、結束即還原」給足握手時間,其他計時器照常,不改產品時限.
- **wsemi `genTmpFilePath` 之 `prefix` 含禁用字元即整個丟棄、超過 150 位元組由尾截**:呼叫前先清洗(含 `\u007f`)並截到 149,否則末之 `.` 消失、暫存檔名不合清理格式;Windows 上含禁用字元之目標名另行先拒(`:` 會以資料流語法建出殘檔).
- **wsemi `rd.strictPath` 之訊息與自寫檢查不同**(空字串、非字串只報 `non-empty string`,`NUL` 另報):既有訊息被測試釘住者不能等價改用;要改用即屬訊息改變,測試與 README〈Breaking changes〉一併改(第 1355 項照此改用 `fdDownloadTemp`).

## 傳輸流程之錯誤形狀、`quit` 回傳與測試之 TIME_WAIT(2026-12-19,排程第 1355 項;Windows 11、Node 24.22.1)

- **錯誤形狀一致化要以流程之每個等待點列舉,不只找固定字串**:上傳前置之 `TYPE I`(FTP)不在核對、改名、清理之固定字串清單內,於控制連線中斷時原樣拋出函式庫錯誤,是以「每個 reject 出口逐一注入中斷」才找到.
- **新增訊息樣板變數會被 `unit-error-messages` 之 AST 守門擋下**(只許清單內之樣板表達式),屬預期,改清單時逐一確認該變數不帶路徑與伺服器文字.
- **CRLF 之庫用 `git grep` 盤點行尾樣式,`toOpErr,$` 查無**:寫成 `^[[:space:]]*toOpErr,[[:space:]]*$`.
- **TIME_WAIT 之量法**:全套跑動中每 10 秒 `netstat -an -p tcp`,只計兩端皆 `127.0.0.1` 且任一端埠為本套件假伺服器監聽埠之列(量測用之預載記錄監聽埠,不入版控);全機總數混入其他行程,不可用.
- **單次全套約 1100 條,平行度不改變總量**(逐檔序列合計 1094、平行全套 1096);累積值取決於 TIME_WAIT 存續時間內重跑幾次.
- **案末由假伺服器先送 RST(`abort()`)再讓用戶端 `quit`**,該連線兩端皆不留 TIME_WAIT:全套峰值與合計 1096 → 432(定稿樹重量為 429),逐檔合計 1094 → 464.共用連線之改法不需要(會改變各案之隔離).剩餘者為案中已正常關閉之連線(推測以資料連線、用戶端主動關閉、子行程自行 `quit` 為主;最多者 `api-ftp-upload-temp` 101、`api-ftp-conn` 95、`api-sftp-conn` 47、`api-cb-async-reject` 30),要再降須改假伺服器於傳輸中之關閉方式,會改變被測之連線行為,未做.

## 上傳交換還原、遠端「不存在」之判定(2026-12-19,排程第 1355 項續輪;jsftp 2.1.3、ssh2-sftp-client 13.0.1)

- **ssh2-sftp-client 之 `stat` 把 `SSH_FX_FAILURE`(4)亦報為 `ENOENT`**;要分辨「不存在」須用 `client.sftp.stat(fp, cb)` 取原始狀態碼(2 才是不存在).其 close 監聽把 `client.sftp` 設為 `undefined`.
- **jsftp 於登入成功後自行送 `TYPE I`**,故每次(重新)登入皆為二進位;上傳前另送 `TYPE I` 只為看得到被拒.
- **jsftp `execute` 於 socket 不可寫時自行另建連線**,本套件 `guardExecute` 已擋:死連線上之指令一律以 `CLOSED` 結束,故查詢中吞掉連線錯誤不會另生連線(變異 M058 等價之依據).
- **FTP 550 之文字會回顯路徑與檔名**:以拒絕用語分類前須先去掉回顯,否則 `permission/`、`busy.bin` 之類名稱被誤判為拒絕.
- **變異量法**:全套每個變異約 80 秒;改動只在上傳者以 `--test-files` 指三個上傳測試檔,每個約 25～30 秒.
- **下游預跑**:下游匯入 `w-ftp/src/WFtp.mjs`,只換其 `node_modules/w-ftp/src` 即為改後版.

## SFTP 主機金鑰核對、FTP 列舉之 451 與最終回應(2026-12-24;ssh2 1.17.0、ssh2-sftp-client 13.0.1、jsftp 2.1.3)

- **jsftp `list` 不等 `LIST` 之最終回應**:數據 socket 關閉即回呼,清單為空就自行造出 `{ code: 451, isMark: false, text: 'Could not retrieve a file listing for …' }`.伺服器先回 150、關閉數據連線再回真正之 451 時,呼叫端拿到的仍是這個自造物件,只看錯誤形狀分不出伺服器錯誤與空資料夾,須等最終回應.**等到最終回應後須判全部錯誤碼**:原本未等時,425、426、550 會落到下一個指令而使同步拒絕;改為等待而只判 451 時,這些錯誤被收走而無人回報,`syncToLocal` 漏檔仍成功.
- **等最終回應之副作用**:jsftp 收到 150 後登記「略過下一個 226」(`ignoreCmdCode`),226 於指令佇列已空時抵達則不清除此登記;其後若有列舉未回 150 即以 226 結束,該 226 被略過而佇列停住.改前因呼叫端早一步送出下一指令而不顯現;等最終回應者須自行清除.
- **ssh2 之 `'handshake'` 事件**於伺服器簽章驗證後、送出帳號密碼前觸發,重新協商時再觸發;`hostVerifier` 早於簽章驗證,於其內就回報指紋者會把未經證明持有之金鑰報為伺服器之金鑰.
- **`Buffer.from(字串, 'base64')` 不驗格式**:結尾 `=`、base64url 字元、夾雜空白、末字元多餘位元不為 0 者皆解碼成功;指紋以「解碼後重新組出之字串與輸入逐字相同」判有效.
- **假 FTP 伺服器只有一個待用之被動埠**:測併發列舉時每次 `PASV` 須各開一個數據連線,並依序處理 `LIST`,否則清單錯置而與被測物無關.
- **證明帳號密碼未送出**:由假 SFTP 伺服器記錄所收之認證要求(含第一個 `none` 之探詢,該要求已帶帳號),斷言為 0,不以用戶端之錯誤訊息推論.

## SFTP 下載不用 `fastGet`(2026-12-26,issue #416;ssh2 1.17.0、ssh2-sftp-client 13.0.1、Node 26.15)

- **代碼遺失之處**:ssh2-sftp-client 之 `fastGet` 只取錯誤之文字重組,代碼一律成為 `ERR_GENERIC_CLIENT`.直接改呼叫 ssh2 之 `fastGet` 可取回代碼,但它另有數條不正確之結束路徑(皆以假伺服器重現):遠端檔傳輸中變短時對檔尾重讀不止直到逾時;`FSTAT` 回覆未帶大小時不送任何讀取而不結束;本機一次只寫入部分時不接續,留下大小相符而內容錯誤之檔;失敗後先等兩端檔案關閉才回呼,其間斷線即失去代碼或不回呼;連線結束後遲到之開檔回應仍建立本機檔.故自寫並行讀取,比照上傳之 `sftpPutFile`.
- **斷線事件之先後**:整條連線關閉時,連線物件之事件在先、待回應請求之回呼(無 `code`)在後;只結束 SFTP 通道時相反,但 `'end'` 於同一輪內隨即發出.無代碼之錯誤延後一輪(`setImmediate`)即可使死因通知先行,不必另查連線狀態.伺服器只送出通道結束通知而不關閉通道時沒有 `'close'` 事件,須監聽 `'end'`.
- **只結束 SFTP 通道時 SSH 連線仍在**:只登記死因而不銷毀,重新連線後舊連線殘留到 `quit` 之後;須一併銷毀.
- **`fs.WriteStream` 之 `'error'` 事件晚於寫入回呼**:它待檔案關閉後才發出,其間斷線會先被採用;本機錯誤代碼須於 `write` 之回呼取得.
- **對非 OpenSSH 之伺服器,一塊 32768 位元組會拆成兩個 `READ`**(31952 與 816;ssh2 之單次讀取上限 34000 扣 2048):假伺服器之攔截與計數以位移判斷屬於哪一塊,不以請求數計.
- **伺服器回應超過所要求之長度時,ssh2 只取所要求者**,不回報錯誤.
- **注入本機寫入故障時 `fs.write` 與 `fs.writev` 都要攔**:檔案開啟前已排入多塊者,第一次寫入即走 `writev`;只攔 `write` 之案偶發不生效,而使不相干之變異看似被殺.
