import fs from 'fs'
import assert from 'assert'
import w from 'wsemi'
import { settleWithin } from './lib/dlTestKit.mjs'
import { prepareDirs, put, tree, harness, resolved } from './lib/connTestKit.mjs'


//jsftp組指令後整串trim, 路徑首尾之空白(String.prototype.trim之定義)會被修剪或由伺服器修剪, 使操作落到另一檔(如upload(f,'a.txt ')覆蓋'a.txt'):
//  FTP之遠端路徑首尾含該等字元, mkdir與upload之資料夾段結尾含之, syncToRemote本機名稱組出之路徑段結尾含之者, 於送出任何指令與產生任何副作用前以固定訊息reject(規則R-ARG-06)
describe('api-ftp-arg-trim', function() {

    let fdBase = './test/_tmp/api-ftp-arg-trim'
    let TL = 1500

    let msg = (op, name = 'fpRemote') => `${op}: invalid ${name}: must not start or end with whitespace characters`
    let msgDirs = (op, name = 'fpRemote') => `${op}: invalid ${name}: must not contain folder names ending with whitespace characters`
    let msgRpathLocal = 'ftpSyncToRemote: invalid fdLocal: must not contain file or folder names ending with whitespace characters'

    //ws, String.prototype.trim會修剪、且非控制字元(控制字元另以其訊息拒絕, 見api-ftp-arg-ctl)之字元
    let ws = [' ', '\u{A0}', '\u{1680}', '\u{2000}', '\u{200A}', '\u{2028}', '\u{2029}', '\u{202F}', '\u{205F}', '\u{3000}', '\u{FEFF}']

    //values, 首尾各一之敵意值; v='a.txt'者與受害檔同名
    let values = [
        ...ws.map((c) => [`尾端U+${c.charCodeAt(0).toString(16).toUpperCase()}`, `a.txt${c}`]),
        ['開頭空白', ' a.txt'],
        ['開頭全形空白', '\u{3000}a.txt'],
        ['開頭BOM', '\u{FEFF}a.txt'],
        ['首尾空白', ' a.txt '],
        ['僅空白', ' '],
        ['多個尾端空白', 'a.txt  \u{3000}'],
    ]

    let entries = [
        { name: 'ls', exp: msg('ftpLs', 'fdRemote'), call: (f, p) => f.ls(p) },
        { name: 'stat', exp: msg('ftpStat'), call: (f, p) => f.stat(p) },
        { name: 'isFile', exp: msg('ftpStat'), call: (f, p) => f.isFile(p) },
        { name: 'isFolder', exp: msg('ftpStat'), call: (f, p) => f.isFolder(p) },
        { name: 'mkdir', exp: msg('ftpMkdir'), call: (f, p) => f.mkdir(p) },
        { name: 'cwd', exp: msg('ftpCwd'), call: (f, p) => f.cwd(p) },
        { name: 'download', exp: msg('ftpDownload'), side: 'nd', call: (f, p, c) => f.download(p, `${c.fdLocal}/nd/x.bin`) },
        { name: 'upload', exp: msg('ftpUpload'), call: (f, p, c) => f.upload(`${c.fdLocal}/up.bin`, p) },
        { name: 'syncToLocal', exp: msg('ftpSyncToLocal', 'fdRemote'), side: 'sl', call: (f, p, c) => f.syncToLocal(p, `${c.fdLocal}/sl`) },
        { name: 'syncToRemote', exp: msg('ftpSyncToRemote', 'fdRemote'), call: (f, p, c) => f.syncToRemote(c.fdSync, p) },
    ]

    let prepare = (name) => {
        let c = prepareDirs(fdBase, name)
        c.fdSync = `${c.fd}/sync`
        put(c.fdSrv, 'a.txt', 'victim')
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

    describe('各公開操作之首尾空白', function() {

        entries.forEach((ent, i) => {

            describe(ent.name, function() {

                let h = null
                let c = null
                let srv = null
                let ftp = null

                before(async function() {
                    h = harness()
                    c = prepare(`e${i}`)
                    srv = await h.ftpServer({ fdRoot: c.fdSrv })
                    ftp = h.client('FTP', srv.port, { timeLimit: TL, fdDownloadTemp: c.fdTemp })
                    await resolved(ftp.conn(), 'conn')
                    await resolved(ftp.pwd(), 'pwd(完成登入)')
                })

                after(async function() {
                    await h.cleanup()
                })

                values.forEach(([label, payload]) => {

                    it(`${label}: 送出任何指令前以固定訊息reject, 受害檔不變且無本機副作用`, async function() {
                        let n = srv.cmds.length
                        let na = srv.nAccept()
                        let r = await settleWithin(Promise.resolve().then(() => ent.call(ftp, payload, c)), 6000)
                        await settleWithin(ftp.pwd(), 4000)
                        assert.deepStrictEqual({
                            outcome: outcomeOf(r),
                            sent: srv.cmds.slice(n),
                            victim: fs.readFileSync(`${c.fdSrv}/a.txt`, 'utf8'),
                            srv: tree(c.fdSrv),
                            reconnect: srv.nAccept() - na,
                            side: ent.side ? fs.existsSync(`${c.fdLocal}/${ent.side}`) : false,
                        }, { outcome: ent.exp, sent: ['pwd'], victim: 'victim', srv: ['a.txt'], reconnect: 0, side: false })
                    })

                })

            })

        })

    })

    describe('資料夾段結尾空白', function() {

        let h = null
        beforeEach(function() {
            h = harness()
        })
        afterEach(async function() {
            await h.cleanup()
        })

        let connected = async (name) => {
            let c = prepare(name)
            let srv = await h.ftpServer({ fdRoot: c.fdSrv })
            let ftp = h.client('FTP', srv.port, { timeLimit: TL, fdDownloadTemp: c.fdTemp })
            await resolved(ftp.conn(), 'conn')
            await resolved(ftp.pwd(), 'pwd')
            return { c, srv, ftp }
        }

        let dirCases = [
            ['相對', 'd /f.txt'],
            ['多層之中段', 'x/d\u{3000}/f.txt'],
            ['絕對', '/abs/d\u{A0}/f.txt'],
            ['僅空白之段', 'x/ /f.txt'],
        ]

        dirCases.forEach(([label, p], i) => {
            it(`mkdir與upload(${label}): 以固定訊息reject, 不建立任何資料夾亦不送出指令`, async function() {
                let { c, srv, ftp } = await connected(`d${i}`)
                let rs = []
                for (let call of [() => ftp.mkdir(p), () => ftp.upload(`${c.fdLocal}/up.bin`, p)]) {
                    let n = srv.cmds.length
                    let r = await settleWithin(Promise.resolve().then(call), 6000)
                    await settleWithin(ftp.pwd(), 4000)
                    rs.push({ outcome: outcomeOf(r), sent: srv.cmds.slice(n), tree: tree(c.fdSrv) })
                }
                assert.deepStrictEqual(rs, [
                    { outcome: msgDirs('ftpMkdir'), sent: ['pwd'], tree: ['a.txt'] },
                    { outcome: msgDirs('ftpUpload'), sent: ['pwd'], tree: ['a.txt'] },
                ])
            })
        })

        it('syncToRemote之fdRemote含結尾空白之資料夾段: 以固定訊息reject且不列舉', async function() {
            let { c, srv, ftp } = await connected('syncfd')
            let n = srv.cmds.length
            let r = await settleWithin(ftp.syncToRemote(c.fdSync, 'x /y'), 6000)
            await settleWithin(ftp.pwd(), 4000)
            assert.deepStrictEqual({ outcome: outcomeOf(r), sent: srv.cmds.slice(n) }, { outcome: msgDirs('ftpSyncToRemote', 'fdRemote'), sent: ['pwd'] })
        })

        //本機名稱於Windows可由Node建立尾端空白與全形空白之檔與資料夾(\\?\路徑不修剪)
        let localNames = [
            ['檔名尾端空白', 'f.txt '],
            ['檔名尾端全形空白', 'f.txt\u{3000}'],
            ['資料夾名尾端空白', 'd /f.txt'],
            ['多層資料夾名尾端空白', 'a/b\u{3000}/f.txt'],
        ]

        localNames.forEach(([label, rel], i) => {
            it(`syncToRemote: 本機${label}, 於送出任何遠端指令(含列舉)前reject, 伺服器內容不變`, async function() {
                let { c, srv, ftp } = await connected(`local${i}`)
                put(c.fdSync, rel, 'bad')
                let n = srv.cmds.length
                let r = await settleWithin(ftp.syncToRemote(c.fdSync, '.'), 6000)
                await settleWithin(ftp.pwd(), 4000)
                assert.deepStrictEqual({ outcome: outcomeOf(r), sent: srv.cmds.slice(n), tree: tree(c.fdSrv) }, { outcome: msgRpathLocal, sent: ['pwd'], tree: ['a.txt'] })
            })
        })

        it('超出levelLimit而不列舉之本機名稱不影響同步', async function() {
            let { c, ftp } = await connected('level')
            put(c.fdSync, 'deep/f.txt ', 'bad')
            let res = await resolved(ftp.syncToRemote(c.fdSync, '.', null, { levelLimit: 1 }), 'sync')
            assert.strict.deepEqual(res.num, 1)
        })

    })

    describe('放行之空白', function() {

        let h = null
        beforeEach(function() {
            h = harness()
        })
        afterEach(async function() {
            await h.cleanup()
        })

        it('路徑中段之空白、檔名開頭空白(非整個路徑開頭)、U+0085照常上傳、查詢、下載', async function() {
            let c = prepare('allowed')
            let srv = await h.ftpServer({ fdRoot: c.fdSrv })
            let ftp = h.client('FTP', srv.port, { timeLimit: TL, fdDownloadTemp: c.fdTemp })
            await resolved(ftp.conn(), 'conn')
            for (let name of ['my dir/a b.txt', 'sub/ lead.txt', 'nel\u0085', 'm/x\u{3000}y.txt']) {
                await resolved(ftp.upload(`${c.fdLocal}/up.bin`, name), name)
                assert.strict.deepEqual(fs.readFileSync(`${c.fdSrv}/${name}`, 'utf8'), 'upload body', name)
                assert.strict.deepEqual(await resolved(ftp.isFile(name), name), true)
                await resolved(ftp.download(name, `${c.fdLocal}/back.bin`), name)
                assert.strict.deepEqual(fs.readFileSync(`${c.fdLocal}/back.bin`, 'utf8'), 'upload body', name)
            }
        })

        it('下載資料夾段結尾空白之路徑(單一指令送出, 不被修剪)照常', async function() {
            let c = prepare('dldir')
            put(c.fdSrv, 'd /f.txt', 'inside')
            let srv = await h.ftpServer({ fdRoot: c.fdSrv })
            let ftp = h.client('FTP', srv.port, { timeLimit: TL, fdDownloadTemp: c.fdTemp })
            await resolved(ftp.conn(), 'conn')
            await resolved(ftp.download('d /f.txt', `${c.fdLocal}/back.bin`), 'download')
            assert.strict.deepEqual(fs.readFileSync(`${c.fdLocal}/back.bin`, 'utf8'), 'inside')
        })

        it('SFTP不受此限(二進位封包, 不修剪): 尾端空白之路徑照常上傳', async function() {
            let c = prepare('sftp')
            let srv = await h.sftpServer({ fdRoot: c.fdSrv })
            let ftp = h.client('SFTP', srv.port, { timeLimit: 10000 })
            await resolved(ftp.conn(), 'conn')
            await resolved(ftp.upload(`${c.fdLocal}/up.bin`, 'a.txt '), 'upload')
            assert.strict.deepEqual(fs.readFileSync(`${c.fdSrv}/a.txt`, 'utf8'), 'victim')
            assert.strict.deepEqual(fs.readFileSync(`${c.fdSrv}/a.txt `, 'utf8'), 'upload body')
        })

    })

})
