import assert from 'assert/strict'
import { recorder, signal } from './lib/dlTestKit.mjs'
import { prepareDirs, put, harness, rejected, resolved } from './lib/connTestKit.mjs'
import w from 'wsemi'


//conn含登入(規則R-CN-01): 伺服器同意登入後才resolve, 拒絕登入者以既有之連線失敗訊息拒絕, 訊息與事件不含帳號密碼; 重新連線同此; 以假伺服器重現
describe('api-conn-login', function() {

    let fdBase = './test/_tmp/api-conn-login'
    let notInit = `FTP has not been initialized. please use 'conn' to construct FTP`
    let secret = 'SECRET-PW-1'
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

    //start, 啟動假伺服器(根目錄有a.txt)並建立實例, 不conn
    let start = async (p, name, { hooks = {}, client = {} } = {}) => {
        let c = prepareDirs(fdBase, name)
        put(c.fdSrv, 'a.txt', 'abc')
        let srv = await (p === 'FTP' ? h.ftpServer : h.sftpServer)({ fdRoot: c.fdSrv, hooks })
        let ftp = h.client(p, srv.port, { timeLimit: 3000, fdDownloadTemp: c.fdTemp, ...client })
        return { c, srv, ftp }
    }

    //says, 登入指令cmd一律回line, 其餘照常
    let says = (cmd, line) => (x) => {
        if (x.cmd !== cmd) {
            return false
        }
        x.reply(line)
        return true
    }

    for (let [p, code] of [['FTP', '530'], ['SFTP', 'AUTHENTICATION']]) {
        it(`${p}: 密碼錯誤者conn即拒絕, 訊息與事件不含密碼; 其後之操作視為未連線, quit照常完成`, async function() {
            let { ftp } = await start(p, `bad-${p}`, { client: { password: secret } })
            let rec = recorder()
            let e = await rejected(ftp.conn({ onTrace: rec.onTrace }), 'conn')
            assert.deepEqual(e, `ftpConn: can not connect to the server (${code})`)
            assert.deepEqual(rec.evs.filter((v) => v.type !== 'hostKey'), [{ type: 'connect', ok: false, code }])
            assert.ok(!JSON.stringify(rec.evs).includes(secret))
            assert.deepEqual(await rejected(ftp.ls('.'), 'ls'), notInit)
            assert.deepEqual(await resolved(ftp.quit(), 'quit'), 'ok')
        })
    }

    for (let [name, cmd, line, code] of [
        ['帳號即被拒(USER得530)', 'USER', '530 user not allowed', '530'],
        ['人數已滿(PASS得421)', 'PASS', '421 too many users', '421'],
        ['回覆含密碼原文', 'PASS', `530 login incorrect: ${secret}`, '530'],
    ]) {
        it(`FTP: ${name}者conn拒絕, 只帶回應碼`, async function() {
            let { srv, ftp } = await start('FTP', `refuse-${cmd}-${line.length}`, { hooks: { LOGIN: says(cmd, line) }, client: { password: secret } })
            assert.deepEqual(await rejected(ftp.conn(), 'conn'), `ftpConn: can not connect to the server (${code})`)
            await resolved(srv.waitControls(0), '連線須關閉')
        })
    }

    it('FTP: 登入之指令與次序不變, conn即送完; 其後之操作不再登入', async function() {
        let { srv, ftp } = await start('FTP', 'order')
        assert.deepEqual(await resolved(ftp.conn(), 'conn'), 'ok')
        assert.deepEqual(srv.cmds, ['feat', 'syst', 'user u1', 'PASS', 'type I'])
        await resolved(ftp.ls('.'), 'ls')
        assert.deepEqual(srv.cmds.slice(5), ['stat .'])
    })

    it('FTP: 不支援FEAT、SYST、TYPE者照常連線', async function() {
        let { ftp } = await start('FTP', 'no-feat', { hooks: { CMD: ({ cmd, reply }) => ['FEAT', 'SYST', 'TYPE'].includes(cmd) && (reply('530 please login first'), true) } })
        assert.deepEqual(await resolved(ftp.conn(), 'conn'), 'ok')
        assert.deepEqual(await resolved(ftp.isFile('./a.txt'), 'isFile'), true)
    })

    it('FTP: 不需密碼(USER得230, PASS得503)者照常連線與操作', async function() {
        let LOGIN = ({ cmd, reply, grant }) => {
            if (cmd === 'USER') {
                grant()
            }
            reply(cmd === 'USER' ? '230 logged in' : '503 already logged in')
            return true
        }
        let { ftp } = await start('FTP', 'no-pass', { hooks: { LOGIN } })
        assert.deepEqual(await resolved(ftp.conn(), 'conn'), 'ok')
        assert.deepEqual(await resolved(ftp.isFile('./a.txt'), 'isFile'), true)
    })

    it('FTP: 登入停滯者conn依timeLimit逾時拒絕並關閉連線', async function() {
        let { srv, ftp } = await start('FTP', 'stall', { hooks: { LOGIN: ({ cmd }) => cmd === 'PASS' }, client: { timeLimit: 500 } })
        let rec = recorder()
        assert.deepEqual(await rejected(ftp.conn({ onTrace: rec.onTrace }), 'conn'), 'ftpConn timeout[500]')
        assert.deepEqual(rec.evs, [
            { type: 'timeout', timeLimit: 500, stage: 'connect' },
            { type: 'connect', ok: false, code: 'TIMEOUT' },
        ])
        await resolved(srv.waitControls(0), '連線須關閉')
    })

    it('FTP: 登入中伺服器斷線者conn以固定訊息拒絕', async function() {
        let { ftp } = await start('FTP', 'drop', { hooks: { CMD: ({ cmd, destroy }) => cmd === 'SYST' && (destroy(), true) } })
        assert.match(await rejected(ftp.conn(), 'conn'), /^ftpConn: can not connect to the server \((CLOSED|ECONNRESET)\)$/)
    })

    it('FTP: 登入中即quit者conn拒絕, 不待呼叫之操作視為未連線', async function() {
        let sg = signal()
        let { srv, ftp } = await start('FTP', 'quit', { hooks: { LOGIN: ({ cmd }) => cmd === 'PASS' && (sg.fire(), true) }, client: { timeLimit: 60000 } })
        let ps = [rejected(ftp.conn(), 'conn'), rejected(ftp.ls('.'), 'ls')]
        await sg.wait()
        assert.deepEqual(await resolved(ftp.quit(), 'quit'), 'ok')
        assert.deepEqual(await Promise.all(ps), ['ftpConn: can not connect to the server (CLOSED)', notInit])
        await resolved(srv.waitControls(0), '連線須關閉')
    })

    it('FTP: 重新連線時登入被拒者該操作以重新連線失敗拒絕, 不送出其指令; 伺服器恢復後下一個操作照常', async function() {
        let { srv, ftp } = await start('FTP', 'again', { hooks: { LOGIN: ({ n, cmd, reply }) => n === 2 && cmd === 'PASS' && (reply('530 login incorrect'), true) } })
        await resolved(ftp.conn(), 'conn')
        await resolved(srv.dropControls(), 'drop')
        let rec = recorder()
        assert.deepEqual(await rejected(ftp.isFile('./a.txt', { onTrace: rec.onTrace }), 'isFile'), 'ftpStat: can not reconnect to the server (530)')
        assert.deepEqual(rec.evs, [{ type: 'reconnect', ok: false }])
        assert.deepEqual(srv.cmds.filter((v) => /^mlst/i.test(v)), [])
        assert.deepEqual(await resolved(ftp.isFile('./a.txt'), 'isFile2'), true)
    })

    for (let [p, code, hooks, drop, sentOf] of [
        ['FTP', '530', { LOGIN: ({ n, cmd, reply }) => n > 1 && cmd === 'PASS' && (reply('530 login incorrect'), true) }, 'dropControls', (srv) => srv.cmds.filter((v) => !/^(feat|syst|user|pass|type)/i.test(v))],
        ['SFTP', 'AUTHENTICATION', { AUTH: ({ n }) => n === 1 }, 'dropClients', (srv) => [...srv.reqs]],
    ]) {
        it(`${p}: 各操作於重新連線失敗時, 訊息以該操作之名稱起首, 單次onTrace收到reconnect, 不送出其指令`, async function() {
            let { c, srv, ftp } = await start(p, `again-ops-${p}`, { hooks })
            put(c.fdLocal, 'up.txt', 'up')
            await resolved(ftp.conn(), 'conn')
            await resolved(srv[drop](), 'drop')
            let ops = [
                ['ftpLs', (o) => ftp.ls('.', o)],
                ['ftpStat', (o) => ftp.isFile('./a.txt', o)],
                ['ftpStat', (o) => ftp.isFolder('./a.txt', o)],
                ['ftpStat', (o) => ftp.stat('./a.txt', o)],
                ['ftpDownload', (o) => ftp.download('./a.txt', `${c.fdLocal}/dl.txt`, null, o)],
                ['ftpUpload', (o) => ftp.upload(`${c.fdLocal}/up.txt`, './up.txt', null, o)],
                ['ftpLs', (o) => ftp.syncToLocal('.', `${c.fdLocal}/sync`, null, o)],
                ['ftpLs', (o) => ftp.syncToRemote(c.fdLocal, '.', null, o)],
                ['ftpMkdir', (o) => ftp.mkdir('./d/x', o)],
                ['ftpMkdir', (o) => ftp.mkdir('./x', o)], //沒有要建立之資料夾者同樣取得連線
                ['ftpCwd', (o) => ftp.cwd('/', o)],
                ['ftpPwd', (o) => ftp.pwd(o)],
            ]
            let sent = sentOf(srv)
            for (let [i, [op, call]] of ops.entries()) {
                let rec = recorder()
                assert.deepEqual(await rejected(call({ onTrace: rec.onTrace }), `${i} ${op}`), `${op}: can not reconnect to the server (${code})`)
                assert.deepEqual(rec.evs.filter((v) => v.type !== 'hostKey'), [{ type: 'reconnect', ok: false }], `${i} ${op}`)
            }
            assert.deepEqual(sentOf(srv), sent)
        })
    }

})
