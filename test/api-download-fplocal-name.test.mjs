import fs from 'fs'
import path from 'path'
import assert from 'assert/strict'
import downloadViaTemp from '../src/downloadViaTemp.mjs'
import { prepareDirs, put, harness, rejected, resolved, sentSince } from './lib/connTestKit.mjs'
import w from 'wsemi'


//download之fpLocal之檔名須能原樣存於本機(規則R-DL-14): Windows上尾端為點或空白、保留裝置名、含禁用字元者, 於建立資料夾與傳輸之前以固定訊息拒絕; FTP與SFTP同
describe('api-download-fplocal-name', function() {

    let fdBase = './test/_tmp/api-download-fplocal-name'
    let msg = 'invalid fpLocal: must end with a file name that can be saved on Windows'
    let bads = ['v.txt ', 'v.txt.', 'v. .', 'nul', 'NUL.txt', 'con', 'aux.c', 'com1', 'lpt9.log', 'a:b.txt', 'q?.txt', 'a*b', 'a<b', 'a|b', 'a"b', 'a\u0001b']
    let goods = ['v.txt', '.hidden', 'a b.txt', ' a.txt', '測站 資料.txt', 'nulx', 'com10', 'a..b', 'x\u007f']

    //removeAll, 刪除資料夾內全部檔案(含一般方式刪不掉之檔名: 拒絕失效時才會出現)
    let removeAll = (fd) => {
        for (let v of fs.existsSync(fd) ? fs.readdirSync(fd) : []) {
            let fp = path.join(path.resolve(fd), v)
            fs.rmSync(process.platform === 'win32' ? `\\\\?\\${fp}` : fp, { recursive: true, force: true })
        }
    }

    describe('chkFpLocal', function() {

        let chk = downloadViaTemp.chkFpLocal

        it('Windows: 檔名不能原樣存檔者拒絕, 其餘通過; 只看末段', function() {
            for (let v of bads) {
                assert.deepEqual([chk(`C:\\x\\${v}`, 'win32'), chk(`./d/${v}`, 'win32'), chk(v === 'a:b.txt' ? './a:b.txt' : v, 'win32')], [msg, msg, msg], JSON.stringify(v))
            }
            for (let v of goods) {
                assert.deepEqual([chk(`C:\\x\\${v}`, 'win32'), chk(`./d/${v}`, 'win32'), chk(v, 'win32')], ['', '', ''], JSON.stringify(v))
            }
        })

        it('Windows: 末段為空、`.`、`..`者必為資料夾, 不在此拒絕', function() {
            for (let v of ['C:\\', '.', '..', 'a\\..', './a/.']) {
                assert.deepEqual(chk(v, 'win32'), '', v)
            }
        })

        it('其他平台: 不限制檔名', function() {
            for (let v of [...bads, ...goods]) {
                assert.deepEqual([chk(`/x/${v}`, 'linux'), chk(`/x/${v}`, 'darwin')], ['', ''], JSON.stringify(v))
            }
        })

        it('非字串、空字串、含NUL: 兩平台皆以既有之訊息拒絕', function() {
            for (let platform of ['win32', 'linux']) {
                for (let v of [undefined, null, 1, '', {}, []]) {
                    assert.deepEqual(chk(v, platform), 'invalid fpLocal: must be a non-empty string')
                }
                assert.deepEqual(chk('a\0b', platform), 'invalid fpLocal: must not contain a NUL character')
            }
        })

        it('未給平台時用本機平台', function() {
            assert.deepEqual(chk('./nul'), chk('./nul', process.platform))
        })

    })

    for (let proto of ['FTP', 'SFTP']) {

        describe(proto, function() {

            let h = null
            let c = null

            beforeEach(function() {
                h = harness()
            })

            afterEach(async function() {
                await h.cleanup()
                removeAll(c.fdLocal)
            })

            after(function() {
                w.fsDeleteFolder(fdBase)
            })

            let start = async (name) => {
                c = prepareDirs(fdBase, `${proto}-${name}`)
                put(c.fdSrv, 'a.txt', 'NEW')
                let srv = await (proto === 'FTP' ? h.ftpServer : h.sftpServer)({ fdRoot: c.fdSrv })
                let ftp = h.client(proto, srv.port, { timeLimit: 5000, fdDownloadTemp: c.fdTemp })
                await resolved(ftp.conn(), 'conn')
                await resolved(ftp.pwd(), 'pwd')
                return { srv, ftp }
            }

            it('Windows: 不能原樣存檔之檔名於傳輸前拒絕, 不建立資料夾, 不送出任何指令, 既有檔不變', async function() {
                if (process.platform !== 'win32') {
                    this.skip()
                }
                let { srv, ftp } = await start('bad')
                put(c.fdLocal, 'v.txt', 'OLD')
                let n0 = (proto === 'FTP' ? srv.cmds : srv.reqs).length
                for (let v of bads) {
                    assert.deepEqual(await rejected(ftp.download('./a.txt', `${c.fdLocal}/${v}`), JSON.stringify(v)), `ftpDownload: ${msg}`)
                    assert.deepEqual(await rejected(ftp.download('./a.txt', `${c.fdLocal}/new/${v}`), JSON.stringify(v)), `ftpDownload: ${msg}`)
                }
                await resolved(ftp.pwd(), 'boundary')
                assert.deepEqual(sentSince(proto, srv, n0), [])
                assert.deepEqual([fs.readdirSync(c.fdLocal), fs.readFileSync(`${c.fdLocal}/v.txt`, 'utf8')], [['v.txt'], 'OLD'])
            })

            it('可存檔之檔名(含空白、點起首、非ASCII)照常下載', async function() {
                let { ftp } = await start('good')
                for (let v of goods) {
                    assert.deepEqual(await resolved(ftp.download('./a.txt', `${c.fdLocal}/${v}`), JSON.stringify(v)), 'ok')
                }
                assert.deepEqual(fs.readdirSync(c.fdLocal).sort(), [...goods].sort())
            })

            it('upload之來源不受此限制: 不存在者仍為is not a file', async function() {
                let { ftp } = await start('up')
                assert.deepEqual(await rejected(ftp.upload(`${c.fdLocal}/none.txt.`, './x.txt'), 'upload'), 'ftpUpload: fpLocal is not a file')
            })

        })

    }

})
