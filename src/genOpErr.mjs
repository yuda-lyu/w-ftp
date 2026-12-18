import get from 'lodash-es/get.js'
import isestr from 'wsemi/src/isestr.mjs'
import genErr from 'wsemi/src/genErr.mjs'
import getDiagSecrets from 'wsemi/src/getDiagSecrets.mjs'
import maskDiagErr from 'wsemi/src/maskDiagErr.mjs'


//本模組為「伺服器回應與傳輸錯誤」之對外錯誤值(SFTP與FTP共用, 單一擁有者, 規則R-MSG-02): 原錯誤之訊息帶路徑與伺服器原文, 不直接交出


//reCode, 可放入訊息之代碼字串(固定詞彙): 系統與Node之錯誤代碼、ssh2-sftp-client之代碼
let reCode = /^[A-Z0-9_]{1,40}$/


//codeOfErr, 取原錯誤之code: FTP回應碼與SFTP狀態碼(數字)原樣保留, 代碼字串須為固定詞彙, 取不到回'UNKNOWN'
function codeOfErr(err) {
    try {
        let c = get(err, 'code')
        if (Number.isInteger(c)) {
            return c
        }
        if (isestr(c) && reCode.test(c)) {
            return c
        }
    }
    catch (e) {}
    return 'UNKNOWN'
}


/**
 * 建立本實例之錯誤轉換函數
 *
 * 轉換函數(err, msg, tail, codeElse): err為字串(本套件之固定訊息)時原樣回傳; 否則回傳Error, message為`<msg> (<code>)<tail>`, code為原錯誤之code(FTP回應碼與SFTP狀態碼為數字, 其餘為代碼字串, 取不到時用codeElse, 未給為'UNKNOWN'),
 * errOrigin為原錯誤(含路徑與伺服器原文供程式處理; 經wsemi maskDiagErr遮罩憑證, 無憑證者即原物件, 診斷輸出與遮罩D3)
 *
 * @param {Object} o 輸入設定物件
 * @param {String} o.username 輸入登入帳號字串, 僅供辨識需遮罩之帳密組合
 * @param {String} o.password 輸入登入密碼字串, 供遮罩
 * @returns {Function} 回傳轉換函數toOpErr(err, msg, tail, codeElse)
 */
function genOpErr({ username, password }) {
    let secrets = getDiagSecrets({ username, password }).reject

    return (err, msg, tail = '', codeElse = 'UNKNOWN') => {
        if (typeof err === 'string') {
            return err
        }
        let c = codeOfErr(err)
        let code = c === 'UNKNOWN' ? codeElse : c
        let e = genErr(String(code), `${msg} (${code})${tail}`, { errOrigin: maskDiagErr(err, secrets) })
        e.code = code //FTP回應碼與SFTP狀態碼保持數字(同原錯誤)
        return e
    }
}


export default genOpErr
