//MLST回覆之事實解析(RFC 3659 §7), 本套件讀取MLST事實之單一擁有者(stat/isFile/isFolder與上傳之資料夾、既有檔判斷)
//  資料列為'SP [facts] SP pathname', facts為'名稱=值;'之串列, 值不含';'; 名稱不分大小寫, type之值依ABNF亦不分大小寫
//  只取資料列之facts部分: 狀態列(帶回覆碼者, 如'250-Listing …'、'250 End')與pathname不當作事實


//factsOf, 取一列回覆之事實片段陣列; 寬容資料列帶回覆碼前綴('250- …')與無前導空白者
function factsOf(line) {
    let hasCode = /^\d{3}[- ]/.test(line)
    if (hasCode) {
        line = line.slice(4)
        if (!line.startsWith(' ')) {
            return [] //狀態列
        }
    }
    if (line.startsWith(' ')) {
        line = line.slice(1)
    }
    if (line.startsWith(' ')) {
        return [] //無事實, 其後為pathname
    }
    //facts結束於第一個'; '(其後為pathname)
    let i = line.indexOf('; ')
    let facts = i >= 0 ? line.slice(0, i + 1) : (line.endsWith(';') ? line : '')
    return facts.split(';')
}


/**
 * 解析MLST回覆文字之type與modify事實
 *
 * 缺該事實者回空字串; 同名事實出現多次而值相同者取該值, 值不同者視為無法判定回空字串
 *
 * @param {String} text 輸入MLST回覆文字(多行)
 * @returns {Object} 回傳{ type, modify }, type為小寫
 */
function parseMlst(text) {
    let found = { type: new Set(), modify: new Set() }
    for (let line of String(text).split(/\r?\n/)) {
        for (let fact of factsOf(line)) {
            let j = fact.indexOf('=')
            if (j < 0) {
                continue
            }
            let name = fact.slice(0, j).toLowerCase()
            let value = fact.slice(j + 1)
            if (name === 'type') {
                found.type.add(value.toLowerCase())
            }
            else if (name === 'modify') {
                found.modify.add(value)
            }
        }
    }
    let pick = (s) => (s.size === 1 ? [...s][0] : '')
    return { type: pick(found.type), modify: pick(found.modify) }
}


export default parseMlst
