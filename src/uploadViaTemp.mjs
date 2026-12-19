import fs from 'fs'
import get from 'lodash-es/get.js'
import genPm from 'wsemi/src/genPm.mjs'
import genID from 'wsemi/src/genID.mjs'
import downloadViaTemp from './downloadViaTemp.mjs'


//msCleanMax, 失敗或逾時後之清理(含必要之重新連線、還原舊檔)每一步之時間上限毫秒, 實際上限為min(timeLimit, msCleanMax), 免清理使已逾時之上傳再久等
let msCleanMax = 10000

//sfxResidue, 遠端暫存檔刪不掉時之固定訊息後綴
let sfxResidue = `, can not remove the remote temporary file`

//msgKept, 舊檔仍以暫存名留於遠端(未能改回fpRemote)時之固定訊息; msgMayKept為無法確認時
let msgKept = `the old file of fpRemote is kept under a temporary name in the same folder`
let msgMayKept = `the old file of fpRemote may be kept under a temporary name in the same folder`


//isReply, 錯誤是否為伺服器之回應(code為數字: FTP回應碼或SFTP狀態碼), 否則視為連線層級之錯誤(結果不明)
function isReply(err) {
    try {
        return typeof get(err, 'code') === 'number'
    }
    catch (e) {
        return false
    }
}


//chkTarget, fpRemote之檔名部分為空、'.'或'..'者(非檔案路徑)回固定訊息, 否則回''; 由兩Core於取得連線之前呼叫(R-UL-01)
function chkTarget(fpRemote) {
    let name = fpRemote.slice(fpRemote.lastIndexOf('/') + 1)
    if (name === '' || name === '.' || name === '..') {
        return `ftpUpload: fpRemote is not a file path, fpRemote is not changed`
    }
    return ''
}


/**
 * 取得遠端同資料夾之暫存名: `<資料夾部分><檔名>.<行程id>.<8碼隨機碼>.<ext>`, 資料夾部分照原樣保留, 檔名過長時基底以碼點截短(同下載暫存檔)
 *
 * @param {String} fpRemote 輸入遠端檔案路徑字串, 須為檔案路徑(chkTarget回'')
 * @param {String} ext 輸入副檔名字串
 * @returns {String} 回傳暫存名路徑
 */
function remoteSibling(fpRemote, ext) {
    let i = fpRemote.lastIndexOf('/')
    let name = fpRemote.slice(i + 1)
    return `${fpRemote.slice(0, i + 1)}${downloadViaTemp.tempStem(name)}.${process.pid}.${genID(8)}.${ext}`
}


//sizeOfLocal, 取本機檔大小, 取不到回-1
function sizeOfLocal(fp) {
    try {
        return fs.statSync(fp).size
    }
    catch (err) {
        return -1
    }
}


/**
 * 上傳單一檔案之共用流程(SFTP與FTP共用, 單一擁有者): 先寫入遠端同資料夾之本次專用暫存名, 傳輸成功結束且遠端暫存大小等於本機大小(本機大小亦未改變)才改名為fpRemote;
 * 任何失敗皆刪除遠端暫存(盡力而為, 刪不掉者記入reject訊息與onTrace), fpRemote之舊檔不動
 *
 * 改名: 傳輸端提供posixRename者先用之(原子覆蓋); 不支援或伺服器拒絕時改用rename; 仍被拒且fpRemote為既有檔案時(伺服器之rename不覆蓋), 依序把舊檔改為暫存名(`<檔名>.<行程id>.<隨機碼>.old`)、暫存改為fpRemote、刪除舊檔暫名(此退路非原子, 兩次改名之間fpRemote不存在);
 * 交換中途失敗(含連線錯誤、逾時)之還原見restoreStep: 確認fpRemote不存在即把舊檔改回, 刪除舊檔暫名前另確認本次暫存已不存在, 無法確認者一律保留; 連線層級之錯誤不退回其他改名方式(結果不明)
 *
 * 逾時: 各階段(prepare: 建立遠端資料夾與傳輸前之設定; transfer: 傳輸; verify: 查詢暫存大小; rename: 改名)各自以timeLimit計時, 到時呼叫adapter.abort()中止(銷毀該連線), 重新連線後清理, 再reject; 清理、還原與重新連線各步以min(timeLimit, 10000)為限;
 * 任何失敗於reject前確認連線可用(必要時重新連線)
 *
 * reject值: 建立資料夾、傳輸(含傳輸前之設定)、大小核對、改名與清理之失敗為Error(與傳輸端之錯誤同形, 經toOpErr: message為`ftpUpload: <固定詞彙> (<code>)<狀態後綴>`, 不含路徑與伺服器原文; code為原錯誤之code, 大小不符為'SIZE_MISMATCH'、本機檔大小於傳輸中改變為'LOCAL_CHANGED'; 刪除舊檔暫名(新內容已就位)逾時為'TIMEOUT'; 該步、大小核對或改名時無法重新連線為'CLOSED'; 刪除遠端暫存失敗不改code, 只加後綴; errOrigin為原錯誤, 無原錯誤者為null);
 * 逾時(`ftpUploadCore timeout[<ms>]...`)、fpRemote非檔案路徑(chkTarget, 由呼叫端於取得連線前判定)與連線狀態(重新連線失敗等)為固定訊息字串
 *
 * opt.onTrace事件(type): 'timeout'({ timeLimit, stage: 'prepare'|'transfer'|'verify'|'rename'|'clean'|'reconnect' })、'transfer'({ ok, late })、'verify'({ ok, size, sizeLocal })、'temp'({ act: 'remove', ok, kind: 'part'|'old' })、'move'({ mode: 'posix'|'rename'|'swap' })、'reconnect'({ ok })由adapter發出;
 * 逾時後之'transfer'(late為true)可能於promise已reject後才發生
 *
 * @param {Object} o 輸入設定物件
 * @param {String} o.fpLocal 輸入本機檔案路徑字串
 * @param {String} o.fpRemote 輸入遠端目標檔案路徑字串
 * @param {Integer} o.fileSize 輸入本機檔案大小(位元組)
 * @param {Integer} o.timeLimit 輸入逾時毫秒
 * @param {*} o.optCall 輸入單次呼叫之opt, 取onTrace
 * @param {Function} o.toOpErr 輸入本實例之錯誤轉換函數(genOpErr), 供轉換本流程之失敗
 * @param {Function} o.genAdapter 輸入產生傳輸端操作物件之函數(emit), 操作物件含 prepare(active)、put(fpTemp, active)、size(fp)、isFile(fp)、look(fp)、posixRename(from, to)(選用, 不支援回false)、rename(from, to)、remove(fp)、isAbsent(fp, err)、abort()、reconnect();
 * look回'file'、'other'(非檔案)、'absent'(確認不存在)或'unknown'(伺服器回應不足以判定), 連線層級之錯誤照拋; isAbsent僅於確認不存在時回true
 * @returns {Promise} 回傳Promise，resolve回傳'ok'，reject回傳錯誤
 */
async function uploadViaTemp(o) {
    let { fpLocal, fpRemote, fileSize, timeLimit, optCall, toOpErr, genAdapter } = o

    //trace, opt.onTrace非函數或讀取拋錯時為null
    let trace = downloadViaTemp.traceOf(optCall)
    let emit = (type, data) => {
        if (trace) {
            trace(type, data)
        }
    }

    //fpTemp
    let fpTemp = remoteSibling(fpRemote, 'part')

    //adapter
    let adapter = genAdapter(emit)

    //msClean
    let msClean = Math.min(timeLimit, msCleanMax)

    //isTimeout
    let mkTimeout = () => {
        return { wftpTimeout: true }
    }
    let isTimeout = (e) => {
        return get(e, 'wftpTimeout') === true
    }

    //msgTimeout
    let msgTimeout = `ftpUploadCore timeout[${timeLimit}]`

    //stage, 以ms計時執行fn(active); 到時呼叫adapter.abort()中止並reject; 逾時後fn之結果不再採用, active()回false供多步驟者停止後續指令
    let stage = (name, ms, fn) => {
        let pm = genPm()
        let alive = true
        let t = setTimeout(() => {
            alive = false
            emit('timeout', { timeLimit: ms, stage: name })
            try {
                adapter.abort()
            }
            catch (err) {}
            pm.reject(mkTimeout())
        }, Math.min(ms, downloadViaTemp.msTimerMax))
        let settle = (ok, v) => {
            clearTimeout(t)
            if (name === 'transfer') {
                emit('transfer', { ok, late: !alive })
            }
            if (!alive) {
                return
            }
            if (ok) {
                pm.resolve(v)
            }
            else {
                pm.reject(v)
            }
        }
        new Promise((resolve) => {
            resolve(fn(() => alive))
        })
            .then((v) => settle(true, v), (err) => settle(false, err))
            .catch((err) => {
                pm.reject(err) //settle本身不拋錯, 此處僅防非預期使promise永不結束
            })
        return pm
    }

    //recover, 連線已中止者重新連線(未中止者reconnect不做事), 失敗忽略
    let recover = async () => {
        await stage('reconnect', msClean, () => adapter.reconnect())
            .catch(() => {})
    }

    //toUploadErr, 本流程之失敗轉為Error(與傳輸端之錯誤同形): 逾時標記與固定訊息字串(連線狀態)無原錯誤; 傳輸端已轉換之錯誤沿用其原錯誤與code, 不層層包裝
    let toUploadErr = (err, msg, tail = '') => {
        if (isTimeout(err)) {
            return toOpErr(null, msg, tail, 'TIMEOUT')
        }
        if (typeof err === 'string') {
            return toOpErr(null, msg, tail, 'CLOSED')
        }
        if (get(err, 'errOrigin') !== undefined) {
            return toOpErr(err.errOrigin, msg, tail, err.code)
        }
        return toOpErr(err, msg, tail)
    }

    //removeRemote, 刪除遠端檔, 已不存在視為成功; 遇連線層級之錯誤時重新連線後再試一次. 回傳{ ok }, 失敗者另帶刪除之錯誤err
    let removeRemote = async (fp, active) => {
        await adapter.reconnect()
        try {
            await adapter.remove(fp)
            return { ok: true }
        }
        catch (err) {
            if (!active()) {
                return { ok: false, err }
            }
            if (isReply(err)) {
                return { ok: await adapter.isAbsent(fp, err), err }
            }
        }
        adapter.abort()
        await adapter.reconnect()
        try {
            await adapter.remove(fp)
            return { ok: true }
        }
        catch (err) {
            if (!active() || !isReply(err)) {
                return { ok: false, err } //重新連線後仍為連線層級之錯誤, 不再於該連線查詢
            }
            return { ok: await adapter.isAbsent(fp, err), err }
        }
    }

    //cleanup, 於msClean內刪除遠端暫存, 回傳{ ok }, 未清除者另帶該步驟之錯誤err(含逾時標記)
    let cleanup = async (fp, kind) => {
        let r = { ok: false }
        try {
            r = await stage('clean', msClean, (active) => removeRemote(fp, active))
        }
        catch (err) {
            r = { ok: false, err }
            if (isTimeout(err)) {
                await recover()
            }
        }
        emit('temp', { act: 'remove', ok: r.ok, kind })
        return r
    }

    //failWithCleanup, 刪除遠端暫存後以fail(sfx)之值reject; sfx為固定後綴(刪不掉時)或空字串
    let failWithCleanup = async (fail) => {
        let { ok } = await cleanup(fpTemp, 'part')
        return Promise.reject(fail(ok ? '' : sfxResidue))
    }

    //st, 交換退路之進度: 'none'、'moving'(舊檔改暫名中)、'moved'(舊檔已改暫名)、'replaced'(fpRemote已是新內容)
    let st = { swap: 'none', fpOld: null }

    //replace, 把暫存改名為fpRemote, 回傳所用之方式; 逾時後(active()為false)不再送出後續指令
    let replace = async (active) => {
        let check = () => {
            if (!active()) {
                throw mkTimeout()
            }
        }
        if (adapter.posixRename) {
            try {
                if (await adapter.posixRename(fpTemp, fpRemote)) {
                    return 'posix'
                }
            }
            catch (err) {
                if (!isReply(err)) {
                    throw err
                }
            }
            check()
        }
        let errRename = null
        try {
            await adapter.rename(fpTemp, fpRemote)
            return 'rename'
        }
        catch (err) {
            if (!isReply(err)) {
                throw err
            }
            errRename = err
        }
        check()
        if (!await adapter.isFile(fpRemote)) {
            throw errRename //目標不存在或非檔案(如資料夾), 不可搬走
        }
        check()
        st.fpOld = remoteSibling(fpRemote, 'old')
        st.swap = 'moving'
        await adapter.rename(fpRemote, st.fpOld)
        st.swap = 'moved'
        check()
        await adapter.rename(fpTemp, fpRemote)
        st.swap = 'replaced'
        return 'swap'
    }

    //restoreStep, 交換中途失敗後之一次處置, 回傳'ok'(fpRemote有檔且無舊檔暫名遺留)、'kept'(舊檔仍以暫名保留)或'unknown'(舊檔暫名之存否無法確認):
    //  確認fpRemote不存在即把舊檔改回; fpRemote為檔案且有舊檔暫名者, 僅在舊檔已搬走、錯誤非伺服器回應、fpRemote大小等於本次上傳且確認本次暫存已不存在(本次改名實已完成)時刪除舊檔暫名;
    //  查詢之回應不足以判定(look回'unknown')者不處置
    let restoreStep = async (active, errSwap) => {
        await adapter.reconnect()
        let rUnsure = st.swap === 'moved' ? 'kept' : 'unknown' //不處置時: 舊檔已搬走者確知仍在暫名
        let target = await adapter.look(fpRemote)
        if (target === 'absent') {
            if (!active()) {
                return rUnsure
            }
            await adapter.rename(st.fpOld, fpRemote)
            return 'ok'
        }
        if (target !== 'file') {
            return rUnsure
        }
        let old = await adapter.look(st.fpOld)
        if (old === 'absent') {
            return 'ok'
        }
        if (old !== 'file') {
            return rUnsure
        }
        //他人可能於兩次改名之間寫入等長之fpRemote, 大小相等不足以證明改名已完成, 暫存仍在即未改名
        if (st.swap !== 'moved' || isReply(errSwap) || await adapter.size(fpRemote) !== fileSize || await adapter.look(fpTemp) !== 'absent' || !active()) {
            return 'kept'
        }
        let { ok } = await removeRemote(st.fpOld, active)
        emit('temp', { act: 'remove', ok, kind: 'old' })
        return ok ? 'ok' : 'kept'
    }

    //restoreSwap, 交換中途失敗或逾時之還原, 連線層級之錯誤或逾時者重新連線後再試一次, 回傳'ok'、'kept'或'unknown'
    let restoreSwap = async (errSwap) => {
        for (let i = 0; i < 2; i++) {
            try {
                return await stage('clean', msClean, (active) => restoreStep(active, errSwap))
            }
            catch (err) {
                if (isReply(err)) {
                    return 'kept'
                }
                if (!isTimeout(err)) {
                    adapter.abort()
                }
                await recover()
            }
        }
        return 'unknown'
    }

    //failRename, 改名階段失敗: 交換中者先還原, 再刪除暫存並以固定訊息reject
    let failRename = async (err) => {
        //舊檔已改暫名, 或改暫名之結果不明(逾時、連線錯誤; 伺服器回應拒絕者舊檔未動)時須還原
        let bUnsure = st.swap === 'moving' && !isReply(err)
        let r = st.swap === 'moved' || bUnsure ? await restoreSwap(err) : 'ok'
        let note = ''
        if (r === 'kept') {
            note = msgKept
        }
        else if (r === 'unknown' || bUnsure) { //改暫名之指令可能於稍後才被伺服器執行
            note = msgMayKept
        }
        let sfxNote = note === '' ? '' : `, ${note}`
        if (isTimeout(err)) {
            return failWithCleanup((sfx) => `${msgTimeout} while renaming, fpRemote may or may not be updated${sfxNote}${sfx}`)
        }
        let state = ''
        if (!isReply(err)) {
            state = `, fpRemote may or may not be updated`
        }
        else if (note === '') {
            state = `, fpRemote is not changed`
        }
        return failWithCleanup((sfx) => toUploadErr(err, 'ftpUpload: can not rename the temporary file to fpRemote', `${state}${sfxNote}${sfx}`))
    }

    //core, 各階段
    let core = async () => {

        //prepare, 建立遠端資料夾, 此時尚無暫存檔
        try {
            await stage('prepare', timeLimit, (active) => adapter.prepare(active))
        }
        catch (err) {
            if (isTimeout(err)) {
                return Promise.reject(msgTimeout)
            }
            throw err
        }

        //transfer
        try {
            await stage('transfer', timeLimit, (active) => adapter.put(fpTemp, active))
        }
        catch (err) {
            if (isTimeout(err)) {
                return failWithCleanup((sfx) => `${msgTimeout}${sfx}`)
            }
            let { ok } = await cleanup(fpTemp, 'part')
            if (ok) {
                throw err //只有傳輸本身失敗且暫存已清除時, 沿用原錯誤
            }
            return Promise.reject(toUploadErr(err, 'ftpUpload: transfer failed', `, fpRemote is not changed${sfxResidue}`))
        }

        //verify, 遠端暫存大小須等於本機大小, 且本機大小於傳輸期間未改變
        let sizeRemote = -1
        try {
            sizeRemote = await stage('verify', timeLimit, () => adapter.size(fpTemp))
        }
        catch (err) {
            if (isTimeout(err)) {
                return failWithCleanup((sfx) => `${msgTimeout}${sfx}`)
            }
            return failWithCleanup((sfx) => toUploadErr(err, 'ftpUpload: can not get the size of the uploaded temporary file', `, fpRemote is not changed${sfx}`))
        }
        let sizeLocal = sizeOfLocal(fpLocal)
        let bSize = sizeRemote === fileSize && sizeLocal === fileSize
        emit('verify', { ok: bSize, size: sizeRemote, sizeLocal })
        if (sizeLocal !== fileSize) {
            return failWithCleanup((sfx) => toOpErr(null, 'ftpUpload: fpLocal was changed during upload', `, fpRemote is not changed${sfx}`, 'LOCAL_CHANGED'))
        }
        if (!bSize) {
            return failWithCleanup((sfx) => toOpErr(null, `ftpUpload: uploaded size[${sizeRemote}] does not match local size[${fileSize}]`, `, fpRemote is not changed${sfx}`, 'SIZE_MISMATCH'))
        }

        //rename
        let mode = ''
        try {
            mode = await stage('rename', timeLimit, replace)
        }
        catch (err) {
            return failRename(err)
        }

        //交換退路: 改名完成後刪除舊檔暫名, 刪不掉即reject(不靜默留下暫存名)
        if (mode === 'swap') {
            let r = await cleanup(st.fpOld, 'old')
            if (!r.ok) {
                return Promise.reject(toUploadErr(r.err, 'ftpUpload: fpRemote is updated, but can not remove the old file kept under a temporary name in the same folder'))
            }
        }
        emit('move', { mode })

        return 'ok'
    }

    try {
        return await core()
    }
    catch (err) {
        await recover() //連線已中止或不可用者重新連線, 使同一實例其後可用
        throw err
    }
}


uploadViaTemp.chkTarget = chkTarget


export default uploadViaTemp
