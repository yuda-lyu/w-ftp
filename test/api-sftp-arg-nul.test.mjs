import fs from 'fs'
import assert from 'assert'
import w from 'wsemi'
import { settleWithin } from './lib/dlTestKit.mjs'
import { prepareDirs, put, harness, resolved } from './lib/connTestKit.mjs'


//SFTP為二進位封包(長度前綴), 無行注入; 惟含NUL之路徑為無效檔名(以C字串處理者拒收或截斷, OpenSSH sftp-server收到即結束整個工作階段),
//  故各公開操作之遠端路徑含NUL者於送出任何請求與產生任何副作用前以固定訊息reject(規則R-ARG-04); 其他控制字元為合法檔名字元, 照常送出
describe('api-sftp-arg-nul', function() {

    let fdBase = './test/_tmp/api-sftp-arg-nul'
    let TL = 2000
    let NUL = '\x00'

    let msg = (op, name = 'fpRemote') => `${op}: invalid ${name}: must not contain a NUL character`

    let entries = [
        { name: 'ls', exp: msg('ftpLs', 'fdRemote'), call: (f, p) => f.ls(p) },
        { name: 'stat', exp: msg('ftpStat'), call: (f, p) => f.stat(p) },
        { name: 'isFile', exp: msg('ftpStat'), call: (f, p) => f.isFile(p) },
        { name: 'isFolder', exp: msg('ftpStat'), call: (f, p) => f.isFolder(p) },
        { name: 'mkdir(資料夾段)', exp: msg('ftpMkdir'), call: (f, p) => f.mkdir(`${p}/f.txt`) },
        { name: 'mkdir(檔名段)', exp: msg('ftpMkdir'), call: (f, p) => f.mkdir(`dir/${p}`) },
        { name: 'cwd', exp: msg('ftpCwd'), call: (f, p) => f.cwd(p) },
        { name: 'download', exp: msg('ftpDownload'), side: 'nd', call: (f, p, c) => f.download(p, `${c.fdLocal}/nd/x.bin`) },
        { name: 'upload', exp: msg('ftpUpload'), call: (f, p, c) => f.upload(`${c.fdLocal}/up.bin`, p) },
        { name: 'syncToLocal', exp: msg('ftpSyncToLocal', 'fdRemote'), side: 'sl', call: (f, p, c) => f.syncToLocal(p, `${c.fdLocal}/sl`) },
        { name: 'syncToRemote', exp: msg('ftpSyncToRemote', 'fdRemote'), call: (f, p, c) => f.syncToRemote(c.fdSync, p) },
    ]

    let hostile = [
        ['中段NUL', `sub${NUL}zz`],
        ['開頭NUL', `${NUL}sub`],
        ['尾端NUL', `sub${NUL}`],
    ]

    let prepare = (name) => {
        let c = prepareDirs(fdBase, name)
        c.fdSync = `${c.fd}/sync`
        put(c.fdSrv, 'sub/in.txt', 'x')
        put(c.fdLocal, 'up.bin', 'upload body')
        put(c.fdSync, 'ok.txt', 'sync body')
        return c
    }

    let outcomeOf = (r) => {
        if (!r.settled) {
            return 'pending'
        }
        return r.ok ? 'resolve' : String(r.err)
    }

    after(function() {
        w.fsDeleteFolder(fdBase)
    })

    describe('各公開操作含NUL之遠端路徑', function() {

        entries.forEach((ent, i) => {

            describe(ent.name, function() {

                let h = null
                let c = null
                let srv = null

                before(async function() {
                    h = harness()
                    c = prepare(`e${i}`)
                    srv = await h.sftpServer({ fdRoot: c.fdSrv })
                })

                after(async function() {
                    await h.cleanup()
                })

                hostile.forEach(([label, payload]) => {

                    it(`${label}: 送出任何請求前以固定訊息reject, 無本機副作用且連線照常可用`, async function() {
                        let ftp = h.client('SFTP', srv.port, { timeLimit: TL, fdDownloadTemp: c.fdTemp })
                        await resolved(ftp.conn(), 'conn')
                        await resolved(ftp.pwd(), 'pwd')
                        let n = srv.reqs.length
                        let na = srv.nAccept()

                        let r = await settleWithin(Promise.resolve().then(() => ent.call(ftp, payload, c)), 6000)
                        //同一連線上之往返作為順序界線
                        let after = await settleWithin(ftp.pwd(), 4000)

                        assert.deepStrictEqual({
                            sent: srv.reqs.slice(n).map((v) => v.name),
                            outcome: outcomeOf(r),
                            after: outcomeOf(after),
                            reconnect: srv.nAccept() - na,
                            side: ent.side ? fs.existsSync(`${c.fdLocal}/${ent.side}`) : false,
                        }, { sent: ['REALPATH'], outcome: ent.exp, after: 'resolve', reconnect: 0, side: false })
                    })

                })

            })

        })

    })

    it('本套件銷毀之連線(逾時)於下一個合法操作才重新連線, 含NUL之呼叫不觸發重新連線', async function() {
        let h = harness()
        try {
            let c = prepare('dead')
            let stall = true
            let srv = await h.sftpServer({
                fdRoot: c.fdSrv,
                hooks: {
                    STAT: ({ respond }) => {
                        if (!stall) {
                            respond()
                        }
                    },
                },
            })
            let ftp = h.client('SFTP', srv.port, { timeLimit: 800, fdDownloadTemp: c.fdTemp })
            await resolved(ftp.conn(), 'conn')
            let rt = await settleWithin(ftp.stat('sub'), 6000)
            assert.strict.deepEqual(outcomeOf(rt), 'ftpStat timeout[800]')
            stall = false
            let na = srv.nAccept()
            let n = srv.reqs.length
            let rs = []
            for (let ent of entries) {
                let r = await settleWithin(Promise.resolve().then(() => ent.call(ftp, `sub${NUL}zz`, c)), 6000)
                rs.push({ op: ent.name, outcome: outcomeOf(r), reconnect: srv.nAccept() - na })
            }
            assert.deepStrictEqual(rs, entries.map((ent) => ({ op: ent.name, outcome: ent.exp, reconnect: 0 })))
            assert.strict.deepEqual(srv.reqs.length, n)
            await resolved(ftp.stat('sub'), '合法操作重新連線')
            assert.strict.deepEqual(srv.nAccept() - na, 1)
        }
        finally {
            await h.cleanup()
        }
    })

    //含NUL之名稱於列舉時即拒絕(R-SN-01), 不到ftpDownload之入口檢查
    it('syncToLocal: 伺服器回報之檔名含NUL, 於送出含該名稱之請求前reject', async function() {
        let h = harness()
        try {
            let c = prepare('listed')
            let srv = await h.sftpServer({
                fdRoot: c.fdSrv,
                hooks: {
                    READDIR: ({ reply }) => {
                        reply([`e${NUL}.txt`])
                    },
                },
            })
            let ftp = h.client('SFTP', srv.port, { timeLimit: TL, fdDownloadTemp: c.fdTemp })
            await resolved(ftp.conn(), 'conn')
            let n = srv.reqs.length
            let r = await settleWithin(ftp.syncToLocal('.', `${c.fdLocal}/out`), 6000)
            await settleWithin(ftp.pwd(), 4000)
            assert.strict.deepEqual(outcomeOf(r), 'ftpSyncToLocal: invalid name from the server: must be a file or folder name that can be saved inside fdLocal')
            assert.strict.deepEqual(srv.reqs.slice(n).flatMap((v) => v.strs).filter((s) => s.includes(NUL)), [])
        }
        finally {
            await h.cleanup()
        }
    })

    describe('NUL以外之控制字元照常送出(二進位封包, 為合法檔名字元)', function() {

        let h = null
        beforeEach(function() {
            h = harness()
        })
        afterEach(async function() {
            await h.cleanup()
        })

        let values = [
            ['CR LF', 'a\r\nb'],
            ['LF', 'a\nb'],
            ['U+0001', 'a\x01b'],
            ['TAB', 'a\tb'],
            ['DEL', 'a\x7Fb'],
        ]

        values.forEach(([label, p], i) => {
            it(`${label}: stat送出原路徑, 不拒絕`, async function() {
                let c = prepare(`ok${i}`)
                let srv = await h.sftpServer({ fdRoot: c.fdSrv })
                let ftp = h.client('SFTP', srv.port, { timeLimit: TL })
                await resolved(ftp.conn(), 'conn')
                let n = srv.reqs.length
                await resolved(ftp.stat(p), 'stat')
                assert.strict.deepEqual(srv.reqs.slice(n), [{ name: 'STAT', strs: [p] }])
            })
        })

    })

})
