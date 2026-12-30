import path from 'path'
import fs from 'fs'
import get from 'lodash-es/get.js'
import map from 'lodash-es/map.js'
import filter from 'lodash-es/filter.js'
import join from 'lodash-es/join.js'
import each from 'lodash-es/each.js'
import isfun from 'wsemi/src/isfun.mjs'
import isestr from 'wsemi/src/isestr.mjs'
import ispint from 'wsemi/src/ispint.mjs'
import strleft from 'wsemi/src/strleft.mjs'
import strdelleft from 'wsemi/src/strdelleft.mjs'
import fsTreeFolder from 'wsemi/src/fsTreeFolder.mjs'
import fsIsFolder from 'wsemi/src/fsIsFolder.mjs'
import isPathInside from 'wsemi/src/isPathInside.mjs'
import genErr from 'wsemi/src/genErr.mjs'
import ftpTreeFolder from './ftpTreeFolder.mjs'
import chkServerName from './chkServerName.mjs'


//msgLink, fdLocal內有指向資料夾之連結或懸空連結時之固定訊息(不帶路徑, 規則R-LK-01)
let msgLink = (op) => `${op}: invalid fdLocal: must not contain a link to a folder or a broken link`


//readLocalFiles, 列舉結果中之檔案項目補上大小(跟進檔案連結, 傳其內容); items須以useLinkKind列舉(連結辨識由wsemi fsTreeFolder之linkKind提供);
//  fsTreeFolder以statSync判種類且不走入目錄連結: 指向資料夾之連結列為資料夾項而其內容靜默漏掉, 懸空連結列為檔案項;
//  兩者(及實際位於他處而不走入之資料夾)整批拒絕, 先於任何遠端指令與傳輸(dspec輸入參數之檢測機制〈〇之一〉1預設拒絕);
//  資料夾項以fsIsFolder判定而不只看linkKind: 列舉之後才讀不到之子夾同樣拒絕(列舉當下讀不到者見listLocal)
function readLocalFiles(items, op) {
    if (items.some((v) => v.isFolder && !fsIsFolder(v.path))) {
        throw msgLink(op)
    }
    return map(filter(items, (v) => !v.isFolder), (v) => {
        let stat = null
        try {
            stat = fs.statSync(v.path)
        }
        catch (err) {
            if (v.linkKind !== 'none') { //取不到大小之連結: 懸空者'dangling', 目標判不出者(如無權限)'file'
                throw msgLink(op)
            }
            throw genErr(get(err, 'code', 'UNKNOWN'), `${op}: can not read a file in fdLocal`) //原生錯誤之訊息帶路徑, 不外傳
        }
        v.size = get(stat, 'size', 0)
        return v
    })
}


//listLocal, 以fsTreeFolder列舉fdLocal; 任一層讀不到者(wsemi自1.9.128起拋錯, 不回傳不完整之清單)整批拒絕, 帶系統錯誤碼; 原錯誤之訊息不外傳
function listLocal(fdLocal, opt, op) {
    try {
        return fsTreeFolder(fdLocal, opt)
    }
    catch (err) {
        throw genErr(get(err, 'code', 'UNKNOWN'), `${op}: can not read fdLocal`)
    }
}


//rel2remote, 本機相對路徑(以平台之分隔字元分隔)轉為遠端路徑(以'/'分隔): 只在分隔字元為反斜線(Windows)時把反斜線換成'/';
//  posix之本機檔名可含反斜線(合法檔名字元), 須原樣保留, 否則會被當成資料夾層級而與遠端同名檔比對不上(規則R-LV-02); sep供測試注入, 預設為執行平台之path.sep
function rel2remote(r, sep = path.sep) {
    return sep === '\\' ? String(r).replace(/\\/g, '/') : String(r)
}


async function ftpTreeFilesInLocalAndRemote(fdRemote, fdLocal, opt = {}) {

    //toRemote, 上傳方向(syncToRemote)時, 伺服器回報之名稱只用於比對與遞迴列舉而不組成本機路徑; 未指明者一律依下載方向之較嚴檢查
    let toRemote = get(opt, 'toRemote') === true
    let op = toRemote ? 'ftpSyncToRemote' : 'ftpSyncToLocal'

    //check fdLocal
    if (!fsIsFolder(fdLocal)) {
        return Promise.reject(`${op}: fdLocal is not a folder`)
    }

    //ftpLs
    let ftpLs = get(opt, 'ftpLs')
    if (!isfun(ftpLs)) {
        return Promise.reject(`opt.ftpLs is not a function`)
    }

    //check fdRemote, 必填之遠端資料夾須為非空字串(規則R-ARG-07): 漏給時遠端列舉改列目前資料夾, 本機檔之遠端路徑與列舉結果比對不上, 呼叫端將把本機檔全部上傳至遠端目前資料夾
    if (!isestr(fdRemote)) {
        return Promise.reject(`${op}: invalid fdRemote: must be a non-empty string`)
    }

    //levelLimit
    let levelLimit = get(opt, 'levelLimit')
    if (!ispint(levelLimit)) {
        levelLimit = null
    }

    //path.resolve
    fdLocal = path.resolve(fdLocal) //轉絕對路徑
    // console.log('fdLocal', fdLocal)

    //cvrp
    let cvrp = (p) => {

        //replace
        p = path.resolve(p) //轉絕對路徑
        let r = p.replace(fdLocal, '') //取代本機路徑
        r = rel2remote(r)

        //merge, fdRemote之絕對('/'起首)維持絕對, 其'..'與'.'起首名稱原樣保留; 空段與'.'段略去, 名稱不修剪前後空白
        let sfd = filter(String(isestr(fdRemote) ? fdRemote : '').split('/'), (v) => v !== '' && v !== '.')
        let sr = filter(r.split('/'), (v) => v !== '')
        r = join([...sfd, ...sr], '/')
        let abs = isestr(fdRemote) && fdRemote.startsWith('/')

        return abs ? `/${r}` : `./${r}`
    }

    //optLocal, wsemi之fsTreeFolder自1.9.80起第2參數為opt, 未給opt.levelLimit即列舉全部層級, 故不限層數(null)時不給opt.levelLimit, 有限層數才給
    let optLocal = levelLimit === null ? {} : { levelLimit }

    //fsLocal
    let fsLocal = readLocalFiles(listLocal(fdLocal, { ...optLocal, useLinkKind: true }, op), op)
    fsLocal = map(fsLocal, (v) => {
        v.rpath = cvrp(v.path)
        return v
    })
    // console.log('fsLocal', fsLocal)

    //checkRpathLocal, 選用: 由本機檔名組出之遠端路徑(syncToRemote將送出者)於任何遠端指令(含列舉)前交此函數檢查, 其拋錯即整個reject
    let checkRpathLocal = get(opt, 'checkRpathLocal')
    if (isfun(checkRpathLocal)) {
        each(fsLocal, (v) => {
            checkRpathLocal(v.rpath)
        })
    }

    //cvlp
    let cvlp = (rp) => {
        // console.log('fdRemote', fdRemote)
        // console.log('fdLocal', fdLocal)
        if (fdRemote !== '.') {
            rp = rp.replace(fdRemote, '')
            // console.log('rp', rp)
        }
        if (strleft(rp, 1) === '.') {
            rp = strdelleft(rp, 1)
        }
        if (strleft(rp, 1) === '/') {
            rp = strdelleft(rp, 1)
        }
        let r = path.resolve(fdLocal, rp)
        // console.log('r', r)
        //落點須在fdLocal之內(名稱檢查之外再核對解析結果)
        if (!isPathInside(fdLocal, r)) {
            throw chkServerName.msgLocal(op)
        }
        return r
    }

    //checkRpathRemote, 選用(下載方向): 由伺服器回報之名稱組出之遠端路徑於列舉時即交此函數檢查, 其拋錯即整個reject
    let checkRpathRemote = get(opt, 'checkRpathRemote')

    //checkName, 伺服器回報之名稱於組成任何路徑前檢查, 不合即整次reject: 下載方向須能原樣存於本機, 上傳方向須為單一名稱
    let checkName = (name, fd) => {
        if (!(toRemote ? chkServerName.isEntry(name) : chkServerName.isSavable(name))) {
            throw toRemote ? chkServerName.msgEntry(op) : chkServerName.msgLocal(op)
        }
        if (isfun(checkRpathRemote)) {
            checkRpathRemote(`${fd}/${name}`)
        }
    }

    //fsRemote, 列舉全部層完成(任一名稱不合即reject)後呼叫端才寫入任何檔
    let fsRemote = await ftpTreeFolder(fdRemote, ftpLs, { levelLimit, checkName })
    fsRemote = filter(fsRemote, (v) => {
        return !v.isFolder
    })
    if (!toRemote) {
        fsRemote = map(fsRemote, (v) => {
            v.lpath = cvlp(v.rpath)
            return v
        })
        //本機不分大小寫時, 兩個遠端檔案落在同一本機路徑會彼此覆蓋
        if (chkServerName.hasCaseClash(fsRemote)) {
            throw chkServerName.msgCase(op)
        }
    }
    // console.log('fsRemote', fsRemote)

    return {
        fsRemote,
        fsLocal,
    }
}


export { rel2remote }
export default ftpTreeFilesInLocalAndRemote
