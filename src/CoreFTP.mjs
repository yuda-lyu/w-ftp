import path from 'path'
import fs from 'fs'
import { Transform } from 'stream'
import get from 'lodash-es/get.js'
import map from 'lodash-es/map.js'
import size from 'lodash-es/size.js'
import genPm from 'wsemi/src/genPm.mjs'
import cint from 'wsemi/src/cint.mjs'
import pmKeyMutex from 'wsemi/src/pmKeyMutex.mjs'
import isestr from 'wsemi/src/isestr.mjs'
import iseint from 'wsemi/src/iseint.mjs'
import chkPath from 'wsemi/src/chkPath.mjs'
import iseobj from 'wsemi/src/iseobj.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import haskey from 'wsemi/src/haskey.mjs'
import pmSeries from 'wsemi/src/pmSeries.mjs'
import getFileName from 'wsemi/src/getFileName.mjs'
import fsIsFolder from 'wsemi/src/fsIsFolder.mjs'
import fsIsFile from 'wsemi/src/fsIsFile.mjs'
import fsCreateFolder from 'wsemi/src/fsCreateFolder.mjs'
import chkFsResult from 'wsemi/src/chkFsResult.mjs'
import Jsftp from 'jsftp'
import parseMlst from './parseMlst.mjs'
import parseListing from './parseListing.mjs'
import { listMs2time, modify2time } from './timeField.mjs'
import sepTreeFolders from './sepTreeFolders.mjs'
import ftpSyncToLocal from './ftpSyncToLocal.mjs'
import ftpSyncToRemote from './ftpSyncToRemote.mjs'
import downloadViaTemp from './downloadViaTemp.mjs'
import uploadViaTemp from './uploadViaTemp.mjs'
import connKeeper from './connKeeper.mjs'
import chkRemoteArg from './chkRemoteArg.mjs'
import chkServerName from './chkServerName.mjs'
import readConnOpt from './readConnOpt.mjs'
import callUserCb from './callUserCb.mjs'
import genOpErr from './genOpErr.mjs'


//msgSizeInvalid, SIZE之回覆不是非負整數時記入rsize.err之固定詞彙(不含回覆內容)
let msgSizeInvalid = 'invalid result from ftpSize: must be a non-negative integer'


//codesList, LIST傳輸開始後仍有其他指令待回應時, 只有這些回應碼視為LIST之最終回應(其餘屬該指令)
let codesList = [226, 250, 425, 426, 451]


//codesNoCmd, 伺服器不支援(不認得或未實作)該指令之回應碼
let codesNoCmd = [500, 501, 502, 504]


//msIdleMax, 等待前一操作之最終回應之時間上限毫秒(實際為min(timeLimit, msIdleMax)); msIdleLost, 下載未收完整時, 等待得知控制連線是否亦已中斷之時間上限毫秒
let msIdleMax = 10000
let msIdleLost = 200


//isEmptyListing, 錯誤是否為jsftp之list於清單為空時自行造出者(固定文字、isMark為false之一般物件), 而非伺服器之回應(Error)
function isEmptyListing(err) {
    return !(err instanceof Error) && get(err, 'code') === 451 && get(err, 'isMark') === false && String(get(err, 'text')).startsWith('Could not retrieve a file listing for ')
}


//reRefused, SIZE或MLST回550之文字含下列用語者非「不存在」(拒絕存取、模式不受理、使用中)
let reRefused = /denied|permi|privilege|authori|forbidden|not allowed|ascii|in use|being used|busy|locked|拒|权限|權限/i


//isNone, 失敗回覆是否表示遠端路徑不存在(或不是所查之種類): 須為550且非拒查語意; 回覆文字比對前先去掉回顯之路徑與檔名(其內容可能含上列用語)
//  檔名取路徑去除結尾斜線後之末段; 末段為空字串者(根目錄)不去, 否則split('')把文字逐字拆開而認不出拒查用語
//  已由本套件轉換之錯誤(genOpErr)其message為固定訊息, 伺服器之文字在errOrigin
function isNone(err, fp) {
    let p = fp.replace(/\/+$/, '')
    let name = p.slice(p.lastIndexOf('/') + 1)
    let text = String(get(err, 'errOrigin.message', get(err, 'message', ''))).replace(/\S*\/\S*/g, ' ')
    if (name !== '') {
        text = text.split(name).join(' ')
    }
    return get(err, 'code') === 550 && !reRefused.test(text)
}


//isGone, 依MLST與SIZE之失敗回覆判定遠端路徑是否「確認不存在」(規則R-UL-03): SIZE須為isNone; MLST須為不支援或isNone
function isGone(errMlst, errSize, fp) {
    return isNone(errSize, fp) && (codesNoCmd.includes(get(errMlst, 'code')) || isNone(errMlst, fp))
}


//pwdOf, 自PWD之回覆(`257 "<路徑>" ...`, 路徑內之雙引號以兩個表示)取工作目錄之絕對路徑; 不合此格式、非'/'起首或不能原樣送回伺服器者回''
function pwdOf(res) {
    let m = /^257[ -]"((?:[^"]|"")*)"(?:\s|$)/.exec(String(get(res, 'text', '')))
    let fd = m === null ? '' : m[1].replace(/""/g, '"')
    return fd.startsWith('/') && fd === fd.trim() && !chkRemoteArg.hasCtl(fd) ? fd : ''
}


//listRaw, 取列表之原始文字(取法同jsftp之ls: 先STAT, 伺服器不支援者改用LIST並於該連線記住), cb(err, { text, isReply }), isReply為是否來自控制連線之回覆
function listRaw(client, fd, cb) {
    let list = () => {
        client.useList = true
        client.list(fd, (err, text) => cb(err, { text, isReply: false }))
    }
    if (client.useList) {
        list()
        return
    }
    client.raw('stat', fd, (err, res) => {
        if (get(err, 'code') === 500 || get(err, 'code') === 502 || String(get(client, 'system')).indexOf('hummingbird') >= 0) {
            list()
            return
        }
        cb(err, { text: get(res, 'text', ''), isReply: true })
    })
}


function CoreFTP(opt = {}) {

    //hostname, port, username, password, timeLimit, fdDownloadTemp, 建構設定經wsemi getOptReader讀取(單一擁有者readConnOpt, 規則R-OPT-02、R-OPT-03):
    //  hostname、username、password、fdDownloadTemp為嚴格鍵(無效即拋錯, opt非一般物件拋'invalid opt: must be a readable object'), 訊息為固定詞彙, 不回顯傳入值; port、timeLimit無效時改用預設
    let { hostname, port, username, password, timeLimit, fdDownloadTemp } = readConnOpt(opt, 21)


    //hostFingerprint, 只適用於SFTP: 給了即拒(不靜默忽略, 規則R-CN-07)
    readConnOpt.readHostFingerprint(opt, 'FTP')


    //toOpErr, 伺服器回應與傳輸錯誤轉為固定訊息與code之Error, 原錯誤(遮罩憑證)置於errOrigin(規則R-MSG-02)
    let toOpErr = genOpErr({ username, password })


    //cwds, 使用者以cwd成功切換過之路徑(依序), 重新連線時重放, 使其後相對路徑指向同一資料夾; 能取得絕對路徑者只留一筆
    let cwds = []


    //turns, 本實例之操作依呼叫先後逐一執行(規則R-CN-08): FTP之一次操作由多個指令組成(PASV後RETR、RNFR後RNTO等), 於同一控制連線上交錯即錯置內容; nQuit為呼叫過quit之次數
    let turns = pmKeyMutex()
    let nQuit = 0


    //inTurn, 排入fn(async函數), 前面呼叫之操作皆落定後才執行(其timeLimit因此不含排隊時間), 回傳fn之結果; 各操作之成敗互不影響; 排隊期間呼叫過quit者不執行
    function inTurn(fn) {
        let n = nQuit
        return turns('ops', async () => {
            if (n !== nQuit) {
                return Promise.reject(connKeeper.msgNotInit)
            }
            return fn()
        }, { startNow: true })
    }


    //waitIdle, 等待連線link上已送出之指令皆得到最終回應(傳輸類指令於數據連線關閉後才回226, 遲到之回應會被當成下一個指令之回應)或連線中斷, 至多ms毫秒, 回傳是否等到
    function waitIdle(link, ms) {
        let isIdle = () => link.dead || (!link.transferring && size(link.client.commandQueue) === 0)
        return new Promise((resolve) => {
            if (isIdle()) {
                resolve(true)
                return
            }
            let end = (b) => {
                clearTimeout(t)
                off()
                link.client.removeListener('data', check)
                resolve(b)
            }
            let check = () => {
                setImmediate(() => { //jsftp於發出'data'之後才處理該回應
                    if (isIdle()) {
                        end(true)
                    }
                })
            }
            let t = setTimeout(() => end(false), ms)
            let off = link.onDead(check)
            link.client.on('data', check)
        })
    }


    //acquire, 取得操作op所用之連線; 前一操作之指令尚未得到最終回應者先等其到達, 等不到者銷毀該連線而重新連線
    async function acquire(op, trace) {
        let link = await keeper.acquire(op, trace)
        if (!await waitIdle(link, Math.min(timeLimit, msIdleMax))) {
            link.destroy('TIMEOUT')
        }
        return link.dead ? keeper.acquire(op, trace) : link
    }


    //newJsftp, 以本實例之設定建立連線
    function newJsftp() {
        return new Jsftp({
            host: hostname, //hostname or ip
            port, // defaults to 21
            user: username,
            pass: password,
        })
    }


    //hardDestroy, jsftp的destroy對socket僅做end()軟關閉, 對端不回FIN時socket殘留使行程無法退出, 故須於destroy前先取出socket參照再硬關閉;
    //  bKeepBusy為true時(伺服器僅關閉控制連線)保留下載中之數據socket, 其完成與否由大小核對判定
    function hardDestroy(conn, bKeepBusy = false) {

        //check, 保留下載中之數據socket: 先自jsftp摘除, 其destroy亦不對之end()
        if (bKeepBusy && get(conn, ['_pasvSocket', 'wftpBusy']) === true) {
            conn._pasvSocket = undefined
        }

        //socket, destroy內會將socket與_pasvSocket設為undefined, 故須先取出參照
        let s = conn.socket
        let ps = conn._pasvSocket

        //error, 銷毀中或銷毀後之連線錯誤忽略(無監聽者時EventEmitter會拋出使程序中止)
        conn.on('error', () => {})

        //destroy
        conn.destroy()

        //destroy sockets
        if (s) {
            s.destroy()
        }
        if (ps) {
            ps.destroy()
        }

    }


    //guardExecute, jsftp之所有指令(含登入之USER、PASS與list、retr、stor)皆經execute送出, 於此守門:
    //  ①指令含控制字元者不送出(各公開操作入口已檢查, 此處擋住任何漏檢之路徑);
    //  ②停用jsftp之隱式重連: jsftp.execute於控制socket不可寫時自行另建連線並重新登入而不重放cwd, 相對路徑即指向登入目錄;
    //    改為該指令以錯誤結束, 重新連線一律由本套件進行並重放cwd
    function guardExecute(link) {
        let client = link.client
        let execute = client.execute
        client.execute = function(action, callback) {
            if (chkRemoteArg.hasCtl(String(action))) {
                if (isfun(callback)) {
                    setImmediate(() => {
                        callback(chkRemoteArg.msgWire)
                    })
                }
                return
            }
            if (link.dead || !this.socket || !this.socket.writable) {
                link.markDead('CLOSED')
                if (isfun(callback)) {
                    setImmediate(() => {
                        callback(Object.assign(new Error('connection closed'), { code: 'CLOSED' }))
                    })
                }
                return
            }
            return execute.call(this, action, callback)
        }
    }


    //guardList, jsftp之list於數據連線關閉即回呼, 早於LIST之最終回應; 清單為空時自行造出code為451之錯誤, 與伺服器回應之451(處理中止)同碼(規則R-LS-01):
    //  ①數據連線關閉後等到最終回應才回呼, 最終回應為錯誤碼(400以上)者以該回應拒絕(不論已收到多少列);
    //  ②jsftp自行造出者為空資料夾, 最終回應非錯誤碼時以空清單回呼;
    //  ③未回傳輸開始之標記(125、150)即以226、250結束者(如空資料夾), jsftp視為非預期之回應而報錯, 改為照樣等數據連線關閉;
    //  ④jsftp於數據連線關閉前即回報之其他錯誤照其原行為
    function guardList(client) {
        let { list, getPasvSocket, execute } = client
        let calling = null //正同步執行jsftp之list者, 供辨識LIST指令屬於哪一次呼叫(併發列舉同一路徑時指令文字相同)
        let waits = new Set() //進行中之列舉各自之onReply; 共用一個常駐監聽(逐次掛上者, 併發數多時Node印出MaxListenersExceededWarning)
        client.on('data', (res) => {
            for (let onReply of [...waits]) {
                onReply(res)
            }
        })
        let runAs = (call, fn) => {
            calling = call
            try {
                fn()
            }
            finally {
                calling = null
            }
        }
        client.getPasvSocket = function(callback) {
            let call = calling
            getPasvSocket.call(this, call === null ? callback : (...args) => runAs(call, () => callback(...args)))
        }
        client.execute = function(action, callback) {
            if (calling !== null && String(action).startsWith('list ')) {
                let onRes = callback
                callback = (err, res) => {
                    if (!err && (res.code === 226 || res.code === 250)) {
                        return
                    }
                    onRes(err, res)
                }
                callback.expectsMark = onRes.expectsMark
                calling.callback = callback
            }
            return execute.call(this, action, callback)
        }
        client.list = function(path, callback) {
            let call = { callback: null }
            let started = false //已收到傳輸開始之標記(125、150), 其後jsftp已將指令移出佇列
            let reply = null //LIST之最終回應
            let closed = null //數據連線關閉後之清單

            let finish = (err, listing) => {
                waits.delete(onReply)
                callback(err, listing)
            }
            let check = () => {
                if (closed === null || reply === null) {
                    return
                }
                if (reply.code >= 400) {
                    finish(Object.assign(new Error(reply.text), { code: reply.code }))
                    return
                }
                finish(null, closed.listing)
            }

            //onReply, 控制連線之回應; jsftp於發出此事件後才處理, 此時佇列首即待回應之指令
            let onReply = (res) => {
                let head = get(client, ['commandQueue', 0], null)
                if (!started) {
                    if (head === null || call.callback === null || head.callback !== call.callback) {
                        return
                    }
                    if (res.isMark) {
                        started = res.code === 125 || res.code === 150
                        reply = null //標記之前所記者屬前一次傳輸
                        return
                    }
                }
                else if (reply !== null || res.isMark || (head !== null && !codesList.includes(res.code))) {
                    return
                }
                else if (head === null) {
                    client.ignoreCmdCode = null //最終回應抵達時佇列已空者, jsftp不清除其「略過下一個226」之登記, 其後未回標記即以226結束之列舉會被略過而使佇列停住
                }
                reply = res
                check()
            }

            waits.add(onReply)
            runAs(call, () => {
                list.call(client, path, (err, listing) => {
                    if (err && !isEmptyListing(err)) {
                        finish(err)
                        return
                    }
                    closed = { listing: err ? '' : listing }
                    check()
                })
            })
        }
    }


    //login, 於剛收到歡迎訊息之連線client登入, 被拒者reject回應碼(固定詞彙, 不含伺服器原文); 指令與次序為jsftp於首個指令前自行送出者(FEAT、SYST、USER、PASS、TYPE I), 登入後不再重送
    //  jsftp不把登入失敗告知其後之指令之呼叫者(照送該指令而得530), 故於此先行登入
    function login(client) {
        let granted = false //伺服器已同意登入; USER即得230者不需密碼, 其後PASS之錯誤回應不表示登入被拒
        client.on('data', (res) => {
            granted = granted || res.code === 230
        })
        return new Promise((resolve, reject) => {
            client.getFeatures(() => {
                client.auth(client.user, client.pass, (err) => {
                    if (err && !granted) {
                        reject(connKeeper.codeOfConn(err))
                        return
                    }
                    resolve()
                })
            })
        })
    }


    //openLink, 建立一條新連線(conn與重新連線共用), 收到伺服器之歡迎訊息(220)且登入成功才算就緒
    function openLink() {
        let client = newJsftp()
        let link = connKeeper.genLink(client, hardDestroy)
        guardExecute(link)
        guardList(client)

        //noMlst, 伺服器不支援MLST者記其錯誤({ err }), 同一連線不再送; transferring, 傳輸類指令已收到開始標記而最終回應未到(jsftp於標記即將指令移出佇列);
        //  closing, 伺服器已以421告知將關閉控制連線(關閉之通知可能稍後才到)
        link.noMlst = null
        link.transferring = false
        link.closing = false
        client.on('data', (res) => {
            link.transferring = res.isMark && (res.code === 125 || res.code === 150)
            link.closing = link.closing || res.code === 421
            if (!res.isMark && size(client.commandQueue) === 0) {
                client.ignoreCmdCode = null //傳輸之最終回應抵達時佇列已空, jsftp不清除其「略過下一個226」之登記
            }
        })

        //'error', 常駐監聽: 控制連線之錯誤(連不上、被重置等)無監聽者時EventEmitter拋出使行程中止
        client.on('error', (err) => {
            link.markDead(connKeeper.codeOfConn(err))
        })
        let sock = client.socket
        sock.setEncoding('utf8') //多位元組字元可能被切在兩個分段, 須跨段解碼(jsftp之回應解析逐段轉字串); 非UTF-8之位元組照舊成為替代字元
        sock.on('end', () => {
            link.markDead('CLOSED')
        })
        sock.on('close', () => {
            link.markDead('CLOSED')
        })

        link.setReady(new Promise((resolve, reject) => {
            let onData = (res) => {
                if (res.isMark) {
                    return
                }
                client.removeListener('data', onData)
                if (res.code === 220) {
                    login(client).then(resolve, reject)
                }
                else {
                    reject(String(res.code))
                }
            }
            client.on('data', onData)
            link.onDead(() => {
                reject(link.code)
            })
        }))

        return link
    }


    //isReply, 錯誤是否為伺服器之回應(code為FTP回應碼)
    function isReply(err) {
        return typeof get(err, 'code') === 'number'
    }


    //mapErr, 控制連線中斷與數據連線錯誤回固定訊息; 其餘(伺服器之回應)轉為固定訊息與code
    function mapErr(err, link, op) {
        if (!isReply(err)) {
            if (link.dead) {
                return connKeeper.msgClosed(op, link.code)
            }
            if (isestr(get(err, 'code'))) {
                return connKeeper.msgFailed(op, connKeeper.codeOfConn(err))
            }
        }
        return toOpErr(err, `${op}: the server request failed`)
    }


    //reqOn, 於連線link執行回調式指令send(client, cb), 以limit毫秒計時(到時銷毀該連線; null不計時); onClosed為回覆前控制連線中斷之後續處置
    function reqOn(link, send, { op, limit, msgTimeout, stage, trace = null, onClosed = null }) {
        let run = (client) => {
            return new Promise((resolve, reject) => {
                send(client, (err, data) => {
                    if (err) {
                        reject(err)
                    }
                    else {
                        resolve(data)
                    }
                })
            })
        }
        return connKeeper.reqLink(link, run, { op, timeLimit: limit, msgTimeout, stage, trace, mapErr, onClosed })
    }


    //rawOn, 於連線link送出單一指令
    function rawOn(link, name, fpRemote, { op, limit = timeLimit, stage, trace = null }) {
        let send = (client, cb) => {
            client.raw(name, fpRemote, cb)
        }
        return reqOn(link, send, { op, limit, msgTimeout: `ftpRaw[${name}] timeout[${limit}]`, stage, trace })
    }


    //replay, 重新連線後依序重放成功過之cwd
    async function replay(link, limit) {
        for (let fd of [...cwds]) {
            await rawOn(link, 'cwd', fd, { op: 'ftpCwd', limit, stage: 'reconnect' })
        }
    }


    //keeper, 控制連線被伺服器關閉(閒置逾時等)或由本套件銷毀(逾時)者, 下一個操作重新連線並重放cwd
    let keeper = connKeeper({
        open: openLink,
        replay,
        timeLimit,
    })


    async function ftpConn(optCall = {}) {
        //帳號與密碼由jsftp以USER、PASS送上控制連線(重新連線亦同), 連線前檢查; 拒絕時比照其他conn失敗(實例視為未連線, quit照常完成)
        try {
            chkRemoteArg.ftp(username, 'ftpConn', 'opt.username')
            chkRemoteArg.ftp(password, 'ftpConn', 'opt.password')
        }
        catch (msg) {
            keeper.refuse()
            throw msg
        }
        cwds = []
        return keeper.connect(downloadViaTemp.traceOf(optCall))
    }


    //askerOn, 於連線link查詢遠端路徑所用之指令: ask(name, fp)送單一指令, list(fd)取列表原始文字, drop()放棄該連線; 計時與失敗值同rawOn
    function askerOn(link, { op, limit, stage, trace = null }) {
        let o = { op, limit, stage, trace }
        return {
            link,
            ask: (name, fp) => rawOn(link, name, fp, o),
            list: (fd) => {
                let send = (client, cb) => {
                    listRaw(client, fd, cb)
                }
                //onClosed, 列舉(LIST退路)自開數據連線, 控制連線中斷時一併釋放(否則殘留至jsftp之閒置逾時, 行程無法退出)
                return reqOn(link, send, { ...o, msgTimeout: `${op} timeout[${limit}]`, onClosed: (l) => l.release() })
            },
            drop: () => link.destroy(),
        }
    }


    //askMlst, 送MLST(同一連線已知不支援者不再送), 回傳{ res }、{ err }(伺服器回應之錯誤)或{ no: true }(不支援); 連線層級之錯誤照拋
    async function askMlst({ link, ask }, fp) {
        if (link.noMlst !== null) {
            return { no: true }
        }
        try {
            return { res: await ask('mlst', fp) }
        }
        catch (err) {
            if (!isReply(err)) {
                throw err
            }
            if (!codesNoCmd.includes(err.code)) {
                return { err }
            }
            link.noMlst = { err: textOfErr(err) }
            return { no: true }
        }
    }


    //isFolderByCwd, 以CWD判定遠端路徑是否為資料夾, 判定後切回原工作目錄(先以PWD取得), 切不回者放棄該連線(下一個操作重新連線並重放cwd);
    //  無法判定(取不到原工作目錄, 或CWD之失敗不表示不存在)回null
    async function isFolderByCwd({ ask, drop }, fp) {
        let toNull = (err) => isReply(err) ? null : Promise.reject(err)
        let fd = pwdOf(await ask('pwd').catch(toNull))
        if (fd === '') {
            return null
        }
        try {
            await ask('cwd', fp)
        }
        catch (err) {
            return isNone(err, fp) ? false : toNull(err)
        }
        if (await ask('cwd', fd).catch(toNull) === null) {
            drop()
        }
        return true
    }


    //kindByList, 列出上層資料夾以判定遠端路徑之種類: 'folder'、'file'、'none'(清單內無此名稱)或'unknown'(列不出、解析不出或為連結)
    async function kindByList({ list }, fp) {
        let p = fp.replace(/\/+$/, '')
        let i = p.lastIndexOf('/')
        let name = p.slice(i + 1)
        if (['', '.', '..'].includes(name)) {
            return 'folder'
        }
        let r = null
        try {
            r = await list(i < 0 ? '.' : (i === 0 ? '/' : p.slice(0, i)))
        }
        catch (err) {
            if (!isReply(err)) {
                throw err
            }
            return 'unknown'
        }
        let items = []
        try {
            items = parseListing(r.text, r.isReply)
        }
        catch (err) {
            return 'unknown'
        }
        let item = items.find((v) => v.name === name.normalize('NFC'))
        if (item === undefined) {
            return 'none'
        }
        return ftpIsFolderCore(item) ? 'folder' : (ftpIsFileCore(item) ? 'file' : 'unknown')
    }


    //hasFolder, 遠端路徑是否為資料夾: 看MLST之type; 不支援MLST者以CWD, 仍不能判定者列出上層資料夾
    async function hasFolder(asker, fd) {
        let r = await askMlst(asker, fd)
        if (!r.no) {
            return parseMlst(get(r, 'res.text', '')).type === 'dir'
        }
        let b = await isFolderByCwd(asker, fd)
        return b === null ? await kindByList(asker, fd) === 'folder' : b
    }


    //isNotFolder, 是否「確認不是資料夾」: MLST之type為file, 或MLST(支援者)與CWD皆表示不存在; 不支援查詢、被拒查等無法確認者為false
    async function isNotFolder(asker, fd) {
        let r = await askMlst(asker, fd)
        if (r.res) {
            return parseMlst(get(r, 'res.text', '')).type === 'file'
        }
        return isNoneByCwd(asker, fd, r)
    }


    //isNoneByCwd, MLST未查得(r為askMlst之結果)之路徑, 其MLST之回應(支援者)與CWD是否皆表示不存在或非資料夾
    async function isNoneByCwd(asker, fd, r) {
        return (r.no || isNone(r.err, fd)) && await isFolderByCwd(asker, fd) === false
    }


    //isMissing, 遠端路徑是否「確認不存在」(規則R-LS-04): MLST(支援者)與CWD皆表示不存在, 且上層資料夾之清單無此名稱(有些伺服器對無權限者亦回相同文字, 只看回應分不出來);
    //  上層列不出者, 須上層亦確認不存在; 其餘(含查不出)為false
    async function isMissing(asker, fd) {
        fd = fd.replace(/(.)\/+$/, '$1') //結尾之斜線去除(根目錄除外): 其後以末段名稱查上層清單, 並由fdUp逐層往上
        let r = await askMlst(asker, fd)
        if (r.res || !await isNoneByCwd(asker, fd, r)) {
            return false
        }
        let kind = await kindByList(asker, fd)
        let fdUp = fd.replace(/\/?[^/]*$/, '')
        return kind === 'none' || (kind === 'unknown' && fdUp !== '' && isMissing(asker, fdUp))
    }


    //makeFolder, 建立單層遠端資料夾, 已存在者略過; 建立被拒後再查一次, 已是資料夾(如他方同時建立)即視為成功
    async function makeFolder(asker, fd) {
        if (await hasFolder(asker, fd)) {
            return
        }
        try {
            await asker.ask('mkd', fd)
        }
        catch (err) {
            if (!isReply(err) || !await hasFolder(asker, fd)) {
                throw err
            }
        }
    }


    async function ftpLs(fdRemote = '.', optCall = {}) {

        //check
        fdRemote = chkRemoteArg.ftpPathOpt(fdRemote, 'ftpLs', 'fdRemote')

        let trace = downloadViaTemp.traceOf(optCall)
        return inTurn(() => lsNow(fdRemote, trace))
    }


    //lsNow, 列舉(已輪到之操作內使用); mustExist為清單為空時是否再查其為資料夾; missingAsEmpty為伺服器拒絕列舉時, 確認其不存在者是否當成空資料夾
    async function lsNow(fdRemote, trace, { mustExist = true, missingAsEmpty = false } = {}) {
        let link = await acquire('ftpLs', trace)
        let asker = askerOn(link, { op: 'ftpLs', limit: timeLimit, stage: 'ls', trace })

        //伺服器回應之451(處理中止)與其他錯誤碼同為拒絕, 不當成空資料夾(guardList); 有解析不出之列者整份拒絕(parseListing)
        let r = null
        try {
            r = await asker.list(fdRemote)
        }
        catch (err) {
            //查不出(含查詢期間逾時或斷線)者以原列舉之錯誤拒絕
            if (missingAsEmpty && isReply(err) && await isMissing(asker, fdRemote).catch(() => false)) {
                return []
            }
            throw err
        }
        let res = parseListing(r.text, r.isReply)

        //清單為空: 部分伺服器對不存在之資料夾亦回成功而無任何列, 確認不是資料夾者拒絕
        if (mustExist && size(res) === 0 && await isNotFolder(asker, fdRemote)) {
            return Promise.reject(`ftpLs: fdRemote is not a folder`)
        }

        res = map(res, (v) => {
            v.mtime = listMs2time(v.time)
            v.size = cint(v.size)
            v.isFolder = ftpIsFolderCore(v)
            return v
        })

        return res
    }


    //syncLs, 供同步列舉遠端資料夾: 同一資料夾有兩項同名者整批拒絕(同步無從分辨);
    //  fdTarget為上傳方向之目標資料夾(下載方向不給), 可尚不存在而於上傳時建立: 只有它於確認不存在時當成空資料夾, 其子資料夾列舉失敗照舊拒絕; 上傳方向之空清單不查是否為資料夾
    function syncLs(op, fdTarget = null) {
        return async (fdRemote, optLs) => {
            chkRemoteArg.ftpPath(fdRemote, 'ftpLs', 'fdRemote')
            let items = await lsNow(fdRemote, downloadViaTemp.traceOf(optLs), { mustExist: fdTarget === null, missingAsEmpty: fdRemote === fdTarget })
            if (chkServerName.hasSameName(items)) {
                throw chkServerName.msgSame(op)
            }
            return items
        }
    }


    //ftpQuit, 不排隊: 立即結束連線, 執行中之操作因連線中斷而reject, 排隊中者不執行而以未連線reject
    async function ftpQuit(optCall = {}) {
        nQuit++

        //pm
        let pm = genPm()

        //check
        let link = keeper.current()
        if (link === null) {
            pm.reject(connKeeper.msgNotInit)
            return pm
        }

        //finish, 硬關閉本次欲關閉之連線, 仍為目前連線者清空(期間上傳之重新連線或另一次quit可能改變目前連線)
        let finish = (code) => {
            link.destroy(code)
            keeper.clearIf(link)
            keeper.cancelPending(link) //針對本連線之進行中重新連線一併取消
        }

        //check, 已中斷或尚未就緒之連線僅清理(不另建連線送QUIT)
        if (link.dead || !link.ready) {
            finish()
            pm.resolve('ok')
            return pm
        }

        let trace = downloadViaTemp.traceOf(optCall)
        let done = false
        let off = () => {}
        let end = (fn, v) => {
            if (done) {
                return
            }
            done = true
            clearTimeout(t)
            off()
            fn(v)
        }

        //timeLimit
        let t = setTimeout(() => {
            if (trace) {
                trace('timeout', { timeLimit, stage: 'quit' })
            }
            end(pm.reject, `ftpQuit timeout[${timeLimit}]`)
            finish('TIMEOUT')
        }, Math.min(timeLimit, downloadViaTemp.msTimerMax))

        //onDead, 伺服器未回覆QUIT即中斷連線; 本套件自行銷毀者(如另一次quit逾時)由本次計時器結束
        off = link.onDead(() => {
            if (link.dropped) {
                return
            }
            setImmediate(() => {
                end(pm.reject, connKeeper.msgClosed('ftpQuit', link.code))
                finish()
            })
        })

        link.client.raw('quit', (err) => {
            if (err) {
                end(pm.reject, isReply(err) ? toOpErr(err, 'ftpQuit: the server request failed') : connKeeper.msgClosed('ftpQuit', link.code || 'CLOSED'))
            }
            else {
                end(pm.resolve, 'ok') //伺服器之回應原文不外傳(可含帳號等), 回傳固定值, 與SFTP相同
            }
            finish()
        })

        return pm
    }


    async function ftpMkdir(fpRemote, optCall = {}) {
        //輸入為檔案路徑, 會解析出父資料夾並進行逐層創建

        //check, 必填: 須為非空之原始字串(未給與非字串一律拒, 不再回ok而不做事; 規則R-ARG-07), 整個輸入(含不送出之檔名段)皆檢查, 不改傳入值
        chkRemoteArg.ftpPathDirsReq(fpRemote, 'ftpMkdir', 'fpRemote')

        //sepTreeFolders
        let sstf = sepTreeFolders(fpRemote)
        // console.log('sstf', sstf)

        //沒有要建立之資料夾者(如'./x')同樣排隊並取得連線(未連線即拒絕), 只是不送出任何指令
        let trace = downloadViaTemp.traceOf(optCall)
        await inTurn(async () => {
            let link = await acquire('ftpMkdir', trace)
            let asker = askerOn(link, { op: 'ftpMkdir', limit: timeLimit, stage: 'mkdir', trace })
            await pmSeries(sstf, (fd) => makeFolder(asker, fd))
        })

        return 'ok'
    }


    async function ftpCwd(fpRemote, optCall = {}) {
        fpRemote = chkRemoteArg.ftpPathReq(fpRemote, 'ftpCwd', 'fpRemote')
        let trace = downloadViaTemp.traceOf(optCall)
        return inTurn(() => cwdNow(fpRemote, trace))
    }


    //cwdNow, 切換工作目錄(已輪到之操作內使用)
    async function cwdNow(fpRemote, trace) {
        let link = await acquire('ftpCwd', trace)
        let r = await rawOn(link, 'cwd', fpRemote, { op: 'ftpCwd', stage: 'cwd', trace })
        //fd, 切換後之絕對路徑: 相對路徑者以PWD取得, 取不到(伺服器不支援、連線中斷等)為''
        let fd = fpRemote
        let pwd = null
        if (!fpRemote.startsWith('/')) {
            pwd = rawOn(link, 'pwd', undefined, { op: 'ftpCwd', stage: 'cwd', trace })
            fd = await pwd.then(pwdOf, () => '')
        }
        //check, 回覆前已另行conn或quit: 本次切換不屬於目前連線, 不記錄亦不回成功
        if (keeper.current() !== link) {
            return Promise.reject(connKeeper.msgClosed('ftpCwd', 'REPLACED'))
        }
        if (link.code === 'TIMEOUT') { //PWD逾時者該連線已由本套件銷毀, 不得回成功: 以其逾時訊息拒絕
            return pwd
        }
        //記錄成功切換之路徑, 供重新連線重放; 絕對路徑不依賴先前者, 只需記它; 取不到絕對路徑者保留歷次之相對路徑
        if (fd !== '') {
            cwds = [fd]
        }
        else {
            cwds.push(fpRemote)
        }
        return r
    }


    async function ftpPwd(optCall = {}) {
        let trace = downloadViaTemp.traceOf(optCall)
        return inTurn(async () => {
            let link = await acquire('ftpPwd', trace)
            return rawOn(link, 'pwd', undefined, { op: 'ftpPwd', stage: 'pwd', trace })
        })
    }


    //textOfErr, 伺服器回應之錯誤之原文(憑證已遮罩), stat之結果照舊帶出(文件載明之欄位)
    function textOfErr(err) {
        return get(err, 'errOrigin', err).toString()
    }


    //statOn, 於連線link查詢遠端檔案資訊(MLST與SIZE; 不支援MLST者另以SIZE、CWD或上層資料夾之列表判定種類):
    //  伺服器回應之錯誤記入結果之err, 連線中斷與逾時reject; limit為null時不計時(由呼叫端計時)
    async function statOn(link, fpRemote, { op, limit, stage = 'stat', trace = null }) {

        //asker
        let asker = askerOn(link, { op, limit, stage, trace })

        //r
        let r = {}

        //mlst
        let am = await askMlst(asker, fpRemote)
        let rmlst = am.no ? link.noMlst : (am.err ? { err: textOfErr(am.err) } : am.res)
        // console.log('rmlst', rmlst)
        // raw mlst data => {
        //   code: 250,
        //   text: '250-Listing ./test3/test4\n' +
        //     ' type=dir;modify=20230820040522.822;perms=cplemfd; /test3/test4\n' +
        //     '250 End',
        //   isMark: false,
        //   isError: false
        // }
        // raw stat data => {
        //   code: 211,
        //   text: '211-Status of ./test/DECL_20210805055044.csv:\n' +
        //     ' -rw-rw-rw- 1 ftp ftp         1384928 Jul 20  2022 /test/DECL_20210805055044.csv\n' +
        //     '211 End',
        //   isMark: false,
        //   isError: false
        // }

        //check
        if (!iseobj(rmlst)) {
            return Promise.reject(`invalid result from ftpMlst`)
        }

        //parse rmlst
        if (true) {
            let facts = parseMlst(get(rmlst, 'text', ''))
            let isFolder = facts.type === 'dir'
            let isFile = facts.type === 'file'
            let mtime = modify2time(facts.modify)
            r = {
                ...r,
                rmlst,
                mtime,
                isFolder,
                isFile,
            }
        }

        //size
        let errSize = null
        let rsize = await asker.ask('size', fpRemote)
            .catch((err) => {
                if (!isReply(err)) { //本套件之固定訊息(連線中斷、逾時、數據連線錯誤)
                    return Promise.reject(err)
                }
                errSize = err
                return { err: textOfErr(err) }
            })
        // console.log('rsize', rsize)
        // raw size => { code: 213, text: '213 1384928', isMark: false, isError: false }
        // => 1384928

        //check
        if (!iseobj(rsize)) {
            return Promise.reject(`invalid result from ftpSize`)
        }

        //parse rsize, 回覆(去除回覆碼後)須為非負整數(wsemi iseint)才算取得大小; 否則視為取不到(與SIZE指令被拒同形: size為0, rsize.err為固定字串), 不得當成大小為0之檔案
        if (true) {
            let code = get(rsize, 'code', '')
            let text = get(rsize, 'text', '')
            let sz = text.replace(`${code} `, '')
            let size = 0
            let rs = rsize
            if (!haskey(rsize, 'err')) {
                if (iseint(sz, { min: 0 })) {
                    size = Math.abs(Number(sz)) //'-0'為有效整數(iseint), Number得-0, 取絕對值使其為0(同改前cint之結果)
                }
                else {
                    rs = { ...rsize, err: msgSizeInvalid }
                }
            }
            r = {
                ...r,
                rsize: rs,
                size,
            }
        }

        //不支援MLST者之種類: 有SIZE者為檔案, 否則以CWD判定是否為資料夾; CWD無法判定, 或SIZE之失敗不表示不存在(如不支援)者, 看上層資料夾之列表
        if (am.no) {
            let kind = 'file'
            if (errSize !== null) {
                let b = await isFolderByCwd(asker, fpRemote)
                kind = b ? 'folder' : 'none'
                if (b === null || (!b && !isNone(errSize, fpRemote))) {
                    kind = await kindByList(asker, fpRemote)
                }
            }
            r.isFolder = kind === 'folder'
            r.isFile = kind === 'file'
        }

        // console.log('ftpStateTar', r)
        return r
    }


    async function ftpStateTar(fpRemote, optCall = {}) {
        fpRemote = chkRemoteArg.ftpPathReq(fpRemote, 'ftpStat', 'fpRemote')
        let trace = downloadViaTemp.traceOf(optCall)
        return inTurn(async () => {
            let link = await acquire('ftpStat', trace)
            return statOn(link, fpRemote, { op: 'ftpStat', limit: timeLimit, trace })
        })
    }


    function ftpIsFolderCore(file) {

        //check
        if (!iseobj(file)) {
            return false
        }

        //b
        let b

        //isFolder
        b = get(file, 'isFolder', false)
        if (b) {
            return b
        }

        //type
        let type = get(file, 'type', -1)
        b = type === 1
        if (b) {
            return b
        }

        return b
    }


    async function ftpIsFolder(fpRemote, optCall = {}) {

        //ftpStateTar
        let fd = await ftpStateTar(fpRemote, optCall)
        // console.log('ftpIsFolder ftpStateTar', fpRemote, 'fd', fd)

        //ftpIsFolderCore
        let b = ftpIsFolderCore(fd)

        return b
    }


    function ftpIsFileCore(file) {

        //check
        if (!iseobj(file)) {
            return false
        }

        //b
        let b

        //isFolder
        b = get(file, 'isFile', false)
        if (b) {
            return b
        }

        //type
        let type = get(file, 'type', -1)
        b = type === 0
        if (b) {
            return b
        }

        return b

    }


    async function ftpIsFile(fpRemote, optCall = {}) {

        //ftpStateTar
        let file = await ftpStateTar(fpRemote, optCall)
        // console.log('ftpIsFile ftpStateTar', fpRemote, 'file', file)

        //ftpIsFileCore
        let b = ftpIsFileCore(file)

        return b
    }


    async function ftpDownload(fpRemote, fpLocal, cbProcess = null, optCall = {}) {

        //pm
        let pm = genPm()

        //check
        if (keeper.current() === null) {
            pm.reject(connKeeper.msgNotInit)
            return pm
        }

        //fpRemote
        if (!isestr(fpRemote)) {
            pm.reject(`ftpDownload: invalid fpRemote: must be a non-empty string`)
            return pm
        }

        //check, 先於建立本機資料夾與任何連線操作
        chkRemoteArg.ftpPath(fpRemote, 'ftpDownload', 'fpRemote')

        //fpLocal, 須為不含NUL之非空字串, 且其檔名可存於本機, 先於建立本機資料夾與任何連線操作
        let msg = downloadViaTemp.chkFpLocal(fpLocal)
        if (msg !== '') {
            pm.reject(`ftpDownload: ${msg}`)
            return pm
        }

        //check, opt.fdDownloadTemp為寫入目標, 給了而無效(含opt非一般物件)即拒, 先於建立本機資料夾與任何連線操作(規則R-OPT-03; downloadViaTemp於使用處再檢測一次)
        let tmp = downloadViaTemp.fdTempOfCall(optCall, fdDownloadTemp, 'ftpDownload')
        if (tmp.msg !== '') {
            pm.reject(tmp.msg)
            return pm
        }

        //本機絕對路徑與單次設定於呼叫時固定, 排隊期間行程之工作目錄或呼叫端之opt改變皆不影響本次
        let fpAbs = path.resolve(fpLocal)
        let optNow = downloadViaTemp.optOfCall(optCall, tmp.fd)
        return inTurn(() => downloadNow(fpRemote, fpLocal, cbProcess, optNow, fpAbs))
    }


    //downloadNow, 下載(已輪到之操作內使用), 參數由呼叫端檢查; fpAbs為fpLocal(使用者傳入值, 供進度回調)之絕對路徑
    async function downloadNow(fpRemote, fpLocal, cbProcess, optCall, fpAbs = path.resolve(fpLocal)) {

        //pm
        let pm = genPm()

        //check
        if (keeper.current() === null) {
            pm.reject(connKeeper.msgNotInit)
            return pm
        }

        //fdLocal
        let fdLocal = path.dirname(fpAbs)
        // console.log('fdLocal', fdLocal)

        //舊fpLocal不先刪除, 下載完成並核對後才由暫存檔取代

        //check fdLocal, 建不出者及早以固定訊息失敗(先於任何連線操作, 規則R-FS-02); followLink使指向資料夾之連結(junction下載夾)照舊可用
        if (!fsIsFolder(fdLocal)) {
            chkFsResult(fsCreateFolder(fdLocal, { followLink: true }), 'ftpDownload: can not create the folder of fpLocal')
        }

        //link, 本次下載固定使用此連線
        let link = await acquire('ftpDownload', downloadViaTemp.traceOf(optCall))

        //statOn, 查詢遠端檔案資訊階段以timeLimit計時, 到時銷毀本次所用之連線
        let file = await downloadViaTemp.withTimeLimit({
            run: () => statOn(link, fpRemote, { op: 'ftpDownload', limit: null }),
            timeLimit,
            stage: 'stat',
            optCall,
            onTimeout: () => link.destroy('TIMEOUT'),
        })
        // console.log('file', file)

        //ftpIsFileCore
        let b = ftpIsFileCore(file)
        // console.log('b', b)

        //check
        if (!b) {
            pm.reject(`ftpDownload: fpRemote is not a file`)
            return pm
        }

        //check
        if (!iseobj(file) || haskey(file, 'err')) {
            pm.reject(`ftpDownload: fpRemote does not have information`)
            return pm
        }

        //fileSize
        let fileSize = get(file, 'size', '')

        //check, 取不到遠端大小(如SIZE指令失敗, statOn此時回size為0)即無從核對是否下載完整, 預設拒絕
        if (!iseint(fileSize, { min: 0 }) || haskey(get(file, 'rsize'), 'err')) {
            pm.reject(`ftpDownload: can not get the size of file fpRemote`)
            return pm
        }
        fileSize = Math.abs(Number(fileSize)) //'-0'為有效整數(iseint), 取絕對值使其為0
        // console.log('fileSize', fileSize)

        //check, 查詢期間已quit
        if (keeper.current() === null) {
            pm.reject(connKeeper.msgNotInit)
            return pm
        }

        //downloadViaTemp, 先寫入暫存區, 傳輸成功且大小相符才移至fpLocal, 舊fpLocal於此之前不動; 逾時(timeLimit)自傳輸開始起計
        //  數據socket關閉不代表傳完(連線中途正常關閉或被重置時jsftp皆不回報錯誤), 故完成與否以大小核對判定
        return downloadViaTemp({
            fpLocal: fpAbs,
            fileSize,
            timeLimit,
            fdTempInst: fdDownloadTemp,
            optCall,
            transfer: (fpTemp, ctl) => {
                return new Promise((resolve, reject) => {

                    //lost, 控制連線於傳輸中中斷之錯誤, 與上傳同形
                    let lost = () => Object.assign(new Error('connection closed during transfer'), { code: link.code || 'CLOSED' })

                    //socket, 數據socket
                    let socket = null

                    //setAbort, 逾時時銷毀數據socket與本次所用之控制連線(伺服器停滯時其指令佇列已不可用)
                    ctl.setAbort(() => {
                        if (socket !== null) {
                            socket.destroy()
                        }
                        link.destroy('TIMEOUT')
                    })

                    //onDead, 取得數據socket前控制連線中斷(含傳輸開始前即已中斷)即結束(jsftp不回呼進行中之指令); 取得後以數據socket與大小核對判定
                    let off = link.onDead(() => {
                        setImmediate(() => {
                            if (socket === null) {
                                reject(lost())
                                link.release() //釋放尚未交付之數據socket
                            }
                        })
                    })

                    link.client.get(fpRemote, (err, s) => {
                        off()

                        //check, 取得數據socket失敗(如425)時尚未寫入任何內容
                        if (err) {
                            reject(link.dead && !isReply(err) ? lost() : err)
                            return
                        }

                        socket = s
                        s.wftpBusy = true //下載中之數據socket, 控制連線中斷時不予釋放

                        //createWriteStream, 寫入暫存檔
                        let writer = fs.createWriteStream(fpTemp)

                        //errWriter
                        let errWriter = null

                        //數據socket之錯誤由jsftp監聽(取得socket後不再回報), 傳輸是否完整一律以大小核對判定

                        //socket data
                        let dss = 0
                        socket.on('data', (d) => {
                            // console.log('socket.on data', d)

                            //cbProcess, 逾時後不再通知; 回調之同步拋錯與rejected promise皆忽略(經callUserCb; 此處為數據socket之事件處理, 拋錯會成為未捕捉之例外、rejection會成為unhandledRejection而使行程中止)
                            if (isfun(cbProcess) && ctl.active()) {
                                let ds = size(d)
                                dss += ds
                                let r = dss / fileSize * 100
                                // console.log(`receving... ${dig((r), 1)}%`)
                                callUserCb(cbProcess, {
                                    progress: r,
                                    name: getFileName(fpLocal),
                                    fpRemote,
                                    fpLocal,
                                })
                            }

                            //write, 本機寫入跟不上時暫停接收, 寫出後再繼續(暫停期間斷線或逾時者, 由socket之關閉結束)
                            if (!writer.destroyed && !writer.write(d)) {
                                socket.pause()
                                writer.once('drain', () => {
                                    socket.resume()
                                })
                            }

                        })

                        //socket close
                        socket.on('close', () => {
                            // console.log('socket close')

                            //end, 無數據時要呼叫end告知已結束
                            if (!writer.destroyed) {
                                writer.end()
                            }

                        })

                        //writer error, 寫入失敗(如磁碟已滿)時停止接收
                        writer.on('error', (e) => {
                            errWriter = e
                            socket.destroy()
                        })

                        //writer close, 檔案已關閉後才結束, 供核對大小與移動
                        writer.on('close', () => {
                            if (errWriter !== null) {
                                reject(errWriter)
                                return
                            }
                            if (writer.bytesWritten >= fileSize) {
                                resolve()
                                return
                            }
                            //未收完整: 控制連線亦已中斷(或伺服器已告知將關閉)者為傳輸中斷線, 否則由大小核對拒絕; 兩連線之關閉先後不定, 故稍候
                            waitIdle(link, msIdleLost)
                                .then(() => {
                                    if (link.closing) {
                                        link.markDead('CLOSED') //其後之操作須重新連線
                                    }
                                    if (link.dead) {
                                        reject(lost())
                                    }
                                    else {
                                        resolve()
                                    }
                                })
                        })

                        //resume
                        socket.resume()

                    })

                })
                    .catch((e) => Promise.reject(toOpErr(e, 'ftpDownload: transfer failed', ', fpLocal is not changed')))
            },
        })
    }


    //watchClose, 控制連線關閉或出錯時呼叫fn(jsftp於連線關閉時不回呼進行中之指令, 其'error'事件無監聽者時使程序中止), 回傳解除函數
    function watchClose(conn, fn) {
        let s = conn.socket
        let onClose = () => {
            setImmediate(fn) //先讓同批抵達之回應處理完
        }
        if (s) {
            s.once('close', onClose)
        }
        conn.on('error', onClose)
        return () => {
            if (s) {
                s.removeListener('close', onClose)
            }
            conn.removeListener('error', onClose)
        }
    }


    //sendOn, 於指定連線執行send(cb)送出指令(不另計時, 由上傳流程之各階段計時), 控制連線於回覆前關閉或出錯即reject
    function sendOn(conn, send) {
        return new Promise((resolve, reject) => {
            let unwatch = () => {}
            send((err, data) => {
                unwatch()
                if (err) {
                    reject(err)
                }
                else {
                    resolve(data)
                }
            })
            unwatch = watchClose(conn, () => {
                reject(Object.assign(new Error('connection closed'), { code: 'CLOSED' }))
            })
        })
    }


    //cmdOn, 於指定連線送出單一指令
    function cmdOn(conn, name, ...args) {
        return sendOn(conn, (cb) => {
            conn.raw(name, ...args, cb)
        })
    }


    //codesStor, 傳輸開始後仍有其他指令待回應時, 只有這些回應碼視為STOR之最終回應(其餘屬該指令)
    let codesStor = [226, 425, 426, 451, 452, 551, 552]


    //putStream, 以串流讀本機檔並STOR至fpTemp, 收到伺服器之最終回應(226、250或4xx、5xx)才結束;
    //  jsftp於數據socket關閉即呼叫回呼, 早於最終回應, 故另監聽控制連線之回應; jsftp.put以串流傳入時其'readable'監聽使串流停住, 故用getPutSocket;
    //  未取得最終回應即失敗(逾時中止、連線錯誤)者, 控制連線可能仍等該指令之回覆, 以onDirty通知呼叫端銷毀連線
    function putStream({ conn, fpLocal, fpTemp, active, onSent, setStop, onDirty }) {
        return new Promise((resolve, reject) => {
            if (!active()) {
                reject(new Error('upload is stopped'))
                return
            }

            let reader = fs.createReadStream(fpLocal)
            let sent = 0
            let meter = new Transform({
                transform(chunk, encoding, cb) {
                    sent += chunk.length
                    onSent(sent)
                    cb(null, chunk)
                },
            })

            let socket = null //數據socket, 收到150後由jsftp以meter.pipe交出
            let errData = null //數據連線錯誤, 待最終回應後一併處理
            let replied = false
            let done = false
            let unwatch = () => {}

            let finish = (err) => {
                if (done) {
                    return
                }
                done = true
                conn.removeListener('data', onReply)
                unwatch()
                reader.destroy()
                if (err) {
                    meter.destroy()
                    if (socket !== null) {
                        socket.destroy()
                    }
                    if (!replied) {
                        onDirty()
                    }
                    reject(err)
                }
                else {
                    resolve()
                }
            }

            //onReply, 控制連線之回應; 同一連線併發其他指令時(如傳輸中呼叫stat), 其回應不得當作本次傳輸之結果:
            //  jsftp於發出此事件時佇列首即待回應之指令(STOR收到150即移出佇列)
            let onReply = (res) => {
                if (res.isMark) {
                    return
                }
                let code = res.code
                let pending = String(get(conn, ['commandQueue', 0, 'action'], '')).split(' ')[0].toLowerCase()
                if (socket === null) {
                    if (code >= 400 && (pending === 'pasv' || pending === 'stor')) {
                        replied = true
                        let err = new Error(res.text)
                        err.code = code
                        finish(err)
                    }
                    return
                }
                if (pending !== '' && codesStor.indexOf(code) < 0) {
                    return
                }
                if (code >= 400) {
                    replied = true
                    let err = new Error(res.text)
                    err.code = code
                    finish(err)
                }
                else if (code === 226 || code === 250) {
                    replied = true
                    finish(errData)
                }
            }

            conn.on('data', onReply)
            unwatch = watchClose(conn, () => {
                finish(Object.assign(new Error('connection closed during transfer'), { code: 'CLOSED' })) //如quit、伺服器關閉控制連線或其錯誤
            })
            setStop(() => {
                finish(new Error('upload is stopped'))
            })

            reader.on('error', (err) => {
                finish(err)
            })
            meter.on('error', (err) => {
                finish(err)
            })

            //pipe, jsftp於收到150後呼叫meter.pipe(數據socket), 藉此取得該socket
            let pipe = meter.pipe
            meter.pipe = function(dest, opts) {
                if (done || !active()) {
                    dest.destroy()
                    return dest
                }
                socket = dest
                dest.on('error', (err) => {
                    errData = errData || err
                })
                return pipe.call(this, dest, opts)
            }

            reader.pipe(meter)

            conn.getPutSocket(meter, fpTemp, (err) => {
                if (!err || done) {
                    return
                }
                let e = err instanceof Error ? err : new Error('data connection error')
                if (socket !== null) {
                    errData = errData || e //傳輸中之數據連線錯誤, 待最終回應
                    return
                }
                finish(e) //未開始傳輸即失敗; 伺服器回應之錯誤已由onReply處理
            })

        })
    }


    //genUploadAdapter, 上傳流程(uploadViaTemp)之FTP操作, 固定使用本次上傳開始時之連線; 逾時時銷毀該連線(含數據socket)並重新連線
    function genUploadAdapter(linkStart, fpLocal, fpAbs, fpRemote, fileSize, cbProcess, emit) {
        let link = linkStart
        let dead = false
        let stopPut = null
        let cancel = null //取消本次重新連線嘗試

        let abortConn = () => {
            dead = true
            link.destroy()
        }

        //dropConn, 銷毀指定連線(指令佇列已不可用); 為目前所用者另記為待重新連線. 逾時後才到之舊連線錯誤不影響重新連線之新連線
        let dropConn = (l) => {
            if (l === link) {
                abortConn()
            }
            else {
                l.destroy()
            }
        }

        //lost, 非伺服器回應之錯誤(連線關閉或出錯)時銷毀送出該指令之連線, 其後之清理重新連線
        let lost = (l) => (err) => {
            if (!isReply(err)) {
                dropConn(l)
            }
            return Promise.reject(err)
        }

        let cmd = (name, ...args) => {
            let l = link
            return cmdOn(l.client, name, ...args).catch(lost(l))
        }

        //askerNow, 查詢遠端路徑所用之指令(同askerOn, 由上傳流程之各階段計時), 固定使用呼叫當下之連線
        let askerNow = () => {
            let l = link
            return {
                link: l,
                ask: (name, ...args) => cmdOn(l.client, name, ...args).catch(lost(l)),
                list: (fd) => sendOn(l.client, (cb) => {
                    listRaw(l.client, fd, cb)
                }).catch(lost(l)),
                drop: () => dropConn(l),
            }
        }

        //isFile, 以MLST之type判斷(避免把資料夾當檔案搬走); MLST不支援者以SIZE判斷
        let isFile = async (fp) => {
            try {
                let r = await askMlst(askerNow(), fp)
                if (!r.no) {
                    return parseMlst(get(r, 'res.text', '')).type === 'file'
                }
            }
            catch (err) {
                return false
            }
            try {
                await cmd('size', fp)
                return true
            }
            catch (err) {
                return false
            }
        }

        //look, 查遠端路徑之種類: 'file'、'other'(非檔案)、'absent'(確認不存在, 判準見isGone)或'unknown'; 連線層級之錯誤照拋
        let look = async (fp) => {
            let r = await askMlst(askerNow(), fp)
            if (r.res) {
                return parseMlst(get(r, 'res.text', '')).type === 'file' ? 'file' : 'other'
            }
            let errMlst = r.no ? { code: codesNoCmd[0] } : r.err
            try {
                await cmd('size', fp)
                return 'file'
            }
            catch (err) {
                if (!isReply(err)) {
                    throw err
                }
                return isGone(errMlst, err, fp) ? 'absent' : 'unknown'
            }
        }

        //rejectAs, 建資料夾與傳輸階段之錯誤轉為固定訊息與code
        let rejectAs = (msg) => (err) => {
            return Promise.reject(toOpErr(err, msg, ', fpRemote is not changed'))
        }

        return {
            prepare: async (active) => {
                //若有多層資料夾才逐層mkdir
                let sstf = sepTreeFolders(fpRemote)
                let asker = askerNow() //逾時後該連線已銷毀, 其後之指令不會送出
                await pmSeries(sstf, (fd) => makeFolder(asker, fd))
                    .catch(rejectAs('ftpUpload: can not create the folder of fpRemote'))
                if (!active()) {
                    return
                }
                //TYPE I, 使登入流程於傳輸前完成(其回應不混入傳輸之回應監聽)並設為二進位模式; 被拒或失敗即不送STOR, 此時尚無暫存檔
                await cmd('type', 'I')
                    .catch(rejectAs('ftpUpload: transfer failed'))
            },
            put: async (fpTemp, active) => {
                let l = link
                await putStream({
                    conn: l.client,
                    fpLocal: fpAbs,
                    fpTemp,
                    active,
                    onSent: (sent) => {
                        //cbProcess, 逾時後串流已於中止時銷毀而不再通知; 回調之同步拋錯與rejected promise皆忽略(經callUserCb)
                        if (isfun(cbProcess) && fileSize > 0) {
                            let r = sent / fileSize * 100
                            // console.log(`sending... ${dig((r), 1)}%`)
                            callUserCb(cbProcess, {
                                progress: r,
                                name: getFileName(fpLocal),
                                fpRemote,
                                fpLocal,
                            })
                        }
                    },
                    setStop: (fn) => {
                        stopPut = fn
                    },
                    onDirty: () => {
                        dropConn(l)
                    },
                })
                    .catch(rejectAs('ftpUpload: transfer failed'))
            },
            size: async (fp) => {
                let r = await cmd('size', fp)
                let m = /^213 (\d+)\s*$/.exec(get(r, 'text', ''))
                if (m === null) {
                    throw new Error('invalid result from SIZE')
                }
                return Number(m[1])
            },
            isFile,
            look,
            rename: (fpFrom, fpTo) => {
                let l = link
                return sendOn(l.client, (cb) => {
                    l.client.rename(fpFrom, fpTo, cb) //RNFR後RNTO
                })
                    .catch(lost(l))
            },
            remove: (fp) => {
                return cmd('dele', fp)
            },
            isAbsent: (fp) => {
                return look(fp).then((k) => k === 'absent', () => false)
            },
            abort: () => {
                abortConn()
                if (stopPut !== null) {
                    stopPut()
                }
                //取消本次重新連線嘗試: 重放cwd中被取消者視為重放失敗而清空連線(須重新conn), 尚未連上者保留舊連線供下一個操作再試
                if (cancel !== null) {
                    cancel()
                    cancel = null
                }
            },
            reconnect: async () => {
                if (!dead) {
                    return
                }
                //使用者已quit者不重新連線; 已另行conn或他方已換上新連線者改用之
                let r = null
                try {
                    r = await keeper.reconnect(link, {
                        setCancel: (fn) => {
                            cancel = fn
                        },
                    })
                }
                catch (e) {
                    cancel = null
                    if (get(e, 'kind') !== 'quit') {
                        emit('reconnect', { ok: false })
                    }
                    throw connKeeper.msgOfReconnect('ftpUpload', e)
                }
                cancel = null
                if (r.reconnected) {
                    emit('reconnect', { ok: true })
                }
                link = r.link
                dead = false
            },
        }
    }


    //sizeOfUpload, 取上傳來源之大小, 不是檔案或讀不到者以固定訊息拋錯
    function sizeOfUpload(fp) {
        let msg = ''
        if (!fsIsFile(fp, { followLink: true })) { //指向檔案之連結照跟隨取其內容(與同步之上傳一致, 規則R-LK-01)
            msg = `ftpUpload: fpLocal is not a file`
            throw msg
        }
        let v = null
        try {
            v = fs.statSync(fp).size
        }
        catch (err) { //種類檢查後來源可能已消失, 原生錯誤之訊息帶本機路徑, 不外傳
            throw toOpErr(err, 'ftpUpload: can not read fpLocal', ', fpRemote is not changed')
        }
        if (!iseint(v, { min: 0 })) {
            msg = `ftpUpload: can not get the size of file fpLocal`
            throw msg
        }
        return Number(v)
    }


    async function ftpUpload(fpLocal, fpRemote, cbProcess, optCall = {}) {

        //check
        if (keeper.current() === null) {
            return Promise.reject(connKeeper.msgNotInit)
        }

        //fpRemote
        if (!isestr(fpRemote)) {
            return Promise.reject(`ftpUpload: invalid fpRemote: must be a non-empty string`)
        }

        //check, 先於任何連線操作; 遠端暫存名由fpRemote組成, 上傳前逐層建立其資料夾
        chkRemoteArg.ftpPathDirs(fpRemote, 'ftpUpload', 'fpRemote')

        //fpLocal, 須為不含NUL之非空字串(wsemi chkPath, 同download之fpLocal)
        let msgLocal = chkPath(fpLocal, 'fpLocal')
        if (msgLocal !== '') {
            return Promise.reject(`ftpUpload: ${msgLocal}`)
        }

        //fpRemote非檔案路徑者不取得連線; 本機檔存在與否於輪到時才查(uploadNow), 前面呼叫之操作可能才要產生它
        let msgTarget = uploadViaTemp.chkTarget(fpRemote)
        if (msgTarget !== '') {
            return Promise.reject(msgTarget)
        }

        //本機絕對路徑與單次設定於呼叫時固定(同download)
        let fpAbs = path.resolve(fpLocal)
        let optNow = downloadViaTemp.optOfCall(optCall)
        return inTurn(() => uploadNow(fpLocal, fpRemote, cbProcess, optNow, fpAbs))
    }


    //uploadNow, 上傳(已輪到之操作內使用), 參數由呼叫端檢查; 本機檔於輪到時才取大小與內容; fpAbs為fpLocal(使用者傳入值, 供進度回調)之絕對路徑
    async function uploadNow(fpLocal, fpRemote, cbProcess, optCall, fpAbs = path.resolve(fpLocal)) {

        //check
        if (keeper.current() === null) {
            return Promise.reject(connKeeper.msgNotInit)
        }

        //fileSize
        let fileSize = sizeOfUpload(fpAbs)
        // console.log('fileSize', fileSize)

        //link, 控制連線已中斷者於此重新連線並重放cwd
        let link = await acquire('ftpUpload', downloadViaTemp.traceOf(optCall))

        //uploadViaTemp, 先寫入遠端暫存名, 傳輸成功且大小相符才改名為fpRemote, 失敗時刪除暫存、舊fpRemote不動; 各階段以timeLimit計時; 不改變工作目錄
        return uploadViaTemp({
            fpLocal: fpAbs,
            fpRemote,
            fileSize,
            timeLimit,
            optCall,
            toOpErr,
            genAdapter: (emit) => genUploadAdapter(link, fpLocal, fpAbs, fpRemote, fileSize, cbProcess, emit),
        })
    }


    return {
        conn: ftpConn,
        quit: ftpQuit,
        ls: ftpLs,
        isFile: ftpIsFile,
        isFolder: ftpIsFolder,
        download: ftpDownload,
        upload: ftpUpload,
        syncToLocal: async (fdRemote, fdLocal, cbProcess, opt = {}) => {
            fdRemote = chkRemoteArg.ftpPathReq(fdRemote, 'ftpSyncToLocal', 'fdRemote') //必填, 先於建立本機資料夾
            let o = downloadViaTemp.syncOptOf(opt, 'ftpSyncToLocal') //opt經wsemi getOptReader只取本套件使用之鍵(規則R-OPT-01), 不展開opt; fdDownloadTemp為寫入目標, 給了而無效即拒, 先於建立本機資料夾(規則R-OPT-03)
            let fd = downloadViaTemp.absOf(fdLocal)
            let fdDownloadTemp = downloadViaTemp.absOf(o.fdDownloadTemp)
            //checkRpathRemote, 伺服器回報之名稱所組出之遠端路徑於列舉時即以下載入口之同一檢查函數判定, 先於下載任何檔
            let checkRpathRemote = (rpath) => chkRemoteArg.ftpPath(rpath, 'ftpSyncToLocal', 'name from the server')
            //整個同步為一次操作, 其內之列舉與下載不再排隊(否則互等)
            return inTurn(() => ftpSyncToLocal(fdRemote, fd, cbProcess, { ...o, fdDownloadTemp, ftpLs: syncLs('ftpSyncToLocal'), ftpDownload: downloadNow, checkRpathRemote }))
        },
        syncToRemote: async (fdLocal, fdRemote, cbProcess, opt = {}) => {
            fdRemote = chkRemoteArg.ftpPathDirsReq(fdRemote, 'ftpSyncToRemote', 'fdRemote') //必填(漏給時不得使本機檔全部上傳至遠端目前資料夾)
            //checkRpathLocal, 由本機檔名組出之遠端路徑於列舉遠端前一併檢查
            let checkRpathLocal = (rpath) => chkRemoteArg.ftpRpathLocal(rpath, 'ftpSyncToRemote')
            let o = downloadViaTemp.syncOptOf(opt) //同syncToLocal(規則R-OPT-01)
            let fd = downloadViaTemp.absOf(fdLocal)
            return inTurn(() => ftpSyncToRemote(fd, fdRemote, cbProcess, { ...o, ftpLs: syncLs('ftpSyncToRemote', fdRemote), ftpUpload: uploadNow, checkRpathLocal }))
        },
        stat: ftpStateTar,
        mkdir: ftpMkdir,
        cwd: ftpCwd,
        pwd: ftpPwd,
    }
}


export default CoreFTP
