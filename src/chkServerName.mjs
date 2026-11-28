//本模組為伺服器回報之名稱(列舉結果)組成路徑前之檢查(FTP與SFTP共用, 單一擁有者): 伺服器可回任意字串, 含'..'、分隔字元、磁碟代號、UNC等者組成本機路徑即寫到目標資料夾之外;
//  ftpTreeFolder對每次列舉之全部名稱呼叫呼叫端給之檢查(使用任一名稱前), ftpTreeFilesInLocalAndRemote組本機路徑時另核對落點; 拒絕訊息為固定詞彙, 不回顯名稱
import path from 'path'


//reDevice, Windows之保留裝置名(Microsoft〈Naming Files〉); 加副檔名者亦同(舊版Windows之路徑正規化視為裝置)
let reDevice = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9\xB9\xB2\xB3]|lpt[0-9\xB9\xB2\xB3])$/i


//msgEntry, 名稱非單一檔名或資料夾名時之固定訊息(上傳方向)
let msgEntry = (op) => `${op}: invalid name from the server: must be a single file or folder name`


//msgLocal, 名稱無法安全存於本機目標資料夾內時之固定訊息(下載方向)
let msgLocal = (op) => `${op}: invalid name from the server: must be a file or folder name that can be saved inside fdLocal`


//msgCase, 本機不分大小寫而兩個遠端檔案落在同一本機路徑時之固定訊息
let msgCase = (op) => `${op}: invalid names from the server: must not differ only in letter case`


/**
 * 名稱是否為單一檔名或資料夾名(各平台): 非空字串、非'.'與'..'、不含'/'與NUL
 *
 * @param {*} name 輸入伺服器回報之名稱
 * @returns {Boolean} 回傳是否為單一名稱
 */
function isEntry(name) {
    return typeof name === 'string' && name !== '' && name !== '.' && name !== '..' && name.indexOf('/') < 0 && name.indexOf('\0') < 0
}


/**
 * 名稱能否原樣存為本機資料夾內之單一項目。非Windows: 同isEntry; Windows另拒:
 * 反斜線(分隔字元)、冒號(磁碟代號, 如'q:s'解析到他磁碟; NTFS資料流)、尾端之點或空白(一般Win32程式會修剪而指向另一檔, 含'.. '、'...')、保留裝置名
 *
 * @param {*} name 輸入伺服器回報之名稱
 * @param {String} [platform=process.platform] 輸入本機平台字串
 * @returns {Boolean} 回傳能否儲存
 */
function isSavable(name, platform = process.platform) {
    if (!isEntry(name)) {
        return false
    }
    if (platform !== 'win32') {
        return true
    }
    if (/[\\:]/.test(name) || /[. ]$/.test(name)) {
        return false
    }
    let base = name.split('.')[0].replace(/ +$/, '')
    return !reDevice.test(base)
}


/**
 * fp解析後是否位於資料夾fd之內(不含fd本身); 以解析後之相對路徑判斷(不以字串前綴), Windows不分大小寫
 *
 * @param {String} fd 輸入資料夾路徑
 * @param {String} fp 輸入路徑
 * @param {Object} [pm=path] 輸入路徑模組(path.win32或path.posix)
 * @returns {Boolean} 回傳是否位於其內
 */
function isInside(fd, fp, pm = path) {
    let rel = pm.relative(fd, fp)
    return rel !== '' && rel !== '..' && !rel.startsWith(`..${pm.sep}`) && !pm.isAbsolute(rel)
}


//fold, 逐字元轉小寫(長度不變者)作為不分大小寫之比對鍵: 以NTFS實測(2026-11-28, Windows 11)比對, NTFS視為同一檔者皆得同鍵(轉大寫則漏判'ᾳ'類),
//  常見字母(含'ı'、'ſ'、'µ'、'ς')不誤併; 少數罕用字元(如U+212A、格魯吉亞大寫)會多併而拒絕(大寫表隨磁碟區而異)
let fold = (s) => Array.from(s, (c) => {
    let u = c.toLowerCase()
    return u.length === c.length ? u : c
}).join('')


/**
 * 本機不分大小寫(win32)時, 是否有兩個不同之遠端路徑落在同一本機路徑(後者會覆蓋前者); 遠端路徑完全相同之重複列舉不算
 *
 * @param {Array} files 輸入遠端檔案陣列, 各含rpath與lpath
 * @param {String} [platform=process.platform] 輸入本機平台字串
 * @returns {Boolean} 回傳是否有衝突
 */
function hasCaseClash(files, platform = process.platform) {
    if (platform !== 'win32') {
        return false
    }
    let seen = new Map()
    for (let v of files) {
        let k = fold(v.lpath)
        if (seen.has(k) && seen.get(k) !== v.rpath) {
            return true
        }
        seen.set(k, v.rpath)
    }
    return false
}


let chkServerName = {
    isEntry,
    isSavable,
    isInside,
    hasCaseClash,
    msgEntry,
    msgLocal,
    msgCase,
}


export default chkServerName
