//供unit-time-field測試之子行程: 於父行程以env.TZ指定之時區下呼叫timeField之函數, 以JSON一行輸出
//  用法: node runTimeField.mjs <JSON: { ms: [毫秒數...], listing: [列表時刻字串...], listMs: [直接交給listMs2time之毫秒數...] }>
import { ms2time, listMs2time } from '../../src/timeField.mjs'

let { ms = [], listing = [], listMs = [] } = JSON.parse(process.argv[2])

let out = {
    //offsets, 各毫秒數於本行程時區之getTimezoneOffset(分, 西為正), 供父行程確認env.TZ之歷史偏移確已生效
    offsets: ms.map((v) => new Date(v).getTimezoneOffset()),
    ms: ms.map((v) => ms2time(v)),
    //listing, 同parse-listing以new Date解析列表字串得本機毫秒數
    listing: listing.map((s) => listMs2time(new Date(s).getTime())),
    listMs: listMs.map((v) => listMs2time(v)),
}

process.stdout.write(`${JSON.stringify(out)}\n`)
