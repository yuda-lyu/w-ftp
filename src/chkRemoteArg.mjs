import isestr from 'wsemi/src/isestr.mjs'


//本模組為使用者字串(路徑、帳號、密碼)送上伺服器前之檢查(FTP與SFTP共用, 單一擁有者): 兩個Core之各公開操作入口, 與FTP之指令送出點(CoreFTP之guardExecute)皆經此
//  拒絕訊息為固定詞彙(只含操作名與參數名), 不回顯傳入值; 呼叫端須於送出任何指令與產生任何副作用(含重新連線、建立本機資料夾)之前呼叫
//  FTP之遠端路徑另拒首尾空白(jsftp整串trim, 路徑尾端被修剪即指向另一檔), 會建立資料夾之操作另拒資料夾段結尾空白(逐層MKD之路徑尾端被修剪)
//  必填之遠端路徑(無預設值者: syncToLocal、syncToRemote之fdRemote, cwd、stat、isFile、isFolder、mkdir之fpRemote)另以*Req版本檢查(規則R-ARG-07): 須為非空之原始字串(dspec S1, 兩協定一致),
//  未給、空字串與非字串一律拒(不得讓指令以無參數送出, 或讓同步落到目前資料夾; 亦不對非字串轉字串);
//  非必填之ls以*Opt版本檢查: 未給(undefined、null)取預設'.', 給了同上(規則R-ARG-01)


//hasCtl, 字串是否含C0控制字元(U+0000～U+001F, 含NUL、TAB、LF、CR)或DEL(U+007F);
//  U+0080以上(含C1控制字元、U+2028、U+2029)以UTF-8送上控制連線時不含CR、LF、NUL之位元組, 屬一般字元
function hasCtl(s) {
    for (let i = 0; i < s.length; i++) {
        let c = s.charCodeAt(i)
        if (c <= 0x1F || c === 0x7F) {
            return true
        }
    }
    return false
}


//msgWire, 指令送出點擋下時之固定訊息
let msgWire = `ftpCommand: invalid command: must not contain control characters`


/**
 * 檢查將送上FTP控制連線之值: 控制連線以行(CR LF)分隔指令, 含CR、LF者可注入其他指令, NUL可使伺服器截斷字串, 其餘控制字元一併拒絕
 *
 * 回傳實際應送出之值, 呼叫端送出此值(檢查之值即送出之值): undefined與null原樣(jsftp視為未帶參數), 字串原樣, 其餘值轉為字串一次
 *
 * @param {*} v 輸入待檢查之值
 * @param {String} op 輸入操作名稱字串, 供固定訊息使用
 * @param {String} name 輸入參數名稱字串, 供固定訊息使用
 * @returns {*} 回傳應送出之值, 含控制字元或無法轉為字串者拋出固定訊息字串
 */
function ftp(v, op, name) {
    if (v === undefined || v === null) {
        return v
    }
    let s = v
    if (typeof s !== 'string') {
        try {
            s = `${v}` //jsftp以字串串接組指令, 於此轉換一次
        }
        catch (err) {
            let msg = `${op}: invalid ${name}: must be a string`
            throw msg
        }
    }
    if (hasCtl(s)) {
        let msg = `${op}: invalid ${name}: must not contain control characters`
        throw msg
    }
    return s
}


/**
 * 檢查將送上FTP控制連線之遠端路徑: ftp之規則, 另拒首尾含String.prototype.trim定義之空白者
 * (jsftp以指令名、空白與路徑串接後整串trim, 尾端被修剪即指向另一檔; 開頭空白亦可能被伺服器修剪)
 *
 * @param {*} v 輸入待檢查之值
 * @param {String} op 輸入操作名稱字串
 * @param {String} name 輸入參數名稱字串
 * @returns {*} 回傳應送出之值, 不合者拋出固定訊息字串
 */
function ftpPath(v, op, name) {
    let s = ftp(v, op, name)
    if (typeof s === 'string' && s !== s.trim()) {
        let msg = `${op}: invalid ${name}: must not start or end with whitespace characters`
        throw msg
    }
    return s
}


/**
 * 檢查會使本套件逐層建立資料夾之FTP遠端路徑(mkdir、upload、syncToRemote之fdRemote): ftpPath之規則, 另拒非最末之任一段結尾含空白者
 * (逐層MKD送出之資料夾路徑以該段結尾, 尾端被修剪即建立另一資料夾)
 *
 * @param {*} v 輸入待檢查之值
 * @param {String} op 輸入操作名稱字串
 * @param {String} name 輸入參數名稱字串
 * @returns {*} 回傳應送出之值, 不合者拋出固定訊息字串
 */
function ftpPathDirs(v, op, name) {
    let s = ftpPath(v, op, name)
    if (typeof s === 'string' && s.split('/').slice(0, -1).some((p) => p !== p.trimEnd())) {
        let msg = `${op}: invalid ${name}: must not contain folder names ending with whitespace characters`
        throw msg
    }
    return s
}


/**
 * 檢查必填之遠端路徑參數須為非空之原始字串(dspec 輸入參數之檢測機制 S1; 兩協定一致): 未給(undefined、null)、空字串與非字串
 * (數字、布林、物件、陣列、具toString之物件、包裝字串、符號)一律拋出固定訊息, 不回顯傳入值, 且不對傳入值轉字串(檢查之值即使用之值)
 *
 * @param {*} v 輸入待檢查之值
 * @param {String} op 輸入操作名稱字串, 供固定訊息使用
 * @param {String} name 輸入參數名稱字串, 供固定訊息使用
 */
function must(v, op, name) {
    if (!isestr(v)) {
        let msg = `${op}: invalid ${name}: must be a non-empty string`
        throw msg
    }
}


/**
 * 檢查必填之FTP遠端路徑: 須為非空之原始字串(must), 其後依ftpPath之規則檢查(控制字元、首尾空白)
 *
 * 非字串值(數字、陣列、具toString之物件、包裝字串)一律拒收(第951項前輪曾沿用R-ARG-01轉字串放行, 續輪依主控裁示收嚴); 非必填之ls見ftpPathOpt
 *
 * @param {*} v 輸入待檢查之值
 * @param {String} op 輸入操作名稱字串
 * @param {String} name 輸入參數名稱字串
 * @returns {String} 回傳應送出之值(同ftpPath, 恆為非空字串), 不合者拋出固定訊息字串
 */
function ftpPathReq(v, op, name) {
    must(v, op, name)
    return ftpPath(v, op, name)
}


/**
 * 檢查必填且會使本套件逐層建立資料夾之FTP遠端路徑(syncToRemote之fdRemote、mkdir之fpRemote): 須為非空之原始字串(must), 其後依ftpPathDirs之規則檢查
 *
 * @param {*} v 輸入待檢查之值
 * @param {String} op 輸入操作名稱字串
 * @param {String} name 輸入參數名稱字串
 * @returns {String} 回傳應送出之值(同ftpPathDirs, 恆為非空字串), 不合者拋出固定訊息字串
 */
function ftpPathDirsReq(v, op, name) {
    must(v, op, name)
    return ftpPathDirs(v, op, name)
}


/**
 * 檢查syncToRemote由本機檔名組出之遠端路徑(FTP): 控制字元同ftp, 另拒任一段(含檔名)結尾含空白者
 * (該路徑與其逐層資料夾送上伺服器時尾端被修剪)
 *
 * @param {String} rpath 輸入遠端路徑字串
 * @param {String} op 輸入操作名稱字串
 * @returns {String} 回傳遠端路徑, 不合者拋出固定訊息字串
 */
function ftpRpathLocal(rpath, op) {
    let s = String(rpath)
    if (hasCtl(s)) {
        let msg = `${op}: invalid fdLocal: must not contain file or folder names with control characters`
        throw msg
    }
    if (s.split('/').some((p) => p !== p.trimEnd())) {
        let msg = `${op}: invalid fdLocal: must not contain file or folder names ending with whitespace characters`
        throw msg
    }
    return rpath
}


/**
 * 檢查非必填之FTP遠端路徑(ls之fdRemote, 預設'.'): 未給(undefined、null)取預設'.', 給了須為非空之原始字串(must), 其後依ftpPath之規則檢查
 *
 * @param {*} v 輸入待檢查之值
 * @param {String} op 輸入操作名稱字串
 * @param {String} name 輸入參數名稱字串
 * @returns {String} 回傳應送出之值, 不合者拋出固定訊息字串
 */
function ftpPathOpt(v, op, name) {
    return ftpPathReq(v === undefined || v === null ? '.' : v, op, name)
}


/**
 * 檢查將送至SFTP伺服器之路徑: SFTP為二進位封包(長度前綴), 無行注入, 僅拒絕NUL
 * (檔名不得含NUL, 以C字串處理路徑之伺服器會拒收或截斷, OpenSSH sftp-server收到即結束整個工作階段)
 *
 * 非字串者原樣回傳, 由傳輸函式庫依其規則處理(不會作為路徑送出)
 *
 * @param {*} v 輸入待檢查之值
 * @param {String} op 輸入操作名稱字串, 供固定訊息使用
 * @param {String} name 輸入參數名稱字串, 供固定訊息使用
 * @returns {*} 回傳原值, 字串含NUL者拋出固定訊息字串
 */
function sftp(v, op, name) {
    if (typeof v === 'string' && v.indexOf('\0') >= 0) {
        let msg = `${op}: invalid ${name}: must not contain a NUL character`
        throw msg
    }
    return v
}


/**
 * 檢查必填之SFTP遠端路徑: 須為非空之原始字串(must), 其後依sftp之規則檢查(僅拒NUL)
 *
 * @param {*} v 輸入待檢查之值
 * @param {String} op 輸入操作名稱字串
 * @param {String} name 輸入參數名稱字串
 * @returns {String} 回傳原值, 不合者拋出固定訊息字串
 */
function sftpReq(v, op, name) {
    must(v, op, name)
    return sftp(v, op, name)
}


/**
 * 檢查非必填之SFTP遠端路徑(ls之fdRemote, 預設'.'): 未給(undefined、null)取預設'.', 給了須為非空之原始字串(must), 其後依sftp之規則檢查
 *
 * @param {*} v 輸入待檢查之值
 * @param {String} op 輸入操作名稱字串
 * @param {String} name 輸入參數名稱字串
 * @returns {String} 回傳應使用之值, 不合者拋出固定訊息字串
 */
function sftpOpt(v, op, name) {
    return sftpReq(v === undefined || v === null ? '.' : v, op, name)
}


let chkRemoteArg = {
    ftp,
    ftpPath,
    ftpPathDirs,
    ftpPathReq,
    ftpPathDirsReq,
    ftpPathOpt,
    ftpRpathLocal,
    sftp,
    sftpReq,
    sftpOpt,
    hasCtl,
    msgWire,
}


export default chkRemoteArg
