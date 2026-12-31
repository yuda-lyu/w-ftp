import path from 'path'
import fs from 'fs'
import get from 'lodash-es/get.js'
import genPm from 'wsemi/src/genPm.mjs'
import genID from 'wsemi/src/genID.mjs'
import isestr from 'wsemi/src/isestr.mjs'
import iseint from 'wsemi/src/iseint.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import isPidAlive from 'wsemi/src/isPidAlive.mjs'
import chkPath from 'wsemi/src/chkPath.mjs'
import isFileName from 'wsemi/src/isFileName.mjs'
import pmRetry from 'wsemi/src/pmRetry.mjs'
import getTrace from 'wsemi/src/getTrace.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import genErr from 'wsemi/src/genErr.mjs'
import genTmpFilePath from 'wsemi/src/genTmpFilePath.mjs'
import fsIsFolder from 'wsemi/src/fsIsFolder.mjs'
import strleft from 'wsemi/src/strleft.mjs'


//fdTempDefault, 下載暫存區之預設資料夾(相對於建構WFtp時之cwd)
let fdTempDefault = './_wftpDownloadTemp'

//nRename, msRename, 改名遇占用(Windows防毒掃描等)之有界重試: 最多嘗試nRename次, 第i次失敗後等待msRename*i毫秒(共約2秒, 比照wsemi fsDownloadFileVerify之改名重試)
let nRename = 5
let msRename = 200

//nStemBytes, 暫存檔名取自目標檔名之基底最多位元組數(UTF-8), 超過者以碼點為單位截短, 使加上.<行程id>.<隨機碼>.part後不超出檔名長度上限(多數檔案系統為255位元組)
let nStemBytes = 150

//reBadInPrefix, wsemi genTmpFilePath之prefix不收之字元(含者整個前綴丟棄, 暫存檔名即不含點而清理認不出殘留), 暫存檔名基底中之此類字元改為'_'
let reBadInPrefix = /[/\\<>:"|?*\u0000-\u001f\u007f]/g // eslint-disable-line no-control-regex

//reBadInWinName, Windows之檔名不可含之字元: 目標建不出, 依舊於傳輸前失敗
//  ':'不列入: 依舊傳輸後於移至目標時以EINVAL失敗; 暫存檔名已將':'改為'_', 不會以資料流語法建出主檔殘留
let reBadInWinName = /[<>"|?*\u0000-\u001f]/ // eslint-disable-line no-control-regex

//msTimerMax, setTimeout可接受之最大毫秒(超過者Node會當作1毫秒而立即觸發), timeLimit超過時以此為上限(約24.8天)
let msTimerMax = 2147483647

//codesBusy, 視為占用而可重試之錯誤碼
let codesBusy = ['EPERM', 'EBUSY', 'EACCES']

//msStale, 暫存區內逾此時間(毫秒)未更新, 且為本套件命名格式之暫存檔才視為崩潰殘留而清除
let msStale = 24 * 60 * 60 * 1000

//msSweepGap, 同一行程對同一暫存區之殘留清理最短間隔(毫秒), 避免每次下載皆列舉暫存區
let msSweepGap = 60 * 60 * 1000

//reTemp, 本套件暫存檔名格式: <目標檔名>.<行程id>.<8碼隨機碼>.part, 目標檔名可含U+2028等行分隔字元('.'不匹配之)
let reTemp = /^[\s\S]+\.(\d+)\.[0-9A-Za-z]{8}\.part$/

//sweepAt, 各暫存區(絕對路徑)最近一次殘留清理時刻(毫秒)
let sweepAt = new Map()


//codeOf, 取Node錯誤之code(固定詞彙), 不取message(其內含路徑), 取不到回'UNKNOWN'
function codeOf(err) {
    try {
        let c = get(err, 'code', '')
        return isestr(c) ? c : 'UNKNOWN'
    }
    catch (e) {
        return 'UNKNOWN'
    }
}


//traceOf, 取單次呼叫opt之觀察回調(onTrace), opt非一般物件(函數、陣列、類別實例、原始值等)、不可讀(已撤銷之Proxy)、讀取拋錯(存取器)或非函數時回傳null; opt之讀取一律經wsemi getOptReader(規則R-OPT-01)
function traceOf(optCall) {
    try {
        return getTrace({ onTrace: getOptReader('w-ftp downloadViaTemp', optCall).read('onTrace') })
    }
    catch (err) {
        return null
    }
}


/**
 * 讀取opt.fdDownloadTemp(下載暫存區資料夾), 為寫入目標(本套件於其中建立暫存檔並清除崩潰殘留), 規則R-OPT-03: 未給(undefined、null)用def, 給了而無效(非字串、空字串、包裝物件、含NUL、讀取拋錯)即拒絕, 不改用def;
 * 讀取與判定經呼叫端提供之wsemi getOptReader之rd.strictPath(只讀一般物件之自有屬性、每鍵只取一次; 判定與fs系函數之路徑檢查同一份), opt非一般物件或不可讀者拋'invalid opt: must be a readable object'
 *
 * @param {Function} rd 輸入wsemi getOptReader回傳之讀取函數
 * @param {String} def 輸入預設資料夾字串(已為絕對路徑或相對路徑皆可)
 * @returns {String} 回傳資料夾絕對路徑字串(相對於當下cwd), 無效拋Error(訊息為wsemi固定詞彙`invalid opt.fdDownloadTemp: must be a non-empty string`或`... must not contain a NUL character`, 不含輸入值)
 */
function readFdTemp(rd, def) {
    let v = rd.strictPath('fdDownloadTemp', undefined)
    return path.resolve(v === undefined ? def : v)
}


//chkFdTemp, 以rd.strictPath嚴格讀取opt.fdDownloadTemp(單次呼叫), 不拋錯: 回傳{ msg, v }, msg為''代表有效(v為通過檢測之原值, 未給為undefined),
//  否則msg為`<op>: <固定詞彙>`(`invalid opt.fdDownloadTemp: must ...`或`invalid opt: must be a readable object`, 皆來自wsemi之程式常數訊息, 不含輸入值)
function chkFdTemp(rd, op) {
    try {
        return { msg: '', v: rd.strictPath('fdDownloadTemp', undefined) }
    }
    catch (err) {
        let msg = err.message
        return { msg: `${op}: ${msg}`, v: undefined }
    }
}


/**
 * 讀取單次呼叫opt之下載暫存區(download), 單次優先, 未給用實例層級fdInst; 規則R-OPT-03
 *
 * 不拋錯而回傳結果物件: msg為''代表有效, 否則為`<op>: <固定詞彙>`(`invalid opt.fdDownloadTemp: ...`或`invalid opt: must be a readable object`), 不含輸入值; fd為有效時之絕對路徑
 *
 * @param {*} optCall 輸入單次呼叫之opt
 * @param {String} fdInst 輸入實例層級之暫存區資料夾絕對路徑字串
 * @param {String} op 輸入操作名稱字串, 供固定訊息使用
 * @returns {Object} 回傳{ msg, fd }
 */
function fdTempOfCall(optCall, fdInst, op) {
    let r = chkFdTemp(getOptReader('w-ftp download', optCall), op)
    if (r.msg !== '') {
        return { msg: r.msg, fd: '' }
    }
    return { msg: '', fd: path.resolve(r.v === undefined ? fdInst : r.v) }
}


//syncOptOf, 取同步(syncToLocal、syncToRemote)之單次呼叫opt中本套件使用之鍵(levelLimit、forceOverwriteWhenSync、fdDownloadTemp、onTrace)之原值, 回傳新物件(不展開opt, 其他鍵不轉交);
//  opt之讀取一律經wsemi getOptReader(規則R-OPT-01): opt非一般物件、不可讀或某鍵讀取拋錯者該鍵為undefined(視為未給), 各鍵之檢測由同步函數與download負責;
//  op為字串時(syncToLocal, 傳入操作名稱)fdDownloadTemp為寫入目標, 另依規則R-OPT-03以同一讀取器嚴格讀取: 給了而無效(含opt非一般物件)即以固定訊息`<op>: ...`拋出(字串, 先於建立本機資料夾與列舉), 有效者原值轉交(各檔之download再檢測);
//  未給op(syncToRemote)不使用暫存區, 依舊視為未給
function syncOptOf(opt, op = null) {
    let rd = getOptReader('w-ftp sync', opt)
    let fdDownloadTemp = rd.read('fdDownloadTemp')
    if (typeof op === 'string') {
        let r = chkFdTemp(rd, op)
        if (r.msg !== '') {
            throw r.msg
        }
        fdDownloadTemp = r.v
    }
    return {
        levelLimit: rd.read('levelLimit'),
        forceOverwriteWhenSync: rd.read('forceOverwriteWhenSync'),
        fdDownloadTemp,
        onTrace: rd.read('onTrace'),
    }
}


//optOfCall, 於呼叫當下取單次呼叫opt中download與upload所用之鍵, 回傳新物件(其後呼叫端改動opt不影響本次); fdDownloadTemp為已檢測之暫存區絕對路徑(upload不使用, 不給)
function optOfCall(optCall, fdDownloadTemp) {
    return { onTrace: getOptReader('w-ftp download', optCall).read('onTrace'), fdDownloadTemp }
}


//absOf, 本機路徑於呼叫當下轉為絕對路徑(其後行程之工作目錄改變不影響本次, 規則R-FS-03); 非字串與空字串原樣交由使用處以既有訊息拒絕(空字串不得轉為目前資料夾)
function absOf(p) {
    return isestr(p) ? path.resolve(p) : p
}


/**
 * 檢查download之fpLocal(FTP與SFTP共用): 須為不含NUL之非空字串(wsemi chkPath, 與fs系函數之路徑檢查同一判定); Windows上檔名另須能原樣存檔(wsemi isFileName之win32Strict):
 * 尾端為點或空白者與保留裝置名建出之檔, 一般程式無法開啟或刪除, 含冒號等禁用字元者傳輸後才失敗
 *
 * @param {*} fpLocal 輸入本機檔案路徑
 * @param {String} [platform=process.platform] 輸入本機平台字串
 * @returns {String} 回傳固定訊息字串(不含輸入值), 有效為''
 */
function chkFpLocal(fpLocal, platform = process.platform) {
    let msg = chkPath(fpLocal, 'fpLocal')
    if (msg !== '' || platform !== 'win32') {
        return msg
    }
    let name = path.win32.basename(fpLocal)
    if (['', '.', '..'].includes(name)) { //必為既有資料夾, 由downloadViaTemp拒絕
        return ''
    }
    return isFileName(name, { platform, win32Strict: true }) ? '' : 'invalid fpLocal: must end with a file name that can be saved on Windows'
}


//tempStem, 取暫存檔名之基底(目標檔名): 不超過max位元組者原樣使用, 否則以碼點為單位截短(wsemi之strleft以opt.byUtf8Bytes取UTF-8位元組數不超過max之最長前段); 呼叫端之max為nStemBytes或nStemBytes-1, 遠大於單一碼位之4位元組, 故截短後不為空
function tempStem(name, max = nStemBytes) {
    return strleft(name, max, { byUtf8Bytes: true })
}


//reserveTemp, 於fdTemp以排他方式(wx)建立本次專用之暫存檔(wsemi genTmpFilePath之reserve: 同名EEXIST換名重試至多5次), 檔名為<基底>.<行程id>.<隨機碼>.part, 同一暫存區由多個實例或多個行程共用、或遠端檔名相同時皆不相撞
//  基底先換掉prefix不收之字元、再截短至nStemBytes-1位元組(wsemi另把prefix截至150位元組, 末之'.'不得被截掉)
function reserveTemp(fdTemp, fpLocal) {
    fs.mkdirSync(fdTemp, { recursive: true })
    let name = path.basename(fpLocal)
    if (path.sep === '\\' && reBadInWinName.test(name)) {
        throw genErr('ENOENT', 'fpLocal is not a valid file name') //錯誤碼同原以此名開檔之結果
    }
    let stem = tempStem(name.replace(reBadInPrefix, '_'), nStemBytes - 1)
    return genTmpFilePath('part', { fd: fdTemp, prefix: `${stem}.`, reserve: true })
}


//removeTemp, 刪除暫存檔, 已不存在視為成功, 回傳是否成功
async function removeTemp(fp) {
    try {
        await fs.promises.unlink(fp)
        return true
    }
    catch (err) {
        return codeOf(err) === 'ENOENT'
    }
}


//isAlive, 行程id是否仍存在(無法判定時視為存在, 取不清除之安全側): 判定交wsemi isPidAlive;
//  行程id須為1～2147483647之整數才交給它(它對無效id回傳false, 直接交給它會把檔名帶超大數字或0之殘檔當成已死而刪除, 故此處先擋, 無效者視為存在)
function isAlive(pid) {
    if (!iseint(pid, { min: 1, max: 2147483647 })) {
        return true
    }
    return isPidAlive(pid)
}


//sweepStale, 清除暫存區內崩潰殘留之暫存檔: 只清本套件命名格式、逾msStale未更新、其行程id對應之行程已不存在者(本行程與他行程仍存在者皆不清), 故不會清到他行程正在寫入之檔;
//  同一行程對同一暫存區最短相隔msSweepGap才清一次; 暫存區不存在或任何一檔處理失敗皆略過, 不影響下載
async function sweepStale(fdTemp, trace) {
    let now = Date.now()
    let last = sweepAt.get(fdTemp)
    if (last !== undefined && now - last < msSweepGap) {
        return
    }
    sweepAt.set(fdTemp, now)
    let removed = 0
    let names = []
    try {
        names = await fs.promises.readdir(fdTemp)
    }
    catch (err) {}
    for (let name of names) {
        let m = reTemp.exec(name)
        if (m === null) {
            continue
        }
        let pid = Number(m[1])
        let fp = path.join(fdTemp, name)
        try {
            let st = await fs.promises.stat(fp)
            if (!st.isFile() || now - st.mtimeMs < msStale || isAlive(pid)) {
                continue
            }
            await fs.promises.unlink(fp)
            removed++
        }
        catch (err) {}
    }
    if (trace) {
        trace('sweep', { removed })
    }
}


//renameRetry, 改名並於遇占用(EPERM、EBUSY、EACCES)時有界重試(經wsemi pmRetry: 最多nRename次嘗試, 第i次失敗後等msRename*i毫秒, 重試前發出'retry'事件),
//  其餘錯誤(含EXDEV)或重試用盡即拋出最後之錯誤
async function renameRetry(fpFrom, fpTo, trace) {
    await pmRetry(() => fs.promises.rename(fpFrom, fpTo), {
        maxAttempts: nRename,
        delayMs: (n) => msRename * n,
        shouldRetry: (r) => r.status === 'rejected' && codesBusy.indexOf(codeOf(r.reason)) >= 0,
        onRetry: (r, n) => {
            if (trace) {
                trace('retry', { n, code: codeOf(r.reason) })
            }
        },
    })
}


//moveToTarget, 將已核對之暫存檔移至fpLocal(覆蓋舊檔), 回傳'rename'或'copy'
//  同一磁碟: rename一步取代舊檔, 失敗時舊檔不動; 遇占用有界重試
//  跨磁碟(EXDEV): 先複製至fpLocal同資料夾之暫存名(`<目標檔名>.<pid>.<隨機碼>.part`, 與wsemi fsDownloadFileVerify同格式; 檔名過長時基底截短), 再於同資料夾內rename取代舊檔(同樣有界重試);
//    任一步失敗即刪除該暫存名並拋錯, 舊檔不動; 暫存區之檔由呼叫端刪除
//  fpLocal為資料夾時直接拋EISDIR, 不重試
async function moveToTarget(fpTemp, fpLocal, trace) {
    if (fsIsFolder(fpLocal, { followLink: true })) {
        throw genErr('EISDIR', 'fpLocal is a directory')
    }
    if (path.sep === '\\' && path.basename(fpLocal).indexOf(':') >= 0) { //Windows之檔名不可含':', 不交給rename(其回報ENOENT, 依舊回報EINVAL)
        throw genErr('EINVAL', 'fpLocal is not a valid file name')
    }
    try {
        await renameRetry(fpTemp, fpLocal, trace)
        return 'rename'
    }
    catch (err) {
        if (codeOf(err) !== 'EXDEV') {
            throw err
        }
    }
    let fpStage = path.join(path.dirname(fpLocal), `${tempStem(path.basename(fpLocal))}.${process.pid}.${genID(8)}.part`)
    let staged = false
    try {
        await fs.promises.copyFile(fpTemp, fpStage, fs.constants.COPYFILE_EXCL)
        staged = true
        await renameRetry(fpStage, fpLocal, trace)
    }
    catch (err) {
        if (staged || codeOf(err) !== 'EEXIST') { //複製時即因同名已存在(EEXIST)失敗者, 該檔非本次建立, 不刪
            await removeTemp(fpStage)
        }
        throw err
    }
    return 'copy'
}


/**
 * 為單一階段加上逾時: 到時即reject(`ftpDownload timeout[timeLimit]`), 階段先結束則清除計時器並照其結果結束; 逾時後該階段之結果不再採用
 *
 * 供下載流程中不經暫存檔之階段(如SFTP查詢遠端檔案資訊)使用, 使伺服器於該階段停滯時不致永不結束; 逾時發出觀察事件'timeout'({ timeLimit, stage })
 *
 * @param {Object} o 輸入設定物件
 * @param {Function} o.run 輸入執行該階段之函數, 回傳Promise或值
 * @param {Integer} o.timeLimit 輸入逾時毫秒
 * @param {String} o.stage 輸入階段名稱字串, 供觀察事件使用
 * @param {*} o.optCall 輸入單次呼叫之opt, 取onTrace
 * @param {Function} [o.onTimeout=null] 輸入逾時時呼叫之中止函數(如銷毀本次所用之連線), 於reject之後呼叫, 拋錯忽略
 * @returns {Promise} 回傳Promise, resolve該階段之結果, reject該階段之錯誤或逾時訊息
 */
function withTimeLimit(o) {
    let { run, timeLimit, stage, optCall, onTimeout = null } = o
    let trace = traceOf(optCall)
    let pm = genPm()
    let t = setTimeout(() => {
        if (trace) {
            trace('timeout', { timeLimit, stage })
        }
        pm.reject(`ftpDownload timeout[${timeLimit}]`)
        if (isfun(onTimeout)) {
            try {
                onTimeout()
            }
            catch (err) {}
        }
    }, Math.min(timeLimit, msTimerMax))
    Promise.resolve()
        .then(run)
        .then(
            (v) => {
                clearTimeout(t)
                pm.resolve(v)
            },
            (err) => {
                clearTimeout(t)
                pm.reject(err)
            }
        )
    return pm
}


/**
 * 下載單一檔案之共用流程(SFTP與FTP共用, 單一擁有者): 先寫入暫存區之本次專用暫存檔, 傳輸成功結束且本地大小等於遠端大小才移至fpLocal; 失敗、逾時、大小不符皆刪除暫存檔並reject, fpLocal之舊檔不動
 *
 * 逾時: 自傳輸開始起計時timeLimit毫秒, 到時即reject(`ftpDownload timeout[timeLimit]`), 並呼叫傳輸端登記之中止函數(兩協定皆銷毀本次所用之連線, FTP含數據socket),
 * 其後傳輸結束時一律只刪暫存檔、不移至fpLocal; 暫存檔名每次唯一, 故逾時後重試同一檔不與背景傳輸相撞
 *
 * opt.onTrace事件(type): 'sweep'({ removed })、'temp'({ act: 'create'|'remove', ok })、'timeout'({ timeLimit, stage })、'transfer'({ ok, late })、'verify'({ ok, size, sizeRemote })、'retry'({ n, code })、'move'({ mode: 'rename'|'copy' });
 * 逾時後之'transfer'(late為true)與'temp'(act為'remove')於promise已reject後才發生, 供得知背景傳輸已結束且暫存檔已清
 *
 * @param {Object} o 輸入設定物件
 * @param {String} o.fpLocal 輸入本機目標檔案路徑字串
 * @param {Integer} o.fileSize 輸入遠端檔案大小(位元組)
 * @param {Integer} o.timeLimit 輸入逾時毫秒
 * @param {String} o.fdTempInst 輸入實例層級之暫存區資料夾絕對路徑字串
 * @param {*} o.optCall 輸入單次呼叫之opt, 取fdDownloadTemp與onTrace
 * @param {Function} o.transfer 輸入傳輸函數(fpTemp, ctl), 回傳Promise, 傳輸成功結束才resolve, 開檔後另得遠端大小者以該整數resolve(與fileSize不同即拒); ctl.setAbort(fn)登記逾時時呼叫之中止函數, ctl.active()於逾時後回傳false
 * @returns {Promise} 回傳Promise, resolve回傳'ok', reject回傳錯誤
 */
async function downloadViaTemp(o) {
    let { fpLocal, fileSize, timeLimit, fdTempInst, optCall, transfer } = o

    //pm
    let pm = genPm()

    //trace, opt.onTrace非函數或讀取拋錯時為null
    let trace = traceOf(optCall)

    //fdTemp, 單次呼叫之opt.fdDownloadTemp優先, 否則用實例層級; 為寫入目標, 給了而無效即拒(規則R-OPT-03, 先於任何寫入; 呼叫端入口已先檢查, 此為使用處之檢測, 其後只用此值)
    let tmp = fdTempOfCall(optCall, fdTempInst, 'ftpDownload')
    if (tmp.msg !== '') {
        pm.reject(tmp.msg)
        return pm
    }
    let fdTemp = tmp.fd

    //fpLocalAbs, 於任何await前固定絕對路徑, 避免等待期間cwd被改動
    let fpLocalAbs = path.resolve(fpLocal)

    //check, fpLocal為既有資料夾者不可能移入, 傳輸前即失敗(省去整檔傳輸)
    if (fsIsFolder(fpLocalAbs, { followLink: true })) {
        pm.reject(`ftpDownload: fpLocal is a directory, fpLocal is not changed`)
        return pm
    }

    //sweepStale, 清除崩潰殘留(不拋錯)
    await sweepStale(fdTemp, trace)

    //reserveTemp
    let fpTemp = null
    try {
        fpTemp = reserveTemp(fdTemp, fpLocalAbs)
    }
    catch (err) {
        if (trace) {
            trace('temp', { act: 'create', ok: false })
        }
        pm.reject(`ftpDownload: can not create a temporary file in fdDownloadTemp (${codeOf(err)}), fpLocal is not changed`)
        return pm
    }
    if (trace) {
        trace('temp', { act: 'create', ok: true })
    }

    //state
    let timedOut = false
    let abort = null

    //clean, 刪除暫存檔並發出事件
    let clean = async () => {
        let ok = await removeTemp(fpTemp)
        if (trace) {
            trace('temp', { act: 'remove', ok })
        }
    }

    //timeLimit, 到時即reject; 不刪除之後才寫入之內容, 由傳輸結束時之清理負責
    let t = setTimeout(() => {
        timedOut = true
        if (trace) {
            trace('timeout', { timeLimit, stage: 'transfer' })
        }
        if (isfun(abort)) {
            try {
                abort()
            }
            catch (err) {}
        }
        try {
            fs.unlinkSync(fpTemp) //先行刪除(檔案開啟中亦可), 背景傳輸結束時再確認刪除
        }
        catch (err) {}
        pm.reject(`ftpDownload timeout[${timeLimit}]`)
    }, Math.min(timeLimit, msTimerMax))

    //ctl
    let ctl = {
        setAbort: (fn) => {
            abort = fn
        },
        active: () => {
            return !timedOut
        },
    }

    //onSettle, 傳輸結束(成功或失敗)後之處置; sizeOpen為傳輸端於開檔後所得之遠端大小, 無者為undefined
    let onSettle = async (ok, errTransfer, sizeOpen) => {
        clearTimeout(t)
        if (trace) {
            trace('transfer', { ok, late: timedOut })
        }

        //已逾時: 只清暫存檔, 不移至fpLocal(promise已reject)
        if (timedOut) {
            await clean()
            return
        }

        //傳輸失敗
        if (!ok) {
            await clean()
            pm.reject(errTransfer)
            return
        }

        //verify, 本地大小須等於遠端大小
        let size = -1
        try {
            size = fs.statSync(fpTemp).size
        }
        catch (err) {}
        let sizeRemote = size === fileSize && Number.isInteger(sizeOpen) ? sizeOpen : fileSize //兩次所得之遠端大小皆須相符, 其間已改變者內容不可信
        let bSize = size === sizeRemote
        if (trace) {
            trace('verify', { ok: bSize, size, sizeRemote })
        }
        if (!bSize) {
            await clean()
            pm.reject(`ftpDownload: downloaded size[${size}] does not match remote size[${sizeRemote}], fpLocal is not changed`)
            return
        }

        //moveToTarget
        let mode = ''
        try {
            mode = await moveToTarget(fpTemp, fpLocalAbs, trace)
        }
        catch (err) {
            await clean()
            pm.reject(`ftpDownload: can not move the downloaded file to fpLocal (${codeOf(err)}), fpLocal is not changed`)
            return
        }
        if (trace) {
            trace('move', { mode })
        }

        //copy時暫存區仍有原檔, 須刪除
        if (mode === 'copy') {
            await clean()
        }

        pm.resolve('ok')
    }

    //transfer, 同步拋錯亦轉為失敗
    let p
    try {
        p = Promise.resolve(transfer(fpTemp, ctl))
    }
    catch (err) {
        p = Promise.reject(err)
    }
    p.then(
        (sizeOpen) => onSettle(true, null, sizeOpen),
        (err) => onSettle(false, err),
    )
        .catch((err) => {
            pm.reject(err) //onSettle內已處理全部路徑, 此處僅防非預期之拋錯使promise永不結束
        })

    return pm
}


downloadViaTemp.fdTempDefault = fdTempDefault
downloadViaTemp.readFdTemp = readFdTemp
downloadViaTemp.fdTempOfCall = fdTempOfCall
downloadViaTemp.withTimeLimit = withTimeLimit
//以下供上傳流程(uploadViaTemp)共用: 單次opt之onTrace讀取、暫存名基底截短、計時器上限
downloadViaTemp.traceOf = traceOf
downloadViaTemp.tempStem = tempStem
downloadViaTemp.msTimerMax = msTimerMax
//供兩協定(CoreFTP、CoreSFTP)之同步共用: 同步之單次opt讀取
downloadViaTemp.syncOptOf = syncOptOf
//供兩協定之download、upload與同步入口共用: 本機路徑與單次opt於呼叫當下之快照、本機目標路徑之檢查
downloadViaTemp.absOf = absOf
downloadViaTemp.optOfCall = optOfCall
downloadViaTemp.chkFpLocal = chkFpLocal


export default downloadViaTemp
