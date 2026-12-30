//本模組為伺服器回報之名稱(列舉結果)組成路徑前之檢查(FTP與SFTP共用, 單一擁有者): 伺服器可回任意字串, 含'..'、分隔字元、磁碟代號、UNC等者組成本機路徑即寫到目標資料夾之外;
//  ftpTreeFolder對每次列舉之全部名稱呼叫呼叫端給之檢查(使用任一名稱前), ftpTreeFilesInLocalAndRemote組本機路徑時另核對落點(wsemi isPathInside); 拒絕訊息為固定詞彙, 不回顯名稱
import isFileName from 'wsemi/src/isFileName.mjs'


//msgEntry, 名稱非單一檔名或資料夾名時之固定訊息(上傳方向)
let msgEntry = (op) => `${op}: invalid name from the server: must be a single file or folder name`


//msgLocal, 名稱無法安全存於本機目標資料夾內時之固定訊息(下載方向)
let msgLocal = (op) => `${op}: invalid name from the server: must be a file or folder name that can be saved inside fdLocal`


//msgCase, 本機不分大小寫而兩個遠端檔案落在同一本機路徑時之固定訊息
let msgCase = (op) => `${op}: invalid names from the server: must not differ only in letter case`


//msgSame, 同一資料夾有兩項同名時之固定訊息
let msgSame = (op) => `${op}: invalid names from the server: must not be the same within a folder`


/**
 * 名稱是否為遠端資料夾內之單一檔名或資料夾名(上傳方向): 非空字串、非'.'與'..'、不含'/'與NUL
 *
 * 此判定留在本庫而不用wsemi isFileName: 上傳方向之伺服器名稱只用於比對與遞迴列舉遠端資料夾, 不組成本機路徑, 而反斜線、冒號與Windows禁用字元在遠端(多為posix檔案系統)是合法檔名字元;
 * isFileName各平台一律拒反斜線, 未給platform時另依執行端平台套Windows規則, 用之會使列到此類名稱之syncToRemote整次reject
 *
 * @param {*} name 輸入伺服器回報之名稱
 * @returns {Boolean} 回傳是否為單一名稱
 */
function isEntry(name) {
    return typeof name === 'string' && name !== '' && name !== '.' && name !== '..' && name.indexOf('/') < 0 && name.indexOf('\0') < 0
}


/**
 * 名稱能否原樣存為本機資料夾內之單一項目(下載方向): 須為字串(列舉名稱恒為字串, isFileName另收有限數字)且通過wsemi isFileName之win32Strict判定
 *
 * 各平台拒非單一名稱(空字串、'.'、'..'、含'/'、反斜線或NUL); Windows另拒冒號、<>"|?*、控制字元、尾端之點或空白、保留裝置名(規則內容之擁有者為isFileName)
 *
 * @param {*} name 輸入伺服器回報之名稱
 * @param {String} [platform=process.platform] 輸入本機平台字串
 * @returns {Boolean} 回傳能否儲存
 */
function isSavable(name, platform = process.platform) {
    return typeof name === 'string' && isFileName(name, { platform, win32Strict: true })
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


/**
 * 同一資料夾之列舉結果是否有兩項同名: FTP列表之名稱於解析時修剪首尾空白並轉為NFC, 伺服器上不同之兩項可能得到同一名稱, 傳輸即互相覆蓋
 *
 * @param {Array} items 輸入同一資料夾之項目陣列, 各含name
 * @returns {Boolean} 回傳是否有同名者
 */
function hasSameName(items) {
    return new Set(items.map((v) => v.name)).size !== items.length
}


let chkServerName = {
    isEntry,
    isSavable,
    hasCaseClash,
    hasSameName,
    msgEntry,
    msgLocal,
    msgCase,
    msgSame,
}


export default chkServerName
