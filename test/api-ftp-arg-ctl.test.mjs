import fs from 'fs'
import assert from 'assert'
import Jsftp from 'jsftp'
import w from 'wsemi'
import { settleWithin } from './lib/dlTestKit.mjs'
import { prepareDirs, put, tree, harness, resolved } from './lib/connTestKit.mjs'


//FTP之控制連線以行分隔指令: 路徑、帳號、密碼含CR、LF、NUL或其他控制字元(U+0001～U+001F、U+007F)者, 於送出任何指令與產生任何副作用前以固定訊息reject(規則R-ARG-01～R-ARG-03);
//  以假FTP伺服器(寬鬆行尾: 單獨之CR或LF亦視為指令結束)重現指令注入
describe('api-ftp-arg-ctl', function() {

    let fdBase = './test/_tmp/api-ftp-arg-ctl'
    let TL = 1500
    let VIC = 'DELE victim.txt' //被注入之指令, 成功注入即刪除伺服器上之受害檔

    //敵意輸入: 含各類控制字元, 前綴、中段、尾端皆有(尾端之CR LF於jsftp組指令時遭trim而未成注入, 仍須拒絕)
    let hostile = [
        ['CR', `a\r${VIC}`],
        ['LF', `a\n${VIC}`],
        ['CRLF', `a\r\n${VIC}`],
        ['開頭CRLF', `\r\n${VIC}`],
        ['尾端CRLF', 'a.txt\r\n'],
        ['NUL', 'a\x00b'],
        ['U+0001', 'a\x01b'],
        ['TAB', 'a\tb'],
        ['VT', 'a\x0Bb'],
        ['FF', 'a\x0Cb'],
        ['ESC', 'a\x1Bb'],
        ['U+001F', 'a\x1Fb'],
        ['DEL', 'a\x7Fb'],
    ]

    let msg = (op, name = 'fpRemote') => `${op}: invalid ${name}: must not contain control characters`
    let msgRpathLocal = 'ftpSyncToRemote: invalid fdLocal: must not contain file or folder names with control characters'
    let msgWire = 'ftpCommand: invalid command: must not contain control characters'

    //entries, 各公開操作 × 遠端字串參數; side為不得產生之本機副作用(相對於fdLocal)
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

    //prepare, 建立案例資料夾: 伺服器之受害檔、本機之上傳來源與同步來源
    let prepare = (name) => {
        let c = prepareDirs(fdBase, name)
        c.fdSync = `${c.fd}/sync`
        put(c.fdSrv, 'victim.txt', 'victim')
        put(c.fdLocal, 'up.bin', 'upload body')
        put(c.fdSync, 'ok.txt', 'sync body')
        return c
    }

    //outcomeOf, 呼叫結果之描述: reject值字串、'resolve'或'pending'
    let outcomeOf = (r) => {
        if (!r.settled) {
            return 'pending'
        }
        return r.ok ? 'resolve' : String(r.err)
    }

    after(function() {
        w.fsDeleteFolder(fdBase)
    })

    describe('各公開操作之敵意輸入', function() {

        entries.forEach((ent, i) => {

            describe(ent.name, function() {

                let h = null
                let c = null
                let srv = null

                before(async function() {
                    h = harness()
                    c = prepare(`e${i}`)
                    srv = await h.ftpServer({ fdRoot: c.fdSrv, anyLineEnd: true })
                })

                after(async function() {
                    await h.cleanup()
                })

                hostile.forEach(([label, payload]) => {

                    it(`${label}: 送出任何指令前以固定訊息reject, 受害檔仍在且無本機副作用`, async function() {
                        put(c.fdSrv, 'victim.txt', 'victim')
                        let ftp = h.client('FTP', srv.port, { timeLimit: TL, fdDownloadTemp: c.fdTemp })
                        await resolved(ftp.conn(), 'conn')
                        await resolved(ftp.pwd(), 'pwd(完成登入)')
                        let n = srv.cmds.length
                        let na = srv.nAccept()

                        let r = await settleWithin(Promise.resolve().then(() => ent.call(ftp, payload, c)), 6000)
                        //同一控制連線上之往返作為順序界線: 此前送出之指令此時必已到達伺服器
                        await settleWithin(ftp.pwd(), 4000)

                        assert.deepStrictEqual({
                            sent: srv.cmds.slice(n),
                            victim: fs.existsSync(`${c.fdSrv}/victim.txt`),
                            outcome: outcomeOf(r),
                            reconnect: srv.nAccept() - na,
                            side: ent.side ? fs.existsSync(`${c.fdLocal}/${ent.side}`) : false,
                        }, { sent: ['pwd'], victim: true, outcome: ent.exp, reconnect: 0, side: false })
                    })

                })

            })

        })

        it('控制連線已被伺服器關閉時, 敵意輸入不觸發重新連線', async function() {
            let h = harness()
            try {
                let c = prepare('dead')
                let srv = await h.ftpServer({ fdRoot: c.fdSrv, anyLineEnd: true })
                let bad = `a\r\n${VIC}`
                let rs = []
                for (let ent of entries) {
                    let ftp = h.client('FTP', srv.port, { timeLimit: TL, fdDownloadTemp: c.fdTemp })
                    await resolved(ftp.conn(), 'conn')
                    await resolved(ftp.pwd(), 'pwd')
                    await resolved(srv.dropControls({ how: 'end' }), 'drop')
                    await resolved(srv.waitControls(0), 'controls=0')
                    let na = srv.nAccept()
                    let n = srv.cmds.length
                    let r = await settleWithin(Promise.resolve().then(() => ent.call(ftp, bad, c)), 6000)
                    rs.push({ op: ent.name, outcome: outcomeOf(r), reconnect: srv.nAccept() - na, sent: srv.cmds.slice(n) })
                }
                assert.deepStrictEqual(rs, entries.map((ent) => ({ op: ent.name, outcome: ent.exp, reconnect: 0, sent: [] })))
            }
            finally {
                await h.cleanup()
            }
        })

        it('被拒絕之cwd不列入重新連線時之重放', async function() {
            let h = harness()
            try {
                let c = prepare('replay')
                put(c.fdSrv, 'sub/in.txt', 'x')
                let srv = await h.ftpServer({ fdRoot: c.fdSrv, anyLineEnd: true })
                let ftp = h.client('FTP', srv.port, { timeLimit: TL })
                await resolved(ftp.conn(), 'conn')
                await resolved(ftp.cwd('sub'), 'cwd sub')
                let r = await settleWithin(ftp.cwd(`x\r\n${VIC}`), 6000)
                assert.strict.deepEqual(outcomeOf(r), msg('ftpCwd'))
                await resolved(srv.dropControls({ how: 'end' }), 'drop')
                await resolved(srv.waitControls(0), 'controls=0')
                let n = srv.cmds.length
                await resolved(ftp.ls('.'), 'ls')
                assert.strict.deepEqual(srv.cmds.slice(n).filter((v) => /^(cwd|dele) /i.test(v)), ['cwd /sub'])
                assert.strict.deepEqual(fs.existsSync(`${c.fdSrv}/victim.txt`), true)
            }
            finally {
                await h.cleanup()
            }
        })

    })

    describe('conn之帳號與密碼(jsftp以USER、PASS送上控制連線)', function() {

        let h = null
        beforeEach(function() {
            h = harness()
        })
        afterEach(async function() {
            await h.cleanup()
        })

        let creds = [
            ['username', `u1\r\n${VIC}`],
            ['username', `u1\n${VIC}`],
            ['username', `u1\r${VIC}`],
            ['username', 'u1\x00'],
            ['username', 'u1\x7F'],
            ['password', `p1\r\n${VIC}`],
            ['password', `p1\n${VIC}`],
            ['password', `p1\r${VIC}`],
            ['password', 'p1\x00'],
            ['password', 'p1\t'],
        ]

        creds.forEach(([key, value], i) => {
            it(`${key}含控制字元(第${i + 1}組): conn以固定訊息reject, 不建立控制連線, 其後操作視為未連線`, async function() {
                let c = prepare(`cred${i}`)
                let srv = await h.ftpServer({ fdRoot: c.fdSrv, anyLineEnd: true })
                let ftp = h.client('FTP', srv.port, { timeLimit: TL, [key]: value })
                let r = await settleWithin(ftp.conn(), 6000)
                let r2 = await settleWithin(ftp.pwd(), 6000)
                //conn失敗後quit照常完成(第708項之契約), 其後之quit視為未連線
                let r3 = await settleWithin(ftp.quit(), 6000)
                let r4 = await settleWithin(ftp.quit(), 6000)
                assert.deepStrictEqual({
                    outcome: outcomeOf(r),
                    next: outcomeOf(r2),
                    quit: r3.ok ? r3.value : String(r3.err),
                    quit2: outcomeOf(r4),
                    sent: srv.cmds,
                    connections: srv.nAccept(),
                    victim: fs.existsSync(`${c.fdSrv}/victim.txt`),
                }, {
                    outcome: `ftpConn: invalid opt.${key}: must not contain control characters`,
                    next: `FTP has not been initialized. please use 'conn' to construct FTP`,
                    quit: 'ok',
                    quit2: `FTP has not been initialized. please use 'conn' to construct FTP`,
                    sent: [],
                    connections: 0,
                    victim: true,
                })
            })
        })

        it('拒絕訊息不回顯帳號與密碼', async function() {
            let c = prepare('echo')
            let srv = await h.ftpServer({ fdRoot: c.fdSrv })
            let secret = 'S3cr3t-value'
            let ftp = h.client('FTP', srv.port, { timeLimit: TL, password: `${secret}\r\n` })
            let r = await settleWithin(ftp.conn(), 6000)
            assert.strict.deepEqual(outcomeOf(r).indexOf(secret), -1)
            assert.strict.deepEqual(outcomeOf(r), 'ftpConn: invalid opt.password: must not contain control characters')
        })

    })

    describe('同步內部組出之路徑', function() {

        let h = null
        beforeEach(function() {
            h = harness()
        })
        afterEach(async function() {
            await h.cleanup()
        })

        let connected = async (name, server = {}) => {
            let c = prepare(name)
            let srv = await h.ftpServer({ fdRoot: c.fdSrv, anyLineEnd: true, ...server })
            let ftp = h.client('FTP', srv.port, { timeLimit: TL, fdDownloadTemp: c.fdTemp })
            await resolved(ftp.conn(), 'conn')
            await resolved(ftp.pwd(), 'pwd')
            return { c, srv, ftp }
        }

        //DEL(U+007F)為本機檔案系統(含Windows)可建立之控制字元; CR、LF於Windows不能建立為檔名, 判定同一函數
        let localNames = [
            ['檔名', `bad\x7Fname.txt`],
            ['資料夾名', `bad\x7Fdir/f.txt`],
            ['多層資料夾名', `a/b\x7Fc/f.txt`],
        ]

        localNames.forEach(([label, rel], i) => {
            it(`syncToRemote: 本機${label}含控制字元, 於送出任何遠端指令(含列舉)前reject, 伺服器內容不變`, async function() {
                let { c, srv, ftp } = await connected(`local${i}`)
                put(c.fdSync, rel, 'bad')
                let n = srv.cmds.length
                let before = tree(c.fdSrv)
                let r = await settleWithin(ftp.syncToRemote(c.fdSync, '.'), 6000)
                await settleWithin(ftp.pwd(), 4000)
                assert.deepStrictEqual({ outcome: outcomeOf(r), sent: srv.cmds.slice(n), tree: tree(c.fdSrv) }, { outcome: msgRpathLocal, sent: ['pwd'], tree: before })
            })
        })

        it('syncToRemote: 超出levelLimit而不會上傳之壞名稱不影響同步', async function() {
            let { c, ftp } = await connected('level')
            put(c.fdSync, `deep/bad\x7Fname.txt`, 'bad')
            let res = await resolved(ftp.syncToRemote(c.fdSync, '.', null, { levelLimit: 1 }), 'sync')
            assert.strict.deepEqual(res.num, 1)
            assert.strict.deepEqual(fs.readFileSync(`${c.fdSrv}/ok.txt`, 'utf8'), 'sync body')
        })

        //listing, 攔截根資料夾之STAT, 回應含控制字元名稱之列表(伺服器回報之名稱, 由本套件組為路徑再送回)
        let listing = (line) => (ctx) => {
            if (ctx.cmd === 'STAT' && ctx.arg === '.') {
                ctx.reply(`211-Status of .\r\n ${line}\r\n211 End`)
                return true
            }
            return false
        }

        //syncToLocal之列舉名稱: U+0001於Windows本機不能建立, 列舉時即以名稱檢查之固定訊息reject(R-SN-02);
        //  其餘(U+007F各平台本機皆可建立)於列舉時以下載入口之同一檢查判定. 兩者皆不送出含該名稱之指令
        let msgName = 'ftpSyncToLocal: invalid name from the server: must be a file or folder name that can be saved inside fdLocal'
        let msgCtl = 'ftpSyncToLocal: invalid name from the server: must not contain control characters'
        let ctlNames = [['U+0001', '\x01', process.platform === 'win32'], ['U+007F', '\x7F', false]]

        ctlNames.forEach(([label, ch, byName], i) => {
            it(`syncToLocal: 伺服器回報之檔名含控制字元(${label}), 以固定訊息reject且不送出含該名稱之指令`, async function() {
                let { c, srv, ftp } = await connected(`lsfile${i}`, { hooks: { CMD: listing(`-rw-r--r-- 1 ftp ftp 3 Jan 01 00:00 e${ch}.txt`) } })
                let n = srv.cmds.length
                let r = await settleWithin(ftp.syncToLocal('.', `${c.fdLocal}/out`), 6000)
                await settleWithin(ftp.pwd(), 4000)
                assert.deepStrictEqual({ outcome: outcomeOf(r), sent: srv.cmds.slice(n) }, { outcome: byName ? msgName : msgCtl, sent: ['stat .', 'pwd'] })
            })

            it(`syncToLocal: 伺服器回報之資料夾名含控制字元(${label}), 列舉該層前reject`, async function() {
                let { c, srv, ftp } = await connected(`lsdir${i}`, { hooks: { CMD: listing(`drw-r--r-- 1 ftp ftp 0 Jan 01 00:00 d${ch}`) } })
                let n = srv.cmds.length
                let r = await settleWithin(ftp.syncToLocal('.', `${c.fdLocal}/out`), 6000)
                await settleWithin(ftp.pwd(), 4000)
                assert.deepStrictEqual({ outcome: outcomeOf(r), sent: srv.cmds.slice(n) }, { outcome: byName ? msgName : msgCtl, sent: ['stat .', 'pwd'] })
            })
        })

        it('syncToRemote: 伺服器回報之資料夾名含控制字元, 列舉該層前reject且未上傳', async function() {
            let { c, srv, ftp } = await connected('lsdirup', { hooks: { CMD: listing('drw-r--r-- 1 ftp ftp 0 Jan 01 00:00 d\x7F') } })
            let n = srv.cmds.length
            let r = await settleWithin(ftp.syncToRemote(c.fdSync, '.'), 6000)
            await settleWithin(ftp.pwd(), 4000)
            assert.deepStrictEqual({ outcome: outcomeOf(r), sent: srv.cmds.slice(n) }, { outcome: msg('ftpLs', 'fdRemote'), sent: ['stat .', 'pwd'] })
        })

    })

    describe('非字串之路徑值', function() {

        let h = null
        beforeEach(function() {
            h = harness()
        })
        afterEach(async function() {
            await h.cleanup()
        })

        let connected = async (name) => {
            let c = prepare(name)
            put(c.fdSrv, 'sub/in.txt', 'x')
            put(c.fdSrv, '2024/in.txt', 'x')
            let srv = await h.ftpServer({ fdRoot: c.fdSrv, anyLineEnd: true })
            let ftp = h.client('FTP', srv.port, { timeLimit: TL })
            await resolved(ftp.conn(), 'conn')
            await resolved(ftp.pwd(), 'pwd')
            return { c, srv, ftp }
        }

        //msgReq, 必填路徑之非字串(含未給、空字串)被拒之固定訊息(規則R-ARG-07, 排程第951項續輪: 必填之路徑須為非空原始字串, FTP亦不再轉字串)
        let msgReq = (op, name = 'fpRemote') => `${op}: invalid ${name}: must be a non-empty string`

        //非必填之ls(預設'.')未給(undefined、null)取預設, 給了須為非空之原始字串(規則R-ARG-01); 必填之入口(stat、isFile、isFolder、cwd、syncToLocal、syncToRemote、mkdir)同樣拒收非字串
        let values = [
            ['陣列', () => [`x\r\n${VIC}`]],
            ['具toString之物件', () => ({ toString: () => `x\r\n${VIC}` })],
        ]
        let opsNs = [
            ['ls', (f, v) => f.ls(v), msgReq('ftpLs', 'fdRemote')],
            ['stat', (f, v) => f.stat(v), msgReq('ftpStat')],
            ['isFile', (f, v) => f.isFile(v), msgReq('ftpStat')],
            ['cwd', (f, v) => f.cwd(v), msgReq('ftpCwd')],
            ['syncToLocal', (f, v, c) => f.syncToLocal(v, `${c.fdLocal}/ns`), msgReq('ftpSyncToLocal', 'fdRemote')],
            ['syncToRemote', (f, v, c) => f.syncToRemote(c.fdSync, v), msgReq('ftpSyncToRemote', 'fdRemote')],
        ]

        values.forEach(([label, gen], i) => {
            it(`${label}含控制字元: 各入口因非字串而以固定訊息reject(ls依R-ARG-01, 必填依R-ARG-07), 皆不送出`, async function() {
                let { c, srv, ftp } = await connected(`ns${i}`)
                let rs = []
                for (let [name, call] of opsNs) {
                    let n = srv.cmds.length
                    let r = await settleWithin(Promise.resolve().then(() => call(ftp, gen(), c)), 6000)
                    await settleWithin(ftp.pwd(), 4000)
                    rs.push({ name, outcome: outcomeOf(r), sent: srv.cmds.slice(n) })
                }
                assert.deepStrictEqual(rs, opsNs.map(([name, , exp]) => ({ name, outcome: exp, sent: ['pwd'] })))
                assert.strict.deepEqual(fs.existsSync(`${c.fdSrv}/victim.txt`), true)
            })
        })

        it('無法轉為字串者(Symbol、toString拋錯)以固定訊息reject且不送出, 不嘗試轉字串', async function() {
            let { srv, ftp } = await connected('nsbad')
            let n = srv.cmds.length
            let k = 0
            let vs = [Symbol('x'), {
                toString: () => {
                    k++
                    throw new Error('boom')
                },
            }]
            let rs = []
            for (let v of vs) {
                rs.push(outcomeOf(await settleWithin(Promise.resolve().then(() => ftp.ls(v)), 6000)))
            }
            await settleWithin(ftp.pwd(), 4000)
            assert.strict.deepEqual(rs, [msgReq('ftpLs', 'fdRemote'), msgReq('ftpLs', 'fdRemote')])
            assert.strict.deepEqual(k, 0)
            assert.strict.deepEqual(srv.cmds.slice(n), ['pwd'])
        })

        it('toString每次回傳不同值者: ls、cwd、stat因非字串而拒收, toString一次都不呼叫(檢查之值即使用之值)', async function() {
            let { c, srv, ftp } = await connected('toctou')
            let rs = []
            let ks = {}
            for (let [name, call] of [['ls', (v) => ftp.ls(v)], ['cwd', (v) => ftp.cwd(v)], ['stat', (v) => ftp.stat(v)]]) {
                let k = 0
                let v = { toString: () => (k++ === 0 ? 'sub' : `x\r\n${VIC}`) }
                let n = srv.cmds.length
                let r = await settleWithin(Promise.resolve().then(() => call(v)), 6000)
                await settleWithin(ftp.pwd(), 4000)
                ks[name] = k
                rs.push({ name, outcome: outcomeOf(r), injected: srv.cmds.slice(n).filter((s) => s.startsWith('DELE')) })
            }
            assert.strict.deepEqual(rs, [
                { name: 'ls', outcome: msgReq('ftpLs', 'fdRemote'), injected: [] },
                { name: 'cwd', outcome: msgReq('ftpCwd'), injected: [] },
                { name: 'stat', outcome: msgReq('ftpStat'), injected: [] },
            ])
            assert.strict.deepEqual(ks, { ls: 0, cwd: 0, stat: 0 })
            assert.strict.deepEqual(fs.existsSync(`${c.fdSrv}/victim.txt`), true)
        })

        it('同步入口之fdRemote為非字串(含具toString之物件): 以固定訊息拒收, 不轉字串、不送出、不建立本機資料夾、不上傳', async function() {
            let { c, srv, ftp } = await connected('toctousync')
            let rs = []
            for (let [name, call] of [['syncToLocal', (v) => ftp.syncToLocal(v, `${c.fdLocal}/ts`)], ['syncToRemote', (v) => ftp.syncToRemote(c.fdSync, v)]]) {
                let k = 0
                let v = { toString: () => (k++ === 0 ? 'sub' : `x\r\n${VIC}`) }
                let n = srv.cmds.length
                let r = await settleWithin(Promise.resolve().then(() => call(v)), 6000)
                await settleWithin(ftp.pwd(), 4000)
                rs.push({ name, outcome: outcomeOf(r), k, sent: srv.cmds.slice(n) })
            }
            assert.strict.deepEqual(rs, [
                { name: 'syncToLocal', outcome: msgReq('ftpSyncToLocal', 'fdRemote'), k: 0, sent: ['pwd'] },
                { name: 'syncToRemote', outcome: msgReq('ftpSyncToRemote', 'fdRemote'), k: 0, sent: ['pwd'] },
            ])
            assert.strict.deepEqual(srv.cmds.filter((s) => /victim/.test(s)), [])
            assert.strict.deepEqual(fs.existsSync(`${c.fdSrv}/victim.txt`), true)
            assert.strict.deepEqual(fs.existsSync(`${c.fdSrv}/sub/ok.txt`), false)
            assert.strict.deepEqual(fs.existsSync(`${c.fdLocal}/ts`), false)
        })

        it('syncToRemote之數字fdRemote(第951項前輪曾上傳至該資料夾, 續輪收嚴): 以固定訊息拒收, 不上傳至任何位置', async function() {
            let { c, ftp } = await connected('numsync')
            let e = await settleWithin(Promise.resolve().then(() => ftp.syncToRemote(c.fdSync, 2024)), 6000)
            assert.strict.deepEqual(outcomeOf(e), msgReq('ftpSyncToRemote', 'fdRemote'))
            assert.strict.deepEqual([fs.existsSync(`${c.fdSrv}/2024/ok.txt`), fs.existsSync(`${c.fdSrv}/ok.txt`)], [false, false])
        })

        it('mkdir之非字串輸入一律拒收(不轉字串); download、upload之非字串沿用原拒絕; 皆不送出', async function() {
            let { c, srv, ftp } = await connected('nsother')
            let n = srv.cmds.length
            let r = await settleWithin(Promise.resolve().then(() => ftp.mkdir([`x\r\n${VIC}/f`])), 6000)
            let d = await settleWithin(Promise.resolve().then(() => ftp.download(['sub/in.txt'], `${c.fdLocal}/z.bin`)), 6000)
            let u = await settleWithin(Promise.resolve().then(() => ftp.upload(`${c.fdLocal}/up.bin`, ['x'])), 6000)
            await settleWithin(ftp.pwd(), 4000)
            assert.strict.deepEqual(outcomeOf(r), msgReq('ftpMkdir'))
            assert.strict.deepEqual([outcomeOf(d), outcomeOf(u)], ['ftpDownload: invalid fpRemote: must be a non-empty string', 'ftpUpload: invalid fpRemote: must be a non-empty string'])
            assert.strict.deepEqual(srv.cmds.slice(n), ['pwd'])
        })

        it('必填之cwd與非必填之ls收數字皆拒收; ls未給與null取預設「.」, 非空字串照送', async function() {
            let { srv, ftp } = await connected('nsok')
            let n = srv.cmds.length
            let e = await settleWithin(Promise.resolve().then(() => ftp.cwd(2024)), 6000)
            assert.strict.deepEqual(outcomeOf(e), msgReq('ftpCwd'))
            let l = await settleWithin(Promise.resolve().then(() => ftp.ls(2024)), 6000)
            assert.strict.deepEqual(outcomeOf(l), msgReq('ftpLs', 'fdRemote'))
            await resolved(ftp.ls(), 'ls()')
            await resolved(ftp.ls(null), 'ls(null)')
            await resolved(ftp.ls('2024'), 'ls(\'2024\')')
            assert.strict.deepEqual(srv.cmds.slice(n), ['stat .', 'stat .', 'stat 2024'])
        })

    })

    describe('放行之字元', function() {

        let h = null
        beforeEach(function() {
            h = harness()
        })
        afterEach(async function() {
            await h.cleanup()
        })

        //U+2028、U+2029、U+0085以UTF-8送出時不含CR、LF、NUL之位元組, 屬一般字元
        let LS = String.fromCharCode(0x2028)
        let PS = String.fromCharCode(0x2029)
        let NEL = String.fromCharCode(0x85)

        it('U+2028、U+2029、U+0085、全形空白、中文與一般符號照常上傳、查詢、下載', async function() {
            let c = prepare('allowed')
            let srv = await h.ftpServer({ fdRoot: c.fdSrv, anyLineEnd: true })
            let ftp = h.client('FTP', srv.port, { timeLimit: TL, fdDownloadTemp: c.fdTemp })
            await resolved(ftp.conn(), 'conn')
            let name = `n${LS}${PS}${NEL}${String.fromCharCode(0x3000)} ${String.fromCharCode(0x4E2D)} ~!@#$%^&().txt`
            await resolved(ftp.upload(`${c.fdLocal}/up.bin`, name), 'upload')
            assert.strict.deepEqual(fs.readFileSync(`${c.fdSrv}/${name}`, 'utf8'), 'upload body')
            assert.strict.deepEqual(await resolved(ftp.isFile(name), 'isFile'), true)
            await resolved(ftp.download(name, `${c.fdLocal}/back.bin`), 'download')
            assert.strict.deepEqual(fs.readFileSync(`${c.fdLocal}/back.bin`, 'utf8'), 'upload body')
            assert.strict.deepEqual(srv.cmds.filter((s) => s === `retr ${name}`).length, 1)
            assert.strict.deepEqual(srv.cmds.filter((s) => /^dele /i.test(s)), [])
        })

    })

    describe('指令送出點之守門', function() {

        let h = null
        beforeEach(function() {
            h = harness()
        })
        afterEach(async function() {
            await h.cleanup()
        })

        it('繞過入口檢查而組出含CR LF之指令(模擬漏檢之路徑)亦不送出, 其後之操作照常', async function() {
            let c = prepare('wire')
            let srv = await h.ftpServer({ fdRoot: c.fdSrv, anyLineEnd: true })
            let ftp = h.client('FTP', srv.port, { timeLimit: TL })
            await resolved(ftp.conn(), 'conn')
            await resolved(ftp.pwd(), 'pwd')
            let n = srv.cmds.length
            let orig = Jsftp.prototype.raw
            let r = null
            try {
                Jsftp.prototype.raw = function(name, p, cb) {
                    return orig.call(this, name, `${p}\r\n${VIC}`, cb)
                }
                r = await settleWithin(ftp.ls('.'), 6000)
            }
            finally {
                Jsftp.prototype.raw = orig
            }
            await settleWithin(ftp.pwd(), 4000)
            assert.deepStrictEqual({ outcome: outcomeOf(r), sent: srv.cmds.slice(n), victim: fs.existsSync(`${c.fdSrv}/victim.txt`) }, { outcome: msgWire, sent: ['pwd'], victim: true })
            let list = await resolved(ftp.ls('.'), 'ls after')
            assert.strict.deepEqual(list.map((v) => v.name).sort(), ['victim.txt'])
        })

    })

})
