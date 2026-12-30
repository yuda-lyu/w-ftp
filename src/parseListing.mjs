import Jsftp from 'jsftp'


//本模組為FTP列表文字(STAT回覆與LIST數據)之解析(單一擁有者, 規則R-LS-02): 逐列核對, 任一資料列解析不出即整份拒絕(不靜默略過而當成完整清單)
//  各列之欄位(權限、大小、時間、連結目標)交jsftp之列表解析, 本模組只負責分列、辨別非資料列、補其不收之寫法與核對:
//    支援之格式: ①Unix `ls -l`(首字元b、c、d、l、p、s、-; 有無群組欄皆可; 日期為`Jan 01 00:00`、`Jan 01 2020`、`2020-01-01 00:00`; 權限欄後可帶`.`、`+`、`@`);
//               ②DOS(`04-27-00  09:09PM  <DIR>  name`、`04-14-00  03:47PM  589 name`)
//    非資料列: 空列、總計列(`total N`)、`.`與`..`、STAT回覆之首末狀態列; 裝置檔(大小欄為主次編號)無內容可傳, 不列入(同jsftp)


//msgInvalid, 有解析不出之列時之固定訊息(不帶該列內容)
let msgInvalid = `ftpLs: invalid listing from the server: must not contain lines that can not be parsed`


//reTotal, 總計列
let reTotal = /^(total|totale|insgesamt|總計|总计|總用量|总用量|合計)\s+[\d.,]+[KMGTP]?$/i


//rePerm, Unix格式之種類與權限欄, 其後可帶一個附加標記
let rePerm = /^([bcdlps-](?:[r-][w-][xsStTL-]){3})[.+@]?(?=\s)/


//reDevice, 裝置檔: 大小欄為`主編號, 次編號`
let reDevice = /^[bc]\S+\s+\d+\s+\S+\s+(?:\S+\s+)?\d+,\s*\d+\s/


//reDosDir, DOS格式之資料夾列; 名稱以數字起首且含空白者(`2026 data`), jsftp會把該數字當成大小而截去, 故補上大小欄
let reDosDir = /^(\d\S*\s+\S+\s+<DIR>\s+)(\S.*)$/


//parseRow, 以jsftp之列表解析解析一列, 解析不出回null
function parseRow(s) {
    let row = null
    let fake = { useList: false, system: '', raw: (name, fd, cb) => cb(null, { text: s }) } //只借用其解析, 不連線
    Jsftp.prototype.ls.call(fake, '', (err, files) => {
        row = err || files.length !== 1 ? null : files[0]
    })
    return row
}


//isDot, 是否為`.`或`..`之資料列(其名稱換成一般字元即可解析者)
function isDot(s) {
    if (!/\s\.{1,2}$/.test(s)) {
        return false
    }
    let row = parseRow(s.replace(/\.{1,2}$/, 'x'))
    return row !== null && row.name === 'x'
}


/**
 * 解析FTP列表文字
 *
 * 任一資料列解析不出時拋固定訊息字串；完全相同之兩列(逐字相同之原始列)為同一項目，只留先出現者
 *
 * @param {String} text 輸入列表文字字串
 * @param {Boolean} [isReply=false] 輸入是否為控制連線之回覆(STAT)布林值：其首末之狀態列不是資料列，預設false
 * @returns {Array} 回傳項目陣列，欄位同jsftp之ls
 */
function parseListing(text, isReply = false) {
    let lines = String(text).split(/\r?\n/)
    let last = lines.length - 1
    let kp = new Map() //原始列 → 項目
    lines.forEach((line, i) => {

        //狀態列, 末列為`NNN 文字`
        if (isReply && i === last && /^\d{3}(\s|$)/.test(line)) {
            return
        }

        //部分伺服器於每一列加上`NNN-`
        let hasCode = /^\d{3}-/.test(line)
        let s = (hasCode ? line.slice(4) : line).trim()
        if (s === '' || reTotal.test(s) || reDevice.test(s)) {
            return
        }

        s = s.replace(rePerm, '$1').replace(reDosDir, '$10 $2')
        let row = parseRow(s)
        if (row !== null) {
            if (!kp.has(line)) {
                kp.set(line, row)
            }
            return
        }
        if (isDot(s) || (isReply && i === 0 && hasCode)) { //首列`NNN-文字`為狀態列
            return
        }
        throw msgInvalid
    })
    return [...kp.values()]
}


export default parseListing
