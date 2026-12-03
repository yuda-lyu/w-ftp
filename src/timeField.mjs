import ot from 'dayjs'
import isestr from 'wsemi/src/isestr.mjs'
import istimeTZ from 'wsemi/src/istimeTZ.mjs'


//時間欄位(FTP之ls、stat之mtime; SFTP之ls、stat之atime、mtime)之字串化, 單一擁有者
//  回傳該時刻之主機本機時間字串'YYYY-MM-DDTHH:mm:ssZ'; 無法解析者回''(非有限數字之毫秒數、非time-val之modify、欄位超出範圍、轉本機後年份超出0000~9999)


/**
 * 絕對時刻(毫秒數)之本機時間字串
 *
 * @param {Number} ms 輸入毫秒數
 * @returns {String} 回傳時間字串, 無法解析回空字串
 */
function ms2time(ms) {
    //非有限數字不得交給dayjs: undefined會被當成現在
    if (!Number.isFinite(ms)) {
        return ''
    }
    let t = ot(ms).format('YYYY-MM-DDTHH:mm:ssZ')
    return istimeTZ(t) ? t : ''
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
    return ms2time(Date.parse(`${ot(ms).format('YYYY-MM-DDTHH:mm:ss')}+00:00`))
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
    if (!istimeTZ(t)) {
        return ''
    }
    return ms2time(Date.parse(t) + (leap ? 1000 : 0))
}


export { ms2time, listMs2time, modify2time }
