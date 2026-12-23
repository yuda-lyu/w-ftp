import fs from 'fs'
import assert from 'assert'
import w from 'wsemi'
import { recorder, signal } from './lib/dlTestKit.mjs'
import { prepareDirs, put, tree, harness, switchProxy, rejected, resolved } from './lib/connTestKit.mjs'
import fakeSftpServer from './lib/fakeSftpServer.mjs'


//SFTP伺服器主機金鑰之核對(規則R-CN-07): 以假SFTP伺服器重現相符、不符與重新連線後換鑰; 伺服器紀錄收到之認證要求(auths), 供斷言密碼是否送出
describe('api-sftp-host-key', function() {

    let fdBase = './test/_tmp/api-sftp-host-key'
    let msg = 'host key fingerprint mismatch'
    let notInit = `FTP has not been initialized. please use 'conn' to construct FTP`
    let TL = 15000
    let h = null

    beforeEach(function() {
        h = harness()
    })

    afterEach(async function() {
        await h.cleanup()
    })

    after(function() {
        w.fsDeleteFolder(fdBase)
    })

    //evHost, hostKey事件
    let evHost = (srv, verified) => ({ type: 'hostKey', fingerprint: srv.fingerprint, verified })

    //nPassword, 伺服器收到密碼之次數
    let nPassword = (srv) => srv.auths.filter((v) => v.method === 'password').length

    //other, 他把金鑰之指紋
    let other = () => fakeSftpServer.genHostKey().fingerprint

    //start, 啟動一個各自持有金鑰之伺服器
    let start = async (name, opt = {}) => {
        let c = prepareDirs(fdBase, name)
        put(c.fdSrv, 'a.txt', 'abc')
        let srv = await h.sftpServer({ fdRoot: c.fdSrv, hostKey: fakeSftpServer.genHostKey(), ...opt })
        return { c, srv }
    }

    //switched, 兩個金鑰不同之伺服器A、B與可切換之代理, 客戶端先連上A
    let switched = async (name, fingerprintOf, optA = {}, optClient = {}) => {
        let { c, srv: a } = await start(`${name}-a`, optA)
        let { c: cb, srv: b } = await start(`${name}-b`)
        assert.notStrictEqual(a.fingerprint, b.fingerprint)
        let px = await switchProxy(a.port)
        h.track(px.close)
        let ftp = h.client('SFTP', px.port, { timeLimit: TL, fdDownloadTemp: c.fdTemp, hostFingerprint: fingerprintOf(a, b), ...optClient })
        await resolved(ftp.conn(), 'conn')
        return { c, cb, a, b, px, ftp }
    }

    describe('首次連線', function() {

        it('未給: 照舊連線; onTrace收到{ type: hostKey, fingerprint, verified: false }, 收到當下密碼尚未送出', async function() {
            let { srv } = await start('unset')
            let atEvent = null
            let rec = recorder((e) => {
                if (e.type === 'hostKey') {
                    atEvent = nPassword(srv)
                }
            })
            let ftp = h.client('SFTP', srv.port, { timeLimit: TL })
            assert.strict.deepEqual(await resolved(ftp.conn({ onTrace: rec.onTrace }), 'conn'), 'ok')
            assert.strict.deepEqual(rec.evs, [evHost(srv, false), { type: 'connect', ok: true }])
            assert.ok(Object.isFrozen(rec.evs[0]))
            assert.strict.deepEqual([atEvent, nPassword(srv)], [0, 1])
            assert.strict.deepEqual((await resolved(ftp.ls('.'), 'ls')).map((v) => v.name), ['a.txt'])
        })

        it('給了且相符(字串, 或陣列任一相符): 連線成功, 事件之verified為true; 以事件取得之指紋填入即可', async function() {
            let { srv } = await start('match')
            let rec0 = recorder()
            await resolved(h.client('SFTP', srv.port, { timeLimit: TL }).conn({ onTrace: rec0.onTrace }), 'conn0')
            let got = rec0.evs[0].fingerprint
            for (let v of [got, [got], [other(), got], [got, other()]]) {
                let rec = recorder()
                let ftp = h.client('SFTP', srv.port, { timeLimit: TL, hostFingerprint: v })
                assert.strict.deepEqual(await resolved(ftp.conn({ onTrace: rec.onTrace }), 'conn'), 'ok')
                assert.strict.deepEqual(rec.evs, [evHost(srv, true), { type: 'connect', ok: true }])
                assert.strict.deepEqual((await resolved(ftp.ls('.'), 'ls')).map((x) => x.name), ['a.txt'])
            }
        })

        it('給了而不符: 以固定訊息reject, 伺服器未收到任何認證要求(帳號密碼未送出), 連線關閉; 其後視為未連線, 再conn仍拒', async function() {
            let { srv } = await start('mismatch')
            for (let v of [other(), [other(), other()]]) {
                let n0 = srv.nAccept()
                let rec = recorder()
                let ftp = h.client('SFTP', srv.port, { timeLimit: TL, hostFingerprint: v })
                assert.strict.deepEqual(await rejected(ftp.conn({ onTrace: rec.onTrace }), 'conn'), msg)
                assert.strict.deepEqual(rec.evs, [{ type: 'connect', ok: false, code: 'HOST_KEY_MISMATCH' }])
                await resolved(srv.waitClients(0), '連線須關閉')
                assert.strict.deepEqual(await rejected(ftp.ls('.'), 'ls'), notInit)
                assert.strict.deepEqual(await rejected(ftp.conn(), 'conn2'), msg)
                assert.strict.deepEqual(await resolved(ftp.quit(), 'quit'), 'ok')
                assert.strict.deepEqual(srv.nAccept() - n0, 2)
            }
            assert.strict.deepEqual(srv.auths, [])
        })

    })

    describe('自動重新連線', function() {

        it('相符: 重新連線成功, 由發起之操作收到hostKey(verified為true)', async function() {
            let { a, ftp } = await switched('re-match', (x) => x.fingerprint)
            await resolved(a.dropClients(), 'drop')
            let rec = recorder()
            assert.strict.deepEqual((await resolved(ftp.ls('.', { onTrace: rec.onTrace }), 'ls')).map((v) => v.name), ['a.txt'])
            assert.strict.deepEqual(rec.evs, [evHost(a, true), { type: 'reconnect', ok: true }])
        })

        it('伺服器換鑰: 各操作以固定訊息reject, 新伺服器未收到任何認證要求; 連回原伺服器後下一個操作可用並沿用工作資料夾', async function() {
            let { c, a, b, px, ftp } = await switched('re-changed', (x) => x.fingerprint)
            put(c.fdSrv, 'sub/s.txt', 'x')
            await resolved(ftp.cwd('sub'), 'cwd')
            px.to(b.port)
            await resolved(a.dropClients(), 'drop')
            fs.writeFileSync(`${c.fdLocal}/f.txt`, 'x')
            let run = {
                ls: (o) => ftp.ls('.', o),
                isFile: (o) => ftp.isFile('./a.txt', o),
                download: (o) => ftp.download('./a.txt', `${c.fdLocal}/a.txt`, null, o),
                upload: (o) => ftp.upload(`${c.fdLocal}/f.txt`, './f.txt', null, o),
                syncToLocal: (o) => ftp.syncToLocal('.', `${c.fdLocal}/down`, null, o),
                pwd: (o) => ftp.pwd(o),
            }
            for (let k of Object.keys(run)) {
                let rec = recorder()
                assert.strict.deepEqual(await rejected(run[k]({ onTrace: rec.onTrace }), k), msg, k)
                assert.strict.deepEqual(rec.evs, [{ type: 'reconnect', ok: false }], k)
            }
            assert.strict.deepEqual([b.auths, b.nAccept()], [[], 6])
            px.to(a.port)
            assert.strict.deepEqual((await resolved(ftp.ls('.'), 'ls2')).map((v) => v.name), ['s.txt'])
        })

        it('換鑰期間並列新舊指紋: 換鑰前後皆可連線', async function() {
            let { a, b, px, ftp } = await switched('re-both', (x, y) => [x.fingerprint, y.fingerprint])
            px.to(b.port)
            await resolved(a.dropClients(), 'drop')
            let rec = recorder()
            await resolved(ftp.ls('.', { onTrace: rec.onTrace }), 'ls')
            assert.strict.deepEqual(rec.evs, [evHost(b, true), { type: 'reconnect', ok: true }])
        })

        it('未給而伺服器換鑰: 照舊重新連線, 事件帶新指紋且verified為false', async function() {
            let { a, b, px, ftp } = await switched('re-unset', () => undefined)
            px.to(b.port)
            await resolved(a.dropClients(), 'drop')
            let rec = recorder()
            await resolved(ftp.ls('.', { onTrace: rec.onTrace }), 'ls')
            assert.strict.deepEqual(rec.evs, [evHost(b, false), { type: 'reconnect', ok: true }])
        })

        //上傳逾時後由上傳流程自行重新連線(清理暫存), 與下一個操作之重新連線為不同之發起處
        for (let changed of [false, true]) {
            it(`上傳逾時後之重新連線(${changed ? '伺服器換鑰: 不送出密碼, 新伺服器之檔案不動' : '金鑰相符: 上傳之onTrace收到hostKey'})`, async function() {
                let hit = signal()
                let on = true
                let hooks = {
                    WRITE: ({ respond }) => {
                        if (on) {
                            hit.fire()
                            return
                        }
                        respond()
                    }
                }
                let { c, cb, a, b, px, ftp } = await switched(`up-${changed}`, (x) => x.fingerprint, { hooks }, { timeLimit: 2000 })
                let before = tree(cb.fdSrv)
                fs.writeFileSync(`${c.fdLocal}/f.txt`, 'x')
                let rec = recorder()
                let p = ftp.upload(`${c.fdLocal}/f.txt`, './f.txt', null, { onTrace: rec.onTrace })
                let pe = rejected(p, 'upload', 15000)
                await hit.wait()
                on = false
                if (changed) {
                    px.to(b.port)
                }
                assert.strict.deepEqual(await pe, `ftpUploadCore timeout[2000]${changed ? ', can not remove the remote temporary file' : ''}`)
                let evs = rec.evs.filter((e) => e.type === 'hostKey' || e.type === 'reconnect')
                if (changed) {
                    assert.ok(evs.length > 0 && evs.every((e) => e.type === 'reconnect' && e.ok === false))
                    assert.strict.deepEqual(b.auths, [])
                    assert.strict.deepEqual(tree(cb.fdSrv), before)
                }
                else {
                    assert.strict.deepEqual(evs, [evHost(a, true), { type: 'reconnect', ok: true }])
                    assert.strict.deepEqual(tree(c.fdSrv), ['a.txt'], '暫存已清理')
                }
            })
        }

    })

})
