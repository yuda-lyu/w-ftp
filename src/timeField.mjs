import isestr from 'wsemi/src/isestr.mjs'
import timeTZ2ms from 'wsemi/src/timeTZ2ms.mjs'
import date2str from 'wsemi/src/date2str.mjs'


//時間欄位(FTP之ls、stat之mtime; SFTP之ls、stat之atime、mtime)之字串化, 單一擁有者
//  回傳該時刻之主機本機時間字串'YYYY-MM-DDTHH:mm:ss±HH:mm'; 無法解析者回''(非有限數字之毫秒數、非time-val之modify、欄位超出範圍、轉本機後年份超出0000~9999)


/**
 * 絕對時刻(毫秒數)之本機時間字串, 經wsemi之date2str
 *
 * @param {Number} ms 輸入毫秒數
 * @returns {String} 回傳時間字串, 無法解析回空字串
 */
function ms2time(ms) {
    //只收有限數字: date2str另收數字字串與Date物件, 本庫之欄位來源只給毫秒數, 其他種類視為無法解析
    if (!Number.isFinite(ms)) {
        return ''
    }
    return date2str(ms)
}


/**
 * FTP之ls: parse-listing以本機時間解析列表字串所得毫秒數, 取其本機時刻欄位視為格林威治時間
 *
 * @param {Number} ms 輸入parse-listing之time
 * @returns {String} 回傳時間字串, 無法解析回空字串
 */
function listMs2time(ms) {
    if (!Number.isFinite(ms)) {
        return ''
    }
    //parse-listing以主機本機時間解析列表字串, 故以本機getter取回欄位, 以setUTC*寫為UTC時刻(只轉寫欄位, 無曆法運算; 年份0000~0099不對映為19xx).
    //  不用date2str之欄位: 其依整分偏移換算, 於含秒之歷史偏移與列表字串相差至多30秒, wsemi無取本機時鐘欄位之函數
    let d = new Date(ms)
    let y = d.getFullYear()
    if (!(y >= 0 && y <= 9999)) { //本機年份超出0000~9999, 超出Date可表示範圍者為NaN亦不通過
        return ''
    }
    let u = new Date(0)
    u.setUTCFullYear(y, d.getMonth(), d.getDate())
    u.setUTCHours(d.getHours(), d.getMinutes(), d.getSeconds())
    return ms2time(u.getTime())
}


/**
 * FTP之stat: MLST之modify, 依RFC 3659之time-val(UTC時刻'YYYYMMDDHHmmss', 可接小數秒)
 *
 * 逐欄組成含時區之字串後解析, 不經本機時間(否則落在本機夏令空窗或整日跳過之時刻會偏移, 年份0000~0099被對映為1900~1999);
 * 秒值60只於23:59之閏秒有效, 視為次一秒
 *
 * @param {String} v 輸入modify值
 * @returns {String} 回傳時間字串, 無法解析回空字串
 */
function modify2time(v) {
    let m = isestr(v) ? /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\.\d+)?$/.exec(v) : null
    if (m === null) {
        return ''
    }
    let leap = m[4] === '23' && m[5] === '59' && m[6] === '60'
    let t = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${leap ? '59' : m[6]}+00:00`
    let ms = timeTZ2ms(t)
    if (ms === null) {
        return ''
    }
    return ms2time(ms + (leap ? 1000 : 0))
}


export { ms2time, listMs2time, modify2time }
