import crypto from 'crypto'
import isestr from 'wsemi/src/isestr.mjs'


//本模組為SFTP伺服器主機金鑰指紋之格式、解析與比對(單一擁有者, 規則R-CN-07)
//  指紋為OpenSSH格式: 'SHA256:'加上主機公鑰(SSH線上格式之位元組)之SHA-256雜湊之base64, 去除結尾之'=', 同ssh-keygen -lf所列者


//prefix, 指紋之前綴
let prefix = 'SHA256:'


//nBase64, 32位元組之base64去除結尾'='後之字元數
let nBase64 = 43


//digestOf, 主機公鑰(Buffer)之SHA-256雜湊(32位元組之Buffer)
function digestOf(key) {
    return crypto.createHash('sha256').update(key).digest()
}


//format, 雜湊轉為指紋字串
function format(digest) {
    return `${prefix}${digest.toString('base64').replace(/=+$/, '')}`
}


//parse, 指紋字串轉為雜湊, 無效回null; 以重新組出之字串逐字相同為準, 擋下結尾帶'='、base64url字元、夾雜空白與末字元多餘位元不為0者(Buffer解碼會略過而不報錯)
function parse(v) {
    if (!isestr(v) || v.length !== prefix.length + nBase64 || !v.startsWith(prefix)) {
        return null
    }
    let digest = Buffer.from(v.slice(prefix.length), 'base64')
    return format(digest) === v ? digest : null
}


//isMatch, 雜湊是否等於清單中任一者: 逐一以等長比較且不提早結束
function isMatch(digests, digest) {
    let b = false
    for (let d of digests) {
        if (crypto.timingSafeEqual(d, digest)) {
            b = true
        }
    }
    return b
}


let hostKey = {
    digestOf,
    format,
    parse,
    isMatch,
}


export default hostKey
