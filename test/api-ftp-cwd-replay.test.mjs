import fs from 'fs'
import assert from 'assert/strict'
import { prepareDirs, put, harness, rejected, resolved } from './lib/connTestKit.mjs'
import w from 'wsemi'


//FTP重新連線所重放之cwd(規則R-CN-03): 切換成功後記其絕對路徑, 只留一筆; 取不到絕對路徑者保留歷次之路徑; 以假FTP伺服器重現
describe('api-ftp-cwd-replay', function() {

    let fdBase = './test/_tmp/api-ftp-cwd-replay'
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

    //connected, onPwd為PWD之攔截函數
    let connected = async (name, onPwd = () => false) => {
        let c = prepareDirs(fdBase, name)
        put(c.fdSrv, 'a/b/in-b.txt', 'b')
        put(c.fdSrv, 'a/in-a.txt', 'a')
        let srv = await h.ftpServer({ fdRoot: c.fdSrv, hooks: { CMD: (x) => x.cmd === 'PWD' && onPwd(x) } })
        let ftp = h.client('FTP', srv.port, { timeLimit: 3000, fdDownloadTemp: c.fdTemp })
        await resolved(ftp.conn(), 'conn')
        return { c, srv, ftp }
    }

    //says, PWD一律回指定之一行
    let says = (line) => (x) => {
        x.reply(line)
        return true
    }

    //replayed, 中斷控制連線後執行一個操作, 回傳重放之CWD與所在資料夾之檔名
    let replayed = async (srv, ftp) => {
        await resolved(srv.dropControls(), 'drop')
        let n = srv.cmds.length
        let names = (await resolved(ftp.ls('.'), 'ls')).filter((v) => !v.isFolder).map((v) => v.name)
        return [srv.cmds.slice(n).filter((v) => /^cwd /i.test(v)), names]
    }

    it('多次相對路徑之cwd: 只重放一個絕對路徑, 所在資料夾正確', async function() {
        let { srv, ftp } = await connected('many')
        for (let i = 0; i < 20; i++) {
            await resolved(ftp.cwd('a'), 'a')
            await resolved(ftp.cwd('..'), '..')
        }
        await resolved(ftp.cwd('a'), 'a')
        await resolved(ftp.cwd('b'), 'b')
        assert.deepEqual(await replayed(srv, ftp), [['cwd /a/b'], ['in-b.txt']])
        assert.deepEqual(await replayed(srv, ftp), [['cwd /a/b'], ['in-b.txt']])
    })

    it('絕對路徑之cwd: 不另送PWD, 重放該路徑', async function() {
        let { srv, ftp } = await connected('abs')
        await resolved(ftp.cwd('a'), 'a')
        await resolved(ftp.cwd('/a/b'), '/a/b')
        assert.deepEqual(srv.cmds.filter((v) => /^pwd/i.test(v)).length, 1)
        assert.deepEqual(await replayed(srv, ftp), [['cwd /a/b'], ['in-b.txt']])
    })

    for (let [name, reply] of [
        ['不支援PWD', '502 not implemented'],
        ['PWD之回覆不合格式', '257 current directory is /a'],
        ['PWD回相對路徑', '257 "a" is the current directory'],
        ['PWD回之路徑不能原樣送回', '257 " /a " is the current directory'],
    ]) {
        it(`${name}: cwd照常成功, 重放歷次之路徑`, async function() {
            let { srv, ftp } = await connected(`no-pwd-${name.length}`, says(reply))
            assert.deepEqual((await resolved(ftp.cwd('a'), 'a')).code, 250)
            assert.deepEqual((await resolved(ftp.cwd('b'), 'b')).code, 250)
            assert.deepEqual(await replayed(srv, ftp), [['cwd a', 'cwd b'], ['in-b.txt']])
        })
    }

    it('路徑含雙引號(PWD以兩個表示)與空白: 還原後重放', async function() {
        let { srv, ftp } = await connected('quote', says('257 "/a ""x"" b" is the current directory'))
        await resolved(ftp.cwd('a'), 'a')
        await resolved(srv.dropControls(), 'drop')
        let n = srv.cmds.length
        await rejected(ftp.ls('.'), 'ls')
        assert.deepEqual(srv.cmds.slice(n).filter((v) => /^cwd /i.test(v)), ['cwd /a "x" b'])
    })

    it('PWD時連線中斷: cwd已成功而照常回覆, 下一個操作重新連線後位於該資料夾', async function() {
        let n = 0
        let { srv, ftp } = await connected('drop', (x) => n++ === 0 && (x.destroy(), true))
        assert.deepEqual((await resolved(ftp.cwd('a'), 'a')).code, 250)
        let names = (await resolved(ftp.ls('.'), 'ls')).filter((v) => !v.isFolder).map((v) => v.name)
        assert.deepEqual([names, srv.nAccept()], [['in-a.txt'], 2])
    })

    it('失敗之cwd不記錄, 亦不送PWD', async function() {
        let { c, srv, ftp } = await connected('fail')
        await resolved(ftp.cwd('a'), 'a')
        await rejected(ftp.cwd('none'), 'none')
        assert.deepEqual(srv.cmds.filter((v) => /^pwd/i.test(v)).length, 1)
        assert.deepEqual(await replayed(srv, ftp), [['cwd /a'], ['in-a.txt']])
        assert.ok(fs.existsSync(c.fdSrv))
    })

})
