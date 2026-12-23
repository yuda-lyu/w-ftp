import getOptReader from 'wsemi/src/getOptReader.mjs'
import isestr from 'wsemi/src/isestr.mjs'
import ispint from 'wsemi/src/ispint.mjs'
import isnum from 'wsemi/src/isnum.mjs'
import cint from 'wsemi/src/cint.mjs'
import downloadViaTemp from './downloadViaTemp.mjs'
import hostKey from './hostKey.mjs'


//本模組為WFtp建構設定(opt)之讀取(WFtp、CoreFTP、CoreSFTP共用, 單一擁有者, 規則R-OPT-02、R-OPT-03):
//  opt一律經wsemi getOptReader讀取(只讀一般物件之自有屬性、每鍵只取一次, 讀取拋錯與已撤銷之Proxy不使建構拋出原錯誤), 不得再以lodash get直取;
//  hostname、username、password、transportation、fdDownloadTemp、hostFingerprint為K3例外之嚴格鍵(安全相關、決定資料口徑或寫入目標)以rd.strict讀取: 給了而無效即拋錯, opt非一般物件(函數、陣列、類別實例、Map、原始值)或不可讀(已撤銷之Proxy)者拋'invalid opt: must be a readable object';
//  port、timeLimit依K3視為未給(取預設), 判準同改前, 以rd.read取原值後判定, 本庫無opt.debug警告出口(同規則R-OPT-01)


//tag, getOptReader之前綴
let tag = 'w-ftp WFtp'

//msTimeLimit, timeLimit之預設毫秒(1分鐘); 下載與上傳自傳輸開始起計此時間, 大檔須自行給較大值
let msTimeLimit = 1 * 60 * 1000


/**
 * 讀取WFtp建構設定之傳輸協定(transportation): 未給(undefined、null、鍵不存在)取'FTP', 給了須為'FTP'或'SFTP'
 *
 * 依跨套件規格V5(各鍵undefined、null取預設; 主控2026-12-02裁定第795項): null視為未給而取'FTP'(改前以lodash get讀, null為無效而拋錯, 此為行為改變, 列README之Breaking changes);
 * 給了其他無效值(含大小寫不符、空字串、非字串、讀取拋錯)之處置不變
 *
 * @param {*} opt 輸入WFtp建構設定
 * @returns {String} 回傳'FTP'或'SFTP', 無效拋Error(`invalid opt.transportation: must be one of 'FTP', 'SFTP'`, opt非一般物件為`invalid opt: must be a readable object`)
 */
function readTransportation(opt) {
    let rd = getOptReader(tag, opt)
    return rd.strict('transportation', 'FTP', (v) => v === 'FTP' || v === 'SFTP', `one of 'FTP', 'SFTP'`)
}


/**
 * 讀取兩協定(CoreFTP、CoreSFTP)共用之建構設定
 *
 * 讀取順序與失敗訊息同改前: hostname、username、password(須為非空字串, 未給或無效皆拋`invalid opt.<鍵>: must be a non-empty string`, 不回顯傳入值), 其後fdDownloadTemp(給了而無效拋`invalid opt.fdDownloadTemp: must be a non-empty string`, 含NUL者為`invalid opt.fdDownloadTemp: must not contain a NUL character`);
 * port(正整數, 否則用portDef)與timeLimit(數字且轉整數後大於0, 否則用預設60000)依K3改用預設, 不拋錯
 *
 * @param {*} opt 輸入WFtp建構設定
 * @param {Integer} portDef 輸入port預設值(FTP為21, SFTP為22)
 * @returns {Object} 回傳{ hostname, port, username, password, timeLimit, fdDownloadTemp }, fdDownloadTemp為絕對路徑(相對路徑以當下cwd為準)
 */
function readConnOpt(opt, portDef) {
    let rd = getOptReader(tag, opt)

    //must, 必須之字串鍵: 未給(undefined、null)視同無效, 訊息為固定詞彙
    let must = (key, msg) => {
        let v = rd.strict(key, undefined, isestr, 'a non-empty string')
        if (v === undefined) {
            throw new Error(msg)
        }
        return v
    }

    //hostname
    let hostname = must('hostname', `invalid opt.hostname: must be a non-empty string`)

    //username
    let username = must('username', `invalid opt.username: must be a non-empty string`)

    //password
    let password = must('password', `invalid opt.password: must be a non-empty string`)

    //fdDownloadTemp, 實例層級之下載暫存區(寫入目標): 未給用預設, 給了而無效即拒; 於建構時轉絕對路徑
    let fdDownloadTemp = downloadViaTemp.readFdTemp(rd, downloadViaTemp.fdTempDefault)

    //port
    let port = rd.read('port')
    if (!ispint(port)) {
        port = portDef
    }
    port = cint(port)

    //timeLimit
    let timeLimit = rd.read('timeLimit')
    if (!isnum(timeLimit)) {
        timeLimit = msTimeLimit
    }
    timeLimit = cint(timeLimit)
    if (!(timeLimit > 0)) {
        timeLimit = msTimeLimit //0與負數視為未給(setTimeout會把它當作1毫秒而使操作立即逾時), 改用預設
    }

    return { hostname, port, username, password, timeLimit, fdDownloadTemp }
}


/**
 * 讀取SFTP伺服器主機金鑰指紋之設定(hostFingerprint): 未給(undefined、null、鍵不存在)回null(不驗證)
 *
 * 給了須為OpenSSH格式之指紋字串('SHA256:'加43個base64字元, 結尾無'='), 或其非空陣列(供換鑰期間並列); 於檢測時複製陣列, 其後只用檢測過之副本;
 * 連線方式不是SFTP而給了者亦拒(FTP沒有主機金鑰, 該設定不會生效)
 *
 * @param {*} opt 輸入WFtp建構設定
 * @param {String} transportation 輸入傳輸協定字串, 'FTP'或'SFTP'
 * @returns {Array|null} 回傳各指紋之雜湊(32位元組之Buffer)陣列, 未給回null; 無效拋Error, 訊息為固定文字不回顯傳入值
 */
function readHostFingerprint(opt, transportation) {
    let rd = getOptReader(tag, opt)
    if (transportation !== 'SFTP') {
        if (rd.status('hostFingerprint') !== 'absent') {
            throw new Error(`invalid opt.hostFingerprint: must be used together with opt.transportation 'SFTP'`)
        }
        return null
    }
    let digests = null
    rd.strict('hostFingerprint', null, (v) => {
        let ds = (Array.isArray(v) ? [...v] : [v]).map((s) => hostKey.parse(s))
        if (ds.length === 0 || ds.includes(null)) {
            return false
        }
        digests = ds
        return true
    }, `an OpenSSH fingerprint ('SHA256:' and 43 base64 characters without '=') or a non-empty array of them`)
    return digests
}


readConnOpt.readTransportation = readTransportation
readConnOpt.readHostFingerprint = readHostFingerprint


export default readConnOpt
