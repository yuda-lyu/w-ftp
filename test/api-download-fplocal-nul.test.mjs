import fs from 'fs'
import assert from 'assert'
import w from 'wsemi'
import { prepareDirs, put, harness, rejected, resolved, sentSince } from './lib/connTestKit.mjs'


//download之fpLocal須為不含NUL之非空字串(排程第951項FT4, 判定經wsemi chkPath; FTP與SFTP)
//規格: fpLocal含NUL者於建立本機資料夾與任何連線操作之前以固定訊息reject(不回顯傳入值);
//  非字串或空字串之訊息不變(`ftpDownload: invalid fpLocal: must be a non-empty string`).
//  改前缺陷: 只判非空字串, 含NUL時先建立本機資料夾、連線並查詢遠端, 最後才由檔案系統報錯
describe('api-download-fplocal-nul', function() {

    let fdBase = './test/_tmp/download-fplocal-nul'
    let h = null

    before(function() {
        w.fsDeleteFolder(fdBase)
    })

    beforeEach(function() {
        h = harness()
    })

    afterEach(async function() {
        await h.cleanup()
    })

    after(function() {
        w.fsDeleteFolder(fdBase)
    })

    for (let proto of ['FTP', 'SFTP']) {

        describe(proto, function() {

            let start = async (name) => {
                let c = prepareDirs(fdBase, `${proto}-${name}`)
                put(c.fdSrv, 'a.txt', 'REMOTE-A')
                let srv = proto === 'FTP' ? await h.ftpServer({ fdRoot: c.fdSrv }) : await h.sftpServer({ fdRoot: c.fdSrv })
                let ftp = h.client(proto, srv.port, { timeLimit: 5000, fdDownloadTemp: c.fdTemp })
                await resolved(ftp.conn(), 'conn')
                await resolved(ftp.pwd(), 'pwd')
                let n0 = proto === 'FTP' ? srv.cmds.length : srv.reqs.length
                let boundary = async () => {
                    await resolved(ftp.pwd(), 'pwd boundary')
                    return sentSince(proto, srv, n0)
                }
                return { c, ftp, boundary }
            }

            //NUL位於檔名、位於將建立之上層資料夾名、位於路徑起首
            let cases = [
                ['檔名含NUL', (fd) => `${fd}/newdir/ok\0.bin`],
                ['將建立之資料夾名含NUL', (fd) => `${fd}/new\0dir/ok.bin`],
                ['路徑首字元為NUL', () => '\0ok.bin'],
            ]

            for (let [label, mk] of cases) {

                it(`fpLocal${label}: 以固定訊息reject, 不建立本機資料夾, 不送出任何指令(改前: 先建立資料夾並連線查詢)`, async function() {
                    let { c, ftp, boundary } = await start(`nul-${cases.findIndex((v) => v[0] === label)}`)
                    let e = await rejected(ftp.download('a.txt', mk(c.fd)), 'download')
                    assert.strict.deepEqual(e, 'ftpDownload: invalid fpLocal: must not contain a NUL character')
                    assert.strict.deepEqual(await boundary(), [], '被拒時不得向伺服器送出任何東西')
                    assert.strict.deepEqual(fs.existsSync(`${c.fd}/newdir`), false, '被拒時不得建立本機資料夾')
                })

            }

            it('fpLocal為空字串、非字串: 訊息不變(護欄案, 改前改後皆通過)', async function() {
                let { c, ftp } = await start('empty')
                for (let v of ['', 5, null, undefined, {}]) {
                    let e = await rejected(ftp.download('a.txt', v), 'download')
                    assert.strict.deepEqual(e, 'ftpDownload: invalid fpLocal: must be a non-empty string')
                }
                assert.strict.deepEqual(fs.existsSync(`${c.fd}/newdir`), false)
            })

            it('fpLocal合法(含尚未存在之上層資料夾): 照舊下載(護欄案, 改前改後皆通過)', async function() {
                let { c, ftp } = await start('ok')
                let fp = `${c.fd}/newdir/sub/ok.bin`
                assert.strict.deepEqual(await resolved(ftp.download('a.txt', fp), 'download'), 'ok')
                assert.strict.deepEqual(fs.readFileSync(fp, 'utf8'), 'REMOTE-A')
            })

        })

    }

})
