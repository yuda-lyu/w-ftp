import fs from 'fs'
import path from 'path'
import assert from 'assert'
import { mock } from 'node:test'
import w from 'wsemi'
import downloadViaTemp from '../src/downloadViaTemp.mjs'
import { genBytes, listDir, recorder, settleWithin, signal, assertFile, deadPid, setTimeoutReal } from './lib/dlTestKit.mjs'


//下載共用流程(downloadViaTemp)之單元測試: 傳輸以替身函數取代(不連任何伺服器), 時間本身為規格者(逾時門檻、重試間隔)以假時鐘驗證, 事件同步以onTrace為準
//規格(使用端需求與主控裁定, 2026-11-26): 先寫暫存、確定完成(傳輸成功且大小相符)才移至目標、舊檔於此之前不動;
//  timeLimit自傳輸開始起計, 到時即reject、中止傳輸、先刪暫存檔名, 其後之背景傳輸結束只清不移; 移動遇占用有界重試; 暫存區之崩潰殘留只清逾24小時且為本套件命名格式者
describe('unit-download-via-temp', function() {

    //fdBase, 測試臨時資料夾(依測試規範放test/_tmp/<案名>/)
    let fdBase = './test/_tmp/unit-download-via-temp'
    let fdOut = `${fdBase}/out`

    //fdTemp, 各案專用之暫存區(同一行程對同一暫存區之殘留清理有最短間隔, 故每案各用一個)
    let fdTemp = ''
    let nSeq = 0

    //TL, 逾時門檻(假時鐘下不實際等待)
    let TL = 5000

    //OLD, 目標既有之舊檔內容
    let OLD = 'OLD-content-must-stay'

    //buf, 逐位元組相異之合成內容(筆數取不整除之數)
    let buf = genBytes(1234, 7)

    //flush, 讓出事件迴圈使已就緒之微任務與I/O回呼先執行(setImmediate不受假時鐘影響)
    let flush = async () => {
        for (let i = 0; i < 5; i++) {
            await new Promise((resolve) => setImmediate(resolve))
        }
    }

    //prepOut, 建立含舊檔之目標資料夾, 回傳目標檔路徑
    let prepOut = (name) => {
        let fd = `${fdOut}/${name}`
        w.fsCleanFolder(fd)
        fs.writeFileSync(`${fd}/t.bin`, OLD, 'utf8')
        return `${fd}/t.bin`
    }

    //run, 以替身傳輸呼叫downloadViaTemp
    let run = (fpLocal, transfer, o = {}) => {
        return downloadViaTemp({
            fpLocal,
            fileSize: buf.length,
            timeLimit: TL,
            fdTempInst: path.resolve(fdTemp),
            optCall: {},
            transfer,
            ...o,
        })
    }

    //writeAll, 傳輸替身: 將內容(預設buf)寫入暫存檔後結束
    let writeAll = (content = buf) => {
        return async (fpTemp) => {
            await fs.promises.writeFile(fpTemp, content)
        }
    }

    //rename之替身, 回傳{ calls }; 依序以errs指定各次呼叫之錯誤碼(null代表放行為真實rename), 超出者放行
    let mockRename = (errs, filter = () => true) => {
        let renameReal = fs.promises.rename
        let st = { calls: 0 }
        mock.method(fs.promises, 'rename', async (a, b) => {
            if (!filter(String(a), String(b))) {
                return renameReal(a, b)
            }
            let code = st.calls < errs.length ? errs[st.calls] : null
            st.calls++
            if (code !== null) {
                let e = new Error('mock')
                e.code = code
                throw e
            }
            return renameReal(a, b)
        })
        return st
    }

    before(function() {
        w.fsDeleteFolder(fdBase)
        w.fsCreateFolder(fdOut)
    })

    beforeEach(function() {
        nSeq++
        fdTemp = `${fdBase}/temp-${nSeq}`
        w.fsCleanFolder(fdTemp)
    })

    afterEach(function() {
        mock.timers.reset()
        mock.restoreAll()
    })

    after(function() {
        w.fsDeleteFolder(fdBase)
    })

    describe('readFdTemp、fdTempOfCall(opt.fdDownloadTemp為寫入目標, 規則R-OPT-03)', function() {

        //規格(跨套件規格輸入參數之檢測機制§4 V4丙、§11〈寫入或刪除目標之路徑opt比照〉, 主控2026-11-30定): 寫入目標之路徑opt, 給了而無效(非字串、空字串、含NUL等)即拒絕(固定訊息、不回顯), undefined與null視為未給而用預設
        let def = './def-dir'
        let msgFd = 'invalid opt.fdDownloadTemp: must be a non-empty string'
        let msgFdNul = 'invalid opt.fdDownloadTemp: must not contain a NUL character'
        let msgFdOf = (v) => (typeof v === 'string' && v.includes('\0') ? msgFdNul : msgFd) //含NUL之字串另有其訊息(wsemi rd.strictPath)
        let msgOpt = 'invalid opt: must be a readable object'

        //bads, 給了而無效之值(含各種非字串、包裝物件、含NUL之字串、不可讀之值之外之函數與symbol)
        let bads = () => [
            ['空字串', ''], ['0', 0], ['false', false], ['123', 123], ['空陣列', []], ['空物件', {}], ['字串陣列', ['x']],
            ['包裝物件', new String('x')], // eslint-disable-line no-new-wrappers
            ['含NUL', 'a\0b'], ['僅NUL', '\0'], ['函數', () => {}], ['symbol', Symbol('s')], ['bigint', 10n],
        ]

        //nonPlains, 非一般物件之opt(12種: 函數、陣列、類別實例、Map、自訂原型之物件、數字、字串、布林、bigint、symbol、已撤銷之Proxy、getPrototypeOf陷阱拋錯之Proxy)
        let nonPlains = () => {
            let pRevoked = Proxy.revocable({}, {})
            pRevoked.revoke()
            let Cls = class {}
            let pTrap = new Proxy({}, {
                getPrototypeOf: () => {
                    throw new Error('proto denied')
                }
            })
            return [
                ['函數', () => {}], ['陣列', []], ['類別實例', new Cls()], ['Map', new Map()], ['自訂原型之物件', Object.create({ x: 1 })],
                ['數字', 123], ['字串', 'abc'], ['布林', true], ['bigint', 10n], ['symbol', Symbol('s')],
                ['已撤銷之Proxy', pRevoked.proxy], ['getPrototypeOf陷阱拋錯之Proxy', pTrap],
            ]
        }

        //getReader, 以opt建立wsemi讀取器(與src同一入口)
        let getReader = (opt) => w.getOptReader('unit', opt)

        it('readFdTemp: 不含NUL之非空字串轉絕對路徑; undefined與null(含鍵不存在)用預設; 預設為./_wftpDownloadTemp', function() {
            assert.strict.deepEqual(downloadViaTemp.readFdTemp(getReader({ fdDownloadTemp: './a/b' }), def), path.resolve('./a/b'))
            assert.strict.deepEqual(downloadViaTemp.fdTempDefault, './_wftpDownloadTemp') //規格(主控裁定1): 預設為cwd相對之./_wftpDownloadTemp
            for (let o of [{}, { fdDownloadTemp: undefined }, { fdDownloadTemp: null }, undefined, null]) {
                assert.strict.ok(downloadViaTemp.readFdTemp(getReader(o), def) === path.resolve(def), `輸入${JSON.stringify(o)}須用預設`)
            }
        })

        it('readFdTemp: 給了而無效(空字串、非字串、包裝物件、含NUL等)即拋固定訊息, 不改用預設, 訊息不含傳入值', function() {
            for (let [label, v] of bads()) {
                let msg = null
                try {
                    downloadViaTemp.readFdTemp(getReader({ fdDownloadTemp: v }), def)
                }
                catch (err) {
                    msg = err.message
                }
                assert.strict.ok(msg === msgFdOf(v), `輸入[${label}]須拋固定訊息`)
            }
            let msg2 = null
            try {
                downloadViaTemp.readFdTemp(getReader({ fdDownloadTemp: 'secret-value\0x' }), def)
            }
            catch (err) {
                msg2 = err.message
            }
            assert.strict.ok(msg2 === msgFdNul && !msg2.includes('secret'), '訊息不得回顯傳入值')
        })

        it('readFdTemp: 鍵讀取拋錯(存取器)與opt非一般物件(函數、陣列、類別實例、Map、原始值、已撤銷之Proxy)即拒', function() {
            let o = {}
            Object.defineProperty(o, 'fdDownloadTemp', {
                enumerable: true,
                get: () => {
                    throw new Error('read denied')
                }
            })
            let msg = null
            try {
                downloadViaTemp.readFdTemp(getReader(o), def)
            }
            catch (err) {
                msg = err.message
            }
            assert.strict.ok(msg === msgFd, '鍵讀取拋錯須拋固定訊息(不洩漏原錯誤)')
            for (let [label, v] of nonPlains()) {
                let msg2 = null
                try {
                    downloadViaTemp.readFdTemp(getReader(v), def)
                }
                catch (err) {
                    msg2 = err.message
                }
                assert.strict.ok(msg2 === msgOpt, `opt為${label}須拋${msgOpt}`)
            }
        })

        it('fdTempOfCall: 單次優先, 未給用實例層級; 無效回{ msg, fd: \'\' }(msg為`<op>: <固定詞彙>`), 不拋錯; opt非一般物件回msg', function() {
            let fdInst = path.resolve('./inst-dir')
            let r = downloadViaTemp.fdTempOfCall({ fdDownloadTemp: './call-dir' }, fdInst, 'ftpDownload')
            assert.strict.deepEqual(r, { msg: '', fd: path.resolve('./call-dir') })
            for (let o of [undefined, null, {}, { fdDownloadTemp: null }, { fdDownloadTemp: undefined }]) {
                assert.strict.deepEqual(downloadViaTemp.fdTempOfCall(o, fdInst, 'ftpDownload'), { msg: '', fd: fdInst })
            }
            for (let [label, v] of bads()) {
                assert.strict.deepEqual(downloadViaTemp.fdTempOfCall({ fdDownloadTemp: v }, fdInst, 'ftpDownload'), { msg: `ftpDownload: ${msgFdOf(v)}`, fd: '' }, `輸入[${label}]`)
            }
            for (let [label, v] of nonPlains()) {
                assert.strict.deepEqual(downloadViaTemp.fdTempOfCall(v, fdInst, 'ftpDownload'), { msg: `ftpDownload: ${msgOpt}`, fd: '' }, `opt為${label}`)
            }
            //一般物件(含原型為null者、Proxy包裝者)照常
            for (let o of [Object.assign(Object.create(null), { fdDownloadTemp: './p-dir' }), new Proxy({ fdDownloadTemp: './p-dir' }, {})]) {
                assert.strict.deepEqual(downloadViaTemp.fdTempOfCall(o, fdInst, 'ftpDownload'), { msg: '', fd: path.resolve('./p-dir') })
            }
        })

        it('syncOptOf: 未給op(syncToRemote)不使用暫存區, 非一般物件之opt各鍵視為未給; 給op(syncToLocal)則fdDownloadTemp給了而無效(含opt非一般物件)拋`<op>: 固定詞彙`字串, 有效者原值轉交', function() {
            let bad = (f) => {
                let r = null
                try {
                    f()
                }
                catch (err) {
                    r = err
                }
                return r
            }
            //未給op: 不拒絕
            assert.strict.deepEqual(downloadViaTemp.syncOptOf({ fdDownloadTemp: '', levelLimit: 2 }), { levelLimit: 2, forceOverwriteWhenSync: undefined, fdDownloadTemp: '', onTrace: undefined })
            assert.strict.deepEqual(downloadViaTemp.syncOptOf(() => {}), { levelLimit: undefined, forceOverwriteWhenSync: undefined, fdDownloadTemp: undefined, onTrace: undefined })
            //給op: 有效或未給
            assert.strict.deepEqual(downloadViaTemp.syncOptOf({ fdDownloadTemp: './a', levelLimit: 2 }, 'ftpSyncToLocal'), { levelLimit: 2, forceOverwriteWhenSync: undefined, fdDownloadTemp: './a', onTrace: undefined })
            for (let o of [undefined, null, {}, { fdDownloadTemp: null }]) {
                assert.strict.deepEqual(downloadViaTemp.syncOptOf(o, 'ftpSyncToLocal').fdDownloadTemp, undefined)
            }
            //給op: 無效
            for (let [label, v] of bads()) {
                assert.strict.ok(bad(() => downloadViaTemp.syncOptOf({ fdDownloadTemp: v }, 'ftpSyncToLocal')) === `ftpSyncToLocal: ${msgFdOf(v)}`, `輸入[${label}]須拋字串`)
            }
            for (let [label, v] of nonPlains()) {
                assert.strict.ok(bad(() => downloadViaTemp.syncOptOf(v, 'ftpSyncToLocal')) === `ftpSyncToLocal: ${msgOpt}`, `opt為${label}`)
                assert.strict.deepEqual(downloadViaTemp.syncOptOf(v), { levelLimit: undefined, forceOverwriteWhenSync: undefined, fdDownloadTemp: undefined, onTrace: undefined }, `未給op時opt為${label}各鍵視為未給`)
            }
            //一般物件(含原型為null者、Proxy包裝者)照常
            for (let o of [Object.assign(Object.create(null), { fdDownloadTemp: './p-dir', levelLimit: 2 }), new Proxy({ fdDownloadTemp: './p-dir', levelLimit: 2 }, {})]) {
                assert.strict.deepEqual(downloadViaTemp.syncOptOf(o, 'ftpSyncToLocal'), { levelLimit: 2, forceOverwriteWhenSync: undefined, fdDownloadTemp: './p-dir', onTrace: undefined })
            }
        })

    })

    describe('opt讀取(經wsemi getOptReader, 規則R-OPT-01)', function() {

        //transferSeen, 傳輸替身: 記錄暫存檔所在資料夾後寫入內容
        let transferSeen = (seen) => {
            return async (fpTemp) => {
                seen.fd = path.dirname(fpTemp)
                await fs.promises.writeFile(fpTemp, buf)
            }
        }

        //optThrow, 以base為底, keys內之鍵為讀取即拋錯之存取器、其餘鍵正常之opt
        let optThrow = (base, keys) => {
            let o = { ...base }
            for (let k of keys) {
                Object.defineProperty(o, k, {
                    enumerable: true,
                    get: () => {
                        throw new Error('read denied')
                    },
                })
            }
            return o
        }

        //fdOptOf, 本檔各案專用之opt.fdDownloadTemp資料夾
        let fdOptOf = (name) => {
            let fd = `${fdBase}/temp-opt-${name}`
            w.fsCleanFolder(fd)
            return fd
        }

        it('opt.onTrace讀取拋錯(其餘鍵正常): 視為未給而不拋錯, 不送事件, 暫存區仍取opt.fdDownloadTemp', async function() {
            let fp = prepOut('o1')
            let fdOpt = fdOptOf('o1')
            let seen = {}
            let r = await settleWithin(run(fp, transferSeen(seen), { optCall: optThrow({ fdDownloadTemp: fdOpt }, ['onTrace']) }), 5000)
            assert.strict.ok(r.ok && r.value === 'ok', '單一鍵讀取拋錯不得使下載失敗') //規格: 讀取拋錯視為未給(輸入參數之檢測機制K3)
            assert.strict.ok(seen.fd === path.resolve(fdOpt), '其餘鍵須照常生效: 暫存區須取opt.fdDownloadTemp')
            assertFile(fp, buf, '目標須為新內容')
        })

        it('opt.fdDownloadTemp讀取拋錯(其餘鍵正常): 為寫入目標, 即拒(固定訊息、不回顯原錯誤), 先於任何寫入, 不呼叫傳輸函數, 不送事件, 舊檔不動(規則R-OPT-03)', async function() {
            let fp = prepOut('o2')
            let rec = recorder()
            let seen = {}
            let r = await settleWithin(run(fp, transferSeen(seen), { optCall: optThrow({ onTrace: rec.onTrace }, ['fdDownloadTemp']) }), 5000)
            assert.strict.ok(r.settled && !r.ok, '單一鍵讀取拋錯須拒絕')
            assert.strict.deepEqual(r.err, 'ftpDownload: invalid opt.fdDownloadTemp: must be a non-empty string') //規格: 寫入目標之路徑opt給了而無效即拒(輸入參數之檢測機制§11), 訊息不含原錯誤
            assert.strict.ok(seen.fd === undefined, '不得呼叫傳輸函數')
            assert.strict.deepEqual(rec.evs, [], '拒絕時不得送事件(未進入暫存區流程)')
            assert.strict.deepEqual(listDir(fdTemp), [], '不得於實例暫存區寫入任何項目')
            assertFile(fp, OLD, '舊檔不動')
        })

        it('opt非物件非函數: undefined、null視為未給(用實例暫存區); 數字、字串、布林、bigint、symbol為非一般物件, 因fdDownloadTemp為嚴格鍵而拒絕(invalid opt: must be a readable object), 先於任何寫入', async function() {
            let n = 0
            for (let v of [undefined, null]) {
                let fp = prepOut(`o3-${n++}`)
                let seen = {}
                let r = await settleWithin(run(fp, transferSeen(seen), { optCall: v }), 5000)
                assert.strict.ok(r.ok && r.value === 'ok', `輸入[${typeof v}]不得使下載失敗`)
                assert.strict.ok(seen.fd === path.resolve(fdTemp), `輸入[${typeof v}]須用實例層級暫存區`)
                assertFile(fp, buf, '目標須為新內容')
            }
            for (let v of [0, 123, 'abc', '', true, false, 10n, Symbol('s')]) {
                let fp = prepOut(`o3-${n++}`)
                let seen = {}
                let r = await settleWithin(run(fp, transferSeen(seen), { optCall: v }), 5000)
                assert.strict.ok(r.settled && !r.ok, `輸入[${typeof v}]須拒絕`)
                assert.strict.deepEqual(r.err, 'ftpDownload: invalid opt: must be a readable object') //規格(§4 V4丙): 有嚴格鍵之入口對非一般物件之opt拒收
                assert.strict.ok(seen.fd === undefined, `輸入[${typeof v}]不得呼叫傳輸函數`)
                assertFile(fp, OLD, '舊檔不動')
            }
            assert.strict.deepEqual(listDir(fdTemp), [], '不得於實例暫存區寫入任何項目')
        })

        it('opt非一般物件(帶fdDownloadTemp與onTrace之函數、陣列、類別實例、Map、自訂原型之物件)或不可讀(已撤銷之Proxy): 因fdDownloadTemp為寫入目標之嚴格鍵而拒絕(V4丙), 不採用其任一鍵、不送事件、不寫入; 一般物件(含原型為null)照常採用', async function() {
            //規格(跨套件規格輸入參數之檢測機制§4 V4, 使用者2026-11-30裁示丙; wsemi 1.9.91 getOptReader): opt須為一般物件(原型為Object.prototype或null), K3例外之嚴格鍵所在之入口對非一般物件之opt拒收`invalid opt: must be a readable object`
            let fdOpt = fdOptOf('o4')
            let rec = recorder()
            let keys = { fdDownloadTemp: fdOpt, onTrace: rec.onTrace }
            let Cls = class {
                constructor() {
                    Object.assign(this, keys)
                }
            }
            let pRevoked = Proxy.revocable({ ...keys }, {})
            pRevoked.revoke()
            let cases = [
                ['函數', Object.assign(() => {}, keys)],
                ['陣列', Object.assign([], keys)],
                ['類別實例', new Cls()],
                ['Map', Object.assign(new Map(Object.entries(keys)), keys)],
                ['自訂原型之物件', Object.assign(Object.create({ x: 1 }), keys)],
                ['已撤銷之Proxy', pRevoked.proxy],
            ]
            let n = 0
            for (let [label, optCall] of cases) {
                let fp = prepOut(`o4-${n++}`)
                let seen = {}
                let r = await settleWithin(run(fp, transferSeen(seen), { optCall }), 5000)
                assert.strict.ok(r.settled && !r.ok, `opt為${label}須拒絕`)
                assert.strict.deepEqual(r.err, 'ftpDownload: invalid opt: must be a readable object', `opt為${label}`)
                assert.strict.ok(seen.fd === undefined, `opt為${label}不得呼叫傳輸函數`)
                assertFile(fp, OLD, '舊檔不動')
            }
            assert.strict.ok(rec.evs.length === 0, 'opt非一般物件時其onTrace不得被呼叫')
            assert.strict.deepEqual(listDir(fdOpt), [])
            assert.strict.deepEqual(listDir(fdTemp), [], '不得於實例暫存區寫入任何項目')
            //對照: 同一組鍵放在一般物件(含原型為null者)時照常採用(證明上列之不採用來自opt之種類而非鍵值)
            for (let optCall of [{ ...keys }, Object.assign(Object.create(null), keys)]) {
                let fp = prepOut(`o4-${n++}`)
                let seen = {}
                let r = await settleWithin(run(fp, transferSeen(seen), { optCall }), 5000)
                assert.strict.ok(r.ok && r.value === 'ok', '一般物件須成功')
                assert.strict.ok(seen.fd === path.resolve(fdOpt), '一般物件之fdDownloadTemp須生效')
            }
            assert.strict.ok(rec.evs.filter((e) => e.type === 'move').length === 2, '一般物件之onTrace須被呼叫(各1次move)')
        })

        it('接線: opt經wsemi getOptReader讀取(只以自有屬性描述子取值、不經get; 讀取之鍵集合恰為onTrace、fdDownloadTemp與debug, opt.debug恰為true時另含funLog)', async function() {
            //規格(規則R-OPT-01; wsemi 1.9.91 getOptReader: 每鍵只經Object.getOwnPropertyDescriptor取一次, Proxy之get、has、ownKeys陷阱不被諮詢; opt.debug必讀、opt.funLog只於debug恰為true時讀)
            //  直接取值(opt.x、lodash get、展開)必經get或ownKeys陷阱, 自寫讀取器不讀debug; 本案以下載全程之陷阱紀錄驗證, 不依賴各鍵之讀取時點
            let trapsOf = async (base) => {
                let tr = { desc: [], other: [] }
                let optCall = new Proxy(base, {
                    getOwnPropertyDescriptor: (t, k) => {
                        tr.desc.push(String(k))
                        return Reflect.getOwnPropertyDescriptor(t, k)
                    },
                    get: (t, k, rcv) => {
                        tr.other.push(`get:${String(k)}`)
                        return Reflect.get(t, k, rcv)
                    },
                    has: (t, k) => {
                        tr.other.push(`has:${String(k)}`)
                        return Reflect.has(t, k)
                    },
                    ownKeys: (t) => {
                        tr.other.push('ownKeys')
                        return Reflect.ownKeys(t)
                    },
                })
                let fp = prepOut('o5')
                let seen = {}
                let r = await settleWithin(run(fp, transferSeen(seen), { optCall }), 5000)
                assert.strict.ok(r.ok && r.value === 'ok', '須成功')
                return { ...tr, fd: seen.fd }
            }
            let setOf = (a) => [...new Set(a)].sort()
            let rec = recorder()
            let fdOpt = fdOptOf('o5')
            let t1 = await trapsOf({ onTrace: rec.onTrace, fdDownloadTemp: fdOpt, other: 1 })
            assert.strict.deepEqual(t1.other, [], '不得經get、has、ownKeys陷阱取值(須經wsemi getOptReader之描述子讀取)')
            assert.strict.deepEqual(setOf(t1.desc), ['debug', 'fdDownloadTemp', 'onTrace'], '讀取之鍵集合須恰為debug(證明經wsemi讀取器)、fdDownloadTemp、onTrace; opt.debug非true時不得讀funLog, 不得讀其他鍵')
            assert.strict.ok(t1.fd === path.resolve(fdOpt), '經描述子取得之fdDownloadTemp須生效')
            assert.strict.deepEqual(rec.evs.map((e) => e.type), ['sweep', 'temp', 'transfer', 'verify', 'move'])
            let t2 = await trapsOf({ debug: true, funLog: () => {} })
            assert.strict.deepEqual(t2.other, [], '不得經get、has、ownKeys陷阱取值')
            assert.strict.deepEqual(setOf(t2.desc), ['debug', 'fdDownloadTemp', 'funLog', 'onTrace'], 'opt.debug恰為true時另讀funLog(由getOptReader接管), 不得讀其他鍵')
        })

        //findOwnReaders, 掃描原始碼中自寫之opt讀取器: 名為readKey/pickOpt/readOpt/optReader之函數或變數, 或「typeof x === 'object' && x !== null」之物件判斷寫法(自寫讀取器之慣用寫法)
        let findOwnReaders = (src) => {
            let hits = []
            let re1 = /(?:\bfunction\s+(?:readKey|pickOpt|readOpt|optReader)\b|\b(?:let|const|var)\s+(?:readKey|pickOpt|readOpt|optReader)\s*=)/g
            let re2 = /typeof\s+(\w+)\s*===\s*'object'\s*&&\s*\1\s*!==\s*null/g
            for (let re of [re1, re2]) {
                for (let m of src.matchAll(re)) {
                    hits.push(m[0])
                }
            }
            return hits
        }

        it('規則R-OPT-01: 本庫src不自寫opt讀取器, downloadViaTemp經wsemi getOptReader取值, 兩協定之同步經syncOptOf取opt之鍵而不展開opt(掃描器先以正例自測)', function() {
            //盲點自測: 掃描器須抓得到自寫讀取器之各種寫法, 且不誤抓一般判斷
            let positives = [
                'function readKey(opt, key) {\n    try {\n        if ((typeof opt === \'object\' && opt !== null) || typeof opt === \'function\') {',
                'function pickOpt(opt, key) {',
                'const readOpt = (opt, key) => opt[key]',
                'let optReader = {}',
                'if (typeof o === \'object\' && o !== null) { return o[k] }',
            ]
            for (let s of positives) {
                assert.strict.ok(findOwnReaders(s).length > 0, `掃描器須抓到自寫讀取器之寫法: ${s.slice(0, 30)}`)
            }
            let negatives = ['let a = typeof x === \'object\'', 'function readKeys() {}', 'let readKeyMap = 1']
            for (let s of negatives) {
                assert.strict.ok(findOwnReaders(s).length === 0, `掃描器不得誤抓: ${s}`)
            }
            //掃描全部src(印出檔數, 為0或偏少即範圍壞了)
            let files = fs.readdirSync('./src').filter((f) => f.endsWith('.mjs'))
            assert.strict.ok(files.length >= 9, `掃描檔數須不少於9(實際${files.length})`)
            let hitsAll = []
            for (let f of files) {
                for (let h of findOwnReaders(fs.readFileSync(`./src/${f}`, 'utf8'))) {
                    hitsAll.push(`${f}: ${h.slice(0, 40)}`)
                }
            }
            assert.strict.ok(hitsAll.length === 0, `src不得自寫opt讀取器: ${hitsAll.join(' | ')}`)
            //接線: downloadViaTemp匯入並使用wsemi getOptReader
            let srcDl = fs.readFileSync('./src/downloadViaTemp.mjs', 'utf8')
            assert.strict.ok(/import getOptReader from 'wsemi\/src\/getOptReader\.mjs'/.test(srcDl), 'downloadViaTemp須匯入wsemi getOptReader')
            assert.strict.ok((srcDl.match(/getOptReader\('w-ftp downloadViaTemp', \w+\)/g) || []).length === 1, 'onTrace須經getOptReader讀取(traceOf)')
            assert.strict.ok((srcDl.match(/getOptReader\('w-ftp download', optCall\)/g) || []).length === 2, 'fdDownloadTemp與單次設定之快照須經getOptReader讀取(fdTempOfCall、optOfCall, 單次呼叫)')
            assert.strict.ok((srcDl.match(/getOptReader\('w-ftp sync', opt\)/g) || []).length === 1, '同步之opt須經getOptReader讀取(syncOptOf)')
            assert.strict.ok(!/resolveFdTemp/.test(srcDl), '不得保留舊之寬鬆解析函數resolveFdTemp(原則14不留相容)')
            //接線: 兩協定之syncToLocal、syncToRemote以syncOptOf取opt之鍵, 不展開opt(各檔數釘住; 行為另由api-sync-opt-read逐站驗證); syncToLocal給操作名稱使fdDownloadTemp嚴格讀取(規則R-OPT-03)
            //  FTP於排隊前(呼叫當下)取opt之鍵, 輪到時才交給同步函數
            let useds = {
                'CoreFTP.mjs': [/\{ \.\.\.o, fdDownloadTemp, ftpLs: syncLs\('ftpSyncToLocal'\), ftpDownload\b/g, /\{ \.\.\.o, ftpLs: syncLs\('ftpSyncToRemote'\), ftpUpload\b/g],
                'CoreSFTP.mjs': [/\{ \.\.\.downloadViaTemp\.syncOptOf\(opt, 'ftpSyncToLocal'\), ftpLs, ftpDownload\b/g, /\{ \.\.\.downloadViaTemp\.syncOptOf\(opt\), ftpLs, ftpUpload\b/g],
            }
            for (let f of ['CoreFTP.mjs', 'CoreSFTP.mjs']) {
                let s = fs.readFileSync(`./src/${f}`, 'utf8')
                assert.strict.ok((s.match(/downloadViaTemp\.syncOptOf\(opt, 'ftpSyncToLocal'\)/g) || []).length === 1, `${f}之syncToLocal須以syncOptOf(opt, 'ftpSyncToLocal')取opt之鍵`)
                assert.strict.ok((s.match(/downloadViaTemp\.syncOptOf\(opt\)/g) || []).length === 1, `${f}之syncToRemote須以syncOptOf(opt)取opt之鍵`)
                assert.strict.deepEqual(useds[f].map((re) => (s.match(re) || []).length), [1, 1], `${f}須把所取之鍵交給同步函數`)
                assert.strict.ok((s.match(/\.\.\.opt\b/g) || []).length === 0, `${f}不得展開opt`)
            }
        })

    })

    describe('流程與移動', function() {

        it('成功: 內容由暫存區改名取代舊檔, 事件依序sweep,temp,transfer,verify,move', async function() {
            let fp = prepOut('u1')
            let rec = recorder()
            let r = await run(fp, writeAll(), { optCall: { onTrace: rec.onTrace } })
            assert.strict.deepEqual(r, 'ok')
            assertFile(fp, buf, '目標須為新內容')
            assert.strict.deepEqual(rec.evs.map((e) => e.type), ['sweep', 'temp', 'transfer', 'verify', 'move'])
            assert.strict.deepEqual(rec.evs.find((e) => e.type === 'verify'), { type: 'verify', ok: true, size: buf.length, sizeRemote: buf.length })
            assert.strict.deepEqual(listDir(fdTemp), [])
            assert.strict.deepEqual(listDir(path.dirname(fp)), ['t.bin'])
        })

        it('遠端為空檔(大小0): 成功, 目標為空檔', async function() {
            let fp = prepOut('u1e')
            let r = await run(fp, writeAll(Buffer.alloc(0)), { fileSize: 0 })
            assert.strict.deepEqual(r, 'ok')
            assertFile(fp, Buffer.alloc(0), '目標須為空檔')
        })

        it('傳輸中暫存檔存在於暫存區, 目標舊檔不動; 傳輸函數拋出同步錯誤或reject: 原錯誤reject, 暫存清除, 舊檔不動', async function() {
            let fp = prepOut('u2')
            let seen = null
            let r = await settleWithin(run(fp, async (fpTemp) => {
                seen = { temp: listDir(fdTemp).length, target: fs.readFileSync(fp, 'utf8') }
                throw new Error('boom')
            }), 5000)
            assert.strict.deepEqual(seen, { temp: 1, target: OLD }) //規格: 先寫暫存區, 舊檔不動
            assert.strict.ok(r.err instanceof Error && r.err.message === 'boom', '須以傳輸之原錯誤reject')
            assertFile(fp, OLD, '目標須為舊檔')
            assert.strict.deepEqual(listDir(fdTemp), [])
            let r2 = await settleWithin(run(fp, () => {
                throw new Error('sync boom')
            }), 5000)
            assert.strict.ok(r2.err instanceof Error && r2.err.message === 'sync boom', '同步拋錯亦須reject')
            assertFile(fp, OLD, '目標須為舊檔')
            assert.strict.deepEqual(listDir(fdTemp), [])
        })

        it('大小不符(少一位元組、多一位元組): reject寫明大小, 暫存清除, 舊檔不動', async function() {
            let fp = prepOut('u3')
            for (let content of [buf.subarray(0, buf.length - 1), Buffer.concat([buf, Buffer.from([1])])]) {
                let rec = recorder()
                let r = await settleWithin(run(fp, writeAll(content), { optCall: { onTrace: rec.onTrace } }), 5000)
                assert.strict.deepEqual(r.err, `ftpDownload: downloaded size[${content.length}] does not match remote size[${buf.length}], fpLocal is not changed`)
                assert.strict.deepEqual(rec.evs.some((e) => e.type === 'move'), false)
                assertFile(fp, OLD, '目標須為舊檔')
                assert.strict.deepEqual(listDir(fdTemp), [])
            }
        })

        it('傳輸端回報之遠端大小(開檔後所得): 與先前查得者不同即以該大小拒絕; 相同、未回報或非整數者只核對先前查得者', async function() {
            for (let [k, r, ok] of [['more', buf.length + 1, false], ['less', buf.length - 1, false], ['zero', 0, false], ['same', buf.length, true], ['none', undefined, true], ['str', '5', true], ['nan', NaN, true]]) {
                let fp = prepOut(`size-open-${k}`)
                let rec = recorder()
                let v = await settleWithin(run(fp, async (fpTemp) => {
                    await writeAll()(fpTemp)
                    return r
                }, { optCall: { onTrace: rec.onTrace } }), 5000)
                assert.strict.deepEqual([v.settled, v.ok, v.err], [true, ok, ok ? null : `ftpDownload: downloaded size[${buf.length}] does not match remote size[${r}], fpLocal is not changed`], k)
                assert.strict.deepEqual(rec.evs.filter((e) => e.type === 'verify'), [{ type: 'verify', ok, size: buf.length, sizeRemote: ok ? buf.length : r }], k)
                assertFile(fp, ok ? buf : OLD, k)
                assert.strict.deepEqual(listDir(fdTemp), [], k)
            }
        })

        it('暫存區無法建立(其路徑為既有檔案): reject, 不呼叫傳輸函數, 舊檔不動', async function() {
            let fp = prepOut('u4')
            let fdBad = `${fdBase}/bad-temp`
            fs.writeFileSync(fdBad, 'file', 'utf8')
            let nCall = 0
            let rec = recorder()
            let r = await settleWithin(run(fp, async () => {
                nCall++
            }, { fdTempInst: path.resolve(fdBad), optCall: { onTrace: rec.onTrace } }), 5000)
            assert.strict.ok(typeof r.err === 'string' && r.err.startsWith('ftpDownload: can not create a temporary file in fdDownloadTemp ('), `訊息不符: ${String(r.err)}`)
            assert.strict.deepEqual(nCall, 0)
            assert.strict.deepEqual(rec.evs.find((e) => e.type === 'temp'), { type: 'temp', act: 'create', ok: false })
            assertFile(fp, OLD, '目標須為舊檔')
            fs.unlinkSync(fdBad)
        })

        it('單次呼叫之opt為已撤銷之Proxy(讀取即拋錯): 視為未給, 不拋錯, 用實例層級暫存區', async function() {
            let fp = prepOut('u5')
            let p = new Proxy({}, {
                get: () => {
                    throw new Error('revoked')
                },
            })
            let r = await run(fp, writeAll(), { optCall: p })
            assert.strict.deepEqual(r, 'ok')
            assertFile(fp, buf, '目標須為新內容')
        })

        it('跨磁碟(rename回EXDEV): 先複製至目標同資料夾暫存名, 再改名遇占用(EBUSY)重試1次後成功; 兩處皆無殘檔', async function() {
            let fp = prepOut('u6')
            let st = mockRename(['EXDEV', 'EBUSY'])
            let rec = recorder()
            let r = await settleWithin(run(fp, writeAll(), { optCall: { onTrace: rec.onTrace } }), 5000)
            assert.strict.deepEqual(r.ok, true, String(r.err))
            assert.strict.deepEqual(st.calls, 3) //暫存區→目標(EXDEV), 同資料夾暫存名→目標(EBUSY, EBUSY後成功)
            assert.strict.deepEqual(rec.evs.filter((e) => e.type === 'retry'), [{ type: 'retry', n: 1, code: 'EBUSY' }])
            assert.strict.deepEqual(rec.evs.find((e) => e.type === 'move'), { type: 'move', mode: 'copy' })
            assertFile(fp, buf, '目標須為新內容')
            assert.strict.deepEqual(listDir(path.dirname(fp)), ['t.bin'])
            assert.strict.deepEqual(listDir(fdTemp), [])
        })

        it('跨磁碟且同資料夾改名遇非占用錯誤(ENOSPC): 不重試, 刪除目標同資料夾暫存名與暫存檔, reject, 舊檔不動', async function() {
            let fp = prepOut('u7')
            let st = mockRename(['EXDEV', 'ENOSPC'])
            let rec = recorder()
            let r = await settleWithin(run(fp, writeAll(), { optCall: { onTrace: rec.onTrace } }), 5000)
            assert.strict.deepEqual(r.err, 'ftpDownload: can not move the downloaded file to fpLocal (ENOSPC), fpLocal is not changed')
            assert.strict.deepEqual(st.calls, 2)
            assert.strict.deepEqual(rec.evs.some((e) => e.type === 'retry'), false)
            assertFile(fp, OLD, '目標須為舊檔')
            assert.strict.deepEqual(listDir(path.dirname(fp)), ['t.bin'])
            assert.strict.deepEqual(listDir(fdTemp), [])
        })

        it('改名重試之間隔為200毫秒乘嘗試次數(假時鐘): 第1次失敗後等200, 第2次失敗後等400; 用盡共5次嘗試後reject, 暫存清除, 舊檔不動', async function() {
            let fp = prepOut('u8')
            let st = mockRename(['EBUSY', 'EPERM', 'EBUSY', 'EACCES', 'EBUSY'])
            let rec = recorder()
            let sg = signal()
            mock.timers.enable({ apis: ['setTimeout'] })
            let p = run(fp, async (fpTemp) => {
                await fs.promises.writeFile(fpTemp, buf)
                sg.fire()
            }, { optCall: { onTrace: rec.onTrace } })
            let pr = settleWithin(p, 20000)
            await sg.wait()
            await rec.wait((e) => e.type === 'retry' && e.n === 1) //第1次失敗, 進入等待200
            assert.strict.deepEqual(st.calls, 1)
            mock.timers.tick(199)
            await flush()
            assert.strict.deepEqual(st.calls, 1, '未滿200毫秒不得再嘗試')
            mock.timers.tick(1)
            await rec.wait((e) => e.type === 'retry' && e.n === 2) //第2次失敗, 進入等待400
            assert.strict.deepEqual(st.calls, 2)
            mock.timers.tick(399)
            await flush()
            assert.strict.deepEqual(st.calls, 2, '未滿400毫秒不得再嘗試')
            mock.timers.tick(1)
            await rec.wait((e) => e.type === 'retry' && e.n === 3)
            mock.timers.tick(600)
            await rec.wait((e) => e.type === 'retry' && e.n === 4)
            mock.timers.tick(800) //第5次嘗試(最後一次)失敗即用盡
            let r = await pr
            assert.strict.deepEqual(r.err, 'ftpDownload: can not move the downloaded file to fpLocal (EBUSY), fpLocal is not changed')
            assert.strict.deepEqual(st.calls, 5) //規格(主控裁定8): 有界
            assert.strict.deepEqual(rec.evs.filter((e) => e.type === 'retry').map((e) => e.code), ['EBUSY', 'EPERM', 'EBUSY', 'EACCES'])
            assertFile(fp, OLD, '目標須為舊檔')
            assert.strict.deepEqual(listDir(fdTemp), [])
        })

        it('改名遇非占用錯誤(ENOENT): 不重試即reject', async function() {
            let fp = prepOut('u9')
            let st = mockRename(['ENOENT'])
            let rec = recorder()
            let r = await settleWithin(run(fp, writeAll(), { optCall: { onTrace: rec.onTrace } }), 5000)
            assert.strict.deepEqual(r.err, 'ftpDownload: can not move the downloaded file to fpLocal (ENOENT), fpLocal is not changed')
            assert.strict.deepEqual(st.calls, 1)
            assert.strict.deepEqual(rec.evs.some((e) => e.type === 'retry'), false)
            assertFile(fp, OLD, '目標須為舊檔')
        })

        it('目標為既有資料夾: 傳輸前即reject(不呼叫傳輸函數、不建立暫存檔), 資料夾不動', async function() {
            let fd = `${fdOut}/u10`
            w.fsCleanFolder(fd)
            w.fsCreateFolder(`${fd}/t.bin`)
            fs.writeFileSync(`${fd}/t.bin/keep.txt`, 'keep', 'utf8')
            let nCall = 0
            let rec = recorder()
            let r = await settleWithin(run(`${fd}/t.bin`, async () => {
                nCall++
            }, { optCall: { onTrace: rec.onTrace } }), 5000)
            assert.strict.deepEqual(r.err, 'ftpDownload: fpLocal is a directory, fpLocal is not changed')
            assert.strict.deepEqual(nCall, 0) //省去整檔傳輸
            assert.strict.deepEqual(rec.evs, [])
            assert.strict.deepEqual(fs.readFileSync(`${fd}/t.bin/keep.txt`, 'utf8'), 'keep')
            assert.strict.deepEqual(listDir(fdTemp), [])
        })

        it('目標為指向資料夾之連結(junction): 跟進判定, 傳輸前即reject(不呼叫傳輸函數), 指向處不動', async function() {
            let fd = `${fdOut}/u10j`
            w.fsCleanFolder(fd)
            let fdReal = path.resolve(`${fd}/real`)
            w.fsCreateFolder(fdReal)
            fs.writeFileSync(`${fdReal}/keep.txt`, 'keep', 'utf8')
            let fpLink = `${fd}/t.bin`
            fs.symlinkSync(fdReal, fpLink, 'junction')
            try {
                let nCall = 0
                let r = await settleWithin(run(fpLink, async () => {
                    nCall++
                }), 5000)
                assert.strict.deepEqual(r.err, 'ftpDownload: fpLocal is a directory, fpLocal is not changed')
                assert.strict.deepEqual(nCall, 0)
                assert.strict.deepEqual(fs.readFileSync(`${fdReal}/keep.txt`, 'utf8'), 'keep')
                assert.strict.deepEqual(listDir(fdTemp), [])
            }
            finally {
                //只拆連結本身, 不得遞迴刪入指向處
                if (process.platform === 'win32') {
                    fs.rmdirSync(fpLink)
                }
                else {
                    fs.unlinkSync(fpLink)
                }
            }
        })

        it('傳輸期間目標變為資料夾: 移動時EISDIR, 不重試, 暫存清除, 該資料夾不動', async function() {
            let fp = prepOut('u11')
            let st = mockRename([])
            let rec = recorder()
            let r = await settleWithin(run(fp, async (fpTemp) => {
                await fs.promises.writeFile(fpTemp, buf)
                fs.unlinkSync(fp) //傳輸期間舊檔被換成同名資料夾
                fs.mkdirSync(fp)
                fs.writeFileSync(`${fp}/keep.txt`, 'keep', 'utf8')
            }, { optCall: { onTrace: rec.onTrace } }), 5000)
            assert.strict.deepEqual(r.err, 'ftpDownload: can not move the downloaded file to fpLocal (EISDIR), fpLocal is not changed')
            assert.strict.deepEqual(st.calls, 0)
            assert.strict.deepEqual(rec.evs.some((e) => e.type === 'retry'), false)
            assert.strict.deepEqual(fs.readFileSync(`${fp}/keep.txt`, 'utf8'), 'keep')
            assert.strict.deepEqual(listDir(fdTemp), [])
        })

        it('目標檔名很長(245字元, 暫存名不截短會超過255): 暫存名基底截短, 下載成功; 跨磁碟之目標同資料夾暫存名亦然', async function() {
            let fd = `${fdOut}/u12`
            w.fsCleanFolder(fd)
            let name = `${'長'.repeat(40)}${'a'.repeat(125)}.bin` //約245位元組以上之檔名之一(含中文, 以位元組計超過暫存名上限)
            let nameAscii = `${'b'.repeat(240)}.bin`
            let nameAstral = `aaa${'𠮷'.repeat(60)}.bin` //每字4位元組(代理對); 前綴3位元組使150位元組之界線落在代理對中間(以UTF-16單位截短即會切壞), 截短不得切到字元中間
            for (let nm of [name, nameAscii, nameAstral]) {
                let fp = `${fd}/${nm}`
                let names = []
                let rec = recorder()
                let r = await settleWithin(run(fp, async (fpTemp) => {
                    names.push(path.basename(fpTemp))
                    await fs.promises.writeFile(fpTemp, buf)
                }, { optCall: { onTrace: rec.onTrace } }), 5000)
                assert.strict.deepEqual(r.ok, true, `長檔名須可下載: ${String(r.err)}`) //暫存名過長會ENAMETOOLONG
                assert.strict.ok(names.length === 1 && Buffer.byteLength(names[0], 'utf8') <= 255 && /\.\d+\.[0-9A-Za-z]{8}\.part$/.test(names[0]), `暫存檔名不符: ${names}`)
                assert.strict.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(names[0]), '暫存檔名不得含孤立之代理字元(截短切到字元中間)')
                if (nm === nameAscii) {
                    assert.strict.ok(names[0].startsWith(`${'b'.repeat(149)}.`), `基底須截短至149位元組(規則R-DL-04): ${names[0]}`)
                }
                assertFile(fp, buf, '目標須為新內容')
            }

            //跨磁碟
            let fpX = `${fd}/${nameAscii}`
            let namesStage = []
            let renameReal = fs.promises.rename
            let n = 0
            mock.method(fs.promises, 'rename', async (a, b) => {
                n++
                if (n === 1) {
                    let e = new Error('mock')
                    e.code = 'EXDEV'
                    throw e
                }
                namesStage.push(path.basename(String(a)))
                return renameReal(a, b)
            })
            let r2 = await settleWithin(run(fpX, writeAll()), 5000)
            assert.strict.deepEqual(r2.ok, true, `跨磁碟長檔名須可下載: ${String(r2.err)}`)
            assert.strict.ok(namesStage.length === 1 && Buffer.byteLength(namesStage[0], 'utf8') <= 255, `目標同資料夾暫存名不符: ${namesStage}`)
            assert.strict.ok(namesStage[0].startsWith(`${'b'.repeat(150)}.`), `目標同資料夾暫存名之基底上限150位元組: ${namesStage}`)
        })

        //refStem, 新舊對拍之參考算法(改版前之自寫實作): 不超過max位元組者原樣, 否則逐碼點自尾端移除(至少留1碼點)
        let refStem = (name, max) => {
            if (Buffer.byteLength(name, 'utf8') <= max) {
                return name
            }
            let cs = Array.from(name)
            while (cs.length > 1 && Buffer.byteLength(cs.join(''), 'utf8') > max) {
                cs.pop()
            }
            return cs.join('')
        }

        it('暫存名基底截短(tempStem)逐值同改版前之逐碼點算法(規則R-DL-04、R-UL-01): 上限149、150(預設)與各字元類之恰等於上限、上限±1、孤立代理碼元、組合字元、極長', function() {
            //各字元類以ASCII補齊至位元組數149±2, 界線分別落在尾端與多位元組字元上
            let names = ['', 'a', '中'.repeat(50), '中'.repeat(1000), 'a'.repeat(1000), '👨‍👩‍👧'.repeat(20)]
            for (let u of ['a', '中', '𠮷', '😀', '\uD800', '\uDC00', 'é', '‍']) {
                for (let target of [147, 148, 149, 150, 151, 152]) {
                    let k = Math.floor(target / Buffer.byteLength(u))
                    let pad = target - k * Buffer.byteLength(u)
                    names.push(u.repeat(k) + 'a'.repeat(pad), 'a'.repeat(pad) + u.repeat(k))
                }
            }
            let nCut = 0
            for (let name of names) {
                for (let max of [149, 150]) {
                    let exp = refStem(name, max)
                    if (exp !== name) {
                        nCut++
                    }
                    assert.strict.equal(downloadViaTemp.tempStem(name, max), exp, `max=${max} name=${JSON.stringify(name.slice(0, 8))}… bytes=${Buffer.byteLength(name)}`)
                }
                assert.strict.equal(downloadViaTemp.tempStem(name), refStem(name, 150), `預設上限 name=${JSON.stringify(name.slice(0, 8))}…`)
            }
            assert.strict.ok(nCut > 50, `須有足量之截短案(實際${nCut})`)
        })

        it('保留暫存檔名失敗: 連續遇名稱已存在(EEXIST)至多嘗試5次即reject; 遇其他錯誤(EACCES)不重試; 皆不呼叫傳輸函數, 舊檔不動', async function() {
            let fp = prepOut('u13')
            let openReal = fs.openSync
            for (let [code, nExp] of [['EEXIST', 5], ['EACCES', 1]]) {
                let nTry = 0
                mock.method(fs, 'openSync', (p, flags, ...args) => {
                    if (flags === 'wx') {
                        nTry++
                        let e = new Error('mock')
                        e.code = code
                        throw e
                    }
                    return openReal(p, flags, ...args)
                })
                let nCall = 0
                let r = await settleWithin(run(fp, async () => {
                    nCall++
                }), 5000)
                mock.restoreAll()
                assert.strict.deepEqual(r.err, `ftpDownload: can not create a temporary file in fdDownloadTemp (${code}), fpLocal is not changed`)
                assert.strict.deepEqual(nTry, nExp, code) //EEXIST有界, 其他錯誤不重試
                assert.strict.deepEqual(nCall, 0)
                assertFile(fp, OLD, '目標須為舊檔')
            }
        })

        it('目標檔名含暫存名前綴不收之字元(DEL): 暫存檔名基底該字元改為_, 仍為可辨識之暫存名格式, 下載成功', async function() {
            let fd = `${fdOut}/u15`
            w.fsCleanFolder(fd)
            let fp = `${fd}/a\u007fb.bin`
            let names = []
            let r = await settleWithin(run(fp, async (fpTemp) => {
                names.push(path.basename(fpTemp))
                await fs.promises.writeFile(fpTemp, buf)
            }), 5000)
            assert.strict.deepEqual(r.ok, true, `須可下載: ${String(r.err)}`)
            //前綴整個被丟棄時檔名為<行程id>.<隨機碼>.part, 不合暫存名格式, 崩潰殘留清理(sweepStale)認不出
            assert.strict.ok(names.length === 1 && /^a_b\.bin\.\d+\.[0-9A-Za-z]{8}\.part$/.test(names[0]), `暫存檔名不符: ${JSON.stringify(names)}`)
            assertFile(fp, buf, '目標須為新內容')
        })

        it('目標檔名含資料流語法之:: Windows上仍於移至目標時以(EINVAL)reject, 暫存區與目標資料夾皆無殘留; 其他平台暫存名改為_而下載成功', async function() {
            let fd = `${fdOut}/u17`
            for (let [nm, stem] of [['a:b.bin', 'a_b.bin'], [':ab.bin', '_ab.bin']]) {
                w.fsCleanFolder(fd)
                w.fsCleanFolder(fdTemp)
                let names = []
                let r = await settleWithin(run(`${fd}/${nm}`, async (fpTemp) => {
                    names.push(path.basename(fpTemp))
                    await fs.promises.writeFile(fpTemp, buf)
                }), 5000)
                assert.strict.ok(names.length === 1 && names[0].startsWith(`${stem}.`) && /\.\d+\.[0-9A-Za-z]{8}\.part$/.test(names[0]), `暫存檔名不符(${nm}): ${JSON.stringify(names)}`)
                if (process.platform === 'win32') {
                    assert.strict.deepEqual(r.err, 'ftpDownload: can not move the downloaded file to fpLocal (EINVAL), fpLocal is not changed', nm)
                    assert.strict.deepEqual(listDir(fdTemp), [], '暫存區不得有殘留')
                    assert.strict.deepEqual(listDir(fd), [], '目標資料夾不得有殘留')
                }
                else {
                    assert.strict.deepEqual(r.ok, true, String(r.err))
                }
            }
        })

        it('目標檔名含Windows不可用之字元: Windows上於傳輸前reject且暫存區與目標資料夾皆無殘留; 其他平台暫存名改為_而下載成功', async function() {
            let fd = `${fdOut}/u16`
            for (let nm of ['a?b.bin', 'a*b.bin']) {
                w.fsCleanFolder(fd)
                w.fsCleanFolder(fdTemp)
                let names = []
                let r = await settleWithin(run(`${fd}/${nm}`, async (fpTemp) => {
                    names.push(path.basename(fpTemp))
                    await fs.promises.writeFile(fpTemp, buf)
                }), 5000)
                if (process.platform === 'win32') {
                    assert.strict.deepEqual(r.err, 'ftpDownload: can not create a temporary file in fdDownloadTemp (ENOENT), fpLocal is not changed', nm)
                    assert.strict.deepEqual(names, [], `不得開始傳輸: ${nm}`)
                    assert.strict.deepEqual(listDir(fdTemp), [], `暫存區不得有殘留: ${nm}`)
                    assert.strict.deepEqual(listDir(fd), [], `目標資料夾不得有殘留: ${nm}`)
                }
                else {
                    assert.strict.deepEqual(r.ok, true, `${nm}: ${String(r.err)}`)
                    assert.strict.ok(names.length === 1 && /^a_b\.bin\.\d+\.[0-9A-Za-z]{8}\.part$/.test(names[0]), `暫存檔名不符: ${JSON.stringify(names)}`)
                }
            }
        })

        it('跨磁碟複製失敗: 非同名已存在(ENOSPC)時刪除複製殘檔; 同名已存在(EEXIST)時該檔非本次建立, 不刪; 皆reject且舊檔不動', async function() {
            let fp = prepOut('u14')
            let copyReal = fs.promises.copyFile
            let stagePath = ''
            mockRename(['EXDEV'])
            mock.method(fs.promises, 'copyFile', async (src, dest, flags) => {
                stagePath = String(dest)
                await copyReal(src, dest, flags) //已寫出部分內容之殘檔
                let e = new Error('mock')
                e.code = 'ENOSPC'
                throw e
            })
            let r = await settleWithin(run(fp, writeAll()), 5000)
            assert.strict.deepEqual(r.err, 'ftpDownload: can not move the downloaded file to fpLocal (ENOSPC), fpLocal is not changed')
            assert.strict.deepEqual(fs.existsSync(stagePath), false, '複製殘檔須刪除')
            assertFile(fp, OLD, '目標須為舊檔')
            assert.strict.deepEqual(listDir(fdTemp), [])
            mock.restoreAll()
            mockRename(['EXDEV'])
            mock.method(fs.promises, 'copyFile', async (src, dest) => {
                stagePath = String(dest)
                fs.writeFileSync(dest, 'foreign', 'utf8')
                let e = new Error('mock')
                e.code = 'EEXIST'
                throw e
            })
            let r2 = await settleWithin(run(fp, writeAll()), 5000)
            assert.strict.deepEqual(r2.err, 'ftpDownload: can not move the downloaded file to fpLocal (EEXIST), fpLocal is not changed')
            assert.strict.deepEqual(fs.readFileSync(stagePath, 'utf8'), 'foreign', '非本次建立之同名檔不得被刪')
            assertFile(fp, OLD, '目標須為舊檔')
            fs.unlinkSync(stagePath)
        })

    })

    describe('逾時(假時鐘)', function() {

        it('逾時門檻為timeLimit: 差1毫秒不逾時, 到時即reject、呼叫中止函數、先刪暫存檔名; 其後背景傳輸結束只清不移, 舊檔不動', async function() {
            let fp = prepOut('t1')
            let rec = recorder()
            let sg = signal()
            let ctlSaved = null
            let nAbort = 0
            let fnFinish = null
            mock.timers.enable({ apis: ['setTimeout'] })
            let state = { settled: false }
            let p = run(fp, (fpTemp, ctl) => {
                ctlSaved = ctl
                ctl.setAbort(() => {
                    nAbort++
                })
                sg.fire()
                return new Promise((resolve) => {
                    fnFinish = async () => {
                        await fs.promises.writeFile(fpTemp, buf) //逾時後才寫入(重建暫存檔名), 模擬背景傳輸續行
                        resolve()
                    }
                })
            }, { optCall: { onTrace: rec.onTrace } })
            p.then(() => {
                state.settled = true
            }, () => {
                state.settled = true
            })
            await sg.wait()
            assert.strict.deepEqual(ctlSaved.active(), true)
            assert.strict.deepEqual(listDir(fdTemp).length, 1)
            mock.timers.tick(TL - 1)
            await flush()
            assert.strict.deepEqual(state.settled, false, '差1毫秒不得逾時')
            assert.strict.deepEqual(rec.evs.some((e) => e.type === 'timeout'), false)
            mock.timers.tick(1)
            let r = await settleWithin(p, 5000)
            assert.strict.deepEqual(r.err, `ftpDownload timeout[${TL}]`) //規格: 逾時訊息沿用
            assert.strict.deepEqual(rec.evs.filter((e) => e.type === 'timeout'), [{ type: 'timeout', timeLimit: TL, stage: 'transfer' }])
            assert.strict.deepEqual(nAbort, 1) //規格: 逾時中止傳輸(FTP銷毀數據socket)
            assert.strict.deepEqual(ctlSaved.active(), false) //逾時後進度回呼不再通知之依據
            assert.strict.deepEqual(listDir(fdTemp), []) //逾時當下即刪除暫存檔名
            assertFile(fp, OLD, '目標須為舊檔')

            //背景傳輸其後完成: 只清不移
            await fnFinish()
            await rec.wait((e) => e.type === 'transfer' && e.late === true)
            await rec.wait((e) => e.type === 'temp' && e.act === 'remove')
            assert.strict.deepEqual(rec.evs.some((e) => e.type === 'move'), false) //規格: 逾時後之背景傳輸不得移至目標
            assert.strict.deepEqual(listDir(fdTemp), [])
            assertFile(fp, OLD, '目標須為舊檔')
        })

        it('傳輸於時限內結束: 計時器即清除(其後再久亦無逾時事件), 中止函數不被呼叫', async function() {
            let fp = prepOut('t2')
            let rec = recorder()
            let nAbort = 0
            mock.timers.enable({ apis: ['setTimeout'] })
            let r = await run(fp, async (fpTemp, ctl) => {
                ctl.setAbort(() => {
                    nAbort++
                })
                await fs.promises.writeFile(fpTemp, buf)
            }, { optCall: { onTrace: rec.onTrace } })
            assert.strict.deepEqual(r, 'ok')
            mock.timers.tick(TL * 3)
            await flush()
            assert.strict.deepEqual(rec.evs.some((e) => e.type === 'timeout'), false) //規格: 計時器於傳輸結束時清除
            assert.strict.deepEqual(nAbort, 0)
            assertFile(fp, buf, '目標須為新內容')
        })

        it('timeLimit超過計時器上限(Node會把過大之延遲當作1毫秒而立即觸發): 以上限為準, 不立即逾時, 傳輸與階段計時於時限內結束皆成功', async function() {
            let fp = prepOut('t4')
            let rec = recorder()
            let r = await settleWithin(run(fp, async (fpTemp) => {
                await new Promise((resolve) => setTimeoutReal(resolve, 30)) //真實計時器: 若逾時計時器被當作1毫秒, 必先於此觸發
                await fs.promises.writeFile(fpTemp, buf)
            }, { timeLimit: 1e12, optCall: { onTrace: rec.onTrace } }), 5000)
            assert.strict.deepEqual(r.ok, true, `不得立即逾時: ${String(r.err)}`)
            assert.strict.deepEqual(rec.evs.some((e) => e.type === 'timeout'), false)
            assertFile(fp, buf, '目標須為新內容')
            let v = await settleWithin(downloadViaTemp.withTimeLimit({
                run: async () => {
                    await new Promise((resolve) => setTimeoutReal(resolve, 30))
                    return 'v2'
                },
                timeLimit: 1e12,
                stage: 'stat',
            }), 5000)
            assert.strict.deepEqual(v.value, 'v2')
        })

        it('中止函數拋錯不影響逾時結果', async function() {
            let fp = prepOut('t3')
            let sg = signal()
            mock.timers.enable({ apis: ['setTimeout'] })
            let p = run(fp, (fpTemp, ctl) => {
                ctl.setAbort(() => {
                    throw new Error('abort fails')
                })
                sg.fire()
                return new Promise(() => {})
            })
            await sg.wait()
            mock.timers.tick(TL)
            let r = await settleWithin(p, 5000)
            assert.strict.deepEqual(r.err, `ftpDownload timeout[${TL}]`)
            assert.strict.deepEqual(listDir(fdTemp), [])
        })

        it('withTimeLimit(階段計時): 時限內結束則清除計時器並傳回結果; 逾時即reject且其後之結果不採用; 階段拋錯照傳', async function() {
            let rec = recorder()
            mock.timers.enable({ apis: ['setTimeout'] })

            //時限內結束
            let v = await downloadViaTemp.withTimeLimit({ run: async () => 'v1', timeLimit: TL, stage: 'stat', optCall: { onTrace: rec.onTrace } })
            assert.strict.deepEqual(v, 'v1')
            mock.timers.tick(TL * 2)
            await flush()
            assert.strict.deepEqual(rec.evs, []) //計時器已清除, 無逾時事件

            //逾時
            let nFinish = null
            let state = { settled: false }
            let p = downloadViaTemp.withTimeLimit({
                run: () => new Promise((resolve) => {
                    nFinish = resolve
                }),
                timeLimit: TL,
                stage: 'stat',
                optCall: { onTrace: rec.onTrace },
            })
            p.then(() => {
                state.settled = true
            }, () => {
                state.settled = true
            })
            await flush()
            mock.timers.tick(TL - 1)
            await flush()
            assert.strict.deepEqual(state.settled, false, '差1毫秒不得逾時')
            mock.timers.tick(1)
            let r = await settleWithin(p, 5000)
            assert.strict.deepEqual(r.err, `ftpDownload timeout[${TL}]`)
            assert.strict.deepEqual(rec.evs, [{ type: 'timeout', timeLimit: TL, stage: 'stat' }])
            nFinish('late') //逾時後才結束: 不影響已reject之結果, 無未處理之rejection
            await flush()

            //階段拋錯(同步與非同步)照傳
            let e1 = await settleWithin(downloadViaTemp.withTimeLimit({
                run: async () => {
                    throw new Error('e-async')
                },
                timeLimit: TL,
                stage: 'stat',
            }), 5000)
            assert.strict.ok(e1.err instanceof Error && e1.err.message === 'e-async')
            let e2 = await settleWithin(downloadViaTemp.withTimeLimit({
                run: () => {
                    throw new Error('e-sync')
                },
                timeLimit: TL,
                stage: 'stat',
            }), 5000)
            assert.strict.ok(e2.err instanceof Error && e2.err.message === 'e-sync')
        })

    })

    describe('崩潰殘留之清理', function() {

        //mk, 於暫存區建立本套件命名格式之殘檔, 回傳路徑; ageH為距今小時數
        let mk = (name, ageH) => {
            let fp = `${fdTemp}/${name}`
            fs.writeFileSync(fp, name, 'utf8')
            let t = new Date(Date.now() - ageH * 3600 * 1000)
            fs.utimesSync(fp, t, t)
            return fp
        }

        it('只清逾24小時、本套件命名格式、行程已不存在之檔: 23小時內、非格式、行程仍存在(以本行程之id代表)、資料夾皆不動', async function() {
            let fp = prepOut('s1')
            let pidDead = deadPid()
            let nmStale = `a.bin.${pidDead}.AbCdEfGh.part`
            let nmStale2 = `b.c.d.${pidDead}.12345678.part` //檔名含多個點
            let nmFresh = `fresh.bin.${pidDead}.AbCdEfGh.part`
            let nmOther1 = 'plain.txt'
            let nmOther2 = `short.bin.${pidDead}.AbCdEfG.part` //隨機碼7碼, 非本套件格式
            let nmOther3 = `x.bin.${pidDead}.AbCdEfGh.part.bak` //非.part結尾
            let nmOwn = `own.bin.${process.pid}.AbCdEfGh.part`
            mk(nmStale, 25)
            mk(nmStale2, 48)
            mk(nmFresh, 23)
            mk(nmOther1, 100)
            mk(nmOther2, 100)
            mk(nmOther3, 100)
            mk(nmOwn, 100)
            let nmDir = `d.bin.${pidDead}.AbCdEfGh.part`
            fs.mkdirSync(`${fdTemp}/${nmDir}`)
            let t = new Date(Date.now() - 100 * 3600 * 1000)
            fs.utimesSync(`${fdTemp}/${nmDir}`, t, t)
            let rec = recorder()
            let r = await run(fp, writeAll(), { optCall: { onTrace: rec.onTrace } })
            assert.strict.deepEqual(r, 'ok')
            assert.strict.deepEqual(rec.evs[0], { type: 'sweep', removed: 2 })
            assert.strict.deepEqual(listDir(fdTemp), [nmDir, nmFresh, nmOther1, nmOther2, nmOther3, nmOwn].sort())
        })

        it('同一行程對同一暫存區最短相隔1小時才清一次(假Date.now): 1小時內第2次不清, 滿1小時後再清', async function() {
            let fp = prepOut('s2')
            let pidDead = deadPid()
            let dateReal = Date.now
            let tNow = dateReal.call(Date)
            let rec1 = recorder()
            await run(fp, writeAll(), { optCall: { onTrace: rec1.onTrace } })
            assert.strict.deepEqual(rec1.evs[0], { type: 'sweep', removed: 0 })

            //1小時內: 不再清理(即使有殘檔)
            let nm = `late.bin.${pidDead}.AbCdEfGh.part`
            let fpStale = `${fdTemp}/${nm}`
            fs.writeFileSync(fpStale, 'x', 'utf8')
            let tOld = new Date(tNow - 30 * 3600 * 1000)
            fs.utimesSync(fpStale, tOld, tOld)
            mock.method(Date, 'now', () => tNow + 59 * 60 * 1000)
            let rec2 = recorder()
            await run(fp, writeAll(), { optCall: { onTrace: rec2.onTrace } })
            assert.strict.deepEqual(rec2.evs.some((e) => e.type === 'sweep'), false)
            assert.strict.deepEqual(listDir(fdTemp), [nm])

            //滿1小時: 再清
            mock.restoreAll()
            mock.method(Date, 'now', () => tNow + 61 * 60 * 1000)
            let rec3 = recorder()
            await run(fp, writeAll(), { optCall: { onTrace: rec3.onTrace } })
            assert.strict.deepEqual(rec3.evs[0], { type: 'sweep', removed: 1 })
            assert.strict.deepEqual(listDir(fdTemp), [])
        })

        it('檔名含行分隔字元(U+2028)之殘檔亦認得並清除', async function() {
            let fp = prepOut('s4')
            mk(`u${String.fromCharCode(0x2028)}v.bin.${deadPid()}.AbCdEfGh.part`, 30)
            let rec = recorder()
            await run(fp, writeAll(), { optCall: { onTrace: rec.onTrace } })
            assert.strict.deepEqual([rec.evs[0], listDir(fdTemp)], [{ type: 'sweep', removed: 1 }, []])
        })

        it('暫存區不存在時不拋錯: sweep回報0, 其後建立暫存區並完成下載', async function() {
            let fp = prepOut('s3')
            let fdNew = path.resolve(`${fdBase}/temp-new-${w.genID(6)}`)
            let rec = recorder()
            let r = await run(fp, writeAll(), { fdTempInst: fdNew, optCall: { onTrace: rec.onTrace } })
            assert.strict.deepEqual(r, 'ok')
            assert.strict.deepEqual(rec.evs[0], { type: 'sweep', removed: 0 })
            assert.strict.deepEqual(fs.existsSync(fdNew), true)
            assert.strict.deepEqual(listDir(fdNew), [])
        })

    })

})
