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
import ftpTreeFolder from './ftpTreeFolder.mjs'
import chkServerName from './chkServerName.mjs'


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
    let fsLocal = fsTreeFolder(fdLocal, optLocal)
    fsLocal = filter(fsLocal, (v) => {
        return !v.isFolder
    })
    fsLocal = map(fsLocal, (v) => {
        let stat = fs.statSync(v.path)
        v.size = get(stat, 'size', 0)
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

    //checkName, 伺服器回報之名稱於組成任何路徑前檢查, 不合即整次reject: 下載方向須能原樣存於本機, 上傳方向須為單一名稱
    let checkName = (name) => {
        if (!(toRemote ? chkServerName.isEntry(name) : chkServerName.isSavable(name))) {
            throw toRemote ? chkServerName.msgEntry(op) : chkServerName.msgLocal(op)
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
