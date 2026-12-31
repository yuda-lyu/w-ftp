import CoreFTP from './CoreFTP.mjs'
import CoreSFTP from './CoreSFTP.mjs'
import readConnOpt from './readConnOpt.mjs'


/**
 * 連線至FPT伺服器
 *
 * 連線可用(FTP為收到伺服器歡迎訊息220且登入成功，SFTP為完成登入並開啟SFTP通道)才resolve，並以WFtp之opt.timeLimit計時；連不上或登入被拒時以固定訊息reject(`ftpConn: can not connect to the server (<code>)`，逾時為`ftpConn timeout[timeLimit]`)，不會造成未捕捉例外，<code>為Node錯誤碼、FTP回應碼(登入被拒者多為530)或'AUTHENTICATION'(SFTP登入被拒)、'HANDSHAKE_TIMEOUT'、'CLOSED'、'UNKNOWN'。SFTP伺服器之主機金鑰與WFtp之opt.hostFingerprint不符者以`host key fingerprint mismatch`reject，不送出帳號與密碼。conn尚未完成即呼叫之操作會等待其完成；conn失敗後實例視為未連線(quit仍可呼叫)。
 * 連線建立後之中斷與重新連線見README之Connection behavior。conn會重設以cwd切換之工作資料夾。
 * 連線後各操作之伺服器回應與傳輸錯誤以Error拒絕：message為固定詞彙`<操作名>: <原因> (<code>)`(不含路徑與伺服器原文)、code沿用原錯誤、errOrigin為原錯誤(憑證經遮罩)，見README之Errors。
 * FTP之帳號與密碼含控制字元(U+0000～U+001F、U+007F)者，於建立任何連線前reject(`ftpConn: invalid opt.username: must not contain control characters`，密碼為`... opt.password ...`)，比照其他連線失敗(實例視為未連線，quit仍可呼叫)；結尾帶換行者(如自檔案讀入之密碼)亦拒絕，見README之Path and argument safety。
 *
 * @param {Object} [opt.opt={}] 輸入單次呼叫之設定物件，須為一般物件(原型為Object.prototype或null)，只讀其自有屬性；非一般物件(函數、陣列、類別實例等)或不可讀(已撤銷之Proxy)者各鍵視為未給，預設{}
 * @param {Function} [opt.opt.onTrace=null] 輸入觀察回調函數，收到凍結之事件物件{ type, ... }，type為'hostKey'({ fingerprint, verified }，僅SFTP；送出帳號密碼前收到，fingerprint為伺服器主機金鑰之指紋，verified為是否已與WFtp之opt.hostFingerprint核對相符，未設定者為false，不符者不送此事件而reject)、'connect'({ ok, code })、'timeout'({ timeLimit, stage: 'connect' })；回調之拋錯與rejection皆忽略，預設null
 * @return {Promise} 回傳Promise，resolve回傳成功訊息，reject回傳錯誤訊息
 * @example
 * import WFtp from './src/WFtp.mjs'
 *
 * async function test() {
 *     let r
 *
 *     let ftp = WFtp({
 *         transportation: 'FTP', //'FTP', 'SFTP'
 *         hostname: st.hostname,
 *         port: st.port,
 *         username: st.username,
 *         password: st.password,
 *     })
 *     // console.log('ftp', ftp)
 *
 *     await ftp.conn()
 *
 *     //actions
 *
 *     r = await ftp.quit()
 *     console.log('ftp.quit', r)
 *
 * }
 * test()
 *     .catch((err) => {
 *         console.log(err)
 *     })
 *
 */
async function conn(opt = {}) {
    return null
}


/**
 * 關閉與伺服器連線
 *
 * 已中斷之連線僅清理並resolve'ok'(不另建連線)；FTP送出QUIT、待伺服器回覆後resolve'ok'(不外傳回覆原文)，SFTP待連線關閉後resolve'ok'；伺服器未於WFtp之opt.timeLimit內回覆或關閉時硬關閉連線並reject(`ftpQuit timeout[timeLimit]`)。進行中之重新連線一併取消。
 * quit不等待進行中與排隊中之操作：進行中者因連線關閉而reject(FTP須待伺服器回覆進行中之指令後才處理QUIT，至多等opt.timeLimit)；FTP排隊中者不送出任何指令，以未連線之訊息(`FTP has not been initialized. please use 'conn' to construct FTP`)reject，其後再conn亦不執行。要保留已呼叫之操作者，待其全部完成才呼叫quit。
 *
 * @param {Object} [opt.opt={}] 輸入單次呼叫之設定物件，須為一般物件(原型為Object.prototype或null)，只讀其自有屬性；非一般物件(函數、陣列、類別實例等)或不可讀(已撤銷之Proxy)者各鍵視為未給，預設{}
 * @param {Function} [opt.opt.onTrace=null] 輸入觀察回調函數，收到'timeout'({ timeLimit, stage: 'quit' })事件，預設null
 * @return {Promise} 回傳Promise，resolve回傳成功訊息，reject回傳錯誤訊息
 * @example
 * import WFtp from './src/WFtp.mjs'
 *
 * async function test() {
 *     let r
 *
 *     let ftp = WFtp({
 *         transportation: 'FTP', //'FTP', 'SFTP'
 *         hostname: st.hostname,
 *         port: st.port,
 *         username: st.username,
 *         password: st.password,
 *     })
 *     // console.log('ftp', ftp)
 *
 *     await ftp.conn()
 *
 *     //actions
 *
 *     r = await ftp.quit()
 *     console.log('ftp.quit', r)
 *
 * }
 * test()
 *     .catch((err) => {
 *         console.log(err)
 *     })
 */
async function quit(opt = {}) {
    return null
}


/**
 * 遍歷伺服器上指定資料夾內檔案清單資訊
 *
 * 時間欄位(FTP之mtime、SFTP之atime與mtime)為主機本機時間字串'YYYY-MM-DDTHH:mm:ssZ'，無法解析者(含SFTP伺服器未回報時間屬性)為''；FTP之列表時刻視為格林威治時間。
 * 以WFtp之opt.timeLimit計時，到時reject(`ftpLs timeout[timeLimit]`)並銷毀本次所用之連線；控制連線於回覆前中斷即reject(`ftpLs: the connection to the server is closed (<code>)`)。下一個操作自動重新連線(伺服器關閉之連線亦同)並沿用工作資料夾，見README之Connection behavior。
 * 空資料夾回傳[]；FTP伺服器以錯誤碼(451、425、426、550等)結束列舉者一律reject(`ftpLs: the server request failed (<回應碼>)`)，含傳輸開始後才回應者(不論已收到多少列)；以LIST列舉時待伺服器之最終回應才回傳。
 * FTP清單含無法解析之列者整份reject(`ftpLs: invalid listing from the server: must not contain lines that can not be parsed`)，不回傳部分清單；可解析者為Unix格式(權限欄後可帶'.'、'+'、'@')與DOS格式。伺服器回報成功而無任何列、且可確認fdRemote不是資料夾者reject(`ftpLs: fdRemote is not a folder`)，伺服器不支援或拒絕查詢而無法確認者回傳[]。SFTP各項目之種類以伺服器回報之屬性判定，屬性未帶種類者才看其文字清單。
 * fdRemote非必填：未給(undefined、null)取預設'.'；給了須為非空之原始字串，空字串、數字、布林、陣列、物件(含有toString者)與包裝字串一律reject(`ftpLs: invalid fdRemote: must be a non-empty string`)，不轉字串、不送出任何指令。
 * fdRemote含控制字元(FTP：U+0000～U+001F、U+007F；SFTP：僅NUL)者，於送出任何指令與重新連線前reject(FTP `ftpLs: invalid fdRemote: must not contain control characters`，SFTP `ftpLs: invalid fdRemote: must not contain a NUL character`)；FTP另拒首尾含空白(String.prototype.trim之定義)者(`ftpLs: invalid fdRemote: must not start or end with whitespace characters`)，見README之Path and argument safety。
 *
 * @param {String} opt.fdRemote 輸入伺服器上指定資料夾字串
 * @param {Object} [opt.opt={}] 輸入單次呼叫之設定物件，須為一般物件(原型為Object.prototype或null)，只讀其自有屬性；非一般物件(函數、陣列、類別實例等)或不可讀(已撤銷之Proxy)者各鍵視為未給，預設{}
 * @param {Function} [opt.opt.onTrace=null] 輸入觀察回調函數，收到'reconnect'({ ok }，SFTP重新連線者另先收到'hostKey'，見conn)與'timeout'({ timeLimit, stage: 'ls' })事件，預設null
 * @return {Promise} 回傳Promise，resolve回傳檔案清單陣列，reject回傳錯誤訊息
 * @example
 * import WFtp from './src/WFtp.mjs'
 *
 * async function test() {
 *     let r
 *
 *     let ftp = WFtp({
 *         transportation: 'FTP', //'FTP', 'SFTP'
 *         hostname: st.hostname,
 *         port: st.port,
 *         username: st.username,
 *         password: st.password,
 *     })
 *     // console.log('ftp', ftp)
 *
 *     await ftp.conn()
 *
 *     let fps = await ftp.ls('.')
 *     console.log('ftp.ls', fps[0], fps.length)
 *
 *     r = await ftp.quit()
 *     console.log('ftp.quit', r)
 *
 * }
 * test()
 *     .catch((err) => {
 *         console.log(err)
 *     })
 *
 */
async function ls(fdRemote = '.', opt = {}) {
    return null
}


/**
 * 確認伺服器指定檔案是否存在
 *
 * 伺服器回應查無資料時resolve false(FTP伺服器不支援MLST者之判定見stat)；連線中斷與逾時(WFtp之opt.timeLimit)則reject(逾時訊息見stat)，並銷毀本次所用之連線。
 * fpRemote為必填(同stat)：未給或為空字串者reject(`ftpStat: invalid fpRemote: must be a non-empty string`)，不送出任何指令。
 * fpRemote含控制字元(FTP：U+0000～U+001F、U+007F；SFTP：僅NUL)或FTP首尾含空白者，於送出任何指令前reject(訊息見stat，操作名為`ftpStat`)，不回false。
 *
 * @param {String} opt.fpRemote 輸入伺服器上指定檔案字串
 * @param {Object} [opt.opt={}] 輸入單次呼叫之設定物件，須為一般物件(原型為Object.prototype或null)，只讀其自有屬性；非一般物件(函數、陣列、類別實例等)或不可讀(已撤銷之Proxy)者各鍵視為未給，預設{}
 * @param {Function} [opt.opt.onTrace=null] 輸入觀察回調函數，收到'reconnect'({ ok }，SFTP重新連線者另先收到'hostKey'，見conn)與'timeout'({ timeLimit, stage: 'stat' })事件，預設null
 * @return {Promise} 回傳Promise，resolve回傳指定檔案是否存在布林值，reject回傳錯誤訊息
 * @example
 * import WFtp from './src/WFtp.mjs'
 *
 * async function test() {
 *     let r
 *
 *     let ftp = WFtp({
 *         transportation: 'FTP', //'FTP', 'SFTP'
 *         hostname: st.hostname,
 *         port: st.port,
 *         username: st.username,
 *         password: st.password,
 *     })
 *     // console.log('ftp', ftp)
 *
 *     await ftp.conn()
 *
 *     r = await ftp.isFile('./_test_upload_client/DECL_20210805055044.csv')
 *     console.log('ftp.isFile', r)
 *
 *     r = await ftp.quit()
 *     console.log('ftp.quit', r)
 *
 * }
 * test()
 *     .catch((err) => {
 *         console.log(err)
 *     })
 */
async function isFile(fpRemote, opt = {}) {
    return null
}


/**
 * 確認伺服器指定資料夾是否存在
 *
 * 伺服器回應查無資料時resolve false(FTP伺服器不支援MLST者之判定見stat)；連線中斷與逾時(WFtp之opt.timeLimit)則reject(逾時訊息見stat)，並銷毀本次所用之連線。
 * fpRemote為必填(同stat)：未給或為空字串者reject(`ftpStat: invalid fpRemote: must be a non-empty string`)，不送出任何指令(改前FTP之isFolder()會送出無參數之MLST而回目前資料夾之資訊)。
 * fpRemote含控制字元(FTP：U+0000～U+001F、U+007F；SFTP：僅NUL)或FTP首尾含空白者，於送出任何指令前reject(訊息見stat，操作名為`ftpStat`)，不回false。
 *
 * @param {String} opt.fpRemote 輸入伺服器上指定資料夾字串
 * @param {Object} [opt.opt={}] 輸入單次呼叫之設定物件，須為一般物件(原型為Object.prototype或null)，只讀其自有屬性；非一般物件(函數、陣列、類別實例等)或不可讀(已撤銷之Proxy)者各鍵視為未給，預設{}
 * @param {Function} [opt.opt.onTrace=null] 輸入觀察回調函數，收到'reconnect'({ ok }，SFTP重新連線者另先收到'hostKey'，見conn)與'timeout'({ timeLimit, stage: 'stat' })事件，預設null
 * @return {Promise} 回傳Promise，resolve回傳指定資料夾是否存在布林值，reject回傳錯誤訊息
 * @example
 * import WFtp from './src/WFtp.mjs'
 *
 * async function test() {
 *     let r
 *
 *     let ftp = WFtp({
 *         transportation: 'FTP', //'FTP', 'SFTP'
 *         hostname: st.hostname,
 *         port: st.port,
 *         username: st.username,
 *         password: st.password,
 *     })
 *     // console.log('ftp', ftp)
 *
 *     await ftp.conn()
 *
 *     r = await ftp.isFolder('./_test_upload_client')
 *     console.log('ftp.isFolder', r)
 *
 *     r = await ftp.quit()
 *     console.log('ftp.quit', r)
 *
 * }
 * test()
 *     .catch((err) => {
 *         console.log(err)
 *     })
 */
async function isFolder(fpRemote, opt = {}) {
    return null
}


/**
 * 下載伺服器指定檔案至本機
 *
 * fpRemote含控制字元(FTP：U+0000～U+001F、U+007F；SFTP：僅NUL)者，於送出任何指令、重新連線與建立本機資料夾之前reject(FTP `ftpDownload: invalid fpRemote: must not contain control characters`，SFTP `ftpDownload: invalid fpRemote: must not contain a NUL character`)；FTP另拒首尾含空白(String.prototype.trim之定義，jsftp整串修剪指令會使操作落到另一檔)者(`ftpDownload: invalid fpRemote: must not start or end with whitespace characters`)，見README之Path and argument safety。
 *
 * 先寫入下載暫存區(opt.fdDownloadTemp)內本次專用之暫存檔(`<檔名>.<行程id>.<隨機碼>.part`，以排他方式建立，同一暫存區由多個實例共用或遠端檔名相同皆不相撞)，
 * 傳輸成功結束且本地大小等於遠端大小才移至fpLocal(取代舊檔)；與fpLocal同一磁碟時以改名一步取代，跨磁碟時先複製至fpLocal同資料夾之暫存名(`<檔名>.<行程id>.<隨機碼>.part`)再於同資料夾內改名；檔名超過150位元組者，暫存名中之檔名基底以碼點截短(使暫存名不超過255位元組)；
 * fpLocal與opt於呼叫當時定案：相對路徑以當時之工作目錄解析，其後切換工作目錄或改動opt不影響本次(進度回調仍給傳入之fpLocal)。
 * fpRemote、fpLocal非有效字串者reject(`ftpDownload: invalid fpRemote: must be a non-empty string`，fpLocal同)；fpLocal含NUL者reject(`ftpDownload: invalid fpLocal: must not contain a NUL character`)；Windows上fpLocal之檔名不能原樣存檔者(尾端為點或空白、保留裝置名〔加副檔名者亦同〕、含< > : " | ? *或控制字元)reject(`ftpDownload: invalid fpLocal: must end with a file name that can be saved on Windows`)；皆先於建立本機資料夾與任何連線操作；遠端不存在或非檔案者reject(`ftpDownload: fpRemote is not a file`)；失敗訊息不回顯傳入值。
 * 遠端大小無法取得(FTP之SIZE指令失敗，或SIZE之回覆不是非負整數)時無從核對是否下載完整，直接reject(`ftpDownload: can not get the size of file fpRemote`)而不傳輸；fpLocal為既有資料夾時於傳輸前即reject(`ftpDownload: fpLocal is a directory, fpLocal is not changed`)；改名遇占用(EPERM、EBUSY、EACCES，Windows下常為防毒掃描)時最多嘗試5次(每次失敗後等待200毫秒乘嘗試次數)，用盡仍失敗即刪除暫存檔並reject。
 * 暫存區內逾24小時未更新、符合上述暫存檔名格式、行程id對應之行程已不存在者(本行程與他行程仍存在者皆不清)，視為崩潰殘留，由本行程於首次使用該暫存區時清除(之後同一行程最多每小時清一次)；不符格式之檔不動。
 * 傳輸失敗(含連線中斷)、逾時、大小不符或無法移動時，刪除暫存檔並reject，fpLocal之舊檔不動(不存在者仍不存在)。
 * 失敗值(固定詞彙，不含路徑與伺服器訊息)：傳輸失敗為Error(見README之Errors)，訊息`ftpDownload: transfer failed (<code>), fpLocal is not changed`，`code`為原錯誤之code(FTP回應碼與SFTP狀態碼為數字，本機寫入失敗為Node之錯誤代碼如`ENOSPC`，傳輸中連線中斷為`CLOSED`等)，`errOrigin`為原錯誤；其餘為字串：傳輸開始前(查詢遠端檔案資訊時)連線中斷`ftpDownload: the connection to the server is closed (<code>)`，大小不符`ftpDownload: downloaded size[N] does not match remote size[M], fpLocal is not changed`(SFTP於查詢時與開檔後之大小不同者亦同)，無法移動`ftpDownload: can not move the downloaded file to fpLocal (<code>), fpLocal is not changed`。
 * 逾時自傳輸開始起計(WFtp之opt.timeLimit，預設60000毫秒，SFTP亦受其約束，大檔須自行給較大值)，到時即reject(訊息`ftpDownload timeout[timeLimit]`)並刪除暫存檔名；查詢遠端檔案資訊之階段另受同一timeLimit約束，伺服器於該階段停滯時同樣逾時。逾時時銷毀本次所用之連線(FTP含數據socket；SFTP以此中止傳輸)，SFTP同一連線上同時進行之其他操作一併失敗；下一個操作(含FTP排隊中者)自動重新連線，故逾時後可直接重試同一檔(暫存檔名每次唯一)。
 *
 * @param {String} opt.fpRemote 輸入伺服器上指定檔案字串
 * @param {String} opt.fpLocal 輸入本機指定檔案字串，須為不含NUL之非空字串
 * @param {Function} [opt.cbProcess=null] 輸入回調進度函數，收到{ progress, name, fpRemote, fpLocal }，progress為已接收位元組之百分比；逾時後不再通知，回調之同步拋錯與回傳之rejected promise(async函數拋錯等)皆忽略(不影響下載，行程不因此中止)
 * @param {Object} [opt.opt={}] 輸入單次呼叫之設定物件，須為一般物件(原型為Object.prototype或null)，只讀其自有屬性；非一般物件(函數、陣列、類別實例等)或不可讀(已撤銷之Proxy)者各鍵視為未給，預設{}
 * @param {String} [opt.opt.fdDownloadTemp] 輸入本次下載之暫存區資料夾字串，為寫入目標：未給(undefined、null)用WFtp之opt.fdDownloadTemp，給了而無效(非字串、空字串、含NUL、讀取拋錯等)即reject(`ftpDownload: invalid opt.fdDownloadTemp: must be a non-empty string`，含NUL者為`... must not contain a NUL character`，不回顯傳入值)，先於建立本機資料夾與任何連線操作；因此本方法之opt給了而非一般物件(函數、陣列、類別實例等)或不可讀(已撤銷之Proxy)者亦reject(`ftpDownload: invalid opt: must be a readable object`)
 * @param {Function} [opt.opt.onTrace=null] 輸入觀察回調函數，收到凍結之事件物件{ type, ... }，type為'reconnect'({ ok }，SFTP重新連線者另先收到'hostKey'，見conn)、'sweep'({ removed })、'temp'({ act: 'create'或'remove', ok })、'timeout'({ timeLimit, stage: 'stat'或'transfer' })、'transfer'({ ok, late })、'verify'({ ok, size, sizeRemote })、'retry'({ n, code })、'move'({ mode: 'rename'或'copy' })；逾時後之'transfer'(late為true)與'temp'(act為'remove')於reject之後才發生；回調之拋錯與rejection皆忽略，預設null
 * @return {Promise} 回傳Promise，resolve回傳成功訊息，reject回傳錯誤訊息
 * @example
 * import WFtp from './src/WFtp.mjs'
 *
 * async function test() {
 *     let r
 *
 *     let ftp = WFtp({
 *         transportation: 'FTP', //'FTP', 'SFTP'
 *         hostname: st.hostname,
 *         port: st.port,
 *         username: st.username,
 *         password: st.password,
 *     })
 *     // console.log('ftp', ftp)
 *
 *     await ftp.conn()
 *
 *     r = await ftp.download('./DECL_20210805055044.csv', './_test_download_client/DECL_20210805055044.csv', (p) => {
 *         console.log('ftp.download p', p.name, p.progress)
 *     })
 *     console.log('ftp.download', r)
 *
 *     r = await ftp.quit()
 *     console.log('ftp.quit', r)
 *
 * }
 * test()
 *     .catch((err) => {
 *         console.log(err)
 *     })
 */
async function download(fpRemote, fpLocal, cbProcess = null, opt = {}) {
    return null
}


/**
 * 上傳本機指定檔案至伺服器
 *
 * fpRemote含控制字元(FTP：U+0000～U+001F、U+007F；SFTP：僅NUL)者，於送出任何指令與重新連線之前reject(FTP `ftpUpload: invalid fpRemote: must not contain control characters`，SFTP `ftpUpload: invalid fpRemote: must not contain a NUL character`)；FTP另拒首尾含空白者(`ftpUpload: invalid fpRemote: must not start or end with whitespace characters`)與任一資料夾段結尾含空白者(`ftpUpload: invalid fpRemote: must not contain folder names ending with whitespace characters`)，見README之Path and argument safety。
 * fpLocal、fpRemote非有效字串者reject(`ftpUpload: invalid fpRemote: must be a non-empty string`，fpLocal同)；fpLocal不是檔案者reject(`ftpUpload: fpLocal is not a file`)；失敗訊息不回顯傳入值。
 * fpLocal與opt於呼叫當時定案(同download)；本機檔本身：FTP於輪到此次上傳時才查其是否存在並讀取，故可不待前一個操作完成即上傳其產生之檔(如先download再upload同一檔)；SFTP不排隊，於呼叫當時即須存在。
 *
 * 先寫入遠端目標同一資料夾之本次專用暫存名(`<檔名>.<行程id>.<8碼隨機碼>.part`，檔名超過150位元組者基底以碼點截短)，傳輸成功結束且遠端暫存大小等於本機大小(本機大小於傳輸期間亦未改變)才改名為fpRemote；
 * 傳輸失敗(含連線中斷)、逾時、大小不符、本機檔改變或改名失敗時，刪除遠端暫存並reject，fpRemote之舊檔不動。FTP以串流讀本機檔(不整檔讀入記憶體)，不改變工作目錄；多層資料夾自動建立，已存在(含指向資料夾之連結)或由他方同時建立者照常使用。
 *
 * 改名：SFTP用posix-rename@openssh.com擴充覆蓋(原子)，伺服器未支援或拒絕時改用一般rename；FTP用RNFR/RNTO。伺服器之rename不覆蓋既有檔時(部分FTP伺服器、無該擴充之SFTP伺服器)，改依序「舊檔改為暫存名(`<檔名>.<行程id>.<隨機碼>.old`)、暫存改為fpRemote、刪除舊檔暫名」，此時非原子(兩次改名之間fpRemote不存在)，中途失敗會嘗試把舊檔改回。
 * 伺服器須允許改名與刪除；不允許改名者reject(`ftpUpload: can not rename the temporary file to fpRemote (<code>), fpRemote is not changed`)，新內容已就位但舊檔暫名刪不掉者reject(`ftpUpload: fpRemote is updated, but can not remove the old file kept under a temporary name in the same folder (<code>)`)。
 *
 * 失敗值(固定詞彙，不含路徑與伺服器訊息)：建立資料夾、傳輸、核對大小、改名與清理之失敗一律reject Error(見README之Errors)：`code`為原錯誤之code(FTP回應碼與SFTP狀態碼為數字，其餘為代碼字串)，大小不符為`SIZE_MISMATCH`、本機檔大小於傳輸中改變為`LOCAL_CHANGED`；刪除舊檔暫名(新內容已就位)逾時為`TIMEOUT`；該步、大小核對或改名時無法重新連線為`CLOSED`；刪除遠端暫存失敗不改`code`，只加後綴；`errOrigin`為原錯誤，無者為null。訊息：`ftpUpload: can not create the folder of fpRemote (<code>), fpRemote is not changed`、`ftpUpload: transfer failed (<code>), fpRemote is not changed`；暫存刪不掉者訊息後綴`, can not remove the remote temporary file`；大小不符`ftpUpload: uploaded size[N] does not match local size[M] (SIZE_MISMATCH), fpRemote is not changed`；本機檔改變`ftpUpload: fpLocal was changed during upload (LOCAL_CHANGED), fpRemote is not changed`；查不到暫存大小`ftpUpload: can not get the size of the uploaded temporary file (<code>), fpRemote is not changed`(FTP伺服器不支援SIZE者上傳一律如此)；交換退路中舊檔仍(或可能仍)以暫名保留者訊息含`the old file of fpRemote is kept under a temporary name in the same folder`(或`may be kept`)。
 *
 * 逾時：建立資料夾、傳輸、核對大小、改名各階段分別以WFtp之opt.timeLimit計時(傳輸自開始起計，大檔須自行給較大值)，到時中止(銷毀本次所用之連線，FTP含數據socket，不再送出資料)、以同一設定重新連線(FTP重放曾成功之cwd)、刪除暫存後reject(`ftpUploadCore timeout[timeLimit]`；改名階段為`ftpUploadCore timeout[timeLimit] while renaming, fpRemote may or may not be updated`)；清理、還原與重新連線各步以min(timeLimit, 10000)毫秒為限。
 * SFTP之中止會一併中斷同一實例上同時進行之其他操作(如併發之下載)，FTP排隊中之操作不受影響(於重新連線後執行)；使用者已quit者不重新連線。控制連線於上傳開始前已中斷者先重新連線(FTP重放cwd，SFTP確認工作資料夾仍存在)，失敗訊息見README之Connection behavior。行程崩潰或連線無法恢復而殘留之遠端暫存名不會自動清除。目標既有檔之權限與擁有者不保留(新檔依伺服器預設)；目標為符號連結者改由新檔取代該連結。
 *
 * @param {String} opt.fpLocal 輸入本機指定檔案字串
 * @param {String} opt.fpRemote 輸入伺服器上指定檔案字串
 * @param {Function} [opt.cbProcess=null] 輸入回調進度函數，收到{ progress, name, fpRemote, fpLocal }，progress為已送出位元組之百分比；逾時後不再通知，回調之同步拋錯與回傳之rejected promise(async函數拋錯等)皆忽略(不影響上傳，行程不因此中止)
 * @param {Object} [opt.opt={}] 輸入單次呼叫之設定物件，須為一般物件(原型為Object.prototype或null)，只讀其自有屬性；非一般物件(函數、陣列、類別實例等)或不可讀(已撤銷之Proxy)者各鍵視為未給，預設{}
 * @param {Function} [opt.opt.onTrace=null] 輸入觀察回調函數，收到凍結之事件物件{ type, ... }，type為'timeout'({ timeLimit, stage: 'prepare'、'transfer'、'verify'、'rename'、'clean'或'reconnect' })、'transfer'({ ok, late })、'verify'({ ok, size, sizeLocal })、'temp'({ act: 'remove', ok, kind: 'part'或'old' })、'move'({ mode: 'posix'、'rename'或'swap' })、'reconnect'({ ok }，SFTP重新連線者另先收到'hostKey'，見conn)；逾時後之'transfer'(late為true)可能於reject之後才發生；回調之拋錯與rejection皆忽略，預設null
 * @return {Promise} 回傳Promise，resolve回傳成功訊息，reject回傳錯誤訊息
 * @example
 * import WFtp from './src/WFtp.mjs'
 *
 * async function test() {
 *     let r
 *
 *     let ftp = WFtp({
 *         transportation: 'FTP', //'FTP', 'SFTP'
 *         hostname: st.hostname,
 *         port: st.port,
 *         username: st.username,
 *         password: st.password,
 *     })
 *     // console.log('ftp', ftp)
 *
 *     await ftp.conn()
 *
 *     r = await ftp.upload('./_test_upload_client/DECL_20210805055044.csv', './DECL_20210805055044.csv', (p) => {
 *         console.log('ftp.upload p', p.name, p.progress)
 *     })
 *     console.log('ftp.upload', r)
 *
 *     r = await ftp.quit()
 *     console.log('ftp.quit', r)
 *
 * }
 * test()
 *     .catch((err) => {
 *         console.log(err)
 *     })
 */
async function upload(fpLocal, fpRemote, cbProcess = null, opt = {}) {
    return null
}


/**
 * 同步伺服器上指定資料夾內檔案至本機
 *
 * 整個同步(列舉與各檔之傳輸)於FTP為一次操作，期間呼叫之其他操作待其結束後才執行。
 * 各檔依序以download下載(先寫入暫存區，完成才移至本機資料夾)，某檔失敗即reject，其後之檔不再下載，已下載者保留，失敗之檔維持舊檔
 * fdRemote為必填：未給(undefined、null)、空字串或非字串(數字、陣列、物件、包裝字串等，兩協定一致，不轉字串)者reject(`ftpSyncToLocal: invalid fdRemote: must be a non-empty string`)，先於建立本機資料夾與送出任何指令。要同步遠端目前資料夾請明給'.'。
 * fdLocal與opt於呼叫當時定案(同download)。
 * fdRemote含控制字元(FTP：U+0000～U+001F、U+007F；SFTP：僅NUL)者，於建立本機資料夾與送出任何指令之前reject(`ftpSyncToLocal: invalid fdRemote: ...`)；FTP另拒fdRemote首尾含空白者。
 * 伺服器回報之名稱(列舉結果)會組成本機路徑，故列舉完全部層(任何檔下載前)即逐一檢查：不是單一檔名或資料夾名(空字串、`.`、`..`、含`/`、反斜線或NUL)，或落點不在fdLocal之內者，整次以固定訊息reject(`ftpSyncToLocal: invalid name from the server: must be a file or folder name that can be saved inside fdLocal`)，不寫入任何檔(fdLocal本身照舊先建立)；
 * Windows另拒含冒號、Windows檔名不允許之字元(< > " | ? * 與控制字元U+0001～U+001F)、尾端為點或空白、保留裝置名(CON、PRN、AUX、NUL、COM0～COM9、LPT0～LPT9等，加副檔名者亦同)之名稱(同上訊息)，以及僅大小寫不同而落在同一本機檔之兩個遠端檔(`ftpSyncToLocal: invalid names from the server: must not differ only in letter case`)。FTP另拒同一資料夾內解析後同名之兩項(`ftpSyncToLocal: invalid names from the server: must not be the same within a folder`)。名稱之判定為wsemi之isFileName(win32Strict)，落點之判定為wsemi之isPathInside。levelLimit以下未列舉之層不影響。FTP回報之名稱含控制字元(U+0001～U+001F、U+007F)而不能送回伺服器者，亦於下載任何檔之前整次reject(`ftpSyncToLocal: invalid name from the server: must not contain control characters`)，見README之Path and argument safety。
 *
 * @param {String} opt.fdRemote 輸入伺服器上指定資料夾字串
 * @param {String} opt.fdLocal 輸入本機指定資料夾字串
 * @param {Function} [opt.cbProcess=null] 輸入回調進度函數，轉交各檔之download，回調之同步拋錯與回傳之rejected promise皆忽略(不影響同步，行程不因此中止)
 * @param {Object} [opt.opt={}] 輸入單次呼叫之設定物件，須為一般物件(原型為Object.prototype或null)，只讀其自有屬性；非一般物件(函數、陣列、類別實例等)或不可讀(已撤銷之Proxy)者各鍵視為未給，預設{}
 * @param {Integer} [opt.opt.levelLimit=null] 輸入同步之資料夾層數正整數，非正整數視為不限層數，預設null
 * @param {Boolean} [opt.opt.forceOverwriteWhenSync=false] 輸入是否不論大小一律重新下載布林值，預設false
 * @param {String} [opt.opt.fdDownloadTemp] 輸入下載暫存區資料夾字串，轉交download，見download；給了而無效或opt非一般物件即reject(`ftpSyncToLocal: invalid opt.fdDownloadTemp: must be a non-empty string`(含NUL者為`... must not contain a NUL character`)或`ftpSyncToLocal: invalid opt: must be a readable object`)，先於建立本機資料夾與列舉
 * @param {Function} [opt.opt.onTrace=null] 輸入觀察回調函數，轉交列舉遠端資料夾與各檔之download(列舉階段之事件見ls)，預設null
 * @return {Promise} 回傳Promise，resolve回傳成功訊息，reject回傳錯誤訊息
 * @example
 * import WFtp from './src/WFtp.mjs'
 *
 * async function test() {
 *     let r
 *
 *     let ftp = WFtp({
 *         transportation: 'FTP', //'FTP', 'SFTP'
 *         hostname: st.hostname,
 *         port: st.port,
 *         username: st.username,
 *         password: st.password,
 *     })
 *     // console.log('ftp', ftp)
 *
 *     await ftp.conn()
 *
 *     r = await ftp.syncToLocal('.', './_test_download_client', (p) => {
 *         console.log('ftp.syncToLocal p', p.name, p.progress)
 *     })
 *     console.log('ftp.syncToLocal', r)
 *
 *     r = await ftp.quit()
 *     console.log('ftp.quit', r)
 *
 * }
 * test()
 *     .catch((err) => {
 *         console.log(err)
 *     })
 */
async function syncToLocal(fdRemote, fdLocal, cbProcess, opt = {}) {
    return null
}


/**
 * 同步本機指定資料夾內檔案至伺服器
 *
 * 整個同步(列舉與各檔之傳輸)於FTP為一次操作，期間呼叫之其他操作待其結束後才執行。
 * 各檔依序以upload上傳(先寫入遠端暫存名，完成且大小相符才改名)，某檔失敗即reject，其後之檔不再上傳，已上傳者保留，失敗之檔維持舊檔
 * fdRemote為必填：未給(undefined、null)、空字串或非字串(數字、陣列、物件、包裝字串等，兩協定一致，不轉字串)者reject(`ftpSyncToRemote: invalid fdRemote: must be a non-empty string`)，於送出任何指令之前(改前漏給時，遠端目前資料夾無子資料夾或levelLimit為1，本機檔全部上傳至遠端目前資料夾、覆蓋同名檔且回成功)。要同步至遠端目前資料夾請明給'.'。
 * fdRemote可尚不存在：確認其不存在者由上傳逐層建立(本機資料夾內無檔案者不建立)。伺服器拒絕列舉fdRemote而無法確認其不存在(無權限、為檔案、查詢逾時等)者，以列舉之錯誤reject(`ftpLs: the server request failed (<code>)`等)而不上傳任何檔；fdRemote之子資料夾列舉失敗者同樣reject。FTP以MLST、CWD之回應與上層資料夾之清單確認，SFTP以狀態碼2(no such file)確認。本方法不刪除遠端多出之檔。
 * fdLocal與opt於呼叫當時定案(同download)。
 * fdRemote含控制字元(FTP：U+0000～U+001F、U+007F；SFTP：僅NUL)者，於送出任何指令之前reject(`ftpSyncToRemote: invalid fdRemote: ...`)。FTP另於列舉遠端之前檢查由本機檔名組出之全部遠端路徑，任一含控制字元即整個reject(`ftpSyncToRemote: invalid fdLocal: must not contain file or folder names with control characters`)而不上傳任何檔(levelLimit以下之層不列舉，其名稱不影響)；伺服器回報之資料夾名含之者，列舉該層前reject。
 * FTP另拒fdRemote首尾含空白或資料夾段結尾含空白者，及本機檔名組出之路徑任一段結尾含空白者(`ftpSyncToRemote: invalid fdLocal: must not contain file or folder names ending with whitespace characters`，同樣於列舉遠端前)。伺服器回報之名稱不是單一檔名或資料夾名(空字串、`.`、`..`、含`/`或NUL)者，整次reject(`ftpSyncToRemote: invalid name from the server: must be a single file or folder name`)而不上傳任何檔；FTP同一資料夾內解析後同名之兩項亦同(`ftpSyncToRemote: invalid names from the server: must not be the same within a folder`)，見README之Path and argument safety。
 *
 * @param {String} opt.fdLocal 輸入本機指定資料夾字串
 * @param {String} opt.fdRemote 輸入伺服器上指定資料夾字串
 * @param {Function} [opt.cbProcess=null] 輸入回調進度函數，轉交各檔之upload，回調之同步拋錯與回傳之rejected promise皆忽略(不影響同步，行程不因此中止)
 * @param {Object} [opt.opt={}] 輸入單次呼叫之設定物件，須為一般物件(原型為Object.prototype或null)，只讀其自有屬性；非一般物件(函數、陣列、類別實例等)或不可讀(已撤銷之Proxy)者各鍵視為未給，預設{}
 * @param {Integer} [opt.opt.levelLimit=null] 輸入同步之資料夾層數正整數，非正整數視為不限層數，預設null
 * @param {Boolean} [opt.opt.forceOverwriteWhenSync=false] 輸入是否不論大小一律重新上傳布林值，預設false
 * @param {Function} [opt.opt.onTrace=null] 輸入觀察回調函數，轉交列舉遠端資料夾與各檔之upload(列舉階段之事件見ls)，預設null
 * @return {Promise} 回傳Promise，resolve回傳成功訊息{ num, files }，reject回傳錯誤訊息
 * @example
 * import WFtp from './src/WFtp.mjs'
 *
 * async function test() {
 *     let r
 *
 *     let ftp = WFtp({
 *         transportation: 'FTP', //'FTP', 'SFTP'
 *         hostname: st.hostname,
 *         port: st.port,
 *         username: st.username,
 *         password: st.password,
 *     })
 *     // console.log('ftp', ftp)
 *
 *     await ftp.conn()
 *
 *     r = await ftp.syncToRemote('./_test_upload_client', '.', (p) => {
 *         console.log('ftp.syncToRemote p', p.name, p.progress)
 *     })
 *     console.log('ftp.syncToRemote', r)
 *
 *     r = await ftp.quit()
 *     console.log('ftp.quit', r)
 *
 * }
 * test()
 *     .catch((err) => {
 *         console.log(err)
 *     })
 */
async function syncToRemote(fdLocal, fdRemote, cbProcess, opt = {}) {
    return null
}


/**
 * 取得伺服器指定檔案資訊
 *
 * FTP以MLST與SIZE查詢: isFile、isFolder取type事實(file、dir)，mtime取modify事實(RFC 3659之UTC時刻)，事實名稱與type值不分大小寫、位置不拘，重複而值不同者視為缺；伺服器不支援MLST者(回500、501、502、504)同一連線不再送出，種類改以SIZE(取得大小者為檔案)、CWD(查後切回原工作資料夾)或上層資料夾之列表判定，mtime為''；時間欄位為主機本機時間字串'YYYY-MM-DDTHH:mm:ssZ'，缺modify或無法解析(非14位數字之時刻、欄位超出範圍；SFTP伺服器未回報時間屬性)者為''。
 * FTP之SIZE回覆(去除回覆碼後)須為非負整數才算取得大小；伺服器拒絕SIZE或回覆不是非負整數者，size為0且rsize.err為字串(回覆不合時為固定詞彙`invalid result from ftpSize: must be a non-negative integer`，不含回覆內容)，download因此reject而不傳輸。
 * fpRemote為必填：未給(undefined、null)、空字串或非字串(數字、陣列、物件、包裝字串等，兩協定一致，不轉字串)者reject(`ftpStat: invalid fpRemote: must be a non-empty string`)，不送出任何指令(改前FTP會送出無參數之MLST而回目前資料夾之資訊、SFTP回err物件)。
 * fpRemote含控制字元(FTP：U+0000～U+001F、U+007F；SFTP：僅NUL)者，於送出任何指令與重新連線之前reject(FTP `ftpStat: invalid fpRemote: must not contain control characters`，SFTP `ftpStat: invalid fpRemote: must not contain a NUL character`)；FTP另拒首尾含空白者(`ftpStat: invalid fpRemote: must not start or end with whitespace characters`)，見README之Path and argument safety。
 *
 * @param {String} opt.fpRemote 輸入伺服器上指定檔案字串
 * @return {Promise} 回傳Promise，resolve回傳檔案資訊，reject回傳錯誤訊息
 * @example
 * import WFtp from './src/WFtp.mjs'
 *
 * async function test() {
 *     let r
 *
 *     let ftp = WFtp({
 *         transportation: 'FTP', //'FTP', 'SFTP'
 *         hostname: st.hostname,
 *         port: st.port,
 *         username: st.username,
 *         password: st.password,
 *     })
 *     // console.log('ftp', ftp)
 *
 *     await ftp.conn()
 *
 *     r = await ftp.stat('./_test_upload_client/DECL_20210805055044.csv')
 *     console.log('ftp.stat', r)
 *
 *     r = await ftp.quit()
 *     console.log('ftp.quit', r)
 *
 * }
 * test()
 *     .catch((err) => {
 *         console.log(err)
 *     })
 */
async function stat(fpRemote, opt = {}) {
    return null
}


/**
 * 伺服器創建資料夾
 *
 * fpRemote為必填：未給(undefined、null)、空字串或非字串(數字、陣列、物件、包裝字串等，兩協定一致，不轉字串)者reject(`ftpMkdir: invalid fpRemote: must be a non-empty string`)，不送出任何指令、不建立任何資料夾(改前回`ok`而不做事；FTP之數字、陣列轉字串後照做)。
 * 整個fpRemote(含最後之檔名段)含控制字元(FTP：U+0000～U+001F、U+007F；SFTP：僅NUL)者，於送出任何指令與重新連線之前reject(FTP `ftpMkdir: invalid fpRemote: must not contain control characters`，SFTP `ftpMkdir: invalid fpRemote: must not contain a NUL character`)；FTP另拒首尾含空白者(`... must not start or end with whitespace characters`)與非最末之任一段結尾含空白者(`... must not contain folder names ending with whitespace characters`)。
 * 輸入為檔案路徑：建立其逐層父資料夾(最後一段視為檔名，不建立)；絕對路徑建於該絕對位置，'..'與'.'起首之名稱原樣使用，相對路徑以目前工作資料夾為準；已存在(含指向資料夾之連結)或由他方同時建立者照常使用。只建立父資料夾，故'./x'無事可做：不送出任何指令而resolve'ok'，未連線時reject(FTP仍依序排隊)。要建立資料夾本身者於其後加一段檔名(如'./x/a.txt'建立'./x')。各指令以WFtp之opt.timeLimit計時，到時reject(FTP為`ftpRaw[<指令>] timeout[timeLimit]`，SFTP為`ftpMkdir timeout[timeLimit]`)並銷毀本次所用之連線。
 *
 * @param {String} opt.fpRemote 輸入伺服器上檔案路徑字串，建立其父資料夾
 * @param {Object} [opt.opt={}] 輸入單次呼叫之設定物件，須為一般物件(原型為Object.prototype或null)，只讀其自有屬性；非一般物件(函數、陣列、類別實例等)或不可讀(已撤銷之Proxy)者各鍵視為未給，預設{}
 * @param {Function} [opt.opt.onTrace=null] 輸入觀察回調函數，收到'reconnect'({ ok }，SFTP重新連線者另先收到'hostKey'，見conn)與'timeout'({ timeLimit, stage: 'mkdir' })事件，預設null
 * @return {Promise} 回傳Promise，resolve回傳創建資訊，reject回傳錯誤訊息
 * @example
 * import WFtp from './src/WFtp.mjs'
 *
 * async function test() {
 *     let r
 *
 *     let ftp = WFtp({
 *         transportation: 'FTP', //'FTP', 'SFTP'
 *         hostname: st.hostname,
 *         port: st.port,
 *         username: st.username,
 *         password: st.password,
 *     })
 *     // console.log('ftp', ftp)
 *
 *     await ftp.conn()
 *
 *     r = await ftp.mkdir('./_test_upload_client/DECL_20210805055044.csv') //建立資料夾_test_upload_client
 *     console.log('ftp.mkdir', r)
 *
 *     r = await ftp.quit()
 *     console.log('ftp.quit', r)
 *
 * }
 * test()
 *     .catch((err) => {
 *         console.log(err)
 *     })
 */
async function mkdir(fpRemote, opt = {}) {
    return null
}


/**
 * 伺服器變更工作路徑資料夾
 *
 * FTP送出CWD指令並回傳伺服器回應，相對路徑者成功後另以PWD取得所在之絕對路徑；重新連線時切回該絕對路徑(PWD不支援或回覆不合者依序重放歷次之cwd)，無法切回時reject(須重新conn)。
 * SFTP協定無工作資料夾，由本套件保存：目標存在且為資料夾時resolve其絕對路徑字串，其後各操作之相對路徑以其解析；目標不存在或非資料夾時reject(`ftpCwd: invalid fpRemote: must be an existing folder`)。重新連線後確認該資料夾仍為資料夾，否則reject(須重新conn，見README之Connection behavior)。conn重設工作資料夾。
 * 以WFtp之opt.timeLimit計時，到時reject並銷毀本次所用之連線；FTP之CWD與其後之PWD各自計時，任一逾時皆reject(`ftpRaw[cwd] timeout[timeLimit]`、`ftpRaw[pwd] timeout[timeLimit]`)，未切換工作資料夾。
 * fpRemote為必填：未給(undefined、null)、空字串或非字串(數字、陣列、物件、包裝字串等，兩協定一致，不轉字串)者reject(`ftpCwd: invalid fpRemote: must be a non-empty string`，兩協定同一訊息；改前FTP會送出無參數之CWD，SFTP之訊息為`ftpCwd: fpRemote is not an effective string`)，不送出任何指令，亦不列入重放。
 * fpRemote含控制字元(FTP：U+0000～U+001F、U+007F；SFTP：僅NUL)者，於送出任何指令與重新連線之前reject(FTP `ftpCwd: invalid fpRemote: must not contain control characters`，SFTP `ftpCwd: invalid fpRemote: must not contain a NUL character`)，亦不列入重新連線時之重放；FTP首尾含空白者同樣拒絕(`ftpCwd: invalid fpRemote: must not start or end with whitespace characters`)。
 *
 * @param {String} opt.fpRemote 輸入伺服器上欲指定之工作路徑資料夾字串
 * @param {Object} [opt.opt={}] 輸入單次呼叫之設定物件，須為一般物件(原型為Object.prototype或null)，只讀其自有屬性；非一般物件(函數、陣列、類別實例等)或不可讀(已撤銷之Proxy)者各鍵視為未給，預設{}
 * @param {Function} [opt.opt.onTrace=null] 輸入觀察回調函數，收到'reconnect'({ ok }，SFTP重新連線者另先收到'hostKey'，見conn)與'timeout'({ timeLimit, stage: 'cwd' })事件，預設null
 * @return {Promise} 回傳Promise，resolve回傳變更資訊，reject回傳錯誤訊息
 * @example
 * import WFtp from './src/WFtp.mjs'
 *
 * async function test() {
 *     let r
 *
 *     let ftp = WFtp({
 *         transportation: 'FTP', //'FTP', 'SFTP'
 *         hostname: st.hostname,
 *         port: st.port,
 *         username: st.username,
 *         password: st.password,
 *     })
 *     // console.log('ftp', ftp)
 *
 *     await ftp.conn()
 *
 *     r = await ftp.cwd('./_test_upload_client')
 *     console.log('ftp.cwd', r)
 *
 *     r = await ftp.quit()
 *     console.log('ftp.quit', r)
 *
 * }
 * test()
 *     .catch((err) => {
 *         console.log(err)
 *     })
 */
async function cwd(fpRemote, opt = {}) {
    return null
}


/**
 * 取得伺服器工作路徑資料夾
 *
 * FTP送出PWD指令並resolve伺服器回應物件；SFTP resolve目前工作資料夾絕對路徑字串(未曾cwd者為登入資料夾)。以WFtp之opt.timeLimit計時，到時reject並銷毀本次所用之連線。
 *
 * @param {Object} [opt.opt={}] 輸入單次呼叫之設定物件，須為一般物件(原型為Object.prototype或null)，只讀其自有屬性；非一般物件(函數、陣列、類別實例等)或不可讀(已撤銷之Proxy)者各鍵視為未給，預設{}
 * @param {Function} [opt.opt.onTrace=null] 輸入觀察回調函數，收到'reconnect'({ ok }，SFTP重新連線者另先收到'hostKey'，見conn)與'timeout'({ timeLimit, stage: 'pwd' })事件，預設null
 * @return {Promise} 回傳Promise，resolve回傳工作路徑資料夾(FTP為伺服器回應物件，SFTP為字串)，reject回傳錯誤訊息
 * @example
 * import WFtp from './src/WFtp.mjs'
 *
 * async function test() {
 *     let r
 *
 *     let ftp = WFtp({
 *         transportation: 'FTP', //'FTP', 'SFTP'
 *         hostname: st.hostname,
 *         port: st.port,
 *         username: st.username,
 *         password: st.password,
 *     })
 *     // console.log('ftp', ftp)
 *
 *     await ftp.conn()
 *
 *     r = await ftp.pwd()
 *     console.log('ftp.pwd', r)
 *
 *     r = await ftp.quit()
 *     console.log('ftp.quit', r)
 *
 * }
 * test()
 *     .catch((err) => {
 *         console.log(err)
 *     })
 */
async function pwd(opt = {}) {
    return null
}


/**
 * 操作FTP，包含連線、下載、資料夾內檔案同步下載、上傳、資料夾內檔案同步上傳等功能
 *
 * 同一實例可不待前一個操作完成即呼叫下一個：FTP之操作(conn與quit除外)依呼叫先後逐一執行，前一個成功或失敗後才開始下一個；SFTP之各操作同時進行。要同時傳輸多檔之FTP使用端，另建實例。
 * cbProcess內可呼叫同一實例(回調回傳之Promise不予等待，故不會互等)，FTP之該次呼叫於目前之操作完成後才執行。
 *
 * @param {Object} [opt={}] 輸入設定物件，須為一般物件(原型為Object.prototype或null)，只讀其自有屬性、每鍵只取一次(經wsemi getOptReader)；給了而非一般物件(函數、陣列、類別實例、Map、原始值)或不可讀(已撤銷之Proxy)者建構即拋錯(`invalid opt: must be a readable object`)；undefined、null視為未給，預設{}
 * @param {String} [opt.transportation='FTP'] 輸入傳輸協定字串，可選'FTP'、'SFTP'，預設'FTP'(未給即undefined、null取預設)；給了其他值者建構即拋錯(`invalid opt.transportation: must be one of 'FTP', 'SFTP'`)
 * @param {String} [opt.hostname=''] 輸入hostname字串，須為非空字串，否則建構即拋錯(`invalid opt.hostname: must be a non-empty string`；opt.username、opt.password同，訊息不回顯傳入值)，預設''
 * @param {Integer} [opt.port=21|22] 輸入port正整數，當transportation='FTP'預設21，當transportation='SFTP'預設22
 * @param {String} [opt.username=''] 輸入帳號字串，FTP不得含控制字元(U+0000～U+001F、U+007F，否則conn時reject)，預設''
 * @param {String} [opt.password=''] 輸入密碼字串，FTP不得含控制字元(同上)，預設''
 * @param {String|Array} [opt.hostFingerprint=null] 輸入SFTP伺服器主機金鑰之指紋，為OpenSSH格式之字串('SHA256:'加43個base64字元，結尾無'=')，或其非空陣列(供換鑰期間並列，任一相符即可)；給了則首次連線與自動重新連線皆於送出帳號密碼前核對，不符者以`host key fingerprint mismatch`reject；未給(undefined、null)不核對，可由conn之opt.onTrace所收'hostKey'事件取得指紋；給了而無效(格式不符、空陣列、陣列含無效者、讀取拋錯等)或transportation不為'SFTP'者建構即拋錯(`invalid opt.hostFingerprint: must be an OpenSSH fingerprint ...`、`invalid opt.hostFingerprint: must be used together with opt.transportation 'SFTP'`)，不改用預設，預設null
 * @param {Integer} [opt.timeLimit=60000] 輸入各操作(含conn、quit、ls、stat、isFile、isFolder、mkdir、cwd、pwd與重新連線)之逾時毫秒數字，到時reject並銷毀本次所用之連線；下載為每檔自傳輸開始起計(查詢遠端檔案資訊之階段另計)，上傳為建立資料夾、傳輸、核對大小、改名各階段分別計時(見upload)，大檔須自行給較大值；FTP自輪到該操作時起計，不含排隊等待前面操作之時間；0與負數視為未給，改用預設；超過2147483647(約24.8天)者以其為上限，預設60000
 * @param {String} [opt.fdDownloadTemp='./_wftpDownloadTemp'] 輸入下載暫存區資料夾字串，下載中之檔先寫入此處，完成才移至目標，於建構時轉為絕對路徑(相對路徑以當時之cwd為準)，不存在時自動建立；為寫入目標：未給(undefined、null)用預設，給了而無效(非字串、空字串、含NUL、讀取拋錯等)建構即拋錯(`invalid opt.fdDownloadTemp: must be a non-empty string`，含NUL者為`... must not contain a NUL character`，不回顯傳入值)，不改用預設；勿設於syncToLocal之本機資料夾內，預設'./_wftpDownloadTemp'
 * @returns {Object} 回傳FTP操作物件，包含conn、ls、stat、isFile、isFolder、download、syncToLocal、syncToRemote、upload、mkdir、cwd、pwd、quit。
 * @example
 * import WFtp from './src/WFtp.mjs'
 *
 * async function test_dw() {
 *     let r
 *
 *     let ftp = WFtp({
 *         hostname: `{hostname}`,
 *         port: `{port}`,
 *         username: `{username}`,
 *         password: `{password}`,
 *     })
 *     // console.log('ftp', ftp)
 *
 *     await ftp.conn()
 *
 *     async function core() {
 *
 *         let fps = await ftp.ls('.')
 *         console.log('ftp.ls', fps[0], fps.length)
 *
 *         r = await ftp.download('./DECL_20210805055044.csv', './_test_download_client/DECL_20210805055044.csv', (p) => {
 *             console.log('ftp.download p', p.name, p.progress)
 *         })
 *         console.log('ftp.download', r)
 *
 *         r = await ftp.syncToLocal('.', './_test_download_client', (p) => {
 *             console.log('ftp.syncToLocal p', p.name, p.progress)
 *         })
 *         console.log('ftp.syncToLocal', r)
 *
 *     }
 *     await core()
 *         .catch((err) => {
 *             console.log(err)
 *         })
 *
 *     r = await ftp.quit()
 *     console.log('ftp.quit', r)
 *
 * }
 * test_dw()
 *     .catch((err) => {
 *         console.log(err)
 *     })
 * // ftp.ls {
 * //   name: 'DECL_202108.csv',
 * //   type: 0,
 * //   time: 1658302140000,
 * //   size: '218690',
 * //   owner: 'ftp',
 * //   group: 'ftp',
 * //   userPermissions: { read: true, write: true, exec: false },
 * //   groupPermissions: { read: true, write: true, exec: false },
 * //   otherPermissions: { read: true, write: true, exec: false }
 * // } 74
 * // ftp.download p DECL_20210805055044.csv 4.7320871554333515
 * // ftp.download p DECL_20210805055044.csv 9.464174310866703
 * // ftp.download p DECL_20210805055044.csv 14.196261466300053
 * // ftp.download p DECL_20210805055044.csv 18.928348621733406
 * // ftp.download p DECL_20210805055044.csv 23.660435777166754
 * // ftp.download p DECL_20210805055044.csv 28.392522932600105
 * // ftp.download p DECL_20210805055044.csv 33.12461008803346
 * // ftp.download p DECL_20210805055044.csv 37.85669724346681
 * // ftp.download p DECL_20210805055044.csv 42.58878439890016
 * // ftp.download p DECL_20210805055044.csv 47.32087155433351
 * // ftp.download p DECL_20210805055044.csv 52.05295870976686
 * // ftp.download p DECL_20210805055044.csv 56.78504586520021
 * // ftp.download p DECL_20210805055044.csv 61.517133020633565
 * // ftp.download p DECL_20210805055044.csv 66.24922017606691
 * // ftp.download p DECL_20210805055044.csv 70.98130733150026
 * // ftp.download p DECL_20210805055044.csv 75.71339448693362
 * // ftp.download p DECL_20210805055044.csv 80.44548164236697
 * // ftp.download p DECL_20210805055044.csv 85.17756879780032
 * // ftp.download p DECL_20210805055044.csv 89.90965595323367
 * // ftp.download p DECL_20210805055044.csv 94.64174310866701
 * // ftp.download p DECL_20210805055044.csv 99.37383026410038
 * // ftp.download p DECL_20210805055044.csv 100
 * // ftp.download ok
 * // ftp.syncToLocal { num: 0, files: [] }
 * // ftp.quit ok
 *
 * async function test_up() {
 *     let r
 *
 *     let ftp = WFtp({
 *         hostname: `{hostname}`,
 *         port: `{port}`,
 *         username: `{username}`,
 *         password: `{password}`,
 *     })
 *     // console.log('ftp', ftp)
 *
 *     await ftp.conn()
 *
 *     async function core() {
 *
 *         let fps = await ftp.ls('.')
 *         console.log('ftp.ls', fps[0], fps.length)
 *
 *         r = await ftp.upload('./_test_upload_client/DECL_20210805055044.csv', './DECL_20210805055044.csv', (p) => {
 *             console.log('ftp.upload p', p.name, p.progress)
 *         })
 *         console.log('ftp.upload', r)
 *
 *         r = await ftp.syncToRemote('./_test_upload_client', '.', (p) => {
 *             console.log('ftp.syncToRemote p', p.name, p.progress)
 *         })
 *         console.log('ftp.syncToRemote', r)
 *
 *     }
 *     await core()
 *         .catch((err) => {
 *             console.log(err)
 *         })
 *
 *     r = await ftp.quit()
 *     console.log('ftp.quit', r)
 *
 * }
 * test_up()
 *     .catch((err) => {
 *         console.log(err)
 *     })
 * // ftp.ls {
 * //   name: 'DECL_202108.csv',
 * //   type: 0,
 * //   time: 1658366760000,
 * //   size: '218690',
 * //   owner: 'ftp',
 * //   group: 'ftp',
 * //   userPermissions: { read: true, write: true, exec: false },
 * //   groupPermissions: { read: true, write: true, exec: false },
 * //   otherPermissions: { read: true, write: true, exec: false }
 * // } 73
 * // ftp.upload p DECL_20210805055044.csv 75.71339448693362
 * // ftp.upload p DECL_20210805055044.csv 100
 * // ftp.upload ok
 * // ftp.syncToRemote { num: 0, files: [] }
 * // ftp.quit ok
 *
 */
function WFtp(opt = {}) {

    //transportation, opt經wsemi getOptReader讀取(規則R-OPT-02): 未給取'FTP', 給了而無效拋錯, opt非一般物件拋'invalid opt: must be a readable object'
    let transportation = readConnOpt.readTransportation(opt)

    //ftp
    let ftp = null
    if (transportation === 'FTP') {
        ftp = new CoreFTP(opt)
    }
    else if (transportation === 'SFTP') {
        ftp = new CoreSFTP(opt)
    }
    // console.log('ftp', ftp)

    //add doc, 強制函數關聯至WFTP, 使能由外部虛擬函數自動產生doc
    let doc = {
        doc_conn: conn,
        doc_quit: quit,
        doc_ls: ls,
        doc_isFile: isFile,
        doc_isFolder: isFolder,
        doc_download: download,
        doc_upload: upload,
        doc_syncToLocal: syncToLocal,
        doc_syncToRemote: syncToRemote,
        doc_stat: stat,
        doc_mkdir: mkdir,
        doc_cwd: cwd,
        doc_pwd: pwd,
    }
    ftp.__doc___ = doc

    return ftp
}


export default WFtp
