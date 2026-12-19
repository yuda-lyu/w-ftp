import fs from 'fs'
import path from 'path'
import assert from 'assert'
import w from 'wsemi'
import { prepareDirs, put, harness, resolved, sentSince } from './lib/connTestKit.mjs'
import { settleWithin } from './lib/dlTestKit.mjs'


//opt.fdDownloadTemp為寫入目標(下載暫存區, 本套件於其中建立暫存檔並清除崩潰殘留), 單次呼叫之download、syncToLocal於FTP與SFTP(規則R-OPT-03), 真實WFtp經假伺服器
//規格(跨套件規格輸入參數之檢測機制§11〈寫入或刪除目標之路徑opt比照〉, 主控2026-11-30定; §4 V4丙):
//  寫入目標之路徑opt給了而無效(非字串、空字串、含NUL等)即拒絕(固定訊息、不回顯), 先於任何寫入或清除(含建立本機資料夾)與任何連線操作; undefined與null視為未給而用實例層級;
//  K3例外之嚴格鍵所在之入口(download、syncToLocal)對非一般物件之opt拒收`invalid opt: must be a readable object`, 其餘入口(conn、quit、ls、stat、isFile、isFolder、upload、syncToRemote、mkdir、cwd、pwd)無嚴格鍵而視為未給
describe('api-write-target-opt', function() {

    let fdBase = './test/_tmp/api-write-target-opt'
    let TL = 8000
    let h = harness()

    let msgFd = 'invalid opt.fdDownloadTemp: must be a non-empty string'
    let msgFdNul = 'invalid opt.fdDownloadTemp: must not contain a NUL character'
    let msgFdOf = (v) => (typeof v === 'string' && v.includes('\0') ? msgFdNul : msgFd) //含NUL之字串另有其訊息(wsemi rd.strictPath)
    let msgOpt = 'invalid opt: must be a readable object'

    afterEach(async function() {
        await h.cleanup()
    })

    after(function() {
        w.fsDeleteFolder(fdBase)
    })

    //badVals, 給了而無效之值
    let badVals = () => [
        ['空字串', ''], ['0', 0], ['false', false], ['123', 123], ['空陣列', []], ['空物件', {}],
        ['包裝物件', new String('x')], // eslint-disable-line no-new-wrappers
        ['含NUL', 'tmp\0x'],
    ]

    //nonPlain, 非一般物件之opt(帶有效之fdDownloadTemp與onTrace)與不可讀者
    let nonPlain = (fdValid) => {
        let keys = { fdDownloadTemp: fdValid, levelLimit: 1 }
        let Cls = class {
            constructor() {
                Object.assign(this, keys)
            }
        }
        let pRevoked = Proxy.revocable({ ...keys }, {})
        pRevoked.revoke()
        return [
            ['函數', Object.assign(() => {}, keys)],
            ['陣列', Object.assign([], keys)],
            ['類別實例', new Cls()],
            ['Map', Object.assign(new Map(), keys)],
            ['字串', 'abc'],
            ['數字', 1],
            ['已撤銷之Proxy', pRevoked.proxy],
        ]
    }

    //getterOpt, fdDownloadTemp讀取即拋錯之opt
    let getterOpt = () => {
        let o = {}
        Object.defineProperty(o, 'fdDownloadTemp', {
            enumerable: true,
            get: () => {
                throw new Error('read denied: SECRET-ERR')
            }
        })
        return o
    }

    //setup, 建立夾具(伺服器端a.txt、sa/b.txt)、伺服器與已連線之實例; sent()回傳其後送往伺服器之指令或請求(不含界線之PWD)
    let setup = async (proto, name) => {
        let c = prepareDirs(fdBase, name)
        put(c.fdSrv, 'a.txt', 'a-body')
        put(c.fdSrv, 'sa/b.txt', 'b-body-22')
        let srv = proto === 'FTP' ? await h.ftpServer({ fdRoot: c.fdSrv }) : await h.sftpServer({ fdRoot: c.fdSrv })
        let ftp = h.client(proto, srv.port, { timeLimit: TL, fdDownloadTemp: c.fdTemp })
        await resolved(ftp.conn(), 'conn')
        await resolved(ftp.pwd(), 'pwd(完成登入)')
        let n0 = proto === 'FTP' ? srv.cmds.length : srv.reqs.length
        let sent = async () => {
            await settleWithin(ftp.pwd(), 4000) //同一控制連線上之往返作為順序界線
            return sentSince(proto, srv, n0)
        }
        return { c, srv, ftp, sent }
    }

    for (let proto of ['FTP', 'SFTP']) {

        describe(proto, function() {

            it('download: 單次呼叫之fdDownloadTemp給了而無效即reject(固定訊息、不回顯), 先於建立本機資料夾、暫存區與任何指令; 不改用實例層級', async function() {
                let { c, ftp, sent } = await setup(proto, `${proto}-dl-bad`)
                let fpNew = `${c.fdLocal}/new/sub/a.txt`
                for (let [label, v] of badVals()) {
                    let r = await settleWithin(Promise.resolve().then(() => ftp.download('./a.txt', fpNew, null, { fdDownloadTemp: v })), 8000)
                    assert.strict.ok(r.settled && !r.ok, `fdDownloadTemp=${label}須拒絕`)
                    assert.strict.deepEqual(r.err, `ftpDownload: ${msgFdOf(v)}`, `fdDownloadTemp=${label}`) //規格: 固定訊息(V19), 不含傳入值(V20)
                    assert.strict.ok(!fs.existsSync(`${c.fdLocal}/new`), `fdDownloadTemp=${label}: 不得建立本機資料夾`)
                    assert.strict.ok(!fs.existsSync(c.fdTemp), `fdDownloadTemp=${label}: 不得改用實例層級而建立暫存區`)
                }
                assert.strict.deepEqual(await sent(), [], '拒絕時不得向伺服器送出任何指令或請求')
            })

            it('download: 讀取拋錯(存取器)與opt非一般物件(函數、陣列、類別實例、Map、原始值、已撤銷之Proxy)即reject, 訊息固定、不洩漏原錯誤, 先於任何寫入與指令', async function() {
                let { c, ftp, sent } = await setup(proto, `${proto}-dl-opt`)
                let fpNew = `${c.fdLocal}/new/sub/a.txt`
                let r = await settleWithin(Promise.resolve().then(() => ftp.download('./a.txt', fpNew, null, getterOpt())), 8000)
                assert.strict.ok(r.settled && !r.ok && r.err === `ftpDownload: ${msgFd}`, `讀取拋錯須拒絕(實際${String(r.err)})`)
                assert.strict.ok(!String(r.err).includes('SECRET'), '不得洩漏原錯誤')
                for (let [label, o] of nonPlain(`${c.fd}/valid-temp`)) {
                    let r2 = await settleWithin(Promise.resolve().then(() => ftp.download('./a.txt', fpNew, null, o)), 8000)
                    assert.strict.ok(r2.settled && !r2.ok, `opt為${label}須拒絕`)
                    assert.strict.deepEqual(r2.err, `ftpDownload: ${msgOpt}`, `opt為${label}`)
                }
                assert.strict.ok(!fs.existsSync(`${c.fdLocal}/new`), '不得建立本機資料夾')
                assert.strict.ok(!fs.existsSync(`${c.fd}/valid-temp`) && !fs.existsSync(c.fdTemp), '不得建立任何暫存區(含非一般物件上之有效fdDownloadTemp)')
                assert.strict.deepEqual(await sent(), [])
            })

            it('download: 單次呼叫之fdDownloadTemp有效者採用(單次優先); 未給(undefined、null、鍵不存在、opt為undefined或null)用實例層級', async function() {
                let { c, ftp } = await setup(proto, `${proto}-dl-ok`)
                let fdCall = path.resolve(c.fd, 'call-temp')
                let seen = []
                let take = (e) => {
                    if (e.type === 'temp' && e.act === 'create') {
                        seen.push({ call: fs.existsSync(fdCall) ? fs.readdirSync(fdCall).length : -1, inst: fs.existsSync(c.fdTemp) ? fs.readdirSync(c.fdTemp).length : -1 })
                    }
                }
                let r = await ftp.download('./a.txt', `${c.fdLocal}/a1.txt`, null, { fdDownloadTemp: fdCall, onTrace: take })
                assert.strict.deepEqual(r, 'ok')
                assert.strict.deepEqual(seen, [{ call: 1, inst: -1 }], '單次優先: 暫存檔在單次呼叫之暫存區, 實例層級不建立')
                seen = []
                let n = 2
                for (let o of [{ fdDownloadTemp: undefined, onTrace: take }, { fdDownloadTemp: null, onTrace: take }, { onTrace: take }]) {
                    r = await ftp.download('./a.txt', `${c.fdLocal}/a${n++}.txt`, null, o)
                    assert.strict.deepEqual(r, 'ok')
                }
                assert.strict.ok(seen.length === 3 && seen.every((s) => s.inst === 1), '未給: 暫存檔在實例層級之暫存區')
                for (let o of [undefined, null]) {
                    r = await ftp.download('./a.txt', `${c.fdLocal}/a${n++}.txt`, null, o)
                    assert.strict.deepEqual(r, 'ok')
                }
                assert.strict.deepEqual(fs.readFileSync(`${c.fdLocal}/a1.txt`, 'utf8'), 'a-body')
                assert.strict.deepEqual(fs.readdirSync(c.fdTemp), [], '暫存區無殘檔')
            })

            it('syncToLocal: 單次呼叫之fdDownloadTemp給了而無效、讀取拋錯、opt非一般物件即reject, 先於建立fdLocal與任何指令; 有效者與未給者照常同步', async function() {
                let { c, ftp, sent } = await setup(proto, `${proto}-sync`)
                let fdNew = `${c.fdLocal}/newroot`
                for (let [label, v] of badVals()) {
                    let r = await settleWithin(Promise.resolve().then(() => ftp.syncToLocal('.', fdNew, null, { fdDownloadTemp: v })), 8000)
                    assert.strict.ok(r.settled && !r.ok, `fdDownloadTemp=${label}須拒絕`)
                    assert.strict.deepEqual(r.err, `ftpSyncToLocal: ${msgFdOf(v)}`, `fdDownloadTemp=${label}`)
                }
                let rg = await settleWithin(Promise.resolve().then(() => ftp.syncToLocal('.', fdNew, null, getterOpt())), 8000)
                assert.strict.ok(rg.settled && !rg.ok && rg.err === `ftpSyncToLocal: ${msgFd}`, `讀取拋錯須拒絕(實際${String(rg.err)})`)
                for (let [label, o] of nonPlain(`${c.fd}/valid-temp`)) {
                    let r2 = await settleWithin(Promise.resolve().then(() => ftp.syncToLocal('.', fdNew, null, o)), 8000)
                    assert.strict.ok(r2.settled && !r2.ok, `opt為${label}須拒絕`)
                    assert.strict.deepEqual(r2.err, `ftpSyncToLocal: ${msgOpt}`, `opt為${label}`)
                }
                assert.strict.ok(!fs.existsSync(fdNew), '拒絕時不得建立fdLocal')
                assert.strict.ok(!fs.existsSync(c.fdTemp) && !fs.existsSync(`${c.fd}/valid-temp`), '拒絕時不得建立任何暫存區')
                assert.strict.deepEqual(await sent(), [], '拒絕時不得向伺服器送出任何指令或請求')
                //有效與未給: 照常同步(各用不同之fdLocal)
                let fdCall = path.resolve(c.fd, 'call-temp')
                let r3 = await ftp.syncToLocal('.', `${c.fdLocal}/ok1`, null, { fdDownloadTemp: fdCall })
                assert.strict.ok(r3.num === 2 && fs.readFileSync(`${c.fdLocal}/ok1/sa/b.txt`, 'utf8') === 'b-body-22', '有效之fdDownloadTemp須照常同步')
                let r4 = await ftp.syncToLocal('.', `${c.fdLocal}/ok2`, null, { fdDownloadTemp: null })
                assert.strict.ok(r4.num === 2, 'fdDownloadTemp為null視為未給')
                let r5 = await ftp.syncToLocal('.', `${c.fdLocal}/ok3`, null)
                assert.strict.ok(r5.num === 2, 'opt未給')
            })

            it('其餘入口無嚴格鍵: upload、syncToRemote、ls、stat、isFile、isFolder、mkdir、cwd之opt為非一般物件或帶無效之fdDownloadTemp時視為未給, 照常運作(不拒收)', async function() {
                let { c, ftp } = await setup(proto, `${proto}-others`)
                put(c.fdLocal, 'up1.txt', 'up1-body')
                let weird = [() => {}, 123, 'abc', { fdDownloadTemp: '' }, { fdDownloadTemp: 'x\0y' }, []]
                for (let o of weird) {
                    let fps = await ftp.ls('.', o)
                    assert.strict.ok(Array.isArray(fps) && fps.some((f) => f.name === 'a.txt'), 'ls')
                    assert.strict.ok(await ftp.isFile('a.txt', o) === true, 'isFile')
                    assert.strict.ok(await ftp.isFolder('sa', o) === true, 'isFolder')
                    assert.strict.ok((await ftp.stat('a.txt', o)) !== false, 'stat')
                    await ftp.mkdir('mk/x.txt', o)
                    assert.strict.ok(typeof (await ftp.pwd(o)) !== 'undefined', 'pwd')
                }
                let r = await ftp.upload(`${c.fdLocal}/up1.txt`, 'up-weird.txt', null, { fdDownloadTemp: '' })
                assert.strict.deepEqual(r, 'ok')
                let r2 = await ftp.syncToRemote(c.fdLocal, '.', null, () => {})
                assert.strict.ok(r2.num >= 0, 'syncToRemote(函數型opt)')
                let r3 = await ftp.syncToRemote(c.fdLocal, '.', null, { fdDownloadTemp: '' })
                assert.strict.ok(r3.num >= 0, 'syncToRemote(無效之fdDownloadTemp, 其不使用暫存區)')
                assert.strict.ok(fs.existsSync(`${c.fdSrv}/up-weird.txt`), '上傳照常')
                assert.strict.ok(!fs.existsSync(c.fdTemp), '上述入口皆不使用暫存區')
            })

        })

    }

})
