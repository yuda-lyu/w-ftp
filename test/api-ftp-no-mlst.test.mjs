import fs from 'fs'
import assert from 'assert/strict'
import { prepareDirs, put, tree, harness, rejected, resolved } from './lib/connTestKit.mjs'
import w from 'wsemi'


//伺服器不支援MLST(回500、501、502、504)時, 檔案與資料夾之種類改以SIZE、CWD或上層資料夾之列表判定(規則R-MLST-02); 以假FTP伺服器重現
describe('api-ftp-no-mlst', function() {

    let fdBase = './test/_tmp/api-ftp-no-mlst'
    let codes = [500, 501, 502, 504]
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

    //connected, no為{ 指令名: 回應碼 }, 該指令一律回該碼; more為其餘指令之攔截函數
    let connected = async (name, no, more = () => false) => {
        let c = prepareDirs(fdBase, name)
        let srv = await h.ftpServer({
            fdRoot: c.fdSrv,
            hooks: {
                CMD: (x) => {
                    if (no[x.cmd] !== undefined) {
                        x.reply(`${no[x.cmd]} command not supported`)
                        return true
                    }
                    return more(x)
                },
            },
        })
        let ftp = h.client('FTP', srv.port, { timeLimit: 8000, fdDownloadTemp: c.fdTemp })
        await resolved(ftp.conn(), 'conn')
        return { c, srv, ftp }
    }

    //onceCwd, 設on為true後, 下一個指定參數之CWD由act處理一次
    let onceCwd = (arg, act) => {
        let st = { on: false }
        st.hook = (x) => {
            if (!st.on || x.cmd !== 'CWD' || x.arg !== arg) {
                return false
            }
            st.on = false
            act(x)
            return true
        }
        return st
    }

    //count, 伺服器收到某指令之次數
    let count = (srv, cmd) => srv.cmds.filter((v) => v.split(' ')[0].toUpperCase() === cmd).length

    //kinds, 三種路徑之[isFile, isFolder]
    let kinds = async (ftp, pre = './') => {
        let rs = []
        for (let p of ['a.txt', 'd', 'none']) {
            rs.push([await resolved(ftp.isFile(`${pre}${p}`), 'isFile'), await resolved(ftp.isFolder(`${pre}${p}`), 'isFolder')])
        }
        return rs
    }
    let kindsOk = [[true, false], [false, true], [false, false]]

    for (let code of codes) {

        it(`MLST回${code}: 查詢、下載、上傳(新資料夾與既有資料夾)、建資料夾與兩種同步皆照常, 工作資料夾不變, 同一連線只送一次MLST`, async function() {
            let { c, srv, ftp } = await connected(`all-${code}`, { MLST: code })
            put(c.fdSrv, 'w/a.txt', 'abc')
            put(c.fdSrv, 'w/d/b.txt', 'bcde')
            await resolved(ftp.cwd('w'), 'cwd')

            assert.deepEqual(await kinds(ftp), kindsOk)
            let r = await resolved(ftp.stat('./a.txt'), 'stat')
            assert.deepEqual([r.size, r.isFile, r.isFolder, r.mtime, typeof r.rmlst.err, r.rmlst.err.includes(String('command not supported'))], [3, true, false, '', 'string', true])

            assert.deepEqual(await resolved(ftp.download('./a.txt', `${c.fdLocal}/a.txt`), 'download'), 'ok')
            assert.deepEqual(fs.readFileSync(`${c.fdLocal}/a.txt`, 'utf8'), 'abc')
            assert.deepEqual(await rejected(ftp.download('./d', `${c.fdLocal}/d`), 'folder'), 'ftpDownload: fpRemote is not a file')

            for (let rp of ['./n1/n2/1.txt', './n1/n2/2.txt', './d/3.txt', './a.txt']) {
                assert.deepEqual(await resolved(ftp.upload(`${c.fdLocal}/a.txt`, rp), rp), 'ok')
            }
            assert.deepEqual(await resolved(ftp.mkdir('./d/x'), 'mkdir既有'), 'ok')
            assert.deepEqual(await resolved(ftp.mkdir('./m1/m2/x'), 'mkdir新建'), 'ok')

            assert.deepEqual((await resolved(ftp.syncToLocal('.', `${c.fdLocal}/s`), 'syncToLocal')).num, 5)
            put(`${c.fdLocal}/s`, 'd/new/4.txt', 'four')
            assert.deepEqual((await resolved(ftp.syncToRemote(`${c.fdLocal}/s`, '.'), 'syncToRemote')).num, 1)

            assert.deepEqual(tree(c.fdSrv), [
                'w/', 'w/a.txt', 'w/d/', 'w/d/3.txt', 'w/d/b.txt', 'w/d/new/', 'w/d/new/4.txt',
                'w/m1/', 'w/m1/m2/', 'w/n1/', 'w/n1/n2/', 'w/n1/n2/1.txt', 'w/n1/n2/2.txt',
            ])
            assert.match((await resolved(ftp.pwd(), 'pwd')).text, /^257 "\/w"/)
            assert.deepEqual([count(srv, 'MLST'), srv.nAccept()], [1, 1])
        })

        it(`MLST與SIZE皆回${code}: 種類由CWD與上層資料夾之列表判定; 下載因取不到大小而拒絕, 不誤報為非檔案`, async function() {
            let { c, ftp } = await connected(`size-${code}`, { MLST: code, SIZE: code })
            put(c.fdSrv, 'a.txt', 'abc')
            put(c.fdSrv, 'd/b.txt', 'b')
            assert.deepEqual(await kinds(ftp), kindsOk)
            assert.deepEqual(await kinds(ftp, '/'), kindsOk)
            assert.deepEqual(await rejected(ftp.download('./a.txt', `${c.fdLocal}/a.txt`), 'download'), 'ftpDownload: can not get the size of file fpRemote')
            assert.deepEqual(await resolved(ftp.mkdir('./d/x'), 'mkdir既有'), 'ok')
        })

        it(`MLST與PWD皆回${code}(無從切回工作資料夾): 不送CWD, 資料夾由上層資料夾之列表判定`, async function() {
            let { c, srv, ftp } = await connected(`pwd-${code}`, { MLST: code, PWD: code })
            put(c.fdSrv, 'a.txt', 'abc')
            put(c.fdSrv, 'd/b.txt', 'b')
            assert.deepEqual(await kinds(ftp), kindsOk)
            assert.deepEqual([await resolved(ftp.isFolder('d'), 'd'), await resolved(ftp.isFolder('/'), '/'), await resolved(ftp.isFolder('/d/'), '/d/')], [true, true, true])
            assert.deepEqual(await resolved(ftp.upload(`${c.fdSrv}/a.txt`, './d/c.txt'), 'upload'), 'ok')
            assert.deepEqual(await resolved(ftp.mkdir('./d/x'), 'mkdir既有'), 'ok')
            assert.deepEqual(count(srv, 'CWD'), 0)
        })

    }

    it('支援MLST而不支援SIZE: 種類照MLST; 下載與上傳因取不到大小而拒絕(行為同前)', async function() {
        let { c, ftp } = await connected('only-size', { SIZE: 502 })
        put(c.fdSrv, 'a.txt', 'abc')
        put(c.fdSrv, 'd/b.txt', 'b')
        assert.deepEqual(await kinds(ftp), kindsOk)
        assert.deepEqual(await rejected(ftp.download('./a.txt', `${c.fdLocal}/a.txt`), 'download'), 'ftpDownload: can not get the size of file fpRemote')
        let err = await rejected(ftp.upload(`${c.fdSrv}/a.txt`, './d/c.txt'), 'upload')
        assert.match(String(err.message), /^ftpUpload: .*, fpRemote is not changed/)
        assert.deepEqual(tree(c.fdSrv), ['a.txt', 'd/', 'd/b.txt'])
    })

    it('支援MLST者(回550才是查無): 不送CWD、PWD, 每次查詢各送一次MLST', async function() {
        let { c, srv, ftp } = await connected('normal', {})
        put(c.fdSrv, 'a.txt', 'abc')
        put(c.fdSrv, 'd/b.txt', 'b')
        assert.deepEqual(await kinds(ftp), kindsOk)
        assert.deepEqual([count(srv, 'MLST'), count(srv, 'CWD'), count(srv, 'PWD')], [6, 0, 0])
    })

    it('重新連線後: 於新連線再問一次MLST', async function() {
        let { c, srv, ftp } = await connected('again', { MLST: 502 })
        put(c.fdSrv, 'd/b.txt', 'b')
        assert.deepEqual(await resolved(ftp.isFolder('./d'), '1'), true)
        await resolved(srv.dropControls(), 'drop')
        assert.deepEqual(await resolved(ftp.isFolder('./d'), '2'), true)
        assert.deepEqual([count(srv, 'MLST'), srv.nAccept()], [2, 2])
    })

    it('以CWD判定資料夾後切不回工作資料夾: 放棄該連線, 下一個操作重新連線並回到工作資料夾', async function() {
        let st = onceCwd('/w', (x) => x.reply('550 failed'))
        let { c, srv, ftp } = await connected('restore', { MLST: 502 }, st.hook)
        put(c.fdSrv, 'w/d/b.txt', 'b')
        await resolved(ftp.cwd('w'), 'cwd')
        st.on = true
        assert.deepEqual(await resolved(ftp.isFolder('./d'), 'isFolder'), true)
        assert.deepEqual((await resolved(ftp.ls('.'), 'ls')).map((v) => v.name), ['d'], '仍以工作資料夾為準')
        assert.deepEqual(srv.nAccept(), 2)
    })

    it('以CWD判定時控制連線中斷: 該次查詢reject, 下一個操作回到工作資料夾', async function() {
        let st = onceCwd('./d', (x) => x.destroy())
        let { c, ftp } = await connected('drop', { MLST: 502 }, st.hook)
        put(c.fdSrv, 'w/d/b.txt', 'b')
        await resolved(ftp.cwd('w'), 'cwd')
        st.on = true
        assert.deepEqual(await rejected(ftp.isFolder('./d'), 'isFolder'), 'ftpStat: the connection to the server is closed (CLOSED)')
        assert.deepEqual((await resolved(ftp.ls('.'), 'ls')).map((v) => v.name), ['d'])
    })

    it('不支援MLST且CWD因權限被拒: 不當成查無, 由上層資料夾之列表判定', async function() {
        let { c, ftp } = await connected('denied', { MLST: 502 }, (x) => x.cmd === 'CWD' && /d$/.test(x.arg) && (x.reply('550 Permission denied'), true))
        put(c.fdSrv, 'd/b.txt', 'b')
        assert.deepEqual(await resolved(ftp.isFolder('./d'), 'isFolder'), true)
        assert.deepEqual(await resolved(ftp.isFolder('./none'), 'none'), false)
    })

    it('不支援MLST且上層資料夾亦列不出或清單解析不出: 種類不明, isFile與isFolder皆為false', async function() {
        for (let [i, reply] of ['550 no access', '211-x\r\n ???\r\n211 End'].entries()) {
            let { c, ftp } = await connected(`unknown-${i}`, { MLST: 502, SIZE: 502, PWD: 502 }, (x) => x.cmd === 'STAT' && (x.reply(reply), true))
            put(c.fdSrv, 'a.txt', 'abc')
            assert.deepEqual([await resolved(ftp.isFile('./a.txt'), 'isFile'), await resolved(ftp.isFolder('./a.txt'), 'isFolder')], [false, false])
        }
    })

    it('不支援MLST且無法以CWD判定: 根目錄下之資料夾由根目錄之列表判定, 不受工作資料夾影響', async function() {
        let { c, ftp } = await connected('root', { MLST: 502, PWD: 502 })
        put(c.fdSrv, 'd/b.txt', 'b')
        put(c.fdSrv, 'w/e/b.txt', 'b')
        await resolved(ftp.cwd('w'), 'cwd')
        assert.deepEqual([await resolved(ftp.isFolder('/d'), '/d'), await resolved(ftp.isFolder('/e'), '/e'), await resolved(ftp.isFolder('./e'), './e')], [true, false, true])
    })

    it('以上層資料夾之列表判定時控制連線中斷: 該次查詢reject, 不當成查無', async function() {
        let { c, ftp } = await connected('list-drop', { MLST: 502, PWD: 502 }, (x) => x.cmd === 'STAT' && (x.destroy(), true))
        put(c.fdSrv, 'd/b.txt', 'b')
        assert.deepEqual(await rejected(ftp.isFolder('./d'), 'isFolder'), 'ftpStat: the connection to the server is closed (CLOSED)')
    })

    describe('建資料夾時他方已先建立', function() {

        for (let [name, no] of [['支援MLST', {}], ['不支援MLST', { MLST: 502 }]]) {

            it(`${name}: MKD被拒而該資料夾已存在時視為成功(上傳與mkdir)`, async function() {
                let c0 = null
                //比照他方於查詢與MKD之間先建立: 收到MKD時先建好該資料夾再照原版處理(回550)
                let { c, ftp } = await connected(`race-${name === '支援MLST' ? 1 : 0}`, no, (x) => x.cmd === 'MKD' && (fs.mkdirSync(`${c0}/${x.arg}`, { recursive: true }), false))
                c0 = c.fdSrv
                put(c.fdLocal, 'a.txt', 'abc')
                assert.deepEqual(await resolved(ftp.upload(`${c.fdLocal}/a.txt`, './p/q/a.txt'), 'upload'), 'ok')
                assert.deepEqual(await resolved(ftp.mkdir('./m/n/x'), 'mkdir'), 'ok')
                assert.deepEqual(tree(c.fdSrv), ['m/', 'm/n/', 'p/', 'p/q/', 'p/q/a.txt'])
            })

            it(`${name}: MKD被拒而該資料夾不存在時以原本之錯誤碼拒絕`, async function() {
                let { c, ftp } = await connected(`deny-${name === '支援MLST' ? 1 : 0}`, no, (x) => x.cmd === 'MKD' && (x.reply('553 not allowed'), true))
                put(c.fdLocal, 'a.txt', 'abc')
                let e1 = await rejected(ftp.upload(`${c.fdLocal}/a.txt`, './p/a.txt'), 'upload')
                let e2 = await rejected(ftp.mkdir('./m/x'), 'mkdir')
                assert.deepEqual([e1.message, e1.code], ['ftpUpload: can not create the folder of fpRemote (553), fpRemote is not changed', 553])
                assert.deepEqual([e2.message, e2.code], ['ftpMkdir: the server request failed (553)', 553])
                assert.deepEqual(tree(c.fdSrv), [])
            })

        }

    })

})
