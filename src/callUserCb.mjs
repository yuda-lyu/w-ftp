import get from 'lodash-es/get.js'
import isfun from 'wsemi/src/isfun.mjs'


//本模組為呼叫使用端所給之觀察類回調(進度回調cbProcess)之單一入口(規則R-DL-11): 下載與上傳(兩協定)之傳輸進度、同步之包裝層皆經此
//  回調為使用端之程式, 不得影響傳輸: 其同步拋錯、與其回傳之rejected promise(async函數拋錯、Promise.reject、thenable之then拋錯或取then拋錯)一律忽略,
//  不中斷傳輸, 不使行程因未捕捉之例外或unhandledRejection(Node預設使行程中止)而中止; 不轉出回調之回傳值
//  本函數為本套件自寫: wsemi若公開同類函數(同步拋錯與rejection皆忽略之安全呼叫; 見sgud/feedback之第29列)後改用


/**
 * 呼叫使用端回調一次, 其同步拋錯與回傳之rejected promise皆忽略
 *
 * 非函數者不呼叫; 回調之回傳值(含promise)不轉出; 回傳為promise或thenable者掛上忽略rejection之處理(取then與呼叫then之拋錯亦忽略)
 *
 * @param {Function} fn 輸入回調函數
 * @param {*} arg 輸入交給回調之單一引數
 */
function callUserCb(fn, arg) {
    if (!isfun(fn)) {
        return
    }
    try {
        let r = fn(arg)
        if (isfun(get(r, 'then'))) { //取then於try內(getter可能拋錯); 回傳為null、undefined、一般值者get得undefined
            Promise.resolve(r).then(null, () => {})
        }
    }
    catch (err) {}
}


export default callUserCb
