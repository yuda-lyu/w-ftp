import fs from 'fs'
import assert from 'assert/strict'
import { prepareDirs, put, tree, harness, rejected, resolved } from './lib/connTestKit.mjs'
import w from 'wsemi'


//FTP列舉結果之核對(規則R-LS-02、R-SN-05、R-SN-06): 清單不完整、同名、不能處理之名稱皆於任何傳輸之前整批拒絕; 名稱跨分段仍正確; 以假FTP伺服器重現
describe('api-ftp-listing', function() {

    let fdBase = './test/_tmp/api-ftp-listing'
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

    //connected, rows為{ <STAT之參數>: 列陣列 }, 未列之資料夾照原版; list為true時不支援STAT而改用LIST; more為其餘指令之攔截函數
    let connected = async (name, rows = {}, { list = false, more = () => false } = {}) => {
        let c = prepareDirs(fdBase, name)
        let srv = await h.ftpServer({
            fdRoot: c.fdSrv,
            hooks: {
                CMD: (x) => {
                    if (x.cmd === 'STAT' && list) {
                        x.reply('502 not implemented')
                        return true
                    }
                    if (x.cmd === 'STAT' && rows[x.arg]) {
                        x.reply(['211-Status:', ...rows[x.arg].map((v) => ` ${v}`), '211 End'].join('\r\n'))
                        return true
                    }
                    return more(x)
                },
                LIST: async ({ path, text, reply, waitDs, closeDsrv }) => {
                    reply('150 ok')
                    let ds = await waitDs()
                    ds.once('close', () => {
                        reply('226 done')
                        closeDsrv()
                    })
                    ds.end(rows[path] ? rows[path].map((v) => `${v}\r\n`).join('') : text)
                },
            },
        })
        let ftp = h.client('FTP', srv.port, { timeLimit: 8000, fdDownloadTemp: c.fdTemp })
        await resolved(ftp.conn(), 'conn')
        return { c, srv, ftp }
    }

    //nTransfer, 伺服器收到之傳輸指令數
    let nTransfer = (srv) => srv.cmds.filter((v) => /^(retr|stor|mkd|rnfr) /i.test(v)).length

    //syncsRejected, 兩種同步皆以exp(op)拒絕, 且未傳輸、本機與遠端不變
    let syncsRejected = async ({ c, srv, ftp }, exp) => {
        put(c.fdLocal, 'src/up.txt', 'up')
        let before = tree(c.fdSrv)
        assert.deepEqual(await rejected(ftp.syncToLocal('.', `${c.fdLocal}/dst`), 'syncToLocal'), exp('ftpSyncToLocal'))
        assert.deepEqual(await rejected(ftp.syncToRemote(`${c.fdLocal}/src`, '.'), 'syncToRemote'), exp('ftpSyncToRemote'))
        assert.deepEqual([nTransfer(srv), tree(c.fdSrv)], [0, before])
        assert.deepEqual(fs.existsSync(`${c.fdLocal}/dst`) ? tree(`${c.fdLocal}/dst`) : [], [])
    }

    let msgInvalid = 'ftpLs: invalid listing from the server: must not contain lines that can not be parsed'
    let ok = '-rw-r--r-- 1 u g 1 Jan 01 00:00 a.txt'

    for (let list of [false, true]) {

        let way = list ? 'LIST' : 'STAT'

        it(`${way}: 清單有解析不出之列: ls與兩種同步皆拒絕, 不傳輸任何檔`, async function() {
            for (let [i, bad] of ['+i8388621.48594,m825718503,r,s280,\tb.txt', 'type=file;size=1; b.txt', 'note: truncated'].entries()) {
                let s = await connected(`invalid-${way}-${i}`, { '.': [ok, bad] }, { list })
                put(s.c.fdSrv, 'a.txt', 'x')
                assert.deepEqual(await rejected(s.ftp.ls('.'), 'ls'), msgInvalid)
                await syncsRejected(s, () => msgInvalid)
            }
        })

        it(`${way}: 權限欄帶'.'、'+'、'@'者照常列舉與同步`, async function() {
            let { c, ftp } = await connected(`marks-${way}`, { '.': ['total 3', '-rw-r--r--. 1 u g 1 Jan 01 00:00 a.txt', '-rw-r--r--+ 1 u g 1 Jan 01 00:00 b.txt', 'drwxr-xr-x@ 2 u g 0 Jan 01 00:00 d'] }, { list })
            put(c.fdSrv, 'a.txt', 'A')
            put(c.fdSrv, 'b.txt', 'B')
            put(c.fdSrv, 'd/c.txt', 'C')
            assert.deepEqual((await resolved(ftp.ls('.'), 'ls')).map((v) => [v.name, v.size, v.isFolder]), [['a.txt', 1, false], ['b.txt', 1, false], ['d', 0, true]])
            assert.deepEqual((await resolved(ftp.syncToLocal('.', `${c.fdLocal}/dst`), 'sync')).num, 3)
            assert.deepEqual(tree(`${c.fdLocal}/dst`), ['a.txt', 'b.txt', 'd/', 'd/c.txt'])
        })

        it(`${way}: DOS格式之資料夾名以數字起首且含空白者, 同步至正確之資料夾`, async function() {
            let { c, ftp } = await connected(`dos-${way}`, { '.': ['04-27-00  09:09PM       <DIR>          2026 data'] }, { list })
            put(c.fdSrv, '2026 data/a.txt', 'A')
            assert.deepEqual((await resolved(ftp.ls('.'), 'ls')).map((v) => [v.name, v.isFolder]), [['2026 data', true]])
            await resolved(ftp.syncToLocal('.', `${c.fdLocal}/dst`), 'sync')
            assert.deepEqual(tree(`${c.fdLocal}/dst`), ['2026 data/', '2026 data/a.txt'])
        })

        it(`${way}: 同一資料夾解析後同名之兩項: 兩種同步皆於任何傳輸前拒絕; 逐字相同之列為同一項而照常`, async function() {
            let msg = (op) => `${op}: invalid names from the server: must not be the same within a folder`
            for (let [i, rows] of [
                [ok, `${ok} `],
                [ok, ok.replace(' 1 Jan', ' 2 Jan')],
                ['drwxr-xr-x 1 u g 0 Jan 01 00:00 a.txt', ok],
                ['-rw-r--r-- 1 u g 1 Jan 01 00:00 \u00e9.txt', '-rw-r--r-- 1 u g 1 Jan 01 00:00 e\u0301.txt'],
            ].entries()) {
                let s = await connected(`same-${way}-${i}`, { '.': rows }, { list })
                put(s.c.fdSrv, 'a.txt', 'x')
                assert.deepEqual((await resolved(s.ftp.ls('.'), 'ls')).length, 2, 'ls照列')
                await syncsRejected(s, msg)
            }
            let { c, ftp } = await connected(`same-ok-${way}`, { '.': [ok, ok] }, { list })
            put(c.fdSrv, 'a.txt', 'x')
            assert.deepEqual((await resolved(ftp.syncToLocal('.', `${c.fdLocal}/dst`), 'sync')).num, 1)
        })

    }

    it('同名位於子資料夾: 上層之檔亦不傳輸; 不同資料夾之同名者不算', async function() {
        let s = await connected('same-sub', { './d2': [ok, `${ok} `] })
        put(s.c.fdSrv, 'top.txt', 'x')
        put(s.c.fdSrv, 'd1/a.txt', 'x')
        put(s.c.fdSrv, 'd2/a.txt', 'x')
        await syncsRejected(s, (op) => `${op}: invalid names from the server: must not be the same within a folder`)
        let { c, ftp } = await connected('same-diff')
        put(c.fdSrv, 'd1/a.txt', 'x')
        put(c.fdSrv, 'd2/a.txt', 'x')
        assert.deepEqual((await resolved(ftp.syncToLocal('.', `${c.fdLocal}/dst`), 'sync')).num, 2)
    })

    it('syncToLocal: 有一項之名稱不能送回伺服器(控制字元)者, 列舉階段即整批拒絕, 其前之檔亦不下載', async function() {
        let bad = '-rw-r--r-- 1 u g 1 Jan 01 00:00 b\x7f.txt'
        for (let [name, rows] of [['top', { '.': [ok, bad] }], ['sub', { './d': [ok, bad] }]]) {
            let { c, srv, ftp } = await connected(`ctl-${name}`, rows)
            put(c.fdSrv, 'a.txt', 'x')
            put(c.fdSrv, 'd/a.txt', 'x')
            assert.deepEqual(await rejected(ftp.syncToLocal('.', `${c.fdLocal}/dst`), name), 'ftpSyncToLocal: invalid name from the server: must not contain control characters')
            assert.deepEqual([nTransfer(srv), tree(`${c.fdLocal}/dst`)], [0, []])
        }
    })

    it('syncToLocal: 超出levelLimit而不下載之名稱不檢查', async function() {
        let { c, ftp } = await connected('ctl-level', { './d': ['-rw-r--r-- 1 u g 1 Jan 01 00:00 b\x7f.txt'] })
        put(c.fdSrv, 'a.txt', 'x')
        put(c.fdSrv, 'd/a.txt', 'x')
        assert.deepEqual((await resolved(ftp.syncToLocal('.', `${c.fdLocal}/dst`, null, { levelLimit: 1 }), 'sync')).num, 1)
    })

    it('syncToRemote: 遠端既有之資料夾名含控制字元者, 不送出其列舉指令而以固定訊息拒絕, 不傳輸任何檔', async function() {
        let { c, srv, ftp } = await connected('ctl-remote', { '.': ['drwxr-xr-x 1 u g 0 Jan 01 00:00 b\x7f'] })
        put(c.fdLocal, 'src/up.txt', 'up')
        assert.deepEqual(await rejected(ftp.syncToRemote(`${c.fdLocal}/src`, '.'), 'syncToRemote'), 'ftpLs: invalid fdRemote: must not contain control characters')
        assert.deepEqual([nTransfer(srv), tree(c.fdSrv)], [0, []])
    })

    describe('名稱跨分段', function() {

        let name = '測站é𠮷.txt'

        //split, 把回覆於第i個位元組切成兩段送出
        let split = (text, at) => ({ replyRaw }) => {
            let b = Buffer.from(text)
            replyRaw(b.subarray(0, at))
            setTimeout(() => replyRaw(b.subarray(at)), 15) //使兩段分屬不同之接收
            return true
        }

        it('列舉之回覆於檔名之任一位元組處被切開, 名稱皆相同', async function() {
            let text = `211-Status:\r\n -rw-r--r-- 1 u g 1 Jan 01 00:00 ${name}\r\n211 End\r\n`
            let i0 = Buffer.from(text.slice(0, text.indexOf(name))).length
            let at = 0
            let { ftp } = await connected('split-ls', {}, { more: (x) => x.cmd === 'STAT' && split(text, at)(x) })
            for (let i = 0; i <= Buffer.from(name).length; i++) {
                at = i0 + i
                assert.deepEqual((await resolved(ftp.ls('.'), `ls ${i}`)).map((v) => v.name), [name], `第${i}個位元組`)
            }
        })

        it('PWD之回覆被切開: 重新連線後仍回到該資料夾', async function() {
            let text = `257 "/${name}" is the current directory\r\n`
            let { c, srv, ftp } = await connected('split-pwd', {}, { more: (x) => x.cmd === 'PWD' && split(text, 7)(x) })
            put(c.fdSrv, `${name}/a.txt`, 'x')
            await resolved(ftp.cwd(name), 'cwd')
            assert.deepEqual((await resolved(ftp.pwd(), 'pwd')).text, text.trim())
            await resolved(srv.dropControls(), 'drop')
            assert.deepEqual(await resolved(ftp.isFile('./a.txt'), 'isFile'), true)
            assert.deepEqual(srv.cmds.filter((v) => /^cwd /i.test(v)), [`cwd ${name}`, `cwd /${name}`])
        })

        it('非UTF-8之位元組照舊以替代字元表示, 不拋錯', async function() {
            let b = Buffer.concat([Buffer.from('211-Status:\r\n -rw-r--r-- 1 u g 1 Jan 01 00:00 '), Buffer.from([0xb4, 0xfa, 0xaf, 0xb8]), Buffer.from('.txt\r\n211 End\r\n')])
            let { ftp } = await connected('not-utf8', {}, { more: (x) => x.cmd === 'STAT' && (x.replyRaw(b), true) })
            let exp = Buffer.concat([Buffer.from([0xb4, 0xfa, 0xaf, 0xb8]), Buffer.from('.txt')]).toString()
            assert.deepEqual((await resolved(ftp.ls('.'), 'ls')).map((v) => v.name), [exp])
        })

    })

    describe('清單為空', function() {

        let msg = 'ftpLs: fdRemote is not a folder'

        for (let list of [false, true]) {
            it(`${list ? 'LIST' : 'STAT'}: 不存在之資料夾而伺服器回成功且無任何列: ls與syncToLocal拒絕; 既有之空資料夾照舊回[]`, async function() {
                //nope於MLST與CWD皆回不存在, 而列舉回成功
                let { c, srv, ftp } = await connected(`none-${list}`, { './nope': [], './empty': [] }, {
                    list,
                    more: (x) => ['MLST', 'CWD'].includes(x.cmd) && x.arg === './nope' && (x.reply('550 not found'), true),
                })
                fs.mkdirSync(`${c.fdSrv}/nope`)
                fs.mkdirSync(`${c.fdSrv}/empty`)
                assert.deepEqual(await rejected(ftp.ls('./nope'), 'nope'), msg)
                assert.deepEqual(await rejected(ftp.syncToLocal('./nope', `${c.fdLocal}/dst`), 'sync'), msg)
                assert.deepEqual(await resolved(ftp.ls('./empty'), 'empty'), [])
                assert.deepEqual((await resolved(ftp.syncToLocal('./empty', `${c.fdLocal}/dst`), 'sync empty')).num, 0)
                assert.match((await resolved(ftp.pwd(), 'pwd')).text, /^257 "\/"/, '工作資料夾不變')
                assert.deepEqual(srv.nAccept(), 1)
            })
        }

        it('不支援MLST者以CWD確認; 兩者皆不支援或拒絕查詢者維持[]', async function() {
            for (let [i, [no, exp]] of [
                [{ MLST: '502 no' }, null],
                [{ MLST: '502 no', PWD: '502 no' }, []],
                [{ MLST: '550 Permission denied' }, []],
                [{ MLST: '550 not found', PWD: '502 no' }, []],
                [{ MLST: '550 not found', CWD: '550 Permission denied' }, []],
                [{ MLST: '421 busy' }, []],
            ].entries()) {
                let { ftp } = await connected(`unsure-${i}`, { './nope': [] }, { more: (x) => no[x.cmd] !== undefined && (x.reply(no[x.cmd]), true) })
                if (exp === null) {
                    assert.deepEqual(await rejected(ftp.ls('./nope'), `${i}`), msg)
                }
                else {
                    assert.deepEqual(await resolved(ftp.ls('./nope'), `${i}`), exp, JSON.stringify(no))
                }
            }
        })

        it('路徑以斜線結尾者與不加者同一結果: 拒絕查詢者為[], 確認不存在者拒絕; 根目錄被拒查者為[]', async function() {
            for (let [i, [text, exp]] of [
                ['550 Permission denied', []],
                ['550 nope: Permission denied', []],
                ['550 /nope: not found', null],
            ].entries()) {
                for (let fd of ['./nope', './nope/', './nope//', '/nope/']) {
                    let { c, ftp } = await connected(`slash-${i}-${fd.length}`, { [fd]: [] }, { more: (x) => ['MLST', 'CWD'].includes(x.cmd) && /nope/.test(x.arg) && (x.reply(text), true) })
                    if (exp === null) {
                        assert.deepEqual(await rejected(ftp.ls(fd), `${text} ${fd}`), msg)
                        assert.deepEqual(await rejected(ftp.syncToLocal(fd, `${c.fdLocal}/dst`), `sync ${fd}`), msg)
                    }
                    else {
                        assert.deepEqual(await resolved(ftp.ls(fd), `${text} ${fd}`), exp)
                        assert.deepEqual((await resolved(ftp.syncToLocal(fd, `${c.fdLocal}/dst`), `sync ${fd}`)).num, 0)
                    }
                }
            }
            let { ftp } = await connected('slash-root', { '/': [] }, { more: (x) => ['MLST', 'CWD'].includes(x.cmd) && x.arg === '/' && (x.reply('550 Permission denied'), true) })
            assert.deepEqual(await resolved(ftp.ls('/'), 'root'), [])
        })

        it('以檔案路徑列舉而清單為空: 拒絕', async function() {
            let { c, ftp } = await connected('file', { './a.txt': [] })
            put(c.fdSrv, 'a.txt', 'x')
            assert.deepEqual(await rejected(ftp.ls('./a.txt'), 'ls'), msg)
        })

        it('syncToRemote: 目標資料夾尚不存在而伺服器回成功且無任何列, 照舊建立並上傳', async function() {
            let { c, ftp } = await connected('up-new', { './new': [] })
            put(c.fdLocal, 'src/a.txt', 'x')
            assert.deepEqual((await resolved(ftp.syncToRemote(`${c.fdLocal}/src`, './new'), 'sync')).num, 1)
            assert.deepEqual(tree(c.fdSrv), ['new/', 'new/a.txt'])
        })

    })

})
