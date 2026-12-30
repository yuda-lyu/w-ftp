import get from 'lodash-es/get.js'
import iseobj from 'wsemi/src/iseobj.mjs'
import isbol from 'wsemi/src/isbol.mjs'
import ispint from 'wsemi/src/ispint.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import isestr from 'wsemi/src/isestr.mjs'
import pmSeries from 'wsemi/src/pmSeries.mjs'
import fsIsFolder from 'wsemi/src/fsIsFolder.mjs'
import fsCreateFolder from 'wsemi/src/fsCreateFolder.mjs'
import chkFsResult from 'wsemi/src/chkFsResult.mjs'
import ftpTreeFilesInLocalAndRemote from './ftpTreeFilesInLocalAndRemote.mjs'
import callUserCb from './callUserCb.mjs'


async function ftpSyncToLocal(fdRemote, fdLocal, cbProcess, opt = {}) {

    //ftpLs
    let ftpLs = get(opt, 'ftpLs')
    if (!isfun(ftpLs)) {
        return Promise.reject(`opt.ftpLs is not a function`)
    }

    //ftpDownload
    let ftpDownload = get(opt, 'ftpDownload')
    if (!isfun(ftpDownload)) {
        return Promise.reject(`opt.ftpDownload is not a function`)
    }

    //forceOverwriteWhenSync
    let forceOverwriteWhenSync = get(opt, 'forceOverwriteWhenSync')
    if (!isbol(forceOverwriteWhenSync)) {
        forceOverwriteWhenSync = false
    }

    //levelLimit
    let levelLimit = get(opt, 'levelLimit')
    if (!ispint(levelLimit)) {
        levelLimit = null
    }

    //optDownload, 轉交ftpDownload之單次呼叫設定(下載暫存區與觀察回調), 由ftpDownload檢測
    let optDownload = {
        fdDownloadTemp: get(opt, 'fdDownloadTemp'),
        onTrace: get(opt, 'onTrace'),
    }

    //check fdLocal, 建不出者及早以固定訊息失敗(先於任何遠端指令, 規則R-FS-02); followLink使指向資料夾之連結照舊由下游判定(其fdLocal為連結者仍拒)
    //  非字串、空字串者不建, 由下游以既有訊息拒絕
    if (isestr(fdLocal) && !fsIsFolder(fdLocal)) {
        chkFsResult(fsCreateFolder(fdLocal, { followLink: true }), 'ftpSyncToLocal: can not create fdLocal')
    }

    //optLs, 轉交ftpLs之單次呼叫設定(觀察回調), 列舉階段之逾時與重新連線亦可觀察
    let optLs = {
        onTrace: get(opt, 'onTrace'),
    }

    //ftpTreeFilesInLocalAndRemote
    let r = await ftpTreeFilesInLocalAndRemote(fdRemote, fdLocal, { ftpLs: (fd) => ftpLs(fd, optLs), levelLimit, checkRpathRemote: get(opt, 'checkRpathRemote') })
    let fsRemote = r.fsRemote
    let fsLocal = r.fsLocal
    // console.log('fsRemote', fsRemote)
    // console.log('fsLocal', fsLocal)

    //kpLocal, 本機檔案以路徑為鍵
    let kpLocal = new Map(fsLocal.map((v) => [v.path, v]))

    //pmSeries
    let n = 0
    let ss = []
    await pmSeries(fsRemote, async (fileRemote) => {
        // console.log('fileRemote', fileRemote)

        //lpath
        let lpath = get(fileRemote, 'lpath', '')
        // console.log('lpath', lpath)

        //fileLocal
        let fileLocal = kpLocal.get(lpath)
        // console.log('fileLocal', fileLocal)

        //fpRemote
        let fpRemote = get(fileRemote, 'rpath', '')
        // console.log('fpRemote', fpRemote)

        //fpLocal
        let fpLocal = get(fileRemote, 'lpath', '')
        // console.log('fpLocal', fpLocal)

        //cb
        let cb = (msg) => {
            if (isfun(cbProcess)) {
                callUserCb(cbProcess, msg) //回調之同步拋錯與rejected promise皆忽略(使用端之回調不得影響同步, 亦不使行程中止; 下載端另有同一保護)
            }
        }

        //ftpDownload
        if (!iseobj(fileLocal)) {
            //本地檔案不存在
            await ftpDownload(fpRemote, fpLocal, cb, optDownload)
            n++
            ss.push({
                path: fileRemote.rpath,
                reason: 'no local file',
            })
        }
        else if (forceOverwriteWhenSync || (fileRemote.size !== fileLocal.size)) {
            //因無法對伺服器端檔案計算hash, 且儲存至本機的檔案變更時間為當時時間無法用以判斷, 暫時用本地檔案大小與遠端檔案大小檢測是否有變更
            await ftpDownload(fpRemote, fpLocal, cb, optDownload)
            n++
            ss.push({
                path: fileRemote.rpath,
                reason: `size[${fileLocal.size}] of local file != size[${fileRemote.size}] of remote file`,
            })
        }

    })

    return {
        num: n,
        files: ss,
    }
}


export default ftpSyncToLocal
