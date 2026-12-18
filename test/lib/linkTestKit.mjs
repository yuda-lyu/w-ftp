import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'


//本檔為連結(junction、掛載點型目錄連結、檔案符號連結)相關測試之共用工具(非測試檔)


//volumeOf, Windows磁碟區之GUID路徑(如\\?\Volume{...}\), 取不到回空字串; 掛載點型目錄連結(lstat不回報為連結)只有此法可建且不需系統管理員權限
let volumeOf = (fp) => {
    if (process.platform !== 'win32') {
        return ''
    }
    try {
        return execFileSync('mountvol', [path.resolve(fp).slice(0, 2), '/L'], { windowsHide: true }).toString().trim()
    }
    catch (err) {
        return ''
    }
}


/**
 * 建立指向資料夾之目錄連結(Windows為junction, 不需權限; 其他平台為目錄符號連結)
 *
 * @param {String} link 輸入連結路徑
 * @param {String} target 輸入目標資料夾路徑
 */
function makeDirLink(link, target) {
    fs.symlinkSync(path.resolve(target), link, 'junction')
}


/**
 * 建立掛載點型目錄連結(junction指向磁碟區GUID路徑): lstat回報為資料夾, 目標已刪者lstat回ENOENT
 *
 * @param {String} link 輸入連結路徑
 * @param {String} target 輸入目標資料夾路徑
 * @returns {Boolean} 回傳是否已建立(非Windows或取不到磁碟區GUID時不建立, 案例應略過)
 */
function makeMountLink(link, target) {
    let guid = volumeOf(target)
    if (guid === '') {
        return false
    }
    let t = path.resolve(target)
    fs.symlinkSync(`${guid}${t.slice(3)}`, link, 'junction')
    return true
}


/**
 * 拆除資料夾下全部連結(不跟進連結走訪), 收尾刪除資料夾前呼叫
 *
 * @param {String} fd 輸入資料夾
 */
function removeLinks(fd) {
    let items = []
    try {
        items = fs.readdirSync(fd, { withFileTypes: true })
    }
    catch (err) {
        return
    }
    for (let d of items) {
        let p = path.join(fd, d.name)
        if (d.isSymbolicLink()) {
            try {
                fs.rmdirSync(p)
            }
            catch (err) {
                fs.unlinkSync(p)
            }
        }
        else if (d.isDirectory()) {
            removeLinks(p)
        }
    }
}


export { makeDirLink, makeMountLink, removeLinks }
