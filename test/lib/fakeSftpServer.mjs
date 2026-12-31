import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import ssh2 from 'ssh2'


let { Server, utils } = ssh2
let { STATUS_CODE, OPEN_MODE, flagsToString } = utils.sftp


//genHostKey, 產生一把主機金鑰, 回傳{ private, fingerprint }, fingerprint為自公鑰文字(ssh-ed25519 AAAA...)算出之OpenSSH指紋;
//ssh2之utils.generateKeyPairSync('ed25519')所產私鑰偶有無法解析者(實測5000次中14次'Malformed OpenSSH private key', ssh2 1.17.0), 此時new Server拋錯而測試偶發失敗,
//故產生後以utils.parseKey驗證, 不可解析者重產(有界)
let genHostKey = () => {
    for (let i = 0; i < 20; i++) {
        let kp = utils.generateKeyPairSync('ed25519')
        if (!(utils.parseKey(kp.private) instanceof Error)) {
            let blob = Buffer.from(kp.public.split(' ')[1], 'base64')
            let fingerprint = 'SHA256:' + crypto.createHash('sha256').update(blob).digest('base64').replace('=', '')
            return { private: kp.private, fingerprint }
        }
    }
    throw new Error('can not generate a parsable host key')
}


//getHostKey, 未指定金鑰之伺服器於行程內共用同一把
let hostKey = null
let getHostKey = () => {
    if (hostKey === null) {
        hostKey = genHostKey()
    }
    return hostKey
}


//versionWithPosixRename, 含posix-rename@openssh.com擴充之VERSION封包(ssh2伺服端之VERSION固定不帶擴充, 故以此取代)
let versionWithPosixRename = (() => {
    let name = Buffer.from('posix-rename@openssh.com')
    let val = Buffer.from('1')
    let body = Buffer.alloc(1 + 4 + 4 + name.length + 4 + val.length)
    let p = 0
    body[p] = 2 //SSH_FXP_VERSION
    p += 1
    p = body.writeUInt32BE(3, p)
    p = body.writeUInt32BE(name.length, p)
    p += name.copy(body, p)
    p = body.writeUInt32BE(val.length, p)
    val.copy(body, p)
    let len = Buffer.alloc(4)
    len.writeUInt32BE(body.length, 0)
    return Buffer.concat([len, body])
})()


/**
 * 啟動測試用之假SFTP伺服器，供測試連線、下載與上傳檔案
 *
 * 實作w-ftp之CoreSFTP下載與上傳所需指令(含寫入、建立資料夾、刪除、改名與posix-rename@openssh.com擴充)；
 * RENAME依SFTP v3語意於目標已存在時失敗，posix-rename擴充則覆蓋目標；客戶端斷線後延後呼叫之respond不再改動檔案
 *
 * 主機金鑰於執行期即時生成，不需外部金鑰檔
 *
 * @param {Object} opt 輸入設定物件
 * @param {String} opt.fdRoot 輸入伺服器根目錄字串，客戶端所見路徑皆相對於此資料夾
 * @param {String} [opt.username='u1'] 輸入允許登入之帳號字串，預設'u1'
 * @param {String} [opt.password='p1'] 輸入允許登入之密碼字串，預設'p1'
 * @param {Integer} [opt.port=0] 輸入監聽port正整數，預設0代表由系統指派可用port
 * @param {String} [opt.home='/'] 輸入登入後之目前資料夾(伺服器端絕對路徑)字串, 相對路徑與REALPATH('.')以此解析，預設'/'
 * @param {Object} [opt.hostKey] 輸入主機金鑰物件(fakeSftpServer.genHostKey所產生)，未給時用行程內共用者
 * @param {Boolean} [opt.posixRename=true] 輸入是否宣告並支援posix-rename@openssh.com擴充布林值，預設true
 * @param {Function} [opt.hooks.OPENDIR] 輸入OPENDIR攔截函數，收到{ client, path, respond, fail, chan }(chan見CLOSE)，fail(code)回傳狀態碼(預設4)；不呼叫respond()模擬停滯
 * @param {Function} [opt.hooks.READDIR] 輸入READDIR攔截函數，收到{ client, respond, reply, path }(path為所列資料夾之客戶端路徑)；不呼叫respond()模擬停滯，reply(list)改以指定之項目陣列回應列表(項目為檔名字串或{ name, dir, size, longname, attrs }, 後兩者未給時依dir與size產生)
 * @param {Function} [opt.hooks.RESOLVE] 輸入客戶端路徑解析函數，收到客戶端路徑字串，回傳字串即以該實體路徑取代原版解析(供模擬回報任意名稱之伺服器仍能供應其內容)，回傳非字串照原版
 * @param {Function} [opt.hooks.REALPATH] 輸入REALPATH攔截函數，收到{ client, path, respond }；不呼叫respond()模擬停滯
 * @param {Function} [opt.hooks.MKDIR] 輸入MKDIR攔截函數，收到{ client, path, respond }；不呼叫respond()模擬停滯
 * @param {Object} [opt.hooks={}] 輸入測試用之攔截函數物件，未給之鍵行為同原版，預設{}
 * @param {Function} [opt.hooks.READ] 輸入READ攔截函數，收到{ handle, offset, len, client, respond, fail, send, chan }，handle為該檔開啟代號字串(每次OPEN不同)，呼叫respond()即依原版回應；可延後呼叫(模擬停滯)、或不呼叫而以client.end()斷線(模擬傳輸中途斷線)；respond(n)只回前n位元組(0為檔尾，模擬一次只回部分或檔案變短)、fail(code)回傳狀態碼(預設4)、send(buf)以任意內容回應
 * @param {Function} [opt.hooks.OPEN] 輸入OPEN攔截函數，收到{ client, path, write, respond, fail, chan }，呼叫respond()即依原版回應、fail(code)回傳狀態碼(預設4)；可延後呼叫(模擬停滯於開啟遠端檔)
 * @param {Function} [opt.hooks.FSTAT] 輸入FSTAT攔截函數，收到{ client, path, respond, fail, chan }，呼叫respond()即依原版回應、respond(attrs)改以指定之屬性物件回應、fail(code)回傳狀態碼(預設4)
 * @param {Function} [opt.hooks.CLOSE] 輸入CLOSE攔截函數，收到{ client, path, respond, fail, chan }，呼叫respond()即依原版回應、fail(code)回傳狀態碼(預設4)，兩者皆關閉該檔；各攔截函數之chan為SFTP通道之操作：chan.close()只關閉通道而連線照舊、chan.eof()只送出通道之結束通知
 * @param {Function} [opt.hooks.WRITE] 輸入WRITE攔截函數，收到{ client, path, offset, len, respond, fail }，呼叫respond()寫入並回應OK、fail()回傳失敗；可不呼叫(模擬停滯)、或以client.end()斷線
 * @param {Function} [opt.hooks.STAT] 輸入STAT與LSTAT攔截函數，收到{ client, name, path, respond, fail }(name為請求名稱'STAT'或'LSTAT')，呼叫respond()即依原版回應、fail(code)回傳狀態碼(預設4)；可延後呼叫(模擬停滯於查詢遠端檔案資訊)
 * @param {Function} [opt.hooks.statSize] 輸入STAT與LSTAT回報大小之改寫函數，收到(實際大小, 客戶端路徑)回傳回報大小(FSTAT不改寫)，供模擬遠端回報大小與實際傳輸大小不符
 * @param {Function} [opt.hooks.attrs] 輸入STAT、LSTAT與READDIR回報屬性之改寫函數，收到(屬性物件, 客戶端路徑或檔名, 請求名稱)回傳回報之屬性物件(請求名稱為'STAT'、'LSTAT'或'READDIR')，供模擬不回報時間屬性(無atime、mtime)之伺服器與連結檔
 * @param {Function} [opt.hooks.RENAME] 輸入RENAME與posix-rename攔截函數，收到{ client, from, to, posix, respond, deny }，呼叫respond()即依原版回應、deny()回傳權限不足
 * @param {Function} [opt.hooks.REMOVE] 輸入REMOVE攔截函數，收到{ client, path, respond, deny }，呼叫respond()即依原版回應、deny()回傳權限不足
 * @param {Function} [opt.hooks.AUTH] 輸入認證攔截函數，收到{ method, n }(n為第幾條連線，自1起)；回傳false即拒絕認證(模擬重新連線被拒)，回傳Promise則待其resolve後照原版處理(模擬認證停滯)
 * @returns {Promise} 回傳Promise，resolve回傳伺服器物件，內含實際監聽port正整數、操作紀錄陣列ops、全部請求紀錄陣列reqs、主機金鑰指紋字串fingerprint、收到之認證要求紀錄陣列auths(元素為{ n, method }，method為'password'者即已收到密碼)、目前連線數函數nClient、累計連線數函數nAccept、
 *  伺服器主動斷線函數dropClients(待各客戶端連線關閉後resolve)、等待連線數降至n之函數waitClients(n)、案末以RST中斷現有連線之函數abort與關閉伺服器函數close
 */
let fakeSftpServer = async(opt = {}) => {

    //fdRoot
    let fdRoot = path.resolve(opt.fdRoot)

    //username
    let username = opt.username || 'u1'

    //password
    let password = opt.password || 'p1'

    //port, 0代表由系統指派可用port, 供mocha平行測試時避免衝突
    let port = opt.port || 0

    //hooks
    let hooks = opt.hooks || {}

    //posixRename
    let posixRename = opt.posixRename !== false

    //ops, 依序記錄改動遠端檔案之指令與結果, 供測試斷言
    let ops = []

    //clients, 記錄連線中之客戶端, 供close時斷線(停滯情境之客戶端未quit時, 不斷線則server.close不結束)
    let clients = new Set()

    //hostKeys, 執行期即時生成(未指定者行程內共用, 見getHostKey)
    let hk = opt.hostKey || getHostKey()

    //auths, 依序記錄收到之認證要求{ n, method }, 供斷言「未收到密碼」
    let auths = []

    //home, 登入後之目前資料夾
    let home = opt.home || '/'

    //nAccept, 累計接受之連線數
    let nAccept = 0

    //waiters, 等待連線數降至指定值
    let waiters = []
    let checkWaiters = () => {
        waiters = waiters.filter((w) => {
            if (clients.size <= w.n) {
                w.resolve()
                return false
            }
            return true
        })
    }

    //toReal, 將客戶端路徑(相對路徑以home解析)轉為根目錄內實體路徑, 並限制不可逃逸至根目錄外
    let toReal = (p) => {
        if (typeof hooks.RESOLVE === 'function') {
            let r = hooks.RESOLVE(p)
            if (typeof r === 'string') {
                return r
            }
        }
        return path.resolve(fdRoot, '.' + path.posix.resolve(home, p))
    }

    //toAttrs
    let toAttrs = (stat) => {
        return {
            mode: stat.mode,
            uid: 0,
            gid: 0,
            size: stat.size,
            atime: Math.floor(stat.atimeMs / 1000),
            mtime: Math.floor(stat.mtimeMs / 1000),
        }
    }

    //reqs, 依序記錄收到之所有請求{ name, strs }(strs為請求中之字串參數), 供斷言「未收到任何請求」
    let reqs = []

    //bindSftp
    let bindSftp = (sftp, client) => {

        //emit, 記錄每個請求
        let emit = sftp.emit
        sftp.emit = function(name, ...args) {
            if (/^[A-Z]+$/.test(name)) { //請求事件名為大寫(OPEN、STAT等)
                reqs.push({ name, strs: args.filter((v) => typeof v === 'string') })
            }
            return emit.call(this, name, ...args)
        }

        //handles, 記錄已開啟之資料夾與檔案
        let handles = {}
        let nHandle = 0

        //alive, 客戶端斷線後即比照伺服器工作階段結束: 關閉已開啟之檔, 其後延後呼叫之respond不再改動檔案
        let alive = true
        client.on('close', () => {
            alive = false
            for (let k of Object.keys(handles)) {
                if (handles[k].type === 'file') {
                    try {
                        fs.closeSync(handles[k].fd)
                    }
                    catch (err) {}
                }
                delete handles[k]
            }
        })

        //chan, 只對SFTP通道之操作(連線照舊), 供模擬伺服器端之SFTP程序先行結束
        let chan = {
            close: () => sftp.end(),
            eof: () => sftp._protocol.channelEOF(sftp.outgoing.id),
        }

        //codeStatus, 依Node錯誤碼取SFTP狀態碼
        let codeStatus = (err) => {
            return err && err.code === 'ENOENT' ? STATUS_CODE.NO_SUCH_FILE : STATUS_CODE.FAILURE
        }

        //onStat, STAT與LSTAT行為相同, 因不支援連結檔
        let onStat = (id, p, name) => {
            let respond = () => {
                try {
                    let attrs = toAttrs(fs.statSync(toReal(p)))
                    if (typeof hooks.statSize === 'function' && fs.statSync(toReal(p)).isFile()) {
                        attrs.size = hooks.statSize(attrs.size, p)
                    }
                    if (typeof hooks.attrs === 'function') {
                        attrs = hooks.attrs(attrs, p, name)
                    }
                    sftp.attrs(id, attrs)
                }
                catch (err) {
                    sftp.status(id, STATUS_CODE.NO_SUCH_FILE)
                }
            }
            let fail = (code = STATUS_CODE.FAILURE) => {
                sftp.status(id, code)
            }
            if (typeof hooks.STAT === 'function') {
                hooks.STAT({ client, name, path: p, respond, fail })
                return
            }
            respond()
        }

        //onRename, posix為true時覆蓋目標(posix-rename擴充), 否則依SFTP v3於目標已存在時失敗
        let onRename = (id, from, to, posix) => {
            let respond = () => {
                if (!alive) {
                    return
                }
                try {
                    if (!posix && fs.existsSync(toReal(to))) {
                        throw new Error('target exists')
                    }
                    fs.renameSync(toReal(from), toReal(to))
                    ops.push({ op: posix ? 'posix-rename' : 'rename', from, to, ok: true })
                    sftp.status(id, STATUS_CODE.OK)
                }
                catch (err) {
                    ops.push({ op: posix ? 'posix-rename' : 'rename', from, to, ok: false })
                    sftp.status(id, codeStatus(err))
                }
            }
            let deny = () => {
                ops.push({ op: posix ? 'posix-rename' : 'rename', from, to, ok: false })
                sftp.status(id, STATUS_CODE.PERMISSION_DENIED)
            }
            if (typeof hooks.RENAME === 'function') {
                hooks.RENAME({ client, from, to, posix, respond, deny })
                return
            }
            respond()
        }

        sftp.on('RENAME', (id, from, to) => {
            onRename(id, from, to, false)
        })

        sftp.on('EXTENDED', (id, name, data) => {
            if (!posixRename || name !== 'posix-rename@openssh.com' || !data) {
                return sftp.status(id, STATUS_CODE.OP_UNSUPPORTED)
            }
            let n1 = data.readUInt32BE(0)
            let from = data.subarray(4, 4 + n1).toString('utf8')
            let n2 = data.readUInt32BE(4 + n1)
            let to = data.subarray(8 + n1, 8 + n1 + n2).toString('utf8')
            onRename(id, from, to, true)
        })

        sftp.on('REMOVE', (id, p) => {
            let respond = () => {
                if (!alive) {
                    return
                }
                try {
                    fs.unlinkSync(toReal(p))
                    ops.push({ op: 'remove', path: p, ok: true })
                    sftp.status(id, STATUS_CODE.OK)
                }
                catch (err) {
                    ops.push({ op: 'remove', path: p, ok: false })
                    sftp.status(id, codeStatus(err))
                }
            }
            let deny = () => {
                ops.push({ op: 'remove', path: p, ok: false })
                sftp.status(id, STATUS_CODE.PERMISSION_DENIED)
            }
            if (typeof hooks.REMOVE === 'function') {
                hooks.REMOVE({ client, path: p, respond, deny })
                return
            }
            respond()
        })

        sftp.on('MKDIR', (id, p) => {
            let respond = () => {
                if (!alive) {
                    return
                }
                try {
                    fs.mkdirSync(toReal(p))
                    ops.push({ op: 'mkdir', path: p, ok: true })
                    sftp.status(id, STATUS_CODE.OK)
                }
                catch (err) {
                    sftp.status(id, codeStatus(err))
                }
            }
            if (typeof hooks.MKDIR === 'function') {
                hooks.MKDIR({ client, path: p, respond })
                return
            }
            respond()
        })

        sftp.on('SETSTAT', (id) => {
            sftp.status(id, STATUS_CODE.OK)
        })

        sftp.on('FSETSTAT', (id) => {
            sftp.status(id, STATUS_CODE.OK)
        })

        sftp.on('WRITE', (id, h, offset, data) => {
            let hd = handles[h.toString()]
            if (!hd || hd.type !== 'file' || !hd.write) {
                return sftp.status(id, STATUS_CODE.FAILURE)
            }
            let buf = Buffer.from(data) //複製, 延後寫入時原緩衝可能已被覆用
            let respond = () => {
                if (!alive || handles[h.toString()] !== hd) {
                    return
                }
                fs.writeSync(hd.fd, buf, 0, buf.length, offset)
                sftp.status(id, STATUS_CODE.OK)
            }
            let fail = () => {
                sftp.status(id, STATUS_CODE.FAILURE)
            }
            if (typeof hooks.WRITE === 'function') {
                hooks.WRITE({ client, path: hd.path, offset, len: buf.length, respond, fail })
                return
            }
            respond()
        })

        sftp.on('REALPATH', (id, p) => {
            let respond = () => {
                if (!alive) {
                    return
                }
                let rp = path.posix.resolve(home, p)
                sftp.name(id, [{ filename: rp, longname: rp, attrs: {} }])
            }
            if (typeof hooks.REALPATH === 'function') {
                hooks.REALPATH({ client, path: p, respond })
                return
            }
            respond()
        })

        sftp.on('STAT', (id, p) => onStat(id, p, 'STAT'))

        sftp.on('LSTAT', (id, p) => onStat(id, p, 'LSTAT'))

        sftp.on('FSTAT', (id, h) => {
            let hd = handles[h.toString()]
            if (!hd || hd.type !== 'file') {
                return sftp.status(id, STATUS_CODE.FAILURE)
            }
            let respond = (attrs) => {
                sftp.attrs(id, attrs || toAttrs(fs.fstatSync(hd.fd)))
            }
            let fail = (code = STATUS_CODE.FAILURE) => {
                sftp.status(id, code)
            }
            if (typeof hooks.FSTAT === 'function') {
                hooks.FSTAT({ client, path: hd.path, respond, fail, chan })
                return
            }
            respond()
        })

        sftp.on('OPENDIR', (id, p) => {
            let respond = () => {
                if (!alive) {
                    return
                }
                let rp = toReal(p)
                if (!fs.existsSync(rp) || !fs.statSync(rp).isDirectory()) {
                    return sftp.status(id, STATUS_CODE.NO_SUCH_FILE)
                }
                let key = `d${nHandle}`
                nHandle += 1
                handles[key] = { type: 'dir', rp, path: p, hasRead: false }
                sftp.handle(id, Buffer.from(key))
            }
            let fail = (code = STATUS_CODE.FAILURE) => {
                sftp.status(id, code)
            }
            if (typeof hooks.OPENDIR === 'function') {
                hooks.OPENDIR({ client, path: p, respond, fail, chan })
                return
            }
            respond()
        })

        sftp.on('READDIR', (id, h) => {
            let respond = () => {
                if (!alive) {
                    return
                }
                let hd = handles[h.toString()]
                if (!hd || hd.type !== 'dir' || hd.hasRead) {
                    return sftp.status(id, STATUS_CODE.EOF) //需回傳EOF告知客戶端已列舉完畢
                }
                hd.hasRead = true
                let names = fs.readdirSync(hd.rp).map((name) => {
                    let stat = fs.statSync(path.join(hd.rp, name))
                    let mark = stat.isDirectory() ? 'd' : '-'
                    return {
                        filename: name,
                        longname: `${mark}rw-r--r-- 1 user user ${stat.size} Jan 1 00:00 ${name}`,
                        attrs: typeof hooks.attrs === 'function' ? hooks.attrs(toAttrs(stat), name, 'READDIR') : toAttrs(stat),
                    }
                })
                sftp.name(id, names)
            }
            //reply, 以指定名稱回應列表(供模擬伺服器回報任意名稱)
            let reply = (list) => {
                let hd = handles[h.toString()]
                if (!hd || hd.hasRead) {
                    return sftp.status(id, STATUS_CODE.EOF)
                }
                hd.hasRead = true
                //項目為字串(檔案, 大小1)或{ name, dir, size, longname, attrs }
                sftp.name(id, list.map((v) => {
                    let o = typeof v === 'string' ? { name: v } : v
                    let mark = o.dir ? 'd' : '-'
                    let size = typeof o.size === 'number' ? o.size : 1
                    return {
                        filename: o.name,
                        longname: typeof o.longname === 'string' ? o.longname : `${mark}rw-r--r-- 1 user user ${size} Jan 1 00:00 ${o.name}`,
                        attrs: o.attrs || { mode: o.dir ? 16877 : 33188, size, uid: 0, gid: 0, atime: 0, mtime: 0 },
                    }
                }))
            }
            if (typeof hooks.READDIR === 'function') {
                let hd = handles[h.toString()]
                hooks.READDIR({ client, respond, reply, path: hd ? hd.path : '' })
                return
            }
            respond()
        })

        sftp.on('OPEN', (id, p, flags) => {
            let write = (flags & OPEN_MODE.WRITE) !== 0
            let respond = () => {
                if (!alive) {
                    return
                }
                try {
                    let fd = fs.openSync(toReal(p), write ? flagsToString(flags) : 'r')
                    let key = `f${nHandle}`
                    nHandle += 1
                    handles[key] = { type: 'file', fd, path: p, write }
                    if (write) {
                        ops.push({ op: 'open-write', path: p, ok: true })
                    }
                    sftp.handle(id, Buffer.from(key))
                }
                catch (err) {
                    sftp.status(id, codeStatus(err))
                }
            }
            let fail = (code = STATUS_CODE.FAILURE) => {
                sftp.status(id, code)
            }
            if (typeof hooks.OPEN === 'function') {
                hooks.OPEN({ client, path: p, write, respond, fail, chan })
                return
            }
            respond()
        })

        sftp.on('READ', (id, h, offset, len) => {
            let hd = handles[h.toString()]
            if (!hd || hd.type !== 'file') {
                return sftp.status(id, STATUS_CODE.FAILURE)
            }
            let buf = Buffer.alloc(len)
            let nRead = fs.readSync(hd.fd, buf, 0, len, offset) //先讀出, 延後回應時檔案已被關閉亦可回應
            let respond = (n = nRead) => {
                if (n === 0) {
                    return sftp.status(id, STATUS_CODE.EOF)
                }
                sftp.data(id, buf.subarray(0, Math.min(n, nRead)))
            }
            let fail = (code = STATUS_CODE.FAILURE) => {
                sftp.status(id, code)
            }
            let send = (b) => {
                sftp.data(id, b)
            }
            if (typeof hooks.READ === 'function') {
                hooks.READ({ handle: h.toString(), offset, len, client, respond, fail, send, chan })
                return
            }
            respond()
        })

        sftp.on('CLOSE', (id, h) => {
            let key = h.toString()
            let hd = handles[key]
            let end = (code) => {
                if (handles[key] === hd && hd && hd.type === 'file') { //延後回應者, 斷線時已關閉
                    fs.closeSync(hd.fd)
                }
                delete handles[key]
                sftp.status(id, code)
            }
            if (typeof hooks.CLOSE === 'function' && hd) {
                hooks.CLOSE({ client, path: hd.path, respond: () => end(STATUS_CODE.OK), fail: (code = STATUS_CODE.FAILURE) => end(code), chan })
                return
            }
            end(STATUS_CODE.OK)
        })

    }

    //srv
    let srv = new Server({ hostKeys: [hk.private] }, (client) => {
        nAccept++
        clients.add(client)
        client.on('close', () => {
            clients.delete(client)
            checkWaiters()
        })
        let n = nAccept
        client.on('authentication', (ctx) => {
            auths.push({ n, method: ctx.method })
            let proc = () => {
                if (ctx.method === 'password' && ctx.username === username && ctx.password === password) {
                    ctx.accept()
                }
                else if (ctx.method === 'none') {
                    ctx.reject(['password']) //告知客戶端須使用password認證
                }
                else {
                    ctx.reject()
                }
            }
            let v = typeof hooks.AUTH === 'function' ? hooks.AUTH({ method: ctx.method, n }) : true
            if (v === false) {
                ctx.reject()
                return
            }
            if (v && typeof v.then === 'function') {
                v.then(() => {
                    try {
                        proc()
                    }
                    catch (err) {}
                })
                return
            }
            proc()
        })
        client.on('ready', () => {
            client.on('session', (accept) => {
                let session = accept()
                session.on('sftp', (accept) => {
                    let sftp = accept()
                    if (posixRename) {
                        let proto = sftp._protocol
                        let channelData = proto.channelData
                        proto.channelData = function(id, data) {
                            if (id === sftp.outgoing.id && data.length === 9 && data[4] === 2) { //VERSION封包
                                data = versionWithPosixRename
                            }
                            return channelData.call(this, id, data)
                        }
                    }
                    bindSftp(sftp, client)
                })
            })
        })
        client.on('error', () => {}) //須catch, 避免客戶端斷線時拋出例外造成程序中止
    })

    //listen
    await new Promise((resolve) => {
        srv.listen(port, '127.0.0.1', resolve)
    })

    //abort, 以RST中斷現有之客戶端連線(僅供案末收尾, 須於客戶端quit之前呼叫): 正常關閉之TCP連線於主動關閉端留一個TIME_WAIT, RST不留
    let abort = () => {
        for (let c of clients) {
            c._sock.resetAndDestroy()
        }
    }

    //close, 先斷開仍連線之客戶端, 否則server.close等待其結束
    let close = async() => {
        for (let c of clients) {
            c.end()
        }
        return new Promise((resolve) => {
            srv.close(resolve)
        })
    }

    //dropClients, 伺服器主動斷線, 待各客戶端連線關閉後resolve
    let dropClients = () => {
        let ps = Array.from(clients).map((c) => new Promise((resolve) => {
            c.once('close', resolve)
            c.end()
        }))
        return Promise.all(ps)
    }

    //waitClients, 等待連線數降至n(含)以下
    let waitClients = (n) => {
        return new Promise((resolve) => {
            waiters.push({ n, resolve })
            checkWaiters()
        })
    }

    return {
        port: srv.address().port,
        ops,
        reqs,
        fingerprint: hk.fingerprint,
        auths,
        nClient: () => clients.size,
        nAccept: () => nAccept,
        dropClients,
        waitClients,
        abort,
        close,
    }
}


fakeSftpServer.genHostKey = genHostKey


export default fakeSftpServer
