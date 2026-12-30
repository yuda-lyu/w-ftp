import fs from 'fs'
import assert from 'assert/strict'
import { signal, gate } from './lib/dlTestKit.mjs'
import { prepareDirs, put, tree, harness, rejected, resolved } from './lib/connTestKit.mjs'
import w from 'wsemi'


//SFTP建立資料夾時既有項目之判定(規則R-UL-09)與列舉項目之種類(規則R-LS-03); 以假SFTP伺服器重現
describe('api-sftp-folder-kind', function() {

    let fdBase = './test/_tmp/api-sftp-folder-kind'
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

    let connected = async (name, hooks = {}) => {
        let c = prepareDirs(fdBase, name)
        let srv = await h.sftpServer({ fdRoot: c.fdSrv, hooks })
        let ftp = h.client('SFTP', srv.port, { timeLimit: 8000, fdDownloadTemp: c.fdTemp })
        await resolved(ftp.conn(), 'conn')
        put(c.fdLocal, 'a.txt', 'abc')
        return { c, srv, ftp }
    }

    //asLink, 不跟隨連結之查詢(LSTAT)把名為link之項目回報為連結, 跟隨者(STAT)照其目標之種類(比照真實伺服器)
    let asLink = { attrs: (a, p, req) => req === 'LSTAT' && /(^|\/)link$/.test(p) ? { ...a, mode: 0o120777 } : a }

    describe('目標資料夾為連結', function() {

        it('指向資料夾: 上傳、建立其下多層資料夾、syncToRemote皆照常, 不重建該連結', async function() {
            let { c, srv, ftp } = await connected('link', asLink)
            fs.mkdirSync(`${c.fdSrv}/link`)
            assert.deepEqual(await resolved(ftp.isFolder('/link'), 'isFolder'), true)
            assert.deepEqual(await resolved(ftp.upload(`${c.fdLocal}/a.txt`, '/link/a.txt'), '絕對路徑'), 'ok')
            assert.deepEqual(await resolved(ftp.upload(`${c.fdLocal}/a.txt`, './link/n1/n2/a.txt'), '相對路徑'), 'ok')
            assert.deepEqual(await resolved(ftp.mkdir('/link/x'), 'mkdir既有'), 'ok')
            assert.deepEqual(await resolved(ftp.mkdir('/link/m1/m2/x'), 'mkdir新建'), 'ok')
            put(c.fdLocal, 'src/s/b.txt', 'b')
            assert.deepEqual((await resolved(ftp.syncToRemote(`${c.fdLocal}/src`, '/link'), 'sync')).num, 1)
            assert.deepEqual(tree(c.fdSrv), ['link/', 'link/a.txt', 'link/m1/', 'link/m1/m2/', 'link/n1/', 'link/n1/n2/', 'link/n1/n2/a.txt', 'link/s/', 'link/s/b.txt'])
            assert.deepEqual(srv.ops.filter((v) => v.op === 'mkdir' && /link$/.test(v.path)), [])
        })

        it('指向檔案(或該名稱為檔案): 拒絕, 不改動該檔', async function() {
            for (let hooks of [asLink, {}]) {
                let { c, ftp } = await connected('link-file', hooks)
                put(c.fdSrv, 'link', 'FILE')
                let e1 = await rejected(ftp.upload(`${c.fdLocal}/a.txt`, '/link/a.txt'), 'upload')
                let e2 = await rejected(ftp.mkdir('/link/n/x'), 'mkdir')
                assert.deepEqual([e1.message, e1.code], ['ftpUpload: can not create the folder of fpRemote (ERR_BAD_PATH), fpRemote is not changed', 'ERR_BAD_PATH'])
                assert.deepEqual([e2.message, e2.code], ['ftpMkdir: the server request failed (ERR_BAD_PATH)', 'ERR_BAD_PATH'])
                assert.deepEqual([tree(c.fdSrv), fs.readFileSync(`${c.fdSrv}/link`, 'utf8')], [['link'], 'FILE'])
            }
        })

    })

    describe('建立時他方已先建立', function() {

        it('並行上傳至同一新資料夾: 全部成功(建立被拒後查得已是資料夾)', async function() {
            //兩個上傳皆查得不存在後才放行第一個MKDIR, 使第二個必被拒
            let n = 0
            let go = gate()
            let { c, srv, ftp } = await connected('race', {
                MKDIR: ({ respond }) => {
                    n++
                    if (n === 2) {
                        go.open()
                    }
                    go.wait().then(respond)
                },
            })
            let rs = await resolved(Promise.all([
                ftp.upload(`${c.fdLocal}/a.txt`, '/new/1.txt'),
                ftp.upload(`${c.fdLocal}/a.txt`, '/new/2.txt'),
            ]), 'upload')
            assert.deepEqual(rs, ['ok', 'ok'])
            assert.deepEqual(tree(c.fdSrv), ['new/', 'new/1.txt', 'new/2.txt'])
            assert.deepEqual([n, srv.ops.filter((v) => v.op === 'mkdir').length], [2, 1], '前提: 第二個MKDIR須被拒')
        })

        it('建立被拒而該資料夾仍不存在: 以伺服器之錯誤碼拒絕', async function() {
            let sg = signal()
            let { c, ftp } = await connected('deny', {
                MKDIR: ({ path, respond }) => {
                    fs.writeFileSync(`${fdBase}/deny/srv/${path}`, 'x') //該名稱已為檔案, 建立必被拒
                    sg.fire()
                    respond()
                },
            })
            let e = await rejected(ftp.mkdir('/new/x'), 'mkdir')
            await sg.wait()
            assert.deepEqual([e.message, e.code], ['ftpMkdir: the server request failed (ERR_BAD_PATH)', 'ERR_BAD_PATH'])
            assert.deepEqual(tree(c.fdSrv), ['new'])
        })

        it('建立被拒而該名稱不存在: 以伺服器之錯誤碼拒絕, 不當成已建立', async function() {
            let { c, ftp } = await connected('deny-none', {
                MKDIR: ({ respond }) => {
                    fs.rmSync(`${fdBase}/deny-none/srv/p`, { recursive: true, force: true }) //上層資料夾於查詢後消失, 建立必被拒
                    respond()
                },
            })
            fs.mkdirSync(`${c.fdSrv}/p`)
            let e = await rejected(ftp.mkdir('/p/n/x'), 'mkdir')
            assert.deepEqual([e.message, e.code], ['ftpMkdir: the server request failed (ERR_BAD_PATH)', 'ERR_BAD_PATH'])
            assert.deepEqual(tree(c.fdSrv), [])
        })

        it('目標不存在而其上層不許查詢: 以伺服器之錯誤碼拒絕, 不建立任何資料夾', async function() {
            let { c, srv, ftp } = await connected('stat-denied', {
                STAT: ({ path, respond, fail }) => path === '/p' ? fail(3) : respond(), //3: SSH_FX_PERMISSION_DENIED
            })
            let e = await rejected(ftp.mkdir('/p/n/x'), 'mkdir')
            assert.deepEqual([e.message, e.code], ['ftpMkdir: the server request failed (3)', 3])
            assert.deepEqual([tree(c.fdSrv), srv.ops.filter((v) => v.op === 'mkdir')], [[], []])
        })

        it('上層資料夾不許查詢或建立而目標資料夾已存在: 照常上傳', async function() {
            let { c, ftp } = await connected('parent-denied', {
                STAT: ({ path, respond, fail }) => path === '/p' ? fail(3) : respond(),
                MKDIR: ({ respond }) => respond(),
            })
            fs.mkdirSync(`${c.fdSrv}/p/q`, { recursive: true })
            assert.deepEqual(await resolved(ftp.upload(`${c.fdLocal}/a.txt`, '/p/q/a.txt'), 'upload'), 'ok')
            assert.deepEqual(tree(c.fdSrv), ['p/', 'p/q/', 'p/q/a.txt'])
        })

    })

    describe('列舉項目之種類', function() {

        let attrs = (mode) => ({ mode, size: 3, uid: 1, gid: 2, atime: 1700000000, mtime: 1700000001 })

        it('以屬性之mode判定, longname之格式不影響(只有檔名、與mode不符)', async function() {
            let { ftp } = await connected('mode', {
                READDIR: ({ reply }) => reply([
                    { name: 'data.csv', longname: 'data.csv', attrs: attrs(0o100644) },
                    { name: 'dir1', longname: 'dir1', attrs: attrs(0o040755) },
                    { name: '-x', longname: '-x', attrs: attrs(0o040755) },
                    { name: 'd2', longname: 'd2', attrs: attrs(0o100600) },
                    { name: 'ln', longname: 'ln', attrs: attrs(0o120777) },
                ]),
            })
            assert.deepEqual((await resolved(ftp.ls('/'), 'ls')).map((v) => [v.name, v.type, v.isFolder]), [
                ['data.csv', '-', false], ['dir1', 'd', true], ['-x', 'd', true], ['d2', '-', false], ['ln', 'l', false],
            ])
        })

        it('屬性未帶種類位元者看longname首字元', async function() {
            for (let a of [{ size: 3 }, attrs(0o644)]) {
                let { ftp } = await connected('no-mode', {
                    READDIR: ({ reply }) => reply([
                        { name: 'a', longname: '-rw-r--r-- 1 u g 3 Jan 1 00:00 a', attrs: a },
                        { name: 'b', longname: 'drwxr-xr-x 1 u g 3 Jan 1 00:00 b', attrs: a },
                    ]),
                })
                assert.deepEqual((await resolved(ftp.ls('/'), 'ls')).map((v) => [v.name, v.type, v.isFolder]), [['a', '-', false], ['b', 'd', true]])
            }
        })

        it('各欄位同前: 權限、大小、時間、擁有者', async function() {
            let { ftp } = await connected('fields', {
                READDIR: ({ reply }) => reply([{ name: 'a', longname: '-rwxr-x--x 1 u g 3 Jan 1 00:00 a', attrs: attrs(0o100751) }]),
            })
            let [r] = await resolved(ftp.ls('/'), 'ls')
            assert.deepEqual([r.rights, r.size, r.modifyTime, r.accessTime, r.owner, r.group, r.longname], [{ user: 'rwx', group: 'rx', other: 'x' }, 3, 1700000001000, 1700000000000, 1, 2, '-rwxr-x--x 1 u g 3 Jan 1 00:00 a'])
        })

        it('列舉被拒: 固定訊息與SFTP狀態碼', async function() {
            let { ftp } = await connected('denied')
            let e = await rejected(ftp.ls('/none'), 'ls')
            assert.deepEqual([e instanceof Error, /^ftpLs: the server request failed \(/.test(e.message), e.message.includes('none')], [true, true, false])
        })

    })

})
