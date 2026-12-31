import path from 'path'
import fs from 'fs'
import get from 'lodash-es/get.js'
import size from 'lodash-es/size.js'
import last from 'lodash-es/last.js'
import map from 'lodash-es/map.js'
import genPm from 'wsemi/src/genPm.mjs'
import isestr from 'wsemi/src/isestr.mjs'
import chkPath from 'wsemi/src/chkPath.mjs'
import iseobj from 'wsemi/src/iseobj.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import iseint from 'wsemi/src/iseint.mjs'
import getFileName from 'wsemi/src/getFileName.mjs'
import fsIsFolder from 'wsemi/src/fsIsFolder.mjs'
import fsIsFile from 'wsemi/src/fsIsFile.mjs'
import fsCreateFolder from 'wsemi/src/fsCreateFolder.mjs'
import chkFsResult from 'wsemi/src/chkFsResult.mjs'
import SFTPClient from 'ssh2-sftp-client'
import { ms2time } from './timeField.mjs'
import sepTreeFolders from './sepTreeFolders.mjs'
import ftpSyncToLocal from './ftpSyncToLocal.mjs'
import ftpSyncToRemote from './ftpSyncToRemote.mjs'
import downloadViaTemp from './downloadViaTemp.mjs'
import uploadViaTemp from './uploadViaTemp.mjs'
import connKeeper from './connKeeper.mjs'
import chkRemoteArg from './chkRemoteArg.mjs'
import readConnOpt from './readConnOpt.mjs'
import hostKey from './hostKey.mjs'
import callUserCb from './callUserCb.mjs'
import genOpErr from './genOpErr.mjs'


//kpType, 屬性mode之檔案種類位元對應ls之type(同longname之首字元)
let kpType = new Map([[0o040000, 'd'], [0o100000, '-'], [0o120000, 'l'], [0o060000, 'b'], [0o020000, 'c'], [0o140000, 's'], [0o010000, 'p']])


//msgNotFolder, cwd之目標不存在或非資料夾時之固定訊息(V19: 目標須為既有資料夾)
let msgNotFolder = `ftpCwd: invalid fpRemote: must be an existing folder`


function CoreSFTP(opt = {}) {

    //hostname, port, username, password, timeLimit, fdDownloadTemp, 建構設定經wsemi getOptReader讀取(單一擁有者readConnOpt, 規則R-OPT-02、R-OPT-03):
    //  hostname、username、password、fdDownloadTemp為嚴格鍵(無效即拋錯, opt非一般物件拋'invalid opt: must be a readable object'), 訊息為固定詞彙, 不回顯傳入值; port、timeLimit無效時改用預設
    let { hostname, port, username, password, timeLimit, fdDownloadTemp } = readConnOpt(opt, 22)


    //hostDigests, 使用者指定之主機金鑰指紋(opt.hostFingerprint)之雜湊陣列, 未給為null(不驗證); 嚴格鍵, 無效即拋錯
    let hostDigests = readConnOpt.readHostFingerprint(opt, 'SFTP')


    //toOpErr, 伺服器回應與傳輸錯誤轉為固定訊息與code之Error, 原錯誤(遮罩憑證)置於errOrigin(規則R-MSG-02)
    let toOpErr = genOpErr({ username, password })


    //cwdNow, 使用者以cwd設定之工作資料夾(伺服器端絕對路徑); SFTP協定無工作資料夾, 由本套件保存並解析相對路徑, 未設定為null(相對路徑交伺服器以登入資料夾解析)
    let cwdNow = null


    //rp, 以工作資料夾解析遠端路徑, 絕對路徑與未曾cwd者原樣; 只串接而不作字面正規化('..'交伺服器解析, 免與符號連結之實際解析不同)
    function rp(p) {
        if (cwdNow === null || !isestr(p) || p.startsWith('/')) {
            return p
        }
        let s = p.replace(/^(\.(\/|$))+/, '') //去除開頭之'./'
        if (s === '') {
            return cwdNow
        }
        return `${cwdNow.replace(/\/+$/, '')}/${s}`
    }


    //sftpConnect, 以本實例之設定連線(conn與重新連線共用); hostVerifier由ssh2於金鑰交換時以主機公鑰呼叫, 回傳false即中止連線(早於送出帳號密碼)
    function sftpConnect(client, hostVerifier) {
        return client.connect({
            host: hostname, //hostname or ip
            port, // defaults to 22
            username,
            password,
            hostVerifier,
            // forceIPv4: false, // boolean (optional) Only connect via IPv4 address
            // forceIPv6: false, // boolean (optional) Only connect via IPv6 address
            // agent: process.env.SSH_AGENT, // string - Path to ssh-agent's UNIX socket
            // privateKey: fs.readFileSync('/path/to/key'), // Buffer or string that contains
            // passphrase: 'a pass phrase', // string - For an encrypted private key
            // readyTimeout: 20000, // integer How long (in ms) to wait for the SSH handshake
            // strictVendor: true, // boolean - Performs a strict server vendor check
            // debug: myDebug,// function - Set this to a function that receives a single, string argument to get detailed (local) debug information.
            // debug: (msg) => {
            //     console.log('debug', msg)
            // },
            // retries: 2, // integer. Number of times to retry connecting //ssh2-sftp-client 12.0.0以上版本已刪除retry功能
            // retry_factor: 2, // integer. Time factor used to calculate time between retries //ssh2-sftp-client 12.0.0以上版本已刪除retry功能
            // retry_minTimeout: 2000, // integer. Minimum timeout between attempts //ssh2-sftp-client 12.0.0以上版本已刪除retry功能
        })
    }


    //sftpDestroy, 硬關閉連線(不等待伺服器回應), 之後不再送出任何資料; 進行中之指令由ssh2以錯誤結束
    function sftpDestroy(client) {
        try {
            client.endCalled = true //本套件主動關閉, 比照end()使ssh2-sftp-client不輸出全域監聽訊息
            client.sftp = undefined //其後經此物件之指令立即以未連線結束(不再送往已關閉之連線)
            client.client.destroy()
            let sock = get(client, ['client', '_sock'])
            if (sock) {
                sock.destroy() //quit(end)後socket已不可寫, ssh2之destroy不作用, 對端不回FIN時socket殘留使行程無法退出
            }
        }
        catch (err) {}
    }


    //openLink, 建立一條新連線(conn與重新連線共用), trace為發起者之觀察回調或null
    function openLink(trace) {

        //client, 全域監聽改為不輸出(ssh2-sftp-client預設把伺服器斷線與錯誤原文寫至console), 連線狀態由本套件監看
        let client = new SFTPClient('sftp', { error: () => {}, end: () => {}, close: () => {} })

        let link = connKeeper.genLink(client, sftpDestroy)
        client.client.on('error', (err) => link.markDead(connKeeper.codeOfConn(err)))
        client.client.on('end', () => link.markDead('CLOSED'))
        client.client.on('close', () => link.markDead('CLOSED'))

        //hostVerifier, 核對主機金鑰(規則R-CN-07): 有設定而不符者先登記死因再拒絕(其後ssh2之錯誤不覆寫死因), 未設定者照舊連線
        let digest = null
        let hostVerifier = (key) => {
            digest = hostKey.digestOf(key)
            if (hostDigests !== null && !hostKey.isMatch(hostDigests, digest)) {
                link.markDead(connKeeper.codeHostKey)
                return false
            }
            return true
        }

        //handshake, 首次金鑰交換完成(伺服器已以簽章證明持有該金鑰)而尚未送出帳號密碼時觸發; 其後之重新協商不再送事件
        client.client.once('handshake', () => {
            if (trace) {
                trace('hostKey', { fingerprint: hostKey.format(digest), verified: hostDigests !== null })
            }
        })

        link.setReady(sftpConnect(client, hostVerifier)
            .then(() => {

                //就緒與通道結束於同一批封包到達者, 'end'於此之前已發出(連線亦關閉者client.sftp已被清除): 視為本次連線失敗
                if (get(client, 'sftp.readable') !== true) {
                    return Promise.reject('CLOSED') //該連線由建立方銷毀
                }

                //僅sftp子系統通道關閉或只送出結束通知者亦視為連線中斷(其後不會再有回應; 關閉者亦先發出end), 並關閉該連線, 免於重新連線後殘留而使行程無法退出
                client.sftp.once('end', () => link.destroy('CLOSED'))
            }, (err) => {
                return Promise.reject(connKeeper.codeOfConn(err))
            }))

        return link
    }


    //replay, 重新連線後沿用以cwd設定之工作資料夾: SFTP無伺服器端工作資料夾, 須確認其仍為資料夾, 否則其後之相對路徑指向他處(比照FTP重放cwd, 失敗即清空連線而須再conn, 規則R-CN-02)
    async function replay(link, limit) {
        let fd = cwdNow
        if (fd === null) {
            return
        }
        let st = await connKeeper.reqLink(link, (client) => client.stat(fd), { op: 'ftpCwd', timeLimit: limit, msgTimeout: `ftpCwd timeout[${limit}]`, stage: 'reconnect', mapErr })
        if (get(st, 'isDirectory') !== true) {
            return Promise.reject({ code: 'ENOTDIR' })
        }
    }


    //keeper, 連線被伺服器關閉(閒置逾時等)或由本套件銷毀(逾時、上傳中止)者, 下一個操作重新連線並沿用工作資料夾(與FTP同一機制)
    let keeper = connKeeper({
        open: openLink,
        replay,
        timeLimit,
    })


    //mapErr, 連線已中斷者一律回固定訊息, 其餘(伺服器之回應)轉為固定訊息與code
    function mapErr(err, link, op) {
        if (link.dead || !link.client.sftp) {
            link.markDead('CLOSED')
            return connKeeper.msgClosed(op, link.code)
        }
        return toOpErr(err, `${op}: the server request failed`)
    }


    //rejectTransfer, 傳輸與建資料夾階段之錯誤轉為固定訊息與code; 延後一輪使連線之關閉事件先行處理, 連線已中斷而原錯誤無code者用死因代碼
    function rejectTransfer(link, msg, tail) {
        return (err) => {
            return new Promise((resolve, reject) => {
                setImmediate(() => {
                    reject(toOpErr(err, msg, tail, link.dead ? link.code : 'UNKNOWN'))
                })
            })
        }
    }


    //req, 於連線link執行請求run(client), 以timeLimit計時(到時銷毀該連線)
    function req(link, run, op, stage, trace) {
        return connKeeper.reqLink(link, run, { op, timeLimit, msgTimeout: `${op} timeout[${timeLimit}]`, stage, trace, mapErr })
    }


    async function ftpConn(optCall = {}) {
        cwdNow = null
        return keeper.connect(downloadViaTemp.traceOf(optCall))
    }


    //hasFolder, 遠端路徑是否為既有資料夾(跟隨連結); 不存在為false, 已存在而非資料夾者拋錯(代碼同ssh2-sftp-client之mkdir)
    async function hasFolder(client, fd) {
        let st = null
        try {
            st = await client.stat(fd)
        }
        catch (err) {
            if (get(err, 'code') === 'ENOENT') {
                return false
            }
            throw err
        }
        if (st.isDirectory !== true) {
            throw Object.assign(new Error('not a folder'), { code: 'ERR_BAD_PATH' })
        }
        return true
    }


    //sftpMkdirp, 逐層建立資料夾fd(已存在者略過): 相對路徑以伺服器之登入資料夾轉為絕對路徑(空段與'.'段略去)
    //  (ssh2-sftp-client把'.'起首者一律當'./'改寫, 且根目錄為'/'時得'//a/b', 於Windows解析成網路路徑而無限遞迴);
    //  含'..'者不作字面正規化(伺服器可能經符號連結解析); 不用該函式庫之遞迴建立: 其不處理'..', 且把指向資料夾之連結當成檔案而拒絕;
    //  由最深一層往上找既有者(上層可能不許查詢), 再往下逐層建立; 建立失敗後再查一次, 已是資料夾(如他方同時建立)即視為成功
    async function sftpMkdirp(client, fd, active = () => true) {
        if (!fd.startsWith('/')) {
            fd = `${await client.realPath('.')}/${fd}`
        }
        let ps = sepTreeFolders(`${fd}/x`)
        let i = ps.length
        while (i > 0 && active() && !await hasFolder(client, ps[i - 1])) {
            i--
        }
        for (let p of ps.slice(i)) {
            if (!active()) {
                return
            }
            try {
                await client.mkdir(p, false)
            }
            catch (err) {
                if (!await hasFolder(client, p)) {
                    throw err
                }
            }
        }
    }


    //sftpList, 列舉遠端資料夾, 回傳形狀與錯誤同ssh2-sftp-client之list(其不帶屬性之mode, 故自行列舉);
    //  種類以屬性之mode判定(longname為顯示用文字, 協定不規範其格式), 未帶種類位元者才看longname首字元
    function sftpList(client, fd) {
        return new Promise((resolve, reject) => {
            let sftp = client.sftp
            if (!sftp) {
                reject(Object.assign(new Error('connection closed'), { code: 'CLOSED' }))
                return
            }
            sftp.readdir(fd, (err, items) => {
                if (err) {
                    reject(client.fmtError(`${err.message} ${fd}`, 'list', err.code))
                    return
                }
                resolve(map(items, ({ filename, longname, attrs }) => {
                    let right = (i) => longname.slice(i, i + 3).replace(/-/g, '')
                    return {
                        type: kpType.get(attrs.mode & 0o170000) || longname.slice(0, 1),
                        name: filename,
                        size: attrs.size,
                        modifyTime: attrs.mtime * 1000,
                        accessTime: attrs.atime * 1000,
                        rights: { user: right(1), group: right(4), other: right(7) },
                        owner: attrs.uid,
                        group: attrs.gid,
                        longname,
                    }
                }))
            })
        })
    }


    async function ftpLs(fdRemote = '.', optCall = {}) {

        //check
        fdRemote = chkRemoteArg.sftpOpt(fdRemote, 'ftpLs', 'fdRemote')

        //acquire
        let trace = downloadViaTemp.traceOf(optCall)
        let link = await keeper.acquire('ftpLs', trace)

        //list
        let res = await req(link, (client) => sftpList(client, rp(fdRemote)), 'ftpLs', 'ls', trace)

        //add
        res = map(res, (v) => {
            // console.log('v', v)
            v.atime = ms2time(v.accessTime) //本機時間之存取時間字串, 伺服器未回報時間者為''
            v.mtime = ms2time(v.modifyTime) //本機時間之修改時間字串, 伺服器未回報時間者為''
            v.isFolder = ftpIsFolderCore(v)
            return v
        })

        return res
    }


    async function ftpQuit(optCall = {}) {

        //check
        let link = keeper.current()
        if (link === null) {
            return Promise.reject(connKeeper.msgNotInit)
        }

        //clear, 其後之操作視為未連線; 進行中之重新連線一併取消
        keeper.clearIf(link)
        keeper.cancelPending(link)

        //check, 已中斷之連線僅清理
        if (link.dead) {
            link.destroy()
            return 'ok'
        }

        //pm
        let pm = genPm()
        let trace = downloadViaTemp.traceOf(optCall)

        //timeLimit, 伺服器不關閉連線時到時硬關閉
        let t = setTimeout(() => {
            if (trace) {
                trace('timeout', { timeLimit, stage: 'quit' })
            }
            pm.reject(`ftpQuit timeout[${timeLimit}]`)
            link.destroy('TIMEOUT')
        }, Math.min(timeLimit, downloadViaTemp.msTimerMax))

        //end, 待連線關閉
        new Promise((resolve) => {
            resolve(link.client.end())
        })
            .then(() => {
                clearTimeout(t)
                link.destroy()
                pm.resolve('ok')
            }, (err) => {
                clearTimeout(t)
                link.destroy()
                pm.reject(connKeeper.msgClosed('ftpQuit', connKeeper.codeOfConn(err)))
            })

        return pm
    }


    async function ftpMkdir(fpRemote, optCall = {}) {
        //輸入為檔案路徑, 會解析出父資料夾並進行逐層創建

        //check, 必填: 須為非空之原始字串(未給與非字串一律拒, 不再回ok而不做事; 規則R-ARG-07), 整個輸入(含不送出之檔名段)皆檢查
        chkRemoteArg.sftpReq(fpRemote, 'ftpMkdir', 'fpRemote')

        //sepTreeFolders
        let sstf = sepTreeFolders(fpRemote)
        // console.log('sstf', sstf)

        //沒有要建立之資料夾者(如'./x')同樣取得連線(未連線即拒絕, 同FTP), 只是不送出任何請求
        let trace = downloadViaTemp.traceOf(optCall)
        let link = await keeper.acquire('ftpMkdir', trace)

        //若有多層資料夾才mkdir
        if (size(sstf) >= 1) {

            //last
            let sl = last(sstf)
            // console.log('sl', sl)

            await req(link, (client) => sftpMkdirp(client, rp(sl)), 'ftpMkdir', 'mkdir', trace)

        }

        return 'ok'
    }


    // async function ftpMlst(fpRemote) {
    //     return ftpRaw('mlst', fpRemote)
    // }


    // async function ftpSize(fpRemote) {
    //     return ftpRaw('size', fpRemote)
    // }


    async function ftpCwd(fpRemote, optCall = {}) {

        //check
        if (keeper.current() === null) {
            return Promise.reject(connKeeper.msgNotInit)
        }
        chkRemoteArg.sftpReq(fpRemote, 'ftpCwd', 'fpRemote') //必填(非空字串), 訊息與其他入口同一格式

        let trace = downloadViaTemp.traceOf(optCall)
        let link = await keeper.acquire('ftpCwd', trace)

        //fd, 目標存在且為資料夾才回其絕對路徑, 否則null
        let fd = await req(link, async (client) => {
            let p = await client.realPath(rp(fpRemote))
            if (!isestr(p)) {
                return null
            }
            let st = await client.stat(p)
                .catch((err) => {
                    if (get(err, 'code') === 'ENOENT') {
                        return null
                    }
                    throw err
                })
            return get(st, 'isDirectory') === true ? p : null
        }, 'ftpCwd', 'cwd', trace)

        if (fd === null) {
            return Promise.reject(msgNotFolder)
        }
        //check, 回覆前已另行conn或quit: 本次切換不屬於目前連線, 不記錄亦不回成功
        if (keeper.current() !== link) {
            return Promise.reject(connKeeper.msgClosed('ftpCwd', 'REPLACED'))
        }
        cwdNow = fd

        return fd
    }


    async function ftpPwd(optCall = {}) {
        let trace = downloadViaTemp.traceOf(optCall)
        let link = await keeper.acquire('ftpPwd', trace)
        if (cwdNow !== null) {
            return cwdNow
        }
        return req(link, (client) => client.realPath('.'), 'ftpPwd', 'pwd', trace)
    }


    //statOn, 於連線link查詢遠端檔案資訊: 伺服器回應之錯誤回{ err }, 連線中斷與逾時reject; limit為null時不計時(由呼叫端計時)
    async function statOn(link, fp, name, { op, limit, trace = null }) {

        //stat
        let file = null
        await connKeeper.reqLink(link, (client) => client.stat(fp), { op, timeLimit: limit, msgTimeout: `${op} timeout[${limit}]`, stage: 'stat', trace, mapErr })
            .then((res) => {
                // console.log('Ftp.stat then', res)
                // mode: 33279, // integer representing type and permissions
                // uid: 1000, // user ID
                // gid: 985, // group ID
                // size: 5, // file size
                // accessTime: 1566868566000, // Last access time. milliseconds
                // modifyTime: 1566868566000, // last modify time. milliseconds
                // isDirectory: false, // true if object is a directory
                // isFile: true, // true if object is a file
                // isBlockDevice: false, // true if object is a block device
                // isCharacterDevice: false, // true if object is a character device
                // isSymbolicLink: false, // true if object is a symbolic link
                // isFIFO: false, // true if object is a FIFO
                // isSocket: false // true if object is a socket
                let atime = ms2time(res.accessTime) //本機時間之存取時間字串, 伺服器未回報時間者為''
                let mtime = ms2time(res.modifyTime) //本機時間之修改時間字串, 伺服器未回報時間者為''
                file = {
                    ...res,
                    atime,
                    mtime,
                    name,
                }
            })
            .catch((err) => {
                // console.log('Ftp.stat catch', err)
                if (typeof err === 'string') { //本套件之固定訊息(連線中斷、逾時)
                    return Promise.reject(err)
                }
                file = {
                    err: get(err, 'errOrigin', err).toString(), //stat之結果照舊帶伺服器原文(文件載明之欄位), 憑證已遮罩
                }
            })
        // console.log('file', file)

        return file
    }


    async function ftpStateTar(fpRemote, optCall = {}) {
        chkRemoteArg.sftpReq(fpRemote, 'ftpStat', 'fpRemote')
        let trace = downloadViaTemp.traceOf(optCall)
        let link = await keeper.acquire('ftpStat', trace)
        return statOn(link, rp(fpRemote), fpRemote, { op: 'ftpStat', limit: timeLimit, trace })
    }


    function ftpIsFolderCore(fd) {

        //check
        if (!iseobj(fd)) {
            return false
        }

        //b
        let b

        //isDirectory
        b = get(fd, 'isDirectory', null) === true
        if (b) {
            return b
        }

        //type
        let type = get(fd, 'type', '')
        b = type === 'd'
        if (b) {
            return b
        }

        return false
    }


    async function ftpIsFolder(fpRemote, optCall = {}) {

        //ftpStateTar
        let fd = await ftpStateTar(fpRemote, optCall)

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

        //isFile
        b = get(file, 'isFile', null) === true
        if (b) {
            return b
        }

        //type
        let type = get(file, 'type', '')
        b = type === '-'
        if (b) {
            return b
        }

        return b
    }


    async function ftpIsFile(fpRemote, optCall = {}) {

        //ftpStateTar
        let file = await ftpStateTar(fpRemote, optCall)

        //ftpIsFileCore
        let b = ftpIsFileCore(file)

        return b
    }


    //sftpPutFile, 以ssh2之open、write、close並行寫入遠端檔(取代fastPut: fastPut於本機檔傳輸中被截短時無限迴圈, 連線關閉時不回呼):
    //  本機以串流讀至檔尾(傳輸中被改短即提早結束, 由大小核對判定), 未回應之寫入至多nParallel個; 失敗、中止(active()為false)或連線關閉後不再送出寫入
    function sftpPutFile(client, fpLocal, fpRemote, active, onSent) {
        let nParallel = 64
        return new Promise((resolve, reject) => {
            let sftp = client.sftp
            if (!sftp) {
                reject(Object.assign(new Error('No SFTP connection available'), { code: 'CLOSED' }))
                return
            }
            let handle = null
            let reader = null
            let pos = 0
            let sent = 0
            let nWait = 0
            let ended = false
            let done = false

            //onClose, 連線於傳輸中關閉(如quit、伺服器斷線或逾時銷毀)時結束, 先讓待回應之指令以其錯誤結束
            let onClose = () => {
                setImmediate(() => {
                    finish(Object.assign(new Error('connection closed during transfer'), { code: 'CLOSED' }))
                })
            }

            let finish = (err) => {
                if (done) {
                    return
                }
                done = true
                client.client.removeListener('close', onClose)
                if (reader !== null) {
                    reader.destroy()
                }
                if (err) {
                    if (handle !== null) {
                        sftp.close(handle, () => {}) //盡力關閉遠端檔, 不等待回應
                    }
                    reject(err)
                }
                else {
                    resolve()
                }
            }

            let tryClose = () => {
                if (done || !ended || nWait > 0 || handle === null) { //handle為null表關閉指令已送出
                    return
                }
                let h = handle
                handle = null
                sftp.close(h, (err) => {
                    finish(err || null)
                })
            }

            client.client.once('close', onClose)

            sftp.open(fpRemote, 'w', (errOpen, h) => {
                if (errOpen) {
                    finish(errOpen)
                    return
                }
                handle = h
                if (done || !active()) {
                    sftp.close(h, () => {})
                    handle = null
                    finish(new Error('upload is stopped'))
                    return
                }
                reader = fs.createReadStream(fpLocal, { highWaterMark: 32768 })
                reader.on('data', (chunk) => {
                    if (done || !active()) {
                        finish(new Error('upload is stopped'))
                        return
                    }
                    let at = pos
                    pos += chunk.length
                    nWait++
                    if (nWait >= nParallel) {
                        reader.pause()
                    }
                    sftp.write(handle, chunk, 0, chunk.length, at, (errWrite) => {
                        nWait--
                        if (done) {
                            return
                        }
                        if (errWrite) {
                            finish(errWrite)
                            return
                        }
                        sent += chunk.length
                        onSent(sent)
                        if (nWait < nParallel && !ended) {
                            reader.resume()
                        }
                        tryClose()
                    })
                })
                reader.on('end', () => {
                    ended = true
                    tryClose()
                })
                reader.on('error', (errRead) => {
                    finish(errRead)
                })
            })

        })
    }


    //sftpGetFile, 以ssh2之open、fstat、read、close並行讀取遠端檔寫入本機檔(取代fastGet: ssh2-sftp-client之fastGet把錯誤代碼一律改為ERR_GENERIC_CLIENT;
    //  ssh2之fastGet於遠端檔傳輸中變短時重讀檔尾不止, 且待兩端檔案關閉後才回報錯誤, 其間斷線即失去原代碼或不回呼):
    //  依位移順序寫入, 已要求而未寫入本機之塊至多nParallel個; 讀到檔尾而未足大小者提早結束; 以開檔後之大小resolve, 由大小核對判定; 結束恰一次, 且待本機檔關閉後才回報;
    //  錯誤有代碼者(SFTP狀態碼、Node之錯誤代碼)原樣交出, 其後才斷線者不改變; 無代碼而連線已中斷者以連線之死因代碼交出(與上傳同形)
    function sftpGetFile(link, fpRemote, fpLocal, sizeStat, onReceived) {
        let nParallel = 64
        let nChunk = 32768
        return new Promise((resolve, reject) => {
            let lost = () => Object.assign(new Error('connection closed during transfer'), { code: link.code || 'CLOSED' })
            let sftp = link.client.sftp
            if (!sftp) { //連線已關閉者由函式庫或本套件清為undefined
                reject(lost())
                return
            }
            let handle = null
            let writer = null
            let size = sizeStat
            let sizeEnd = 0 //實際可讀至之位移, 讀到檔尾時縮小
            let posRead = 0
            let posWrite = 0
            let received = 0
            let nHold = 0
            let parts = new Map() //已讀得而前面之塊尚未到者
            let done = false

            let finish = (err) => {
                if (done) {
                    return
                }
                done = true
                off()
                if (handle !== null) {
                    sftp.close(handle, () => {}) //盡力關閉遠端檔, 不等待回應
                }
                let end = () => err ? reject(err) : resolve(size)
                if (writer === null) {
                    end()
                    return
                }
                writer.once('close', end)
                writer.destroy()
            }

            //off, 連線死亡時結束(其後ssh2可能永不回呼)
            let off = link.onDead(() => finish(lost()))

            //fail, ssh2回報之錯誤; 無代碼者多為斷線所致, 延後一輪使死因通知(同一輪內必到)先以死因代碼結束
            let fail = (err) => {
                if (get(err, 'code') !== undefined) {
                    finish(err)
                    return
                }
                setImmediate(() => finish(err))
            }

            //read, 讀取位移at起之一塊, 伺服器只回部分者續讀, 讀到檔尾者縮小sizeEnd
            let read = (at, buf, n) => {
                sftp.read(handle, buf, n, buf.length - n, at + n, (err, nb) => {
                    if (done || writer === null) { //writer為null表本機檔已寫完, 檔尾之後各塊之回應可能才到
                        return
                    }
                    if (err) {
                        fail(err)
                        return
                    }
                    n += nb
                    if (nb > 0 && n < buf.length) {
                        read(at, buf, n)
                        return
                    }
                    if (n < buf.length) {
                        sizeEnd = Math.min(sizeEnd, at + n)
                    }
                    parts.set(at, buf.subarray(0, n))
                    write()
                })
            }

            //write, 依位移順序寫入已讀得之塊
            let write = () => {
                while (posWrite < sizeEnd && parts.has(posWrite)) {
                    let b = parts.get(posWrite)
                    parts.delete(posWrite)
                    posWrite += b.length
                    writer.write(b, (err) => {
                        if (err) {
                            finish(err) //於此即結束而不等writer之error事件(其待本機檔關閉後才發出, 其間斷線即失去此代碼)
                        }
                        if (done) {
                            return
                        }
                        nHold--
                        received += b.length
                        onReceived(received, size)
                        next()
                    })
                }
                next()
            }

            //next, 補足並行之讀取; 全部寫入後關閉本機檔, 再關閉遠端檔
            let next = () => {
                if (received >= sizeEnd) {
                    writer.end()
                    return
                }
                while (nHold < nParallel && posRead < sizeEnd) {
                    let at = posRead
                    nHold++
                    posRead = Math.min(at + nChunk, sizeEnd)
                    read(at, Buffer.allocUnsafe(posRead - at), 0)
                }
            }

            sftp.open(fpRemote, 'r', (errOpen, h) => {
                if (errOpen) {
                    fail(errOpen)
                    return
                }
                if (done) {
                    sftp.close(h, () => {})
                    return
                }
                handle = h
                sftp.fstat(h, (errStat, attrs) => {
                    if (done) {
                        return
                    }

                    //size, 開檔後之大小(與先前查得者不同時由大小核對拒絕); 查詢失敗(伺服器不支援)或未回報大小者用先前查得者, 因斷線而失敗者由死因通知結束
                    let v = get(attrs, 'size')
                    size = Number.isInteger(v) ? v : sizeStat
                    sizeEnd = size

                    writer = fs.createWriteStream(fpLocal)
                    writer.on('error', finish)
                    writer.on('close', () => {
                        if (done) {
                            return
                        }
                        writer = null

                        //大小已知不符(讀到檔尾而不足, 或與先前查得者不同), 必由大小核對拒絕, 不等遠端檔關閉之回應(伺服器停滯時會成為逾時)
                        if (sizeEnd < size || size !== sizeStat) {
                            finish()
                            return
                        }

                        let h = handle
                        handle = null
                        sftp.close(h, (err) => err ? fail(err) : finish())
                    })
                    next()
                })
            })

        })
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
        chkRemoteArg.sftp(fpRemote, 'ftpDownload', 'fpRemote')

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

        //fpAbs, optNow, 本機絕對路徑與單次設定於呼叫時固定, 其後行程之工作目錄或呼叫端之opt改變皆不影響本次(規則R-FS-03); fpLocal(使用者傳入值)只供進度回調
        let fpAbs = path.resolve(fpLocal)
        let optNow = downloadViaTemp.optOfCall(optCall, tmp.fd)

        //fdLocal
        let fdLocal = path.dirname(fpAbs)
        // console.log('fdLocal', fdLocal)

        //check fdLocal, 建不出者及早以固定訊息失敗(先於任何連線操作, 規則R-FS-02); followLink使指向資料夾之連結(junction下載夾)照舊可用
        if (!fsIsFolder(fdLocal)) {
            chkFsResult(fsCreateFolder(fdLocal, { followLink: true }), 'ftpDownload: can not create the folder of fpLocal')
        }

        //fpTarget, 於呼叫時以工作資料夾解析, 其後cwd不影響本次下載
        let fpTarget = rp(fpRemote)

        //link, 本次下載固定使用此連線
        let link = await keeper.acquire('ftpDownload', downloadViaTemp.traceOf(optNow))

        //statOn, 加計時: 伺服器於查詢遠端檔案資訊時停滯, 亦依timeLimit逾時(否則永不結束), 到時銷毀本次所用之連線
        let file = await downloadViaTemp.withTimeLimit({
            run: () => statOn(link, fpTarget, fpRemote, { op: 'ftpDownload', limit: null }),
            timeLimit,
            stage: 'stat',
            optCall: optNow,
            onTimeout: () => link.destroy('TIMEOUT'),
        })
        // console.log('file', file)

        //check, 查詢期間已quit
        if (keeper.current() === null) {
            pm.reject(connKeeper.msgNotInit)
            return pm
        }

        //ftpIsFileCore
        let b = ftpIsFileCore(file)
        // console.log('b', b)

        //check
        if (!b) {
            pm.reject(`ftpDownload: fpRemote is not a file`)
            return pm
        }

        //check
        if (!iseobj(file)) {
            pm.reject(`ftpDownload: fpRemote does not have information`)
            return pm
        }

        //fileSize
        let fileSize = get(file, 'size', '')

        //check
        if (!iseint(fileSize, { min: 0 })) {
            pm.reject(`ftpDownload: can not get the size of file fpRemote`)
            return pm
        }
        fileSize = Math.abs(Number(fileSize)) //'-0'為有效整數(iseint), 取絕對值使其為0
        // console.log('fileSize', fileSize)

        //downloadViaTemp, 先寫入暫存區, 傳輸成功且大小相符才移至fpLocal, 舊fpLocal於此之前不動; 逾時(timeLimit)自傳輸開始起計
        return downloadViaTemp({
            fpLocal: fpAbs,
            fileSize,
            timeLimit,
            fdTempInst: fdDownloadTemp,
            optCall: optNow,
            transfer: (fpTemp, ctl) => {

                //逾時時銷毀本次所用之連線以中止傳輸
                ctl.setAbort(() => {
                    link.destroy('TIMEOUT')
                })

                //sftpGetFile, 寫入暫存檔
                return sftpGetFile(link, fpTarget, fpTemp, fileSize, (received, total) => {
                    // console.log(received, total)
                    // 32768 1384928
                    // 65536 1384928
                    // ...
                    // 1384928 1384928

                    //cbProcess, 結束(含逾時)後不再通知; 回調之同步拋錯與rejected promise皆忽略(經callUserCb; 此處為本機寫入之回呼, 拋錯會成為未捕捉之例外、rejection會成為unhandledRejection而使行程中止)
                    if (isfun(cbProcess)) {
                        let r = received / total * 100
                        // console.log(`receving... ${dig((r), 1)}%`)
                        callUserCb(cbProcess, {
                            progress: r,
                            name: getFileName(fpLocal),
                            fpRemote,
                            fpLocal,
                        })
                    }
                })
                    .catch(rejectTransfer(link, 'ftpDownload: transfer failed', ', fpLocal is not changed'))

            },
        })
    }


    //genUploadAdapter, 上傳流程(uploadViaTemp)之SFTP操作, 固定使用本次上傳開始時之連線; 逾時時銷毀該連線並重新連線
    //  fpAbs為本機檔之絕對路徑, fpTarget為以工作資料夾解析後之遠端目標, fpLocal與fpRemote為使用者傳入值(供進度回呼)
    function genUploadAdapter(linkStart, fpLocal, fpAbs, fpRemote, fpTarget, fileSize, cbProcess, emit) {
        let link = linkStart
        let dead = false
        let cancel = null //取消本次重新連線嘗試

        //statRaw, 以ssh2之stat查詢, 回覆之狀態碼照原樣(ssh2-sftp-client之stat把一般失敗SSH_FX_FAILURE亦報為ENOENT); 連線已關閉或中斷者code為'CLOSED'
        let statRaw = (fp) => new Promise((resolve, reject) => {
            let sftp = link.client.sftp
            if (!sftp) {
                reject(Object.assign(new Error('connection closed'), { code: 'CLOSED' }))
                return
            }
            sftp.stat(fp, (err, st) => {
                if (err) {
                    if (err.code === undefined) {
                        err.code = 'CLOSED'
                    }
                    reject(err)
                }
                else {
                    resolve(st)
                }
            })
        })

        //look, 查遠端路徑之種類: 'file'、'other'(非檔案)、'absent'(狀態碼SSH_FX_NO_SUCH_FILE)或'unknown'(其他伺服器回應); 連線層級之錯誤照拋
        let look = async (fp) => {
            try {
                let st = await statRaw(fp)
                return st.isFile() ? 'file' : 'other'
            }
            catch (err) {
                if (typeof get(err, 'code') !== 'number') {
                    throw err
                }
                return err.code === 2 ? 'absent' : 'unknown'
            }
        }

        let adapter = {
            prepare: async (active) => {
                await adapter.reconnect()
                if (!active()) {
                    return
                }
                //目標所在資料夾存在多層時逐層創建(由sftpMkdirp處理)
                let i = fpTarget.lastIndexOf('/')
                let fd = i < 0 ? '' : fpTarget.slice(0, i)
                if (fd === '' || fd === '.') {
                    return
                }
                if (!link.client.sftp) { //取得連線後、建資料夾前伺服器斷線: 以固定訊息失敗, 其後之reconnect重新連線(比照無資料夾之目標於清理時重新連線)
                    let msg = connKeeper.msgClosed('ftpUpload', link.code || 'CLOSED')
                    dead = true
                    link.destroy()
                    throw msg
                }
                await sftpMkdirp(link.client, fd, active)
                    .catch((err) => rejectTransfer(link, 'ftpUpload: can not create the folder of fpRemote', ', fpRemote is not changed')(err))
            },
            put: (fpTemp, active) => {
                //sftpPutFile, 寫入遠端暫存名
                return sftpPutFile(link.client, fpAbs, fpTemp, active, (sent) => {
                    //cbProcess, 逾時後連線已銷毀、寫入不再成功而不再通知; 回調之同步拋錯與rejected promise皆忽略(經callUserCb)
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
                })
                    .catch((err) => rejectTransfer(link, 'ftpUpload: transfer failed', ', fpRemote is not changed')(err))
            },
            size: async (fp) => {
                let st = await statRaw(fp)
                if (!st.isFile()) {
                    throw new Error('not a file')
                }
                if (!Number.isInteger(st.size)) { //回覆之屬性未帶大小, 視為取不到大小(非大小不符)
                    throw new Error('no size in attributes')
                }
                return st.size
            },
            isFile: (fp) => {
                return look(fp).then((k) => k === 'file', () => false)
            },
            look,
            posixRename: async (fpFrom, fpTo) => {
                //伺服器未宣告posix-rename@openssh.com擴充者回false, 由上傳流程改用rename
                if (get(link.client, ['sftp', '_extensions', 'posix-rename@openssh.com']) !== '1') {
                    return false
                }
                await link.client.posixRename(fpFrom, fpTo)
                return true
            },
            rename: (fpFrom, fpTo) => {
                return link.client.rename(fpFrom, fpTo)
            },
            remove: (fp) => {
                return link.client.delete(fp)
            },
            isAbsent: async (fp, errRemove) => {
                if (get(errRemove, 'code') === 2) { //SSH_FX_NO_SUCH_FILE
                    return true
                }
                return look(fp).then((k) => k === 'absent', () => false)
            },
            abort: () => {
                dead = true
                if (cancel !== null) {
                    cancel()
                    cancel = null
                }
                link.destroy()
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
                        trace: emit,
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
        return adapter
    }


    async function ftpUpload(fpLocal, fpRemote, cbProcess, optCall = {}) {

        //pm
        let pm = genPm()

        //check
        if (keeper.current() === null) {
            pm.reject(connKeeper.msgNotInit)
            return pm
        }

        //fpRemote
        if (!isestr(fpRemote)) {
            pm.reject(`ftpUpload: invalid fpRemote: must be a non-empty string`)
            return pm
        }

        //check, 先於任何連線操作
        chkRemoteArg.sftp(fpRemote, 'ftpUpload', 'fpRemote')

        //fpLocal, 須為不含NUL之非空字串(wsemi chkPath, 同download之fpLocal)
        let msgLocal = chkPath(fpLocal, 'fpLocal')
        if (msgLocal !== '') {
            pm.reject(`ftpUpload: ${msgLocal}`)
            return pm
        }

        //fpAbs, optNow, 本機絕對路徑與單次設定於呼叫時固定(同download)
        let fpAbs = path.resolve(fpLocal)
        let optNow = downloadViaTemp.optOfCall(optCall)

        //check
        if (!fsIsFile(fpAbs, { followLink: true })) { //指向檔案之連結照跟隨取其內容(與同步之上傳一致, 規則R-LK-01)
            pm.reject(`ftpUpload: fpLocal is not a file`)
            return pm
        }

        //statSync, 種類檢查後來源可能已消失, 原生錯誤之訊息帶本機路徑, 不外傳
        let stat = null
        try {
            stat = fs.statSync(fpAbs)
        }
        catch (err) {
            pm.reject(toOpErr(err, 'ftpUpload: can not read fpLocal', ', fpRemote is not changed'))
            return pm
        }

        //fileSize
        let fileSize = get(stat, 'size', 0)

        //check
        if (!iseint(fileSize, { min: 0 })) {
            pm.reject(`ftpUpload: can not get the size of file fpLocal`)
            return pm
        }
        fileSize = Number(fileSize)
        // console.log('fileSize', fileSize)

        //fpRemote非檔案路徑者不取得連線
        let msgTarget = uploadViaTemp.chkTarget(fpRemote)
        if (msgTarget !== '') {
            pm.reject(msgTarget)
            return pm
        }

        //fpTarget, 於呼叫時以工作資料夾解析, 其後cwd不影響本次上傳
        let fpTarget = rp(fpRemote)

        //link, 本次上傳固定使用此連線(已中斷者於此重新連線)
        let link = await keeper.acquire('ftpUpload', downloadViaTemp.traceOf(optNow))

        //uploadViaTemp, 先寫入遠端暫存名, 傳輸成功且大小相符才改名為fpRemote, 失敗時刪除暫存、舊fpRemote不動; 各階段以timeLimit計時
        return uploadViaTemp({
            fpLocal: fpAbs,
            fpRemote: fpTarget,
            fileSize,
            timeLimit,
            optCall: optNow,
            toOpErr,
            genAdapter: (emit) => genUploadAdapter(link, fpLocal, fpAbs, fpRemote, fpTarget, fileSize, cbProcess, emit),
        })
    }


    //isMissing, 遠端路徑是否「確認不存在」(規則R-LS-04): 以不跟隨連結之lstat查詢, 只有狀態碼SSH_FX_NO_SUCH_FILE(2)才算(懸空之連結為存在); 查不出者(其他狀態碼、逾時、斷線)為false
    async function isMissing(fd, trace) {
        fd = fd.replace(/(.)\/+$/, '$1') //結尾之斜線去除(根目錄除外): POSIX之lstat對以/結尾之路徑跟隨連結, 懸空之連結會成為不存在
        let run = (client) => new Promise((resolve, reject) => {
            client.sftp.lstat(rp(fd), (err) => err ? reject(err) : resolve(false))
        })
        try {
            return await req(await keeper.acquire('ftpLs', trace), run, 'ftpLs', 'ls', trace)
        }
        catch (err) {
            return get(err, 'code') === 2
        }
    }


    //lsTarget, 供syncToRemote列舉遠端資料夾: fdTarget(同步之目標資料夾)可尚不存在而於上傳時建立, 伺服器拒絕列舉而確認其不存在者當成空資料夾; 查不出者與其子資料夾列舉失敗者照舊以列舉之錯誤拒絕
    function lsTarget(fdTarget) {
        return async (fd, optLs) => {
            try {
                return await ftpLs(fd, optLs)
            }
            catch (err) {
                if (fd === fdTarget && typeof get(err, 'code') === 'number' && await isMissing(fd, downloadViaTemp.traceOf(optLs))) {
                    return []
                }
                throw err
            }
        }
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
            chkRemoteArg.sftpReq(fdRemote, 'ftpSyncToLocal', 'fdRemote') //必填, 先於建立本機資料夾; 伺服器回報之名稱於列舉時(ftpTreeFolder)與送出指令時(ftpLs、ftpDownload)檢查
            let o = downloadViaTemp.syncOptOf(opt, 'ftpSyncToLocal') //比照CoreFTP轉交opt(原版未轉交, levelLimit等皆被忽略); opt經wsemi getOptReader只取本套件使用之鍵(規則R-OPT-01); fdDownloadTemp為寫入目標, 給了而無效即拒, 先於建立本機資料夾(規則R-OPT-03)
            let fdDownloadTemp = downloadViaTemp.absOf(o.fdDownloadTemp)
            return ftpSyncToLocal(fdRemote, downloadViaTemp.absOf(fdLocal), cbProcess, { ...o, fdDownloadTemp, ftpLs, ftpDownload })
        },
        syncToRemote: async (fdLocal, fdRemote, cbProcess, opt = {}) => {
            chkRemoteArg.sftpReq(fdRemote, 'ftpSyncToRemote', 'fdRemote') //必填(漏給時不得使本機檔全部上傳至遠端目前資料夾); 本機檔名不可能含NUL(檔案系統不允許), 無須另檢本機組出之路徑
            let o = downloadViaTemp.syncOptOf(opt) //同syncToLocal(規則R-OPT-01)
            return ftpSyncToRemote(downloadViaTemp.absOf(fdLocal), fdRemote, cbProcess, { ...o, ftpLs: lsTarget(fdRemote), ftpUpload })
        },
        stat: ftpStateTar,
        mkdir: ftpMkdir,
        cwd: ftpCwd,
        pwd: ftpPwd,
    }
}


export default CoreSFTP
