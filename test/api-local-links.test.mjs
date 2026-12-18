import fs from 'fs'
import assert from 'assert'
import path from 'path'
import { mock } from 'node:test'
import w from 'wsemi'
import { prepareDirs, put, tree, harness, rejected, resolved, sentSince } from './lib/connTestKit.mjs'
import { makeDirLink, makeMountLink, removeLinks } from './lib/linkTestKit.mjs'


//本機端之連結與無法建立之本機資料夾(規則R-LK-01、R-FS-02, 排程第1326項; FTP與SFTP, 真實WFtp經假伺服器)
//規格: 同步之本機資料夾(fdLocal)內有「指向資料夾之連結」或「懸空連結」者, 整批以不含路徑之固定訊息reject, 任何傳輸之前;
//  指向檔案之連結照跟隨取其內容(dspec輸入參數之檢測機制〈〇之一〉1預設拒絕、4入口一致);
//  本機下載資料夾建不出者及早以固定訊息失敗, 不傳輸
//  改前缺陷: 懸空連結使整批reject且訊息含完整路徑; 指向資料夾之連結其內容靜默漏掉(上傳)或經連結寫出fdLocal之外(下載);
//  檔案連結使整批以'ftpUpload: fpLocal is not a file'reject; 建不出資料夾者下載完成後才以改名失敗之訊息呈現
describe('api-local-links', function() {

    let fdBase = './test/_tmp/local-links'
    let h = null

    before(function() {
        removeLinks(fdBase)
        w.fsDeleteFolder(fdBase)
    })

    beforeEach(function() {
        h = harness()
    })

    afterEach(async function() {
        mock.restoreAll()
        await h.cleanup()
    })

    after(function() {
        removeLinks(fdBase) //先逐一拆除連結, 再刪資料夾
        w.fsDeleteFolder(fdBase)
    })

    //start, 建立本案例之伺服器與已登入之實例
    let start = async (proto, name) => {
        let c = prepareDirs(fdBase, `${proto}-${name}`)
        c.fdOut = `${c.fd}/out` //fdLocal之外之資料夾(連結所指)
        w.fsCreateFolder(c.fdOut)
        let srv = proto === 'FTP' ? await h.ftpServer({ fdRoot: c.fdSrv }) : await h.sftpServer({ fdRoot: c.fdSrv })
        let ftp = h.client(proto, srv.port, { timeLimit: 5000, fdDownloadTemp: c.fdTemp })
        await resolved(ftp.conn(), 'conn')
        await resolved(ftp.pwd(), 'pwd')
        let n0 = proto === 'FTP' ? srv.cmds.length : srv.reqs.length
        //boundary, 回傳快照起伺服器新收到者
        let boundary = async () => {
            await resolved(ftp.pwd(), 'pwd boundary')
            return sentSince(proto, srv, n0)
        }
        return { c, srv, ftp, boundary }
    }

    //simulateFileLink, 本機建檔案符號連結須系統管理員或開發人員模式(本機EPERM), 以lstat回報該檔為符號連結模擬:
    //  lstat(不跟進)回報連結, stat與讀取(跟進)照常得到內容, 同真實檔案符號連結之行為
    let simulateFileLink = (fp) => {
        let target = path.resolve(fp)
        let lstat = fs.lstatSync.bind(fs)
        mock.method(fs, 'lstatSync', (p, ...args) => {
            let s = lstat(p, ...args)
            if (path.resolve(String(p)) === target) {
                s.isSymbolicLink = () => true
                s.isFile = () => false
                s.isDirectory = () => false
                s.size = 999999 //連結本身之大小異於目標: 誤取連結大小者於大小比對案現形
            }
            return s
        })
    }

    let MSG_UP = 'ftpSyncToRemote: invalid fdLocal: must not contain a link to a folder or a broken link'
    let MSG_DOWN = 'ftpSyncToLocal: invalid fdLocal: must not contain a link to a folder or a broken link'

    //kinds, 各連結種類: make回傳false表示本機建不出(略過)
    let kinds = [
        ['目錄junction(指向資料夾)', (link, c) => {
            put(c.fdOut, 'in.txt', 'OUTSIDE')
            makeDirLink(link, c.fdOut)
            return true
        }],
        ['懸空junction', (link, c) => {
            w.fsCreateFolder(`${c.fd}/gone`)
            makeDirLink(link, `${c.fd}/gone`)
            fs.rmdirSync(`${c.fd}/gone`)
            return true
        }],
        ['掛載點型目錄連結(指向資料夾)', (link, c) => {
            put(c.fdOut, 'in.txt', 'OUTSIDE')
            return makeMountLink(link, c.fdOut)
        }],
        ['掛載點型目錄連結(目標已刪)', (link, c) => {
            w.fsCreateFolder(`${c.fd}/gone`)
            if (!makeMountLink(link, `${c.fd}/gone`)) {
                return false
            }
            fs.rmdirSync(`${c.fd}/gone`)
            return true
        }],
    ]

    for (let proto of ['FTP', 'SFTP']) {

        describe(proto, function() {

            for (let [label, make] of kinds) {

                it(`syncToRemote: fdLocal內有${label}即整批以固定訊息reject, 不傳輸、不含路徑`, async function() {
                    let { c, ftp, boundary } = await start(proto, `up-${label}`)
                    put(c.fdLocal, 'a.txt', 'local-a')
                    put(c.fdLocal, 'sub/b.txt', 'local-b')
                    if (!make(`${c.fdLocal}/lk`, c)) {
                        this.skip()
                    }
                    let before = tree(c.fdSrv)
                    let e = await rejected(ftp.syncToRemote(c.fdLocal, '.'), 'syncToRemote')
                    assert.strict.deepEqual(e, MSG_UP)
                    assert.strict.deepEqual(await boundary(), [], '被拒時不得向伺服器送出任何東西')
                    assert.strict.deepEqual(tree(c.fdSrv), before, '遠端樹不得改變')
                })

                it(`syncToLocal: fdLocal內有${label}即整批以固定訊息reject, 不下載、不寫出fdLocal之外`, async function() {
                    let { c, ftp, boundary } = await start(proto, `down-${label}`)
                    put(c.fdSrv, 'a.txt', 'remote-a')
                    put(c.fdSrv, 'lk/new.txt', 'remote-new') //與連結同名之遠端資料夾(改前: 經連結寫入fdLocal之外)
                    if (!make(`${c.fdLocal}/lk`, c)) {
                        this.skip()
                    }
                    let outBefore = tree(c.fdOut)
                    let e = await rejected(ftp.syncToLocal('.', c.fdLocal), 'syncToLocal')
                    assert.strict.deepEqual(e, MSG_DOWN)
                    assert.strict.deepEqual(await boundary(), [], '被拒時不得向伺服器送出任何東西')
                    assert.strict.deepEqual(tree(c.fdOut), outBefore, '不得寫入連結所指之資料夾')
                    assert.strict.deepEqual(fs.existsSync(`${c.fdLocal}/a.txt`), false, '不得下載任何檔')
                    assert.strict.deepEqual(fs.existsSync(c.fdTemp) ? fs.readdirSync(c.fdTemp) : [], [], '暫存夾無半成品')
                })

            }

            it('syncToRemote與upload: fdLocal內之檔案連結照跟隨, 上傳其內容(入口一致)', async function() {
                let { c, ftp } = await start(proto, 'up-filelink')
                put(c.fdLocal, 'f.txt', 'LINK-CONTENT')
                simulateFileLink(`${c.fdLocal}/f.txt`)
                let r = await resolved(ftp.syncToRemote(c.fdLocal, '.'), 'syncToRemote')
                assert.strict.deepEqual(r.num, 1)
                assert.strict.deepEqual(fs.readFileSync(`${c.fdSrv}/f.txt`, 'utf8'), 'LINK-CONTENT')
                assert.strict.deepEqual(await resolved(ftp.upload(`${c.fdLocal}/f.txt`, './g.txt'), 'upload'), 'ok')
                assert.strict.deepEqual(fs.readFileSync(`${c.fdSrv}/g.txt`, 'utf8'), 'LINK-CONTENT')
            })

            it('syncToLocal: 目標夾內之檔案連結照跟隨比對, 大小相同者不重抓(護欄案, 改前改後皆通過)', async function() {
                let { c, ftp } = await start(proto, 'down-filelink')
                put(c.fdSrv, 'f.txt', 'SAME')
                put(c.fdLocal, 'f.txt', 'SAME')
                simulateFileLink(`${c.fdLocal}/f.txt`)
                let r = await resolved(ftp.syncToLocal('.', c.fdLocal), 'syncToLocal')
                assert.strict.deepEqual(r.num, 0)
            })

            it('levelLimit以內(位於邊界層)之懸空連結照樣整批拒絕', async function() {
                let { c, ftp, boundary } = await start(proto, 'limit')
                put(c.fdLocal, 'sub/b.txt', 'local-b')
                w.fsCreateFolder(`${c.fd}/gone`)
                makeDirLink(`${c.fdLocal}/sub/lk`, `${c.fd}/gone`)
                fs.rmdirSync(`${c.fd}/gone`)
                let e = await rejected(ftp.syncToRemote(c.fdLocal, '.', null, { levelLimit: 2 }), 'syncToRemote')
                assert.strict.deepEqual(e, MSG_UP)
                assert.strict.deepEqual(await boundary(), [], '被拒時不得向伺服器送出任何東西')
            })

            it('download: fpLocal之資料夾建不出(上層為檔案)即以固定訊息reject, 不傳輸', async function() {
                let { c, ftp, boundary } = await start(proto, 'nofolder')
                put(c.fdSrv, 'a.txt', 'payload')
                put(c.fdLocal, 'blocker', 'i am a file')
                for (let fpLocal of [`${c.fdLocal}/blocker/x.txt`, `${c.fdLocal}/blocker/deep/x.txt`]) {
                    let e = await rejected(ftp.download('./a.txt', fpLocal), 'download')
                    assert.ok(e instanceof Error)
                    assert.strict.deepEqual(e.message, 'ftpDownload: can not create the folder of fpLocal')
                }
                assert.strict.deepEqual(await boundary(), [], '建不出資料夾時不得向伺服器送出任何東西')
                assert.strict.deepEqual(fs.existsSync(c.fdTemp) ? fs.readdirSync(c.fdTemp) : [], [])
                assert.strict.deepEqual(fs.readFileSync(`${c.fdLocal}/blocker`, 'utf8'), 'i am a file')
            })

            it('download與syncToLocal: 本機資料夾建不出(懸空junction)即以固定訊息reject, 不傳輸', async function() {
                let { c, ftp, boundary } = await start(proto, 'nofolder-dangling')
                put(c.fdSrv, 'a.txt', 'payload')
                w.fsCreateFolder(`${c.fd}/gone`)
                makeDirLink(`${c.fd}/dangling`, `${c.fd}/gone`)
                fs.rmdirSync(`${c.fd}/gone`)
                let e1 = await rejected(ftp.download('./a.txt', `${c.fd}/dangling/x.txt`), 'download')
                assert.strict.deepEqual(e1.message, 'ftpDownload: can not create the folder of fpLocal')
                let e2 = await rejected(ftp.syncToLocal('.', `${c.fd}/dangling`), 'syncToLocal')
                assert.strict.deepEqual(e2.message, 'ftpSyncToLocal: can not create fdLocal')
                assert.strict.deepEqual(await boundary(), [], '建不出資料夾時不得向伺服器送出任何東西')
            })

            it('syncToLocal: fdLocal建不出(上層為檔案)即以固定訊息reject(帶code)', async function() {
                let { c, ftp, boundary } = await start(proto, 'nofolder-sync')
                put(c.fdLocal, 'blocker', 'i am a file')
                let e = await rejected(ftp.syncToLocal('.', `${c.fdLocal}/blocker/sub`), 'syncToLocal')
                assert.strict.deepEqual(e.message, 'ftpSyncToLocal: can not create fdLocal')
                assert.ok(typeof e.code === 'string' && /^E[A-Z]+$/.test(e.code), String(e.code))
                assert.strict.deepEqual(await boundary(), [])
            })

            it('download: 目標位於junction資料夾內照舊可下載(FT5之護欄, 改前改後皆通過)', async function() {
                let { c, ftp } = await start(proto, 'junction-ok')
                put(c.fdSrv, 'a.txt', 'payload')
                makeDirLink(`${c.fdLocal}/lk`, c.fdOut)
                await resolved(ftp.download('./a.txt', `${c.fdLocal}/lk/a.txt`), 'download')
                assert.strict.deepEqual(fs.readFileSync(`${c.fdOut}/a.txt`, 'utf8'), 'payload')
            })

        })

    }

})
