import fs from 'fs'
import path from 'path'
import assert from 'assert'
import w from 'wsemi'
import { prepareDirs, put, harness, resolved, sentSince } from './lib/connTestKit.mjs'
import { recorder, settleWithin } from './lib/dlTestKit.mjs'


//同步之單次呼叫opt讀取(規則R-OPT-01): syncToLocal、syncToRemote於FTP與SFTP共4個呼叫點(CoreFTP、CoreSFTP), 真實WFtp經假伺服器, 不替身ftpLs/ftpDownload/ftpUpload
//規格(跨套件規格輸入參數之檢測機制§4 V4丙、V11; wsemi 1.9.91 getOptReader):
//  opt須為一般物件, 只讀其自有屬性; 給了而非一般物件(函數等)或不可讀(已撤銷之Proxy)者各鍵視為未給(取預設、不報錯);
//  例外: syncToLocal之fdDownloadTemp為寫入目標(K3例外之嚴格鍵, 規則R-OPT-03), 故syncToLocal對非一般物件之opt拒收(invalid opt: must be a readable object), 先於建立本機資料夾與任何指令;
//  某鍵讀取拋錯者該鍵視為未給、其餘鍵照常; 同步只取levelLimit、forceOverwriteWhenSync、fdDownloadTemp、onTrace, 不展開opt
describe('api-sync-opt-read', function() {

    let fdBase = './test/_tmp/api-sync-opt-read'
    let TL = 8000
    let h = harness()

    afterEach(async function() {
        await h.cleanup()
    })

    after(function() {
        w.fsDeleteFolder(fdBase)
    })

    //runSync, 建立夾具(來源端第1層1檔、第2層1檔)、伺服器與實例, 以opt執行同步; 回傳{ r, c, fdOptTemp }
    //  levelLimit=1生效時只處理第1層(num=1), 視為未給(不限層數)時num=2
    let runSync = async (proto, fn, name, makeOpt) => {
        let c = prepareDirs(fdBase, name)
        if (fn === 'syncToLocal') {
            put(c.fdSrv, 's1.txt', 's1-body')
            put(c.fdSrv, 'sa/s2.txt', 's2-body-22')
        }
        else {
            put(c.fdLocal, 'u1.txt', 'u1-body')
            put(c.fdLocal, 'ua/u2.txt', 'u2-body-22')
        }
        let fdOptTemp = path.resolve(c.fd, 'opttemp') //opt.fdDownloadTemp(採用時於首次下載建立)
        let srv = proto === 'FTP' ? await h.ftpServer({ fdRoot: c.fdSrv }) : await h.sftpServer({ fdRoot: c.fdSrv })
        let ftp = h.client(proto, srv.port, { timeLimit: TL, fdDownloadTemp: c.fdTemp })
        await resolved(ftp.conn(), 'conn')
        await resolved(ftp.pwd(), 'pwd(完成登入)')
        let wire = () => proto === 'FTP' ? srv.cmds.length : srv.reqs.length //伺服器累計收到之指令(FTP)或請求(SFTP)數
        let n0 = wire()
        let opt = makeOpt(fdOptTemp)
        let r = await settleWithin(Promise.resolve().then(() => {
            return fn === 'syncToLocal' ? ftp.syncToLocal('.', c.fdLocal, null, opt) : ftp.syncToRemote(c.fdLocal, '.', null, opt)
        }), 15000)
        await settleWithin(ftp.pwd(), 4000) //同一控制連線上之往返作為順序界線(FTP之pwd送出PWD; SFTP之pwd不送請求): 此前送出之指令此時必已到達伺服器
        let sent = sentSince(proto, srv, n0).length //同步期間送出之指令或請求數(扣除上述界線之pwd)
        return { r, c, fdOptTemp, srv, sent }
    }

    //deep, 第2層之檔是否已同步至目的端
    let deep = (fn, c) => fn === 'syncToLocal' ? fs.existsSync(`${c.fdLocal}/sa/s2.txt`) : fs.existsSync(`${c.fdSrv}/ua/u2.txt`)

    //outcome, 結果之描述(固定詞彙, 不內插可能不可讀之值)
    let outcome = (r) => {
        if (!r.settled) {
            return 'pending'
        }
        return r.ok ? `resolve num=${r.value && r.value.num}` : 'reject'
    }

    let sites = [
        ['FTP', 'syncToLocal'],
        ['FTP', 'syncToRemote'],
        ['SFTP', 'syncToLocal'],
        ['SFTP', 'syncToRemote'],
    ]

    for (let [proto, fn] of sites) {

        it(`${proto} ${fn}: 一般物件之levelLimit、onTrace${fn === 'syncToLocal' ? '、fdDownloadTemp' : ''}生效; 函數型與已撤銷之Proxy之opt各鍵視為未給; 某鍵讀取拋錯者只該鍵視為未給; 只經自有屬性描述子讀取且只取本套件使用之鍵`, async function() {
            let tag = `${proto}-${fn}`
            let toLocal = fn === 'syncToLocal'

            //對照: 一般物件之各鍵生效
            let recA = recorder()
            let a = await runSync(proto, fn, `${tag}-plain`, (fdOptTemp) => ({ levelLimit: 1, onTrace: recA.onTrace, fdDownloadTemp: fdOptTemp }))
            assert.strict.ok(outcome(a.r) === 'resolve num=1', `一般物件: levelLimit=1須生效(實際${outcome(a.r)})`)
            assert.strict.ok(!deep(fn, a.c), '一般物件: 第2層不得同步')
            assert.strict.ok(recA.evs.length > 0, '一般物件: onTrace須被呼叫')
            if (toLocal) {
                assert.strict.ok(fs.existsSync(a.fdOptTemp), '一般物件: opt.fdDownloadTemp須被採用')
            }

            //V4丙: 函數型opt(帶同一組鍵): syncToRemote各鍵視為未給; syncToLocal因fdDownloadTemp為寫入目標之嚴格鍵而拒收(規則R-OPT-03), 先於建立本機資料夾與任何指令
            let recB = recorder()
            let b = await runSync(proto, fn, `${tag}-fn`, (fdOptTemp) => Object.assign(() => {}, { levelLimit: 1, onTrace: recB.onTrace, fdDownloadTemp: fdOptTemp }))
            if (toLocal) {
                assert.strict.ok(outcome(b.r) === 'reject' && b.r.err === 'ftpSyncToLocal: invalid opt: must be a readable object', `函數型opt: 須拒收(實際${outcome(b.r)})`)
                assert.strict.ok(!deep(fn, b.c), '函數型opt拒收: 不得同步任何檔')
                assert.strict.ok(b.sent === 0, '函數型opt拒收: 不得向伺服器送出任何指令或請求')
            }
            else {
                assert.strict.ok(outcome(b.r) === 'resolve num=2', `函數型opt: 各鍵須視為未給而不限層數(實際${outcome(b.r)})`)
                assert.strict.ok(deep(fn, b.c), '函數型opt: 第2層須同步')
            }
            assert.strict.ok(recB.evs.length === 0, '函數型opt: 其onTrace不得被呼叫')
            assert.strict.ok(!fs.existsSync(b.fdOptTemp), '函數型opt: 其fdDownloadTemp不得採用')

            //V4丙: 不可讀之opt(已撤銷之Proxy): syncToRemote各鍵視為未給, 不拒絕; syncToLocal拒收
            let c = await runSync(proto, fn, `${tag}-revoked`, () => {
                let p = Proxy.revocable({ levelLimit: 1 }, {})
                p.revoke()
                return p.proxy
            })
            if (toLocal) {
                assert.strict.ok(outcome(c.r) === 'reject' && c.r.err === 'ftpSyncToLocal: invalid opt: must be a readable object', `已撤銷之Proxy: 須拒收(實際${outcome(c.r)})`)
                assert.strict.ok(c.sent === 0, '已撤銷之Proxy拒收: 不得向伺服器送出任何指令或請求')
            }
            else {
                assert.strict.ok(outcome(c.r) === 'resolve num=2', `已撤銷之Proxy: 須視為未給而照預設同步(實際${outcome(c.r)})`)
            }

            //V11、K3: 某鍵讀取拋錯者該鍵視為未給, 其餘鍵照常
            let recD = recorder()
            let d = await runSync(proto, fn, `${tag}-getter`, () => {
                let o = { onTrace: recD.onTrace }
                Object.defineProperty(o, 'levelLimit', {
                    enumerable: true,
                    get: () => {
                        throw new Error('read denied')
                    },
                })
                return o
            })
            assert.strict.ok(outcome(d.r) === 'resolve num=2', `levelLimit讀取拋錯: 須視為未給而不限層數, 不拒絕(實際${outcome(d.r)})`)
            assert.strict.ok(recD.evs.length > 0, 'levelLimit讀取拋錯: 其餘鍵(onTrace)須照常生效')

            //接線: 只經自有屬性描述子讀取(wsemi getOptReader), 不經get、has、ownKeys陷阱(展開或直接取值必經之), 讀取之鍵集合恰為本套件使用之4鍵與debug
            let tr = { desc: [], other: [] }
            let recE = recorder()
            let e = await runSync(proto, fn, `${tag}-proxy`, (fdOptTemp) => new Proxy({ levelLimit: 1, onTrace: recE.onTrace, fdDownloadTemp: fdOptTemp, ftpLs: 1, checkRpathLocal: 1, other: 1 }, {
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
            }))
            assert.strict.ok(outcome(e.r) === 'resolve num=1', `Proxy包裝之一般物件: levelLimit=1須生效(實際${outcome(e.r)})`)
            assert.strict.deepEqual(tr.other, [], '不得經get、has、ownKeys陷阱取值(不得展開opt或直接取值)')
            assert.strict.deepEqual([...new Set(tr.desc)].sort(), ['debug', 'fdDownloadTemp', 'forceOverwriteWhenSync', 'levelLimit', 'onTrace'], '讀取之鍵集合須恰為levelLimit、forceOverwriteWhenSync、fdDownloadTemp、onTrace與debug(證明經wsemi讀取器), 不得讀其他鍵')
            assert.strict.ok(recE.evs.length > 0, 'Proxy包裝之一般物件: onTrace須生效')
        })

    }

})
